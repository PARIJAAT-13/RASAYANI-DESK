import { NextResponse } from 'next/server';
import type { AuditAction, LedgerRecord, RecordStatus } from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

const ALLOWED_STATUSES: ReadonlySet<RecordStatus> = new Set([
  'paid',
  'done',
  'void',
]);

function statusToAuditAction(status: RecordStatus): AuditAction {
  switch (status) {
    case 'paid':
      return 'mark_paid';
    case 'done':
      return 'mark_done';
    case 'void':
      return 'void';
    default:
      return 'status_change';
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      status?: string;
      action?: string;
      actorName?: string;
      reason?: string;
    };

    const isApproveDraft = body.action === 'approve_draft';
    let nextStatus = body.status as RecordStatus | undefined;
    if (!isApproveDraft && (!nextStatus || !ALLOWED_STATUSES.has(nextStatus))) {
      return NextResponse.json(
        { error: 'Invalid status. Allowed values: paid, done, void (or action: approve_draft).' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data: existing, error: fetchError } = await supabase
      .from('ledger_records')
      .select('*')
      .eq('id', id)
      .eq('org_id', orgId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json({ error: fetchError.message }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json(
        { error: `Ledger record ${id} not found.` },
        { status: 404 }
      );
    }

    if (isApproveDraft) {
      if (existing.status !== 'draft_pending_approval') {
        return NextResponse.json(
          { error: `Record ${existing.short_code} is not a pending financial draft.` },
          { status: 409 }
        );
      }
      nextStatus = existing.record_type === 'payment' ? 'paid' : 'open';
    } else if (
      existing.status === 'draft_pending_approval' &&
      nextStatus !== 'void'
    ) {
      return NextResponse.json(
        { error: `Approve draft ${existing.short_code} first (or reject it).` },
        { status: 409 }
      );
    }

    const resolvedStatus = nextStatus as RecordStatus;

    const { data: updated, error: updateError } = await supabase
      .from('ledger_records')
      .update({ status: resolvedStatus })
      .eq('id', id)
      .eq('org_id', orgId)
      .select('*')
      .single();

    if (updateError || !updated) {
      return NextResponse.json(
        { error: updateError?.message ?? 'Failed to update record.' },
        { status: 500 }
      );
    }

    const actorIdentifier =
      body.actorName?.trim() ||
      request.headers.get('x-operator-name') ||
      'web_operator';

    const { error: auditError } = await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: id,
      action: isApproveDraft
        ? 'approve_draft'
        : statusToAuditAction(resolvedStatus),
      actor_type: 'web_user',
      actor_identifier: actorIdentifier,
      actor_role: 'web_dashboard',
      previous_state: existing,
      new_state: updated,
      reason:
        body.reason?.trim() ||
        (isApproveDraft
          ? 'Web dashboard approved AI financial draft'
          : `Web dashboard status -> ${resolvedStatus}`),
    });

    if (auditError) {
      return NextResponse.json(
        { error: `Record updated, but audit_log write failed: ${auditError.message}` },
        { status: 500 }
      );
    }

    const normalized: LedgerRecord = {
      ...(updated as LedgerRecord),
      amount_inr:
        updated.amount_inr === null || updated.amount_inr === undefined
          ? null
          : Number(updated.amount_inr),
      ai_confidence:
        updated.ai_confidence === null || updated.ai_confidence === undefined
          ? null
          : Number(updated.ai_confidence),
    };

    // Module 3: Trigger session.completed pharmacy stock deduction when booking/task marked done via Web
    const stockDeductions: Array<{ sku: string; deducted: number; newStock: number }> = [];
    if (
      resolvedStatus === 'done' &&
      existing.status !== 'done' &&
      (normalized.record_type === 'booking' || normalized.record_type === 'task')
    ) {
      const { data: orgRow } = await supabase
        .from('organizations')
        .select('modules')
        .eq('id', orgId)
        .maybeSingle();

      const crossGroupEnabled = Boolean(
        (orgRow?.modules as { cross_group?: boolean } | undefined)?.cross_group
      );

      if (crossGroupEnabled) {
        const { data: consumables } = await supabase
          .from('therapy_consumables')
          .select('*, inventory_item:inventory_items(*)')
          .eq('org_id', orgId);

        const haystack = [
          normalized.description,
          normalized.party_name,
          typeof normalized.metadata?.notes === 'string'
            ? normalized.metadata.notes
            : null,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        for (const row of consumables ?? []) {
          const kw = String(row.therapy_keyword ?? '').trim().toLowerCase();
          const inv = (row as { inventory_item?: Record<string, unknown> })
            .inventory_item;
          if (!kw || !inv || !haystack.includes(kw)) continue;

          const prevStock = Number(inv.current_stock ?? 0);
          const qty = Number(row.qty_per_session ?? 0);
          const nextStock = Math.max(
            0,
            Math.round((prevStock - qty) * 100) / 100
          );

          const { data: updatedInv } = await supabase
            .from('inventory_items')
            .update({ current_stock: nextStock })
            .eq('id', inv.id as string)
            .eq('org_id', orgId)
            .select('*')
            .single();

          if (updatedInv) {
            stockDeductions.push({
              sku: String(updatedInv.sku),
              deducted: qty,
              newStock: nextStock,
            });

            await supabase.from('audit_logs').insert({
              org_id: orgId,
              record_id: normalized.id,
              action: 'stock_deduct',
              actor_type: 'web_user',
              actor_identifier: actorIdentifier,
              actor_role: 'web_dashboard',
              previous_state: inv,
              new_state: updatedInv,
              reason: `Web session.completed (${normalized.short_code}) deducted ${qty} ${String(inv.unit)} (${kw})`,
            });

            await supabase.from('state_machine_events').insert({
              org_id: orgId,
              event_type: 'session.completed',
              source_group_jid: normalized.source_chat_jid,
              target_group_jid: null,
              record_id: normalized.id,
              short_code: normalized.short_code,
              status: 'dispatched',
              details: {
                action_type: 'deduct_pharmacy_stock',
                sku: String(updatedInv.sku),
                deducted_qty: qty,
                new_stock: nextStock,
                via: 'web_dashboard',
              },
            });
          }
        }
      }
    }

    return NextResponse.json(
      { record: normalized, stockDeductions },
      { status: 200 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
