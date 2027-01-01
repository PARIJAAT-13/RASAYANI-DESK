import { NextResponse } from 'next/server';
import {
  computeInboxAnalytics,
  exportAnalyticsToCsv,
} from '@rasayani/shared/enterpriseSuite';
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
    const format = (url.searchParams.get('format') ?? 'json').toLowerCase();
    const supabase = createServerSupabaseClient();

    const [threadsRes, tasksRes] = await Promise.all([
      supabase.from('inbox_threads').select('*').eq('org_id', orgId),
      supabase.from('staff_tasks').select('assignee_name, status').eq('org_id', orgId),
    ]);

    const analytics = computeInboxAnalytics(
      (threadsRes.data ?? []) as InboxThread[],
      (tasksRes.data ?? []) as Pick<StaffTask, 'assignee_name' | 'status'>[]
    );

    if (format === 'csv') {
      const csv = exportAnalyticsToCsv(analytics);
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="rasayani-inbox-analytics-${orgId}.csv"`,
        },
      });
    }

    return NextResponse.json({ analytics }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
