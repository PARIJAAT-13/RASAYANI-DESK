import { NextResponse } from 'next/server';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const url = new URL(request.url);
  const hashtag = url.searchParams.get('hashtag')?.trim().toLowerCase() || '';
  const bucket = url.searchParams.get('bucket')?.trim() || '';
  const q = url.searchParams.get('q')?.trim().toLowerCase() || '';

  const supabase = createServerSupabaseClient();
  let query = supabase
    .from('desk_category_logs')
    .select('*')
    .eq('org_id', getOrgId())
    .order('created_at', { ascending: false })
    .limit(100);

  if (hashtag) query = query.eq('hashtag', hashtag);
  if (bucket) query = query.eq('target_bucket', bucket);

  const { data, error } = await query;
  if (error) {
    if (error.code === '42P01') {
      return NextResponse.json(
        { logs: [], migrationPending: true, migrationFile: '015_update12a_custom_hashtag_router.sql' },
        { status: 200 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  let logs = data ?? [];
  if (q) {
    logs = logs.filter(
      (row) =>
        String(row.title ?? '').toLowerCase().includes(q) ||
        String(row.party_name ?? '').toLowerCase().includes(q) ||
        String(row.log_ref ?? '').toLowerCase().includes(q) ||
        String(row.hashtag ?? '').toLowerCase().includes(q)
    );
  }

  return NextResponse.json({ logs, migrationPending: false }, { status: 200 });
}
