import {
  defaultPlus24hIST,
  formatINR,
  formatIST,
  parseAmountINR,
} from '@rasayani/shared/parser';
import type {
  Organization,
  ParsedEmojiReaction,
  RecordStatus,
  StaffMember,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DomainEventBus } from '../stateMachine/eventBus.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import {
  canApproveFinancialDraft,
  evaluateAccess,
  type GuardedAction,
} from './roleGuard.js';

export interface EmojiHandlerDeps {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  botReplyPrefix: string;
  eventBus?: DomainEventBus;
}

function intentToAction(intent: ParsedEmojiReaction['intent']): GuardedAction {
  switch (intent) {
    case 'receipt_capture':
    case 'followup_24h':
      return 'create_record';
    case 'mark_done_or_paid':
      return 'mark_done_or_paid';
    case 'escalate':
      return 'escalate';
    case 'void_or_ignore':
      return 'void_record';
  }
}

export async function handleEmojiReaction(
  deps: EmojiHandlerDeps,
  ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
    parsed: ParsedEmojiReaction;
  }
): Promise<boolean> {
  const { repo, outboundQueue, botReplyPrefix } = deps;
  const { org, staff, event, parsed } = ctx;

  const targetId = event.targetWaMessageId;
  if (!targetId) {
    return false;
  }

  const existingRecord = await repo.findRecordByWaMessageId(org.id, targetId);
  const access = evaluateAccess({
    org,
    chatJid: event.chatJid,
    isGroup: event.isGroup,
    staff,
    action: intentToAction(parsed.intent),
    targetRecord: existingRecord,
  });

  if (!access.allowed) {
    if (!access.suppressReply) {
      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} ⚠️ Permission denied (${access.reason ?? 'restricted'}).`,
        quotedWaMessageId: targetId,
      });
    }
    return false;
  }

  const activeStaff = staff!;
  const targetRaw = await repo.getRawMessageByWaId(org.id, targetId);
  const sourceText = targetRaw?.body_text?.trim() || 'WhatsApp message';

  switch (parsed.intent) {
    case 'receipt_capture': {
      if (existingRecord) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} 🧾 Already recorded as ${existingRecord.short_code} (${existingRecord.status}).`,
          quotedWaMessageId: targetId,
        });
        return true;
      }

      const amountRes = parseAmountINR(sourceText, { allowBareNumber: true });
      const isExpense = /\b(expense|vendor|bill|courier|purchase|rent|electricity)\b/i.test(
        sourceText
      );
      const record = await repo.createLedgerRecord(
        {
          org_id: org.id,
          record_type: isExpense ? 'expense' : 'payment',
          status: 'paid',
          amount_inr: amountRes?.amountInr ?? null,
          party_name: null,
          description: sourceText,
          source_channel: 'emoji_reaction',
          source_chat_jid: event.chatJid,
          source_wa_message_id: targetId,
          created_by_phone: activeStaff.phone_e164,
          created_by_role: activeStaff.role,
          metadata: { emoji: '🧾', reaction_wa_id: event.waMessageId },
        },
        {
          actorType: 'whatsapp_user',
          actorIdentifier: activeStaff.phone_e164,
          actorRole: activeStaff.role,
          reason: 'Emoji reaction 🧾 receipt capture',
        }
      );

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} 🧾 Recorded ${record.short_code} (${record.record_type}) ${record.amount_inr ? formatINR(record.amount_inr) : '(amount pending)'} — ${record.description}`,
        quotedWaMessageId: targetId,
      });

      if (deps.eventBus && record.record_type === 'payment') {
        await deps.eventBus.emit({
          type: 'payment.logged',
          orgId: org.id,
          record,
          sourceGroupJid: event.chatJid,
          senderJid: event.senderJid,
          rawText: sourceText,
        });
      }
      return true;
    }

    case 'followup_24h': {
      const dueIso = defaultPlus24hIST();
      const record = await repo.createLedgerRecord(
        {
          org_id: org.id,
          record_type: 'followup',
          status: 'open',
          amount_inr: null,
          party_name: null,
          description: sourceText,
          due_at: dueIso,
          source_channel: 'emoji_reaction',
          source_chat_jid: event.chatJid,
          source_wa_message_id: targetId,
          created_by_phone: activeStaff.phone_e164,
          created_by_role: activeStaff.role,
          metadata: { emoji: '⏰', reaction_wa_id: event.waMessageId },
        },
        {
          actorType: 'whatsapp_user',
          actorIdentifier: activeStaff.phone_e164,
          actorRole: activeStaff.role,
          reason: 'Emoji reaction ⏰ +24h follow-up',
        }
      );

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} ⏰ Follow-up ${record.short_code} set for ${formatIST(dueIso)} — ${record.description}`,
        quotedWaMessageId: targetId,
      });
      return true;
    }

    case 'mark_done_or_paid': {
      if (!existingRecord) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ⚠️ No ledger record linked to that message yet. Use #paid, #due, or 🧾 first.`,
          quotedWaMessageId: targetId,
        });
        return true;
      }

      // Owner/Manager approval of AI financial drafts
      if (existingRecord.status === 'draft_pending_approval') {
        if (!canApproveFinancialDraft(activeStaff.role)) {
          outboundQueue.enqueue({
            orgId: org.id,
            chatJid: event.chatJid,
            text: `[RD] ⚠️ Only Owner/Manager can approve financial drafts (${existingRecord.short_code}).`,
            quotedWaMessageId: targetId,
          });
          return true;
        }

        const approvedStatus: RecordStatus =
          existingRecord.record_type === 'payment' ? 'paid' : 'open';
        const approved = await repo.updateLedgerRecord(
          existingRecord,
          { status: approvedStatus },
          'approve_draft',
          {
            actorType: 'whatsapp_user',
            actorIdentifier: activeStaff.phone_e164,
            actorRole: activeStaff.role,
            reason: 'Emoji reaction ✅ approved AI financial draft',
          }
        );

        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `[RD] ✅ Approved ${approved.short_code} — confirmed in clinic ledger.`,
          quotedWaMessageId: targetId,
        });

        if (deps.eventBus && approved.record_type === 'payment') {
          await deps.eventBus.emit({
            type: 'payment.logged',
            orgId: org.id,
            record: approved,
            sourceGroupJid: event.chatJid,
            senderJid: event.senderJid,
          });
        }
        return true;
      }

      const nextStatus: RecordStatus =
        existingRecord.record_type === 'due' ||
        existingRecord.record_type === 'payment' ||
        existingRecord.record_type === 'expense'
          ? 'paid'
          : 'done';

      const updated = await repo.updateLedgerRecord(
        existingRecord,
        { status: nextStatus },
        nextStatus === 'paid' ? 'mark_paid' : 'mark_done',
        {
          actorType: 'whatsapp_user',
          actorIdentifier: activeStaff.phone_e164,
          actorRole: activeStaff.role,
          reason: 'Emoji reaction ✅',
        }
      );

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} ✅ Logged ${updated.short_code} marked as ${updated.status}.`,
        quotedWaMessageId: targetId,
      });

      if (deps.eventBus) {
        if (updated.status === 'paid') {
          await deps.eventBus.emit({
            type: 'payment.logged',
            orgId: org.id,
            record: updated,
            sourceGroupJid: event.chatJid,
            senderJid: event.senderJid,
          });
        } else if (
          updated.status === 'done' &&
          (updated.record_type === 'booking' || updated.record_type === 'task')
        ) {
          await deps.eventBus.emit({
            type: 'session.completed',
            orgId: org.id,
            record: updated,
            sourceGroupJid: event.chatJid,
            senderJid: event.senderJid,
          });
        }
      }
      return true;
    }

    case 'escalate': {
      let record = existingRecord;
      if (record) {
        record = await repo.updateLedgerRecord(
          record,
          { status: 'escalated' },
          'escalate',
          {
            actorType: 'whatsapp_user',
            actorIdentifier: activeStaff.phone_e164,
            actorRole: activeStaff.role,
            reason: 'Emoji reaction 🚨 escalation',
          }
        );
      } else {
        record = await repo.createLedgerRecord(
          {
            org_id: org.id,
            record_type: 'escalation',
            status: 'escalated',
            amount_inr: null,
            party_name: null,
            description: sourceText,
            source_channel: 'emoji_reaction',
            source_chat_jid: event.chatJid,
            source_wa_message_id: targetId,
            created_by_phone: activeStaff.phone_e164,
            created_by_role: activeStaff.role,
            metadata: { emoji: '🚨', reaction_wa_id: event.waMessageId },
          },
          {
            actorType: 'whatsapp_user',
            actorIdentifier: activeStaff.phone_e164,
            actorRole: activeStaff.role,
            reason: 'Emoji reaction 🚨 escalation',
          }
        );
      }

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} 🚨 Escalated ${record.short_code} for owner/manager review.`,
        quotedWaMessageId: targetId,
      });

      if (org.admin_alert_jid && org.admin_alert_jid !== event.chatJid) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: org.admin_alert_jid,
          text: `${botReplyPrefix} 🚨 Escalation Alert (${record.short_code}) by ${activeStaff.display_name}: ${record.description}`,
        });
      }
      return true;
    }

    case 'void_or_ignore': {
      if (existingRecord) {
        const updated = await repo.updateLedgerRecord(
          existingRecord,
          { status: 'void' },
          'void',
          {
            actorType: 'whatsapp_user',
            actorIdentifier: activeStaff.phone_e164,
            actorRole: activeStaff.role,
            reason: 'Emoji reaction ❌ void',
          }
        );
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ❌ Voided ${updated.short_code}.`,
          quotedWaMessageId: targetId,
        });
        return true;
      }

      if (targetRaw) {
        await repo.updateRawMessageStatus(targetRaw.id, 'ignored');
      }
      return true;
    }
  }
}
