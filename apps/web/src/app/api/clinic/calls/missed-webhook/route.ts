import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  buildMissedCallAutoReply,
  normalizeIndianPhone,
  phoneToWhatsappJid,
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

const MissedCallSchema = z.object({
  phone: z.string().trim().min(8).max(24),
  caller_name: z.string().trim().max(120).optional(),
  orgId: z.string().trim().min(1).optional(),
});

function verifyOptionalSecret(request: Request): boolean {
  const expected = (process.env.CLINIC_WEBHOOK_SECRET ?? '').trim();
  if (!expected) return true;
  const provided = (request.headers.get('x-clinic-webhook-secret') ?? '').trim();
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const rl = sharedRateLimiter.check(`missed_wh:${getClientIp(request)}`, 30, 60_000);
  if (!rl.allowed) return rateLimitExceededResponse(rl.retryAfterSec);

  if (!verifyOptionalSecret(request)) {
    return NextResponse.json({ error: 'Invalid webhook secret.' }, { status: 401 });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const raw = await request.json();
    const parsed = MissedCallSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid missed-call payload' },
        { status: 400 }
      );
    }

    const orgId = parsed.data.orgId || getOrgId();
    const phone = normalizeIndianPhone(parsed.data.phone);
    if (phone.length < 10) {
      return NextResponse.json({ error: 'Phone must contain at least 10 digits.' }, { status: 400 });
    }

    const callerName = parsed.data.caller_name?.trim() || 'Missed Caller';
    const destJid = phoneToWhatsappJid(phone);
    const nowIso = new Date().toISOString();
    const supabase = createServerSupabaseClient();

    const { data: orgRow } = await supabase
      .from('organizations')
      .select('name')
      .eq('id', orgId)
      .maybeSingle();

    const { data: task, error } = await supabase
      .from('patient_call_tasks')
      .insert({
        org_id: orgId,
        patient_name: callerName,
        patient_phone: phone,
        patient_jid: destJid,
        reason: 'missed_call',
        priority: 1,
        status: 'pending',
        wa_auto_reply_sent_at: destJid ? nowIso : null,
      })
      .select('*')
      .single();

    if (error || !task) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to record missed call' },
        { status: 500 }
      );
    }

    // Queue immediate WhatsApp 5s auto-reply
    let autoReplyQueued = false;
    if (destJid) {
      const { error: qErr } = await supabase.from('outbound_api_requests').insert({
        org_id: orgId,
        target_group_jid: destJid,
        message_text: buildMissedCallAutoReply({
          orgName: orgRow?.name ?? 'Rasayani Ayurveda',
        }),
        status: 'queued',
      });
      autoReplyQueued = !qErr;
    }

    return NextResponse.json(
      { ok: true, task, autoReplyQueued },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
