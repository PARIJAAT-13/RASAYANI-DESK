import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const OutcomeSchema = z.object({
  outcome: z.enum([
    'answered',
    'no_answer',
    'busy',
    'callback',
    'booked',
    'not_interested',
  ]),
  outcome_notes: z.string().trim().max(500).optional().nullable(),
  callback_at: z.string().optional().nullable(),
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
    const parsed = OutcomeSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid outcome payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const nowIso = new Date().toISOString();
    const { outcome, outcome_notes, callback_at } = parsed.data;

    const { data: existing, error: fetchErr } = await supabase
      .from('patient_call_tasks')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json(
        { error: fetchErr?.message ?? 'Call task not found' },
        { status: 404 }
      );
    }

    const status = outcome === 'callback' ? 'snoozed' : 'completed';
    const nextCallbackIso =
      outcome === 'callback'
        ? callback_at
          ? new Date(callback_at).toISOString()
          : new Date(Date.now() + 2 * 3600_000).toISOString()
        : null;

    const { data: updated, error } = await supabase
      .from('patient_call_tasks')
      .update({
        status,
        outcome,
        outcome_notes: outcome_notes ?? existing.outcome_notes,
        callback_at: nextCallbackIso,
        due_at: nextCallbackIso ?? existing.due_at,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // Auto-schedule follow-up call task when outcome === 'callback'
    let followUpTask = null;
    if (outcome === 'callback' && nextCallbackIso) {
      const { data: created } = await supabase
        .from('patient_call_tasks')
        .insert({
          org_id: orgId,
          patient_name: existing.patient_name,
          patient_phone: existing.patient_phone,
          patient_jid: existing.patient_jid,
          reason: 'lead_callback',
          priority: 1,
          status: 'pending',
          due_at: nextCallbackIso,
          linked_lead_id: existing.linked_lead_id,
          linked_appointment_id: existing.linked_appointment_id,
          outcome_notes: outcome_notes ?? 'Scheduled callback',
        })
        .select('*')
        .single();
      followUpTask = created ?? null;
    }

    if (outcome === 'booked' && existing.linked_lead_id) {
      await supabase
        .from('clinic_leads')
        .update({
          stage: 'consult_booked',
          drip_status: 'stopped_booked',
          next_drip_at: null,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', existing.linked_lead_id)
        .then(() => undefined, () => undefined);
    }

    return NextResponse.json({ ok: true, task: updated, followUpTask }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
