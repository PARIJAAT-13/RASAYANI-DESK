import {
  classifyFinancialDirection,
  defaultPlus24hIST,
  formatINR,
  formatIST,
} from '@rasayani/shared/parser';
import type {
  Organization,
  ParsedHashtagMessage,
  RecordStatus,
  RecordType,
  StaffMember,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DomainEventBus } from '../stateMachine/eventBus.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import { evaluateAccess } from './roleGuard.js';

export interface HashtagHandlerDeps {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  botReplyPrefix: string;
  eventBus?: DomainEventBus;
}

const HASHTAG_MAP: Record<
  Exclude<ParsedHashtagMessage['tag'], 'ignore'>,
  { recordType: RecordType; status: RecordStatus; label: string }
> = {
  paid: { recordType: 'payment', status: 'paid', label: 'Paid' },
  due: { recordType: 'due', status: 'open', label: 'Due' },
  book: { recordType: 'booking', status: 'open', label: 'Booking' },
  stock: { recordType: 'stock', status: 'open', label: 'Stock' },
  followup: { recordType: 'followup', status: 'open', label: 'Follow-up' },
};

export async function handleHashtagMessage(
  deps: HashtagHandlerDeps,
  ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
    parsed: ParsedHashtagMessage;
    rawMessageId: string;
  }
): Promise<boolean> {
  const { repo, outboundQueue, botReplyPrefix } = deps;
  const { org, staff, event, parsed, rawMessageId } = ctx;

  const access = evaluateAccess({
    org,
    chatJid: event.chatJid,
    isGroup: event.isGroup,
    staff,
    action: 'create_record',
  });

  if (!access.allowed) {
    if (!access.suppressReply) {
      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${botReplyPrefix} ⚠️ Permission denied (${access.reason ?? 'restricted'}).`,
        quotedWaMessageId: event.waMessageId,
      });
    }
    return false;
  }

  if (parsed.tag === 'ignore') {
    await repo.updateRawMessageStatus(rawMessageId, 'ignored');
    return true;
  }

  const activeStaff = staff!;
  const baseMapping = HASHTAG_MAP[parsed.tag];
  const isPaidTag = parsed.tag === 'paid';
  const paidDirection = isPaidTag
    ? (parsed.direction ?? classifyFinancialDirection(parsed.description, parsed.tag))
    : null;
  const isExpensePaid = paidDirection === 'expense';
  const mapping = isExpensePaid
    ? { recordType: 'expense' as RecordType, status: 'paid' as RecordStatus, label: 'Expense (Paid Out)' }
    : isPaidTag
      ? { recordType: 'payment' as RecordType, status: 'paid' as RecordStatus, label: 'Collection (Received)' }
      : baseMapping;
  const dueAt =
    parsed.dueAtIso ??
    (parsed.tag === 'followup' || parsed.tag === 'due'
      ? defaultPlus24hIST()
      : null);

  const record = await repo.createLedgerRecord(
    {
      org_id: org.id,
      record_type: mapping.recordType,
      status: mapping.status,
      amount_inr: parsed.amountInr,
      party_name: parsed.partyName,
      description: parsed.description,
      category: isExpensePaid ? 'clinic_expense' : isPaidTag ? 'collection' : null,
      due_at: dueAt,
      source_channel: 'hashtag',
      source_chat_jid: event.chatJid,
      source_wa_message_id: event.waMessageId,
      created_by_phone: activeStaff.phone_e164,
      created_by_role: activeStaff.role,
      metadata: {
        hashtag: `#${parsed.tag}`,
        allTags: parsed.allTags,
        ...(paidDirection ? { direction: paidDirection } : {}),
      },
    },
    {
      actorType: 'whatsapp_user',
      actorIdentifier: activeStaff.phone_e164,
      actorRole: activeStaff.role,
      reason: `Hashtag #${parsed.tag}`,
    }
  );

  const amountPart =
    record.amount_inr !== null ? ` ${formatINR(record.amount_inr)}` : '';
  const duePart =
    record.due_at && (parsed.tag === 'followup' || parsed.tag === 'due' || parsed.tag === 'book')
      ? ` (${formatIST(record.due_at)})`
      : '';

  outboundQueue.enqueue({
    orgId: org.id,
    chatJid: event.chatJid,
    text: `${botReplyPrefix} ✅ Logged ${record.short_code} [${mapping.label}${amountPart}]${duePart} — ${record.description}`,
    quotedWaMessageId: event.waMessageId,
  });

  if (deps.eventBus) {
    if (record.record_type === 'booking') {
      await deps.eventBus.emit({
        type: 'booking.confirmed',
        orgId: org.id,
        record,
        sourceGroupJid: event.chatJid,
        senderJid: event.senderJid,
        rawText: event.bodyText,
      });
    } else if (record.record_type === 'payment' && record.status === 'paid') {
      await deps.eventBus.emit({
        type: 'payment.logged',
        orgId: org.id,
        record,
        sourceGroupJid: event.chatJid,
        senderJid: event.senderJid,
        rawText: event.bodyText,
      });
    }
  }

  return true;
}
