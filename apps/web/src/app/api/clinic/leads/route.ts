import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  computeInitialLeadDripAt,
  normalizeIndianPhone,
  phoneToWhatsappJid,
} from '@rasayani/shared/clinicSuite';
import type { ClinicLead } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateLeadSchema = z.object({
  patient_name: z.string().trim().min(1).max(120),
  patient_phone: z.string().trim().max(24).optional().nullable(),
  treatment_interest: z.string().trim().max(160).default('General Consultation'),
  source: z
    .enum([
      'whatsapp',
      'website_form',
      'qr_poster',
      'meta_ctwa',
      'missed_call',
      'walk_in',
      'referral',
    ])
    .default('walk_in'),
  estimated_value_inr: z.number().int().min(0).max(500000).default(1500),
  notes: z.string().trim().max(500).optional().nullable(),
  start_drip: z.boolean().default(true),
});

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const supabase = createServerSupabaseClient();

    const { data, error } = await supabase
      .from('clinic_leads')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(250);

    if (error) {
      const missing = error.code === '42P01' || /clinic_leads/i.test(error.message);
      if (missing) {
        return NextResponse.json(
          {
            leads: [],
            kpis: { newCount: 0, activeDrips: 0, conversionPct: 0, pipelineValueInr: 0 },
            migrationPending: true,
          },
          { status: 200 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const leads = (data ?? []) as ClinicLead[];
    const total = leads.length;
    const converted = leads.filter((l) =>
      ['consult_booked', 'visited', 'repeat_patient'].includes(l.stage)
    ).length;

    const kpis = {
      newCount: leads.filter((l) => l.stage === 'new').length,
      activeDrips: leads.filter((l) => l.drip_status === 'active').length,
      conversionPct: total > 0 ? Math.round((converted / total) * 100) : 0,
      pipelineValueInr: leads
        .filter((l) => l.stage !== 'lost')
        .reduce((sum, l) => sum + Number(l.estimated_value_inr ?? 0), 0),
    };

    return NextResponse.json(
      { leads, kpis, migrationPending: false },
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
    const parsed = CreateLeadSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid lead payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const normPhone = parsed.data.patient_phone
      ? normalizeIndianPhone(parsed.data.patient_phone)
      : null;
    const leadRef = `LG-${Math.floor(1000 + Math.random() * 8999)}`;
    const nextDripAt =
      parsed.data.start_drip && normPhone
        ? computeInitialLeadDripAt().toISOString()
        : null;

    const supabase = createServerSupabaseClient();
    const { data: lead, error } = await supabase
      .from('clinic_leads')
      .insert({
        org_id: orgId,
        lead_ref: leadRef,
        patient_name: parsed.data.patient_name,
        patient_phone: normPhone,
        patient_jid: normPhone ? phoneToWhatsappJid(normPhone) : null,
        source: parsed.data.source,
        treatment_interest: parsed.data.treatment_interest,
        stage: 'new',
        estimated_value_inr: parsed.data.estimated_value_inr,
        drip_status: nextDripAt ? 'active' : 'paused',
        drip_step: 0,
        next_drip_at: nextDripAt,
        notes: parsed.data.notes ?? null,
      })
      .select('*')
      .single();

    if (error || !lead) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to create lead' },
        { status: 500 }
      );
    }

    return NextResponse.json({ ok: true, lead }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
