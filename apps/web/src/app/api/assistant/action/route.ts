import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getISTDateString } from '@rasayani/shared/parser';
import { computeHabitStreak } from '@rasayani/shared/superAssistant';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('toggle_checklist'),
    id: z.string().uuid(),
    isChecked: z.boolean(),
  }),
  z.object({
    action: z.literal('complete_task'),
    id: z.string().uuid(),
  }),
  z.object({
    action: z.literal('decide_leave'),
    id: z.string().uuid(),
    decision: z.enum(['approved', 'rejected']),
  }),
  z.object({
    action: z.literal('mark_bill_paid'),
    id: z.string().uuid(),
  }),
  z.object({
    action: z.literal('complete_habit'),
    id: z.string().uuid(),
  }),
  z.object({
    action: z.literal('update_goal'),
    id: z.string().uuid(),
    progressPct: z.number().int().min(0).max(100),
  }),
]);

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const raw = await request.json();
    const parsed = ActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid action payload' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const body = parsed.data;
    const nowIso = new Date().toISOString();
    const todayIst = getISTDateString();

    switch (body.action) {
      case 'toggle_checklist': {
        const { error } = await supabase
          .from('assistant_checklists')
          .update({
            is_checked: body.isChecked,
            checked_at: body.isChecked ? nowIso : null,
          })
          .eq('org_id', orgId)
          .eq('id', body.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        break;
      }
      case 'complete_task': {
        const { error } = await supabase
          .from('staff_tasks')
          .update({ status: 'done', completed_at: nowIso })
          .eq('org_id', orgId)
          .eq('id', body.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        break;
      }
      case 'decide_leave': {
        const { error } = await supabase
          .from('staff_leave_requests')
          .update({
            status: body.decision,
            decided_by: 'dashboard_owner',
            decided_at: nowIso,
          })
          .eq('org_id', orgId)
          .eq('id', body.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        break;
      }
      case 'mark_bill_paid': {
        const { error } = await supabase
          .from('recurring_bills')
          .update({ last_paid_month: todayIst.slice(0, 7) })
          .eq('org_id', orgId)
          .eq('id', body.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        break;
      }
      case 'complete_habit': {
        const { data: habit } = await supabase
          .from('assistant_habits')
          .select('*')
          .eq('org_id', orgId)
          .eq('id', body.id)
          .maybeSingle();
        if (!habit) {
          return NextResponse.json({ error: 'Habit not found' }, { status: 404 });
        }
        const next = computeHabitStreak(
          habit.last_completed_date_ist,
          todayIst,
          Number(habit.current_streak ?? 0),
          Number(habit.best_streak ?? 0)
        );
        const { error } = await supabase
          .from('assistant_habits')
          .update({
            current_streak: next.currentStreak,
            best_streak: next.bestStreak,
            last_completed_date_ist: next.lastCompletedDateIst,
          })
          .eq('id', body.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        break;
      }
      case 'update_goal': {
        const { error } = await supabase
          .from('assistant_goals')
          .update({
            progress_pct: body.progressPct,
            status: body.progressPct >= 100 ? 'achieved' : 'active',
            updated_at: nowIso,
          })
          .eq('org_id', orgId)
          .eq('id', body.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        break;
      }
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
