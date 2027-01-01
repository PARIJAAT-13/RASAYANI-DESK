import { NextResponse } from 'next/server';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Database not connected' }, { status: 503 });
  }
  const { id } = await context.params;
  const supabase = createServerSupabaseClient();
  const { error } = await supabase
    .from('desk_rough_drafts')
    .update({ status: 'discarded', updated_at: new Date().toISOString() })
    .eq('org_id', getOrgId())
    .eq('id', id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, discarded: true }, { status: 200 });
}
