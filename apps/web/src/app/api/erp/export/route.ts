import { NextResponse } from 'next/server';
import type { LedgerRecord, Organization } from '@rasayani/shared/types';
import {
  formatRecordsAsCSV,
  formatRecordsAsTallyXML,
} from '@rasayani/shared/webhooks';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const format = (url.searchParams.get('format') || 'csv').toLowerCase();

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const [{ data: orgData }, { data: recData, error }] = await Promise.all([
      supabase.from('organizations').select('*').eq('id', orgId).maybeSingle(),
      supabase
        .from('ledger_records')
        .select('*')
        .eq('org_id', orgId)
        .eq('is_patient_sensitive', false)
        .order('created_at', { ascending: false })
        .limit(500),
    ]);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const org = orgData as Organization | null;
    const records: LedgerRecord[] = (recData ?? []).map((row) => ({
      ...(row as LedgerRecord),
      amount_inr:
        row.amount_inr === null || row.amount_inr === undefined
          ? null
          : Number(row.amount_inr),
      ai_confidence:
        row.ai_confidence === null || row.ai_confidence === undefined
          ? null
          : Number(row.ai_confidence),
    }));

    if (format === 'tally_xml') {
      const xml = formatRecordsAsTallyXML(
        org?.name ?? 'Rasayani Ayurveda, Hyderabad',
        records
      );
      return new NextResponse(xml, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Disposition': `attachment; filename="rasayani-tally-${orgId}.xml"`,
        },
      });
    }

    const csv = formatRecordsAsCSV(records);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="rasayani-ledger-${orgId}.csv"`,
      },
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
