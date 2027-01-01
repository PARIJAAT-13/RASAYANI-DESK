import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getISTDateString } from '@rasayani/shared/parser';
import {
  buildTokenStatusMessage,
  estimateWaitMinutes,
  normalizeIndianPhone,
  phoneToWhatsappJid,
} from '@rasayani/shared/clinicSuite';
import type { ClinicQueueToken } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateTokenSchema = z.object({
  patient_name: z.string().trim().min(1).max(120),
  patient_phone: z.string().trim().max(24).optional().nullable(),
  visit_type: z
    .enum(['consultation', 'panchakarma', 'followup', 'walk_in'])
    .default('walk_in'),
  resource_name: z.string().trim().min(1).max(120).default('Dr. Hegde (Ayurveda OPD)'),
  appointment_id: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
  queue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const queueDate = url.searchParams.get('date')?.trim() || getISTDateString();
    const supabase = createServerSupabaseClient();

    const { data, error } = await supabase
      .from('clinic_queue_tokens')
      .select('*')
      .eq('org_id', orgId)
      .eq('queue_date', queueDate)
      .order('token_number', { ascending: true });

    if (error) {
      const missing = error.code === '42P01' || /clinic_queue_tokens/i.test(error.message);
      if (missing) {
        return NextResponse.json(
          { tokens: [], avgWaitMinutes: 0, waitingCount: 0, migrationPending: true },
          { status: 200 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const tokens = (data ?? []) as ClinicQueueToken[];
    const waitingCount = tokens.filter((t) => t.status === 'waiting').length;

    return NextResponse.json(
      {
        queueDate,
        tokens,
        waitingCount,
        avgWaitMinutes: estimateWaitMinutes(waitingCount),
        migrationPending: false,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const raw = await request.json();
    const parsed = CreateTokenSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid token payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const queueDate = parsed.data.queue_date || getISTDateString();
    const supabase = createServerSupabaseClient();

    const [latestRes, waitingRes, orgRes] = await Promise.all([
      supabase
        .from('clinic_queue_tokens')
        .select('token_number')
        .eq('org_id', orgId)
        .eq('queue_date', queueDate)
        .order('token_number', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('clinic_queue_tokens')
        .select('id', { count: 'exact', head: true })
        .eq('org_id', orgId)
        .eq('queue_date', queueDate)
        .eq('status', 'waiting'),
      supabase.from('organizations').select('name').eq('id', orgId).maybeSingle(),
    ]);

    if (latestRes.error) {
      const missing = latestRes.error.code === '42P01';
      return NextResponse.json(
        {
          error: missing
            ? 'Run migration 014_update10_clinic_ops_growth_suite.sql in Supabase first.'
            : latestRes.error.message,
        },
        { status: missing ? 503 : 500 }
      );
    }

    const nextNum = Number(latestRes.data?.token_number ?? 0) + 1;
    const normPhone = parsed.data.patient_phone
      ? normalizeIndianPhone(parsed.data.patient_phone)
      : null;
    const patientJid = normPhone ? phoneToWhatsappJid(normPhone) : null;

    const { data: token, error } = await supabase
      .from('clinic_queue_tokens')
      .insert({
        org_id: orgId,
        queue_date: queueDate,
        token_number: nextNum,
        patient_name: parsed.data.patient_name,
        patient_phone: normPhone,
        patient_jid: patientJid,
        visit_type: parsed.data.visit_type,
        resource_name: parsed.data.resource_name,
        appointment_id: parsed.data.appointment_id ?? null,
        notes: parsed.data.notes ?? null,
        status: 'waiting',
        wa_last_notified_status: patientJid ? 'waiting' : null,
      })
      .select('*')
      .single();

    if (error || !token) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to issue token' },
        { status: 500 }
      );
    }

    if (patientJid) {
      await supabase
        .from('outbound_api_requests')
        .insert({
          org_id: orgId,
          target_group_jid: patientJid,
          message_text: buildTokenStatusMessage({
            tokenNumber: nextNum,
            status: 'waiting',
            aheadCount: waitingRes.count ?? 0,
            resourceName: parsed.data.resource_name,
            orgName: orgRes.data?.name ?? 'Rasayani Ayurveda',
            patientName: parsed.data.patient_name,
          }),
          status: 'queued',
        })
        .then(() => undefined, () => undefined);
    }

    return NextResponse.json({ ok: true, token }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
