import { NextResponse } from 'next/server';
import { computeInboxAnalytics } from '@rasayani/shared/enterpriseSuite';
import {
  isPlaceholderPilotStaff,
  isStaffRecentlyOnline,
} from '@rasayani/shared/uxHelpers';
import type { InboxThread, StaffTask } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const statusFilter = url.searchParams.get('status')?.trim() || 'all';
    const labelFilter = url.searchParams.get('label')?.trim() || '';
    const channelFilter = url.searchParams.get('channel')?.trim() || '';
    const assignedTo = url.searchParams.get('assignedTo')?.trim() || '';
    const supabase = createServerSupabaseClient();

    const [threadsRes, notesRes, labelsRes, staffRes, tasksRes] = await Promise.all([
      supabase
        .from('inbox_threads')
        .select('*')
        .eq('org_id', orgId)
        .order('updated_at', { ascending: false })
        .limit(200),
      supabase
        .from('inbox_internal_notes')
        .select('thread_id')
        .eq('org_id', orgId),
      supabase
        .from('inbox_labels')
        .select('*')
        .eq('org_id', orgId)
        .order('name', { ascending: true }),
      supabase
        .from('staff_members')
        .select('id, display_name, phone_e164, role, is_active, is_online, shift_start_ist, shift_end_ist, allowed_labels, updated_at')
        .eq('org_id', orgId)
        .eq('is_active', true)
        .order('display_name', { ascending: true }),
      supabase
        .from('staff_tasks')
        .select('assignee_name, status')
        .eq('org_id', orgId),
    ]);

    if (threadsRes.error) {
      return NextResponse.json(
        { error: threadsRes.error.message },
        { status: threadsRes.error.code === '42P01' ? 503 : 500 }
      );
    }

    const allThreads = (threadsRes.data ?? []) as InboxThread[];
    const noteCountByThread = new Map<string, number>();
    for (const n of notesRes.data ?? []) {
      const tid = String(n.thread_id);
      noteCountByThread.set(tid, (noteCountByThread.get(tid) ?? 0) + 1);
    }

    const filtered = allThreads.filter((t) => {
      if (statusFilter === 'open' && t.status === 'resolved') return false;
      if (statusFilter === 'unanswered' && !t.is_unanswered) return false;
      if (statusFilter === 'resolved' && t.status !== 'resolved') return false;
      if (labelFilter && !t.labels.some((l) => l.toLowerCase() === labelFilter.toLowerCase())) {
        return false;
      }
      if (channelFilter && t.channel !== channelFilter) return false;
      if (assignedTo && t.assigned_staff_id !== assignedTo) return false;
      return true;
    });

    const analytics = computeInboxAnalytics(
      allThreads,
      (tasksRes.data ?? []) as Pick<StaffTask, 'assignee_name' | 'status'>[]
    );

    // Bug #11: Filter placeholder pilot staff & derive online status from real activity (<15m)
    const nowMs = Date.now();
    const realStaff = (staffRes.data ?? [])
      .filter((s) => !isPlaceholderPilotStaff(String(s.display_name ?? '')))
      .map((s) => ({
        ...s,
        last_seen_at: s.updated_at ?? null,
        is_online: isStaffRecentlyOnline(s.updated_at ?? null, nowMs),
      }));

    return NextResponse.json(
      {
        threads: filtered.map((t) => ({
          ...t,
          notes_count: noteCountByThread.get(t.id) ?? 0,
        })),
        labels: labelsRes.data ?? [],
        staff: realStaff,
        analytics,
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
