import { NextResponse } from 'next/server';
import {
  createZeroSyncVersions,
  rowToSyncVersions,
  type SyncPulseResponse,
} from '@rasayani/shared/liveSync';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET() {
  const serverTime = new Date().toISOString();

  if (!isSupabaseConfigured()) {
    const payload: SyncPulseResponse = {
      ok: true,
      versions: createZeroSyncVersions(),
      lastEventSummary: null,
      serverTime,
    };
    return NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  }

  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data, error } = await supabase
      .from('org_sync_watermarks')
      .select(
        'inbox_ver, ledger_ver, drafts_ver, desk_logs_ver, media_ver, queue_ver, calendar_ver, calls_ver, leads_ver, reminders_ver, assistant_ver, gateway_ver, last_event_summary'
      )
      .eq('org_id', orgId)
      .maybeSingle();

    if (error) {
      // Graceful fallback when migration 020 is not yet applied
      const fallback: SyncPulseResponse = {
        ok: true,
        versions: createZeroSyncVersions(),
        lastEventSummary: null,
        serverTime,
      };
      return NextResponse.json(fallback, {
        status: 200,
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      });
    }

    const row = data as Record<string, number | string | null> | null;
    const payload: SyncPulseResponse = {
      ok: true,
      versions: rowToSyncVersions(row),
      lastEventSummary:
        typeof row?.last_event_summary === 'string' ? row.last_event_summary : null,
      serverTime,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch {
    const fallback: SyncPulseResponse = {
      ok: true,
      versions: createZeroSyncVersions(),
      lastEventSummary: null,
      serverTime,
    };
    return NextResponse.json(fallback, {
      status: 200,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  }
}
