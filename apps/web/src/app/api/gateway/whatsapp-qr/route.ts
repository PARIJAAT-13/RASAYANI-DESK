import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  evaluateGatewayQrStatus,
  type GatewayHeartbeatQrRow,
} from '@rasayani/shared/liveSync';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ControlActionSchema = z.object({
  action: z.enum(['reconnect', 'reset_session', 'logout']),
});

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      evaluateGatewayQrStatus(null),
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }

  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data, error } = await supabase
      .from('gateway_heartbeats')
      .select(
        'status, wa_connected, connection_state, bot_phone_masked, qr_code, qr_generated_at, qr_expires_at, uptime_sec, last_seen_at, last_error, control_command'
      )
      .eq('org_id', orgId)
      .maybeSingle();

    if (error) {
      // Gracefully fall back if migration 019 columns are not yet applied
      if (error.code === '42703' || error.code === 'PGRST204') {
        const basic = await supabase
          .from('gateway_heartbeats')
          .select('status, wa_connected, bot_phone_masked, uptime_sec, last_seen_at, last_error')
          .eq('org_id', orgId)
          .maybeSingle();
        return NextResponse.json(
          {
            ...evaluateGatewayQrStatus(basic.data as GatewayHeartbeatQrRow | null),
            migrationPending: true,
          },
          { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
        );
      }

      return NextResponse.json(
        evaluateGatewayQrStatus(null),
        { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    return NextResponse.json(
      evaluateGatewayQrStatus(data as GatewayHeartbeatQrRow | null),
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ...evaluateGatewayQrStatus(null),
        lastError: err instanceof Error ? err.message : 'Could not read gateway status',
      },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Clinic database is not configured yet.' },
      { status: 503 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = ControlActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid action. Use reconnect, reset_session, or logout.' },
      { status: 400 }
    );
  }

  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();
    const nowIso = new Date().toISOString();

    const { error } = await supabase.from('gateway_heartbeats').upsert(
      {
        org_id: orgId,
        control_command: parsed.data.action,
        control_command_requested_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'org_id' }
    );

    if (error) {
      if (error.code === '42703' || error.code === 'PGRST204') {
        return NextResponse.json(
          {
            error:
              'Please apply migration 019_update14_dashboard_whatsapp_qr.sql in Supabase first.',
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      { ok: true, action: parsed.data.action, requestedAt: nowIso },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to send gateway command.' },
      { status: 500 }
    );
  }
}
