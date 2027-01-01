import { NextResponse } from 'next/server';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const { id } = await context.params;
  const supabase = createServerSupabaseClient();
  const { data, error } = await supabase
    .from('desk_media_logs')
    .select('*')
    .eq('org_id', getOrgId())
    .eq('id', id)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Media log not found.' }, { status: 404 });

  return NextResponse.json({ log: data }, { status: 200 });
}
