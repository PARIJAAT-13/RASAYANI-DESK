import { NextResponse } from 'next/server';
import {
  computeInitialLeadDripAt,
  phoneToWhatsappJid,
  validateLeadWebhookPayload,
} from '@rasayani/shared/clinicSuite';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';
import {
  getClientIp,
  rateLimitExceededResponse,
  sharedRateLimiter,
} from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-clinic-webhook-secret',
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request: Request) {
  const rl = sharedRateLimiter.check(`leads_wh:${getClientIp(request)}`, 30, 60_000);
  if (!rl.allowed) return rateLimitExceededResponse(rl.retryAfterSec);

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503, headers: CORS_HEADERS }
    );
  }

  try {
    const raw = await request.json();
    const checked = validateLeadWebhookPayload(raw);
    if (!checked.ok) {
      return NextResponse.json(
        { error: checked.error },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const orgId = getOrgId();
    const leadRef = `LG-${Math.floor(1000 + Math.random() * 8999)}`;
    const nextDripAt = computeInitialLeadDripAt().toISOString();
    const supabase = createServerSupabaseClient();

    const { data: lead, error } = await supabase
      .from('clinic_leads')
      .insert({
        org_id: orgId,
        lead_ref: leadRef,
        patient_name: checked.data.name,
        patient_phone: checked.data.phone,
        patient_jid: phoneToWhatsappJid(checked.data.phone),
        source: checked.data.source,
        treatment_interest: checked.data.treatment,
        stage: 'new',
        estimated_value_inr: checked.data.estimated_value_inr,
        drip_status: 'active',
        drip_step: 0,
        next_drip_at: nextDripAt,
        notes: checked.data.notes,
      })
      .select('id, lead_ref, stage, drip_status, next_drip_at')
      .single();

    if (error || !lead) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to capture lead' },
        { status: 500, headers: CORS_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        lead,
        message: 'Lead captured and enrolled in +2h / +24h / +3d auto-drip.',
      },
      { status: 201, headers: CORS_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}
