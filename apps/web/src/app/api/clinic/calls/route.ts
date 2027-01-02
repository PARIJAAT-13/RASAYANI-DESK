import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  deduplicateCallTasks,
  normalizeIndianPhone,
  phoneToWhatsappJid,
  sortCallQueue,
} from '@rasayani/shared/clinicSuite';
import type { PatientCallTask } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const CreateCallTaskSchema = z.object({
  patient_name: z.string().trim().min(1).max(120),
  patient_phone: z.string().trim().min(8).max(24),
  reason: z
    .enum([
      'unconfirmed_appt',
      'missed_call',
      'lead_callback',
      'post_visit_checkin',
      'refill_due',
      'manual',
    ])
    .default('manual'),
  priority: z.number().int().min(1).max(3).default(2),
  due_at: z.string().optional(),
  outcome_notes: z.string().trim().max(400).optional().nullable(),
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
      .from('patient_call_tasks')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(150);

    if (error) {
      const missing = error.code === '42P01' || /patient_call_tasks/i.test(error.message);
      if (missing) {
        return NextResponse.json(
          { tasks: [], pendingCount: 0, migrationPending: true },
          { status: 200 }
        );
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const sorted = sortCallQueue((data ?? []) as PatientCallTask[]);
    const deduped = deduplicateCallTasks(sorted).map(({ task, missedCount, latestAt }) => ({
      ...task,
      missed_count: missedCount,
      latest_at: latestAt,
    }));
    return NextResponse.json(
      {
        tasks: deduped,
        pendingCount: deduped.filter((t) => t.status === 'pending').length,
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
    const parsed = CreateCallTaskSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid call task payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const normPhone = normalizeIndianPhone(parsed.data.patient_phone);
    const supabase = createServerSupabaseClient();

    const { data: task, error } = await supabase
      .from('patient_call_tasks')
      .insert({
        org_id: orgId,
        patient_name: parsed.data.patient_name,
        patient_phone: normPhone,
        patient_jid: phoneToWhatsappJid(normPhone),
        reason: parsed.data.reason,
        priority: parsed.data.priority,
        status: 'pending',
        due_at: parsed.data.due_at
          ? new Date(parsed.data.due_at).toISOString()
          : new Date().toISOString(),
        outcome_notes: parsed.data.outcome_notes ?? null,
      })
      .select('*')
      .single();

    if (error || !task) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to create call task' },
        { status: 500 }
      );
    }

    return NextResponse.json({ ok: true, task }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
