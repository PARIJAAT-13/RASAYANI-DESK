import { NextResponse } from 'next/server';
import type { DigestEnabledJobs, DigestSchedule } from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as {
      morning_roster_time?: string;
      recall_time?: string;
      owner_digest_time?: string;
      ops_group_jid?: string | null;
      owner_group_jid?: string | null;
      enabled_jobs?: Partial<DigestEnabledJobs>;
    };

    const morningTime = body.morning_roster_time?.trim() || '08:30';
    const recallTime = body.recall_time?.trim() || '10:00';
    const ownerTime = body.owner_digest_time?.trim() || '21:00';

    if (
      !HHMM_REGEX.test(morningTime) ||
      !HHMM_REGEX.test(recallTime) ||
      !HHMM_REGEX.test(ownerTime)
    ) {
      return NextResponse.json(
        { error: 'Schedule times must use 24h HH:MM format (e.g. 08:30, 21:00).' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const enabledJobs: DigestEnabledJobs = {
      morning_roster: body.enabled_jobs?.morning_roster ?? true,
      dues_recall: body.enabled_jobs?.dues_recall ?? true,
      owner_digest: body.enabled_jobs?.owner_digest ?? true,
    };

    const { data, error } = await supabase
      .from('digest_schedules')
      .upsert(
        {
          org_id: orgId,
          morning_roster_time: morningTime,
          recall_time: recallTime,
          owner_digest_time: ownerTime,
          ops_group_jid: body.ops_group_jid?.trim() || null,
          owner_group_jid: body.owner_group_jid?.trim() || null,
          enabled_jobs: enabledJobs,
        },
        { onConflict: 'org_id' }
      )
      .select('*')
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to save digest schedule.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { schedule: data as DigestSchedule },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
