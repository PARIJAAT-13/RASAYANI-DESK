import { NextResponse } from 'next/server';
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
    const q = (url.searchParams.get('q') ?? '').trim();

    if (!q) {
      return NextResponse.json(
        { reminders: [], ledgerRecords: [], bookings: [] },
        { status: 200 }
      );
    }

    const pattern = `%${q}%`;
    const supabase = createServerSupabaseClient();

    const [remRes, ledRes, bookRes] = await Promise.all([
      supabase
        .from('reminders')
        .select('*')
        .eq('org_id', orgId)
        .in('status', ['scheduled', 'snoozed', 'fired'])
        .or(`title.ilike.${pattern},party_name.ilike.${pattern},short_code.ilike.${pattern}`)
        .order('due_at', { ascending: true })
        .limit(12),
      supabase
        .from('ledger_records')
        .select('*')
        .eq('org_id', orgId)
        .neq('status', 'void')
        .or(`party_name.ilike.${pattern},description.ilike.${pattern},short_code.ilike.${pattern}`)
        .order('created_at', { ascending: false })
        .limit(12),
      supabase
        .from('booking_requests')
        .select('*')
        .eq('org_id', orgId)
        .or(`patient_first_name.ilike.${pattern},service_requested.ilike.${pattern},lead_code.ilike.${pattern}`)
        .order('created_at', { ascending: false })
        .limit(8),
    ]);

    return NextResponse.json(
      {
        query: q,
        reminders: remRes.data ?? [],
        ledgerRecords: ledRes.data ?? [],
        bookings: bookRes.data ?? [],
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
