import { NextResponse } from 'next/server';
import { z } from 'zod';
import { buildTokenStatusMessage } from '@rasayani/shared/clinicSuite';
import type { ClinicQueueToken, QueueTokenStatus } from '@rasayani/shared/types';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ActionSchema = z.object({
  status: z.enum(['waiting', 'with_doctor', 'billing', 'done', 'skipped']),
  send_wa: z.boolean().default(true),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 });
  }

  try {
    const { id } = await context.params;
    const raw = await request.json();
    const parsed = ActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid queue action' },
        { status: 400 }
      );
    }

    const orgId = getOrgId();
    const supabase = createServerSupabaseClient();
    const nowIso = new Date().toISOString();
    const nextStatus = parsed.data.status as QueueTokenStatus;

    const patch: Record<string, unknown> = {
      status: nextStatus,
      wa_last_notified_status: nextStatus,
    };
    if (nextStatus === 'with_doctor') patch.called_at = nowIso;
    if (nextStatus === 'done') patch.completed_at = nowIso;

    const { data: updated, error } = await supabase
      .from('clinic_queue_tokens')
      .update(patch)
      .eq('org_id', orgId)
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (!updated) {
      return NextResponse.json({ error: 'Token not found' }, { status: 404 });
    }

    const token = updated as ClinicQueueToken;

    if (parsed.data.send_wa && token.patient_jid) {
      const { data: orgRow } = await supabase
        .from('organizations')
        .select('name')
        .eq('id', orgId)
        .maybeSingle();

      await supabase
        .from('outbound_api_requests')
        .insert({
          org_id: orgId,
          target_group_jid: token.patient_jid,
          message_text: buildTokenStatusMessage({
            tokenNumber: token.token_number,
            status: nextStatus,
            aheadCount: 0,
            resourceName: token.resource_name,
            orgName: orgRow?.name ?? 'Rasayani Ayurveda',
            patientName: token.patient_name,
          }),
          status: 'queued',
        })
        .then(() => undefined, () => undefined);
    }

    return NextResponse.json({ ok: true, token }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
