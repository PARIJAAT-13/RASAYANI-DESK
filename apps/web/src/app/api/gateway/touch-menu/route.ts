import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const SendTouchMenuSchema = z.object({
  chatJid: z.string().trim().min(5).max(120).optional(),
});

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: true, activeSessionsCount: 0, lastMenuSentAt: null, migrationPending: false },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }

  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();
    const nowIso = new Date().toISOString();

    const [sessionsRes, menuRes] = await Promise.all([
      supabase
        .from('wa_tap_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', orgId)
        .gt('expires_at', nowIso),
      supabase
        .from('wa_touch_menus')
        .select('created_at, menu_type, chat_jid')
        .eq('org_id', orgId)
        .eq('menu_type', 'main_menu')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const migrationPending =
      sessionsRes.error?.code === '42P01' || menuRes.error?.code === '42P01';

    return NextResponse.json(
      {
        ok: true,
        activeSessionsCount: migrationPending ? 0 : (sessionsRes.count ?? 0),
        lastMenuSentAt:
          migrationPending
            ? null
            : ((menuRes.data as { created_at?: string } | null)?.created_at ?? null),
        migrationPending,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch {
    return NextResponse.json(
      { ok: true, activeSessionsCount: 0, lastMenuSentAt: null, migrationPending: false },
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

  let body: unknown = {};
  try {
    const rawText = await request.text();
    if (rawText.trim()) body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = SendTouchMenuSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please provide a valid WhatsApp group JID.' },
      { status: 400 }
    );
  }

  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();
    const nowIso = new Date().toISOString();

    const payload = parsed.data.chatJid ? { chat_jid: parsed.data.chatJid } : null;

    const { error } = await supabase.from('gateway_heartbeats').upsert(
      {
        org_id: orgId,
        control_command: 'send_touch_menu',
        control_command_payload: payload,
        control_command_requested_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'org_id' }
    );

    if (error) {
      if (error.code === '42703' || error.code === 'PGRST204' || error.code === '23514') {
        return NextResponse.json(
          {
            error:
              'Please apply migration 021_update16_whatsapp_touch_menu.sql in Supabase first.',
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      { ok: true, queuedAt: nowIso },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to queue WhatsApp tap menu.' },
      { status: 500 }
    );
  }
}
