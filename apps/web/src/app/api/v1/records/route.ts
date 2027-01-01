import { NextResponse } from 'next/server';
import type { LedgerRecord } from '@rasayani/shared/types';
import {
  formatRecordsAsCSV,
  formatRecordsAsTallyXML,
} from '@rasayani/shared/webhooks';
import { authenticateV1Request } from '@/app/api/v1/auth';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  try {
    const auth = await authenticateV1Request(request, 'records:read');
    if (!auth.ok) return auth.response;

    const { supabase, org, apiKey } = auth;
    const url = new URL(request.url);

    const recordType = url.searchParams.get('type')?.trim() || null;
    const rawStatus = url.searchParams.get('status')?.trim() || null;
    const fromDate = url.searchParams.get('from')?.trim() || null;
    const toDate = url.searchParams.get('to')?.trim() || null;
    const format = (url.searchParams.get('format')?.trim() || 'json').toLowerCase();
    const rawLimit = Number(url.searchParams.get('limit') ?? '100');
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(500, Math.floor(rawLimit))
        : 100;

    if (fromDate && !DATE_RE.test(fromDate)) {
      return NextResponse.json(
        { error: 'from must use YYYY-MM-DD format.' },
        { status: 400 }
      );
    }
    if (toDate && !DATE_RE.test(toDate)) {
      return NextResponse.json(
        { error: 'to must use YYYY-MM-DD format.' },
        { status: 400 }
      );
    }

    let query = supabase
      .from('ledger_records')
      .select('*')
      .eq('org_id', org.id)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (recordType) {
      query = query.eq('record_type', recordType);
    }
    if (rawStatus) {
      const normalizedStatus = rawStatus === 'pending' ? 'open' : rawStatus;
      query = query.eq('status', normalizedStatus);
    }
    if (fromDate) {
      query = query.gte(
        'created_at',
        new Date(`${fromDate}T00:00:00+05:30`).toISOString()
      );
    }
    if (toDate) {
      query = query.lte(
        'created_at',
        new Date(`${toDate}T23:59:59.999+05:30`).toISOString()
      );
    }

    const includeSensitive = apiKey.scopes.includes('patient:read');
    if (!includeSensitive) {
      query = query.eq('is_patient_sensitive', false);
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const records: LedgerRecord[] = (data ?? []).map((row) => ({
      ...(row as LedgerRecord),
      amount_inr:
        row.amount_inr === null || row.amount_inr === undefined
          ? null
          : Number(row.amount_inr),
      ai_confidence:
        row.ai_confidence === null || row.ai_confidence === undefined
          ? null
          : Number(row.ai_confidence),
      is_patient_sensitive: Boolean(row.is_patient_sensitive),
    }));

    if (format === 'csv') {
      const csv = formatRecordsAsCSV(records);
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="rasayani-ledger-${org.id}.csv"`,
        },
      });
    }

    if (format === 'tally_xml') {
      const xml = formatRecordsAsTallyXML(org.name, records);
      return new NextResponse(xml, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Disposition': `attachment; filename="rasayani-tally-${org.id}.xml"`,
        },
      });
    }

    return NextResponse.json(
      { org_id: org.id, count: records.length, records },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
