import { NextResponse } from 'next/server';
import {
  computeOwnerDigestMetrics,
  formatDuesRecall,
  formatMorningRoster,
  formatOwnerDigest,
} from '@rasayani/shared/digests';
import { getISTDateString, getISTDayBounds } from '@rasayani/shared/parser';
import type {
  DigestJobType,
  DigestRun,
  LedgerRecord,
  Organization,
} from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

const VALID_JOBS: ReadonlySet<DigestJobType> = new Set([
  'morning_roster',
  'dues_recall',
  'owner_digest',
]);

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      jobType?: string;
      saveRun?: boolean;
    };

    const jobType = body.jobType as DigestJobType | undefined;
    if (!jobType || !VALID_JOBS.has(jobType)) {
      return NextResponse.json(
        {
          error:
            'Invalid jobType. Allowed values: morning_roster, dues_recall, owner_digest.',
        },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const [{ data: orgData }, { data: recordsData, error: recError }] =
      await Promise.all([
        supabase.from('organizations').select('*').eq('id', orgId).maybeSingle(),
        supabase
          .from('ledger_records')
          .select('*')
          .eq('org_id', orgId)
          .neq('status', 'void')
          .order('created_at', { ascending: false })
          .limit(1000),
      ]);

    if (recError) {
      return NextResponse.json({ error: recError.message }, { status: 500 });
    }

    const org = orgData as Organization | null;
    const orgName = org?.name ?? 'Rasayani Ayurveda, Hyderabad';

    const records: LedgerRecord[] = (recordsData ?? []).map((row) => ({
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

    const now = new Date();
    const runDateIst = getISTDateString(now);
    const { dateLabel } = getISTDayBounds(now);

    let summaryText = '';
    let itemsCount = 0;

    if (jobType === 'owner_digest') {
      const metrics = computeOwnerDigestMetrics(orgName, records, now);
      summaryText = formatOwnerDigest(dateLabel, metrics);
      itemsCount =
        metrics.transactionCount +
        metrics.patientPendingItems.length +
        metrics.vendorDueItems.length +
        metrics.missedOverdueCount;
    } else if (jobType === 'morning_roster') {
      const roster = formatMorningRoster(dateLabel, records, {
        isGeneralOpsGroup: true,
        now,
      });
      summaryText = roster.text;
      itemsCount = roster.itemsCount;
    } else {
      const recall = formatDuesRecall(dateLabel, records, now);
      summaryText = recall.text;
      itemsCount = recall.itemsCount;
    }

    let savedRun: DigestRun | null = null;
    if (body.saveRun !== false) {
      const { data: runRow } = await supabase
        .from('digest_runs')
        .insert({
          org_id: orgId,
          job_type: jobType,
          run_date_ist: runDateIst,
          triggered_by: 'dashboard_preview',
          status: 'preview',
          target_jid: null,
          items_count: itemsCount,
          summary_text: summaryText,
        })
        .select('*')
        .single();
      savedRun = (runRow as DigestRun | null) ?? null;
    }

    return NextResponse.json(
      {
        jobType,
        runDateIst,
        itemsCount,
        summaryText,
        run: savedRun,
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
