import { NextResponse } from 'next/server';
import type {
  AIExtractionResult,
  AIReviewQueueItem,
  LedgerRecord,
  RecordStatus,
  RecordType,
} from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

function mapRecordType(
  rawType: AIExtractionResult['record_type'] | undefined
): RecordType {
  switch (rawType) {
    case 'payment':
    case 'due':
    case 'task':
    case 'booking':
    case 'stock':
    case 'followup':
      return rawType;
    default:
      return 'task';
  }
}

function mapStatus(
  recordType: RecordType,
  statusHint: AIExtractionResult['status_hint'] | undefined
): RecordStatus {
  if (statusHint === 'paid' || recordType === 'payment') {
    return 'paid';
  }
  return 'open';
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    let body: { action?: string; actorName?: string } = {};
    try {
      body = (await request.json()) as { action?: string; actorName?: string };
    } catch {
      // Allow empty body defaulting to 'approve'
    }

    const action = body.action === 'dismiss' ? 'dismiss' : 'approve';
    const actorName =
      body.actorName?.trim() ||
      request.headers.get('x-operator-name') ||
      'Clinic Operator (Web)';

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data: queueRow, error: fetchError } = await supabase
      .from('ai_review_queue')
      .select('*')
      .eq('id', id)
      .eq('org_id', orgId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json({ error: fetchError.message }, { status: 500 });
    }
    if (!queueRow) {
      return NextResponse.json(
        { error: `AI review queue item ${id} not found.` },
        { status: 404 }
      );
    }

    const item = queueRow as AIReviewQueueItem;
    if (item.status !== 'pending') {
      return NextResponse.json(
        { error: `Queue item already ${item.status}.` },
        { status: 409 }
      );
    }

    if (action === 'dismiss') {
      const { data: updatedItem, error: dismissErr } = await supabase
        .from('ai_review_queue')
        .update({ status: 'dismissed' })
        .eq('id', id)
        .eq('org_id', orgId)
        .select('*')
        .single();

      if (dismissErr || !updatedItem) {
        return NextResponse.json(
          { error: dismissErr?.message ?? 'Failed to dismiss item.' },
          { status: 500 }
        );
      }

      return NextResponse.json({ item: updatedItem }, { status: 200 });
    }

    // Approve & Log -> Promote into ledger_records + audit_logs
    const payload = item.suggested_payload;
    const recordType = mapRecordType(payload?.record_type);
    const status = mapStatus(recordType, payload?.status_hint);
    const utr = payload?.utr_or_ref?.trim().toUpperCase() || null;

    if (utr) {
      const { data: dupRow } = await supabase
        .from('ledger_records')
        .select('id, short_code')
        .eq('org_id', orgId)
        .eq('utr_or_ref', utr)
        .neq('status', 'void')
        .limit(1)
        .maybeSingle();

      if (dupRow) {
        return NextResponse.json(
          {
            error: `Duplicate UTR ${utr} already logged as ${dupRow.short_code}.`,
          },
          { status: 409 }
        );
      }
    }

    const descParts = [
      payload?.entity_name,
      payload?.notes,
      item.transcript ?? item.raw_text,
    ].filter((v): v is string => Boolean(v && v.trim()));

    const { data: createdData, error: createErr } = await supabase
      .from('ledger_records')
      .insert({
        org_id: orgId,
        record_type: recordType,
        status,
        amount_inr:
          typeof payload?.amount === 'number' ? payload.amount : null,
        party_name: payload?.entity_name ?? null,
        description: descParts[0]
          ? descParts.slice(0, 2).join(' — ')
          : 'Approved from AI Review Queue',
        due_at: payload?.due_date_iso ?? null,
        source_channel: 'ai_review_queue',
        source_chat_jid: item.group_jid,
        source_wa_message_id: item.source_message_id,
        created_by_phone: item.sender_phone,
        utr_or_ref: utr,
        ai_confidence: Number(item.confidence),
        transcript: item.transcript,
        source_media_type: item.media_type ?? 'text',
        metadata: {
          payment_mode: payload?.payment_mode ?? null,
          assignee_name: payload?.assignee_name ?? null,
          ai_review_queue_id: item.id,
        },
      })
      .select('*')
      .single();

    if (createErr || !createdData) {
      return NextResponse.json(
        { error: createErr?.message ?? 'Failed to insert ledger record.' },
        { status: 500 }
      );
    }

    const createdRecord: LedgerRecord = {
      ...(createdData as LedgerRecord),
      amount_inr:
        createdData.amount_inr === null || createdData.amount_inr === undefined
          ? null
          : Number(createdData.amount_inr),
      ai_confidence:
        createdData.ai_confidence === null ||
        createdData.ai_confidence === undefined
          ? null
          : Number(createdData.ai_confidence),
    };

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: createdRecord.id,
      action: 'create',
      actor_type: 'web_user',
      actor_identifier: actorName,
      actor_role: 'web_dashboard',
      previous_state: null,
      new_state: createdRecord as unknown as Record<string, unknown>,
      reason: `Approved AI Review Queue item ${item.id}`,
    });

    const { data: updatedItem, error: approveErr } = await supabase
      .from('ai_review_queue')
      .update({
        status: 'approved',
        promoted_record_id: createdRecord.id,
      })
      .eq('id', id)
      .eq('org_id', orgId)
      .select('*')
      .single();

    if (approveErr) {
      return NextResponse.json(
        {
          error: `Record ${createdRecord.short_code} created, but queue update failed: ${approveErr.message}`,
        },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { item: updatedItem, record: createdRecord },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
