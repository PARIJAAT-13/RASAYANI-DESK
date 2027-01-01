import { NextResponse } from 'next/server';
import { getISTDateString } from '@rasayani/shared/parser';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured' },
      { status: 503 }
    );
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const todayIst = getISTDateString();
    const supabase = createServerSupabaseClient();

    const [
      notesRes,
      checklistsRes,
      billsRes,
      tasksRes,
      attendanceRes,
      leavesRes,
      habitsRes,
      focusRes,
      pollsRes,
      goalsRes,
    ] = await Promise.all([
      supabase
        .from('assistant_notes')
        .select('*')
        .eq('org_id', orgId)
        .order('updated_at', { ascending: false })
        .limit(60),
      supabase
        .from('assistant_checklists')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: true })
        .limit(100),
      supabase
        .from('recurring_bills')
        .select('*')
        .eq('org_id', orgId)
        .eq('is_active', true)
        .order('due_day_of_month', { ascending: true }),
      supabase
        .from('staff_tasks')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('staff_attendance')
        .select('*')
        .eq('org_id', orgId)
        .eq('work_date_ist', todayIst),
      supabase
        .from('staff_leave_requests')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(30),
      supabase
        .from('assistant_habits')
        .select('*')
        .eq('org_id', orgId)
        .eq('is_active', true)
        .order('current_streak', { ascending: false }),
      supabase
        .from('focus_sessions')
        .select('*')
        .eq('org_id', orgId)
        .eq('status', 'active')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from('assistant_polls')
        .select('*')
        .eq('org_id', orgId)
        .eq('is_open', true)
        .order('created_at', { ascending: false })
        .limit(10),
      supabase
        .from('assistant_goals')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(30),
    ]);

    return NextResponse.json(
      {
        orgId,
        todayIst,
        currentMonthIst: todayIst.slice(0, 7),
        notes: notesRes.data ?? [],
        checklists: checklistsRes.data ?? [],
        bills: (billsRes.data ?? []).map((b) => ({
          ...b,
          amount_inr: Number(b.amount_inr),
        })),
        tasks: tasksRes.data ?? [],
        attendanceToday: attendanceRes.data ?? [],
        leaves: leavesRes.data ?? [],
        habits: habitsRes.data ?? [],
        activeFocus: focusRes.data ?? null,
        polls: pollsRes.data ?? [],
        goals: goalsRes.data ?? [],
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
