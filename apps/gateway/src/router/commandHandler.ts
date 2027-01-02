import {
  classifyFinancialDirection,
  formatINR,
  formatIST,
  getISTDayBounds,
  parseAmountINR,
} from '@rasayani/shared/parser';
import type {
  DigestJobType,
  LedgerRecord,
  Organization,
  ParsedSlashCommand,
  StaffMember,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DigestDispatcher } from '../digests/digestDispatcher.js';
import type { ReminderEngine } from '../reminders/reminderEngine.js';
import type { DomainEventBus } from '../stateMachine/eventBus.js';
import {
  computeOwnerDigestMetrics,
  formatDuesRecall,
  formatMorningRoster,
  formatOwnerDigest,
} from '../digests/formatters.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import { evaluateAccess, type GuardedAction } from './roleGuard.js';

export interface CommandHandlerDeps {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  botReplyPrefix: string;
  digestDispatcher?: DigestDispatcher;
  reminderEngine?: ReminderEngine;
  eventBus?: DomainEventBus;
}

function commandToAction(cmd: ParsedSlashCommand['command']): GuardedAction {
  switch (cmd) {
    case 'paid':
    case 'income':
    case 'collect':
    case 'received':
    case 'due':
      return 'create_record';
    case 'undo':
      return 'undo_record';
    case 'edit':
      return 'edit_record';
    case 'digest':
      return 'read_digest';
    case 'today':
    case 'roster':
    case 'recall':
      return 'read_today';
  }
}

export async function handleSlashCommand(
  deps: CommandHandlerDeps,
  ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
    parsed: ParsedSlashCommand;
  }
): Promise<boolean> {
  const { repo, outboundQueue, botReplyPrefix } = deps;
  const { org, staff, event, parsed } = ctx;

  // Resolve target record upfront for /undo or /edit so roleGuard can verify ownership for staff
  let targetRecord: LedgerRecord | null = null;
  if (parsed.command === 'undo' || parsed.command === 'edit') {
    if (parsed.shortCode) {
      targetRecord = await repo.findRecordByShortCode(org.id, parsed.shortCode);
    } else if (event.quotedWaMessageId) {
      targetRecord = await repo.findRecordByWaMessageId(
        org.id,
        event.quotedWaMessageId
      );
    } else if (parsed.command === 'undo' && staff) {
      targetRecord =
        staff.role === 'owner' || staff.role === 'manager'
          ? await repo.findLastActiveRecord(org.id)
          : await repo.findLastRecordByActor(org.id, staff.phone_e164);
    }
  }

  const access = evaluateAccess({
    org,
    chatJid: event.chatJid,
    isGroup: event.isGroup,
    staff,
    action: commandToAction(parsed.command),
    targetRecord,
  });

  if (!access.allowed) {
    if (!access.suppressReply) {
      const denialText =
        parsed.command === 'digest'
          ? '[RD] ⚠️ Only Owner/Manager can request the financial digest.'
          : `${botReplyPrefix} ⚠️ Permission denied (${access.reason ?? 'restricted'}).`;
      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: denialText,
        quotedWaMessageId: event.waMessageId,
      });
    }
    return false;
  }

  const activeStaff = staff!;

  switch (parsed.command) {
    case 'paid':
    case 'income':
    case 'collect':
    case 'received': {
      let amountInr = parsed.amountInr;
      if (amountInr === null && event.quotedText) {
        amountInr =
          parseAmountINR(event.quotedText, { allowBareNumber: true })
            ?.amountInr ?? null;
      }

      if (amountInr === null) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ⚠️ Please specify an amount, e.g. /paid 1000 to Ramesh (expense) or /received 1000 from Ramesh (collection).`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }

      const direction =
        parsed.direction ??
        classifyFinancialDirection(parsed.rawArgs, parsed.command);
      const isExpense = direction === 'expense';
      const defaultDesc = isExpense ? 'Expense paid out' : 'Collection received';
      const description =
        (parsed.description === 'Expense paid out' ||
          parsed.description === 'Collection received' ||
          parsed.description === 'Payment received') &&
        event.quotedText
          ? event.quotedText
          : parsed.description || defaultDesc;

      const record = await repo.createLedgerRecord(
        {
          org_id: org.id,
          record_type: isExpense ? 'expense' : 'payment',
          status: 'paid',
          amount_inr: amountInr,
          party_name: parsed.partyName,
          description,
          category: isExpense ? 'clinic_expense' : 'collection',
          source_channel: 'slash_command',
          source_chat_jid: event.chatJid,
          source_wa_message_id: event.waMessageId,
          created_by_phone: activeStaff.phone_e164,
          created_by_role: activeStaff.role,
          metadata: { command: `/${parsed.command}`, direction },
        },
        {
          actorType: 'whatsapp_user',
          actorIdentifier: activeStaff.phone_e164,
          actorRole: activeStaff.role,
          reason: `/${parsed.command} slash command (${direction})`,
        }
      );

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: isExpense
          ? `${botReplyPrefix} 💸 Logged ${record.short_code} — Expense (Paid Out): ${formatINR(record.amount_inr)} — ${record.description}`
          : `${botReplyPrefix} 💰 Logged ${record.short_code} — Collection (Received): ${formatINR(record.amount_inr)} — ${record.description}`,
        quotedWaMessageId: event.waMessageId,
      });

      if (!isExpense && deps.eventBus) {
        await deps.eventBus.emit({
          type: 'payment.logged',
          orgId: org.id,
          record,
          sourceGroupJid: event.chatJid,
          senderJid: event.senderJid,
          rawText: event.bodyText,
        });
      }
      return true;
    }

    case 'due': {
      let amountInr = parsed.amountInr;
      if (amountInr === null && event.quotedText) {
        amountInr =
          parseAmountINR(event.quotedText, { allowBareNumber: true })
            ?.amountInr ?? null;
      }

      if (amountInr === null) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ⚠️ Please specify an amount, e.g. /due 800 Anita panchakarma tomorrow`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }

      const record = await repo.createLedgerRecord(
        {
          org_id: org.id,
          record_type: 'due',
          status: 'open',
          amount_inr: amountInr,
          party_name: parsed.partyName,
          description: parsed.description,
          due_at: parsed.dueAtIso,
          source_channel: 'slash_command',
          source_chat_jid: event.chatJid,
          source_wa_message_id: event.waMessageId,
          created_by_phone: activeStaff.phone_e164,
          created_by_role: activeStaff.role,
          metadata: { command: '/due' },
        },
        {
          actorType: 'whatsapp_user',
          actorIdentifier: activeStaff.phone_e164,
          actorRole: activeStaff.role,
          reason: '/due slash command',
        }
      );

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} ✅ Logged ${record.short_code}: Due ${formatINR(record.amount_inr)} (by ${record.due_at ? formatIST(record.due_at) : '+24h IST'}) — ${record.description}`,
        quotedWaMessageId: event.waMessageId,
      });

      if (deps.reminderEngine) {
        await deps.reminderEngine
          .createAutoDueFollowup(org, record, event.chatJid)
          .catch(() => undefined);
      }
      return true;
    }

    case 'undo': {
      if (!targetRecord) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ⚠️ No matching active record found to undo.`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }

      if (targetRecord.status === 'void') {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ⚠️ ${targetRecord.short_code} is already void.`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }

      const updated = await repo.updateLedgerRecord(
        targetRecord,
        { status: 'void' },
        'undo',
        {
          actorType: 'whatsapp_user',
          actorIdentifier: activeStaff.phone_e164,
          actorRole: activeStaff.role,
          reason: '/undo slash command',
        }
      );

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} ↩️ Undone ${updated.short_code} (${updated.record_type}${updated.amount_inr ? ` ${formatINR(updated.amount_inr)}` : ''}).`,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    case 'edit': {
      if (!targetRecord) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ⚠️ Specify a valid code (e.g. /edit RD-1001 1200) or reply to a logged message.`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }

      const patch: Partial<{
        amount_inr: number | null;
        description: string;
        status: LedgerRecord['status'];
      }> = {};

      if (parsed.amountInr !== null) patch.amount_inr = parsed.amountInr;
      if (parsed.description) patch.description = parsed.description;
      if (parsed.statusPatch) patch.status = parsed.statusPatch;

      if (Object.keys(patch).length === 0) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${botReplyPrefix} ⚠️ Nothing to update. Example: /edit ${targetRecord.short_code} 1500 note=Updated consultation`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }

      const updated = await repo.updateLedgerRecord(
        targetRecord,
        patch,
        'edit',
        {
          actorType: 'whatsapp_user',
          actorIdentifier: activeStaff.phone_e164,
          actorRole: activeStaff.role,
          reason: `/edit slash command (${parsed.rawArgs})`,
        }
      );

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} ✏️ Updated ${updated.short_code}: ${updated.status} | ${updated.amount_inr !== null ? formatINR(updated.amount_inr) : 'No amount'} — ${updated.description}`,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    case 'today': {
      const { startIso, endIso, dateLabel } = getISTDayBounds();
      const summary = await repo.getTodaySummary(org.id, startIso, endIso);

      const lines = [
        `${botReplyPrefix} 📊 Today (${dateLabel} IST) — ${org.name}`,
        `• Collection (Received): ${formatINR(summary.paidTotalInr)} (${summary.paidCount} entries)`,
        `• Expenses (Paid Out): ${formatINR(summary.expenseTotalInr)} (${summary.expenseCount} entries)`,
        `• Net Today: ${formatINR(summary.netTotalInr)}`,
        `• Open Dues: ${formatINR(summary.dueOpenTotalInr)} (${summary.dueOpenCount} open)`,
        `• Drafts Awaiting Approval: ${summary.draftsCount} (${formatINR(summary.draftsTotalInr)})`,
        `• Bookings: ${summary.bookingsCount} | Follow-ups: ${summary.followupCount}`,
        `• Stock Notes: ${summary.stockCount} | Escalations: ${summary.escalationCount}`,
      ];

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: lines.join('\n'),
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    case 'digest':
    case 'roster':
    case 'recall': {
      const jobMap: Record<'digest' | 'roster' | 'recall', DigestJobType> = {
        digest: 'owner_digest',
        roster: 'morning_roster',
        recall: 'dues_recall',
      };
      const jobType = jobMap[parsed.command];

      if (deps.digestDispatcher) {
        const res = await deps.digestDispatcher.dispatch({
          orgId: org.id,
          jobType,
          triggeredBy: 'manual_command',
          overrideTargetJid: event.chatJid,
          quotedWaMessageId: event.waMessageId,
        });
        if (res.status === 'disabled') {
          outboundQueue.enqueue({
            orgId: org.id,
            chatJid: event.chatJid,
            text: '[RD] ⚠️ Automated digests module is currently disabled for this organization.',
            quotedWaMessageId: event.waMessageId,
          });
        }
        return true;
      }

      if (!org.modules?.digests) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: '[RD] ⚠️ Automated digests module is currently disabled for this organization.',
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }

      const { dateLabel } = getISTDayBounds();
      const records = await repo.getDigestCandidateRecords(org.id);
      let text = '';
      if (jobType === 'owner_digest') {
        const metrics = computeOwnerDigestMetrics(org.name, records);
        text = formatOwnerDigest(dateLabel, metrics);
      } else if (jobType === 'morning_roster') {
        text = formatMorningRoster(dateLabel, records, {
          isGeneralOpsGroup: org.ops_group_jids.includes(event.chatJid),
        }).text;
      } else {
        text = formatDuesRecall(dateLabel, records).text;
      }

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }
  }
}
