import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getISTDateString } from '@rasayani/shared/parser';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ApptActionSchema = z.object({
  action: z.enum(['confirm', 'check_in', 'complete', 'cancel', 'no_show', 'reschedule']),
  slot_start_at: z.string().optional(),
  slot_end_at: z.string().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const { id } = await context.params;
    const raw = await request.json();
    const parsed = ApptActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid appointment action' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const nowIso = new Date().toISOString();

    const { data: appt, error: fetchErr } = await supabase
      .from('clinic_appointments')
      .select('*, clinic_resources(name)')
      .eq('org_id', orgId)
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !appt) {
      return NextResponse.json(
        { error: fetchErr?.message ?? 'Appointment not found' },
        { status: 404 }
      );
    }

    const action = parsed.data.action;

    if (action === 'check_in') {
      const queueDate = getISTDateString();
      const { data: latest } = await supabase
        .from('clinic_queue_tokens')
        .select('token_number')
        .eq('org_id', orgId)
        .eq('queue_date', queueDate)
        .order('token_number', { ascending: false })
        .limit(1)
        .maybeSingle();

      const nextNum = Number(latest?.token_number ?? 0) + 1;
      const resourceName =
        (appt.clinic_resources as { name?: string } | null)?.name ?? 'OPD Doctor';

      const [tokRes, apptRes] = await Promise.all([
        supabase
          .from('clinic_queue_tokens')
          .insert({
            org_id: orgId,
            queue_date: queueDate,
            token_number: nextNum,
            patient_name: appt.patient_name,
            patient_phone: appt.patient_phone,
            patient_jid: appt.patient_jid,
            visit_type: resourceName.toLowerCase().includes('therapy')
              ? 'panchakarma'
              : 'consultation',
            resource_name: resourceName,
            status: 'waiting',
            appointment_id: appt.id,
          })
          .select('*')
          .single(),
        supabase
          .from('clinic_appointments')
          .update({ status: 'checked_in', updated_at: nowIso })
          .eq('id', id)
          .select('*')
          .single(),
      ]);

      return NextResponse.json(
        { ok: true, appointment: apptRes.data, token: tokRes.data },
        { status: 200 }
      );
    }

    const patch: Record<string, unknown> = { updated_at: nowIso };
    if (action === 'confirm') patch.patient_confirmed_at = nowIso;
    if (action === 'complete') patch.status = 'completed';
    if (action === 'cancel') patch.status = 'cancelled';
    if (action === 'no_show') patch.status = 'no_show';
    if (action === 'reschedule' && parsed.data.slot_start_at) {
      patch.slot_start_at = new Date(parsed.data.slot_start_at).toISOString();
      if (parsed.data.slot_end_at) {
        patch.slot_end_at = new Date(parsed.data.slot_end_at).toISOString();
      }
      patch.status = 'confirmed';
      patch.reminder_24h_sent_at = null;
      patch.reminder_2h_sent_at = null;
    }

    const { data: updated, error } = await supabase
      .from('clinic_appointments')
      .update(patch)
      .eq('org_id', orgId)
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json(
          { error: 'Target slot is already booked.' },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, appointment: updated }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
