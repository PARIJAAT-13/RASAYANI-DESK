import { NextResponse } from 'next/server';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('desk_rough_drafts')
    .select('*')
    .eq('org_id', getOrgId())
    .in('status', ['awaiting_reply', 'in_drafts'])
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    if (error.code === '42P01') {
      return NextResponse.json(
        {
          drafts: [],
          count: 0,
          migrationPending: true,
          migrationFile: '016_update12b_smart_followup_rough_drafts.sql',
        },
        { status: 200 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const drafts = data ?? [];
  return NextResponse.json(
    { drafts, count: drafts.length, migrationPending: false },
    { status: 200 }
  );
}
