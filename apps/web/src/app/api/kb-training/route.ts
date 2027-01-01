import { NextResponse } from 'next/server';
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

  const url = new URL(request.url);
  const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
  const supabase = createServerSupabaseClient();

  const { data, error } = await supabase
    .from('kb_training_suggestions')
    .select('*')
    .eq('org_id', orgId)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: error.code === '42P01' ? 503 : 500 }
    );
  }

  return NextResponse.json({ suggestions: data ?? [] }, { status: 200 });
}
