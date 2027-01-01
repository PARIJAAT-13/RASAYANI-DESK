import { formatINR, parseAmountINR } from '@rasayani/shared/parser';
import {
  extractFirstName,
  sanitizeForStaffGroup,
} from '@rasayani/shared/privacy';
import type {
  AIExtractionResult,
  LedgerRecord,
  Organization,
  PaymentMode,
  PendingClarification,
  RecordStatus,
  RecordType,
  StaffMember,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DomainEventBus } from '../stateMachine/eventBus.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import { checkDuplicateEntry, normalizeUtr } from './dedupGuard.js';

export interface ClarificationCommitDeps {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  eventBus?: DomainEventBus;
}

const SKIP_WORDS = new Set(['skip', 'cancel', 'ignore', 'no', 'nahi', 'mat']);
const CONFIRM_WORDS = new Set(['confirm', 'yes', 'ok', 'haan', 'ha', 'log', 'save']);

export function mapExtractionToRecordType(
  recordType: AIExtractionResult['record_type']
): RecordType {
  switch (recordType) {
    case 'payment':
    case 'due':
    case 'task':
    case 'booking':
    case 'stock':
    case 'followup':
      return recordType;
    default:
      return 'task';
  }
}

export function isFinancialRecordType(recordType: string): boolean {
  return (
    recordType === 'payment' ||
    recordType === 'due' ||
    recordType === 'expense'
  );
}

/**
 * AI financial extractions ALWAYS land as drafts awaiting Owner/Manager approval,
 * regardless of confidence. Non-financial extractions stay `open`.
 */
export function mapExtractionToStatus(
  recordType: AIExtractionResult['record_type'],
  _statusHint?: AIExtractionResult['status_hint']
): RecordStatus {
  if (isFinancialRecordType(recordType)) {
    return 'draft_pending_approval';
  }
  return 'open';
}

export function buildLedgerDescription(
  extraction: AIExtractionResult,
  fallbackText?: string | null
): string {
  const parts: string[] = [];
  if (extraction.entity_name) parts.push(extraction.entity_name);
  if (extraction.notes) parts.push(extraction.notes);
  if (parts.length === 0 && extraction.transcript) {
    parts.push(extraction.transcript);
  }
  if (parts.length === 0 && fallbackText) {
    parts.push(fallbackText);
  }
  return parts.join(' — ') || `${extraction.record_type} entry`;
}

function maskPartyInText(text: string, partyName: string | null): string {
  let out = sanitizeForStaffGroup(text);
  const full = partyName?.trim();
  if (full && full.includes(' ')) {
    out = out.split(full).join(extractFirstName(full));
  }
  return out;
}

export function formatLedgerConfirmation(params: {
  record: LedgerRecord;
  extraction: AIExtractionResult;
  sourceMediaType: 'text' | 'audio' | 'image' | 'pdf';
}): string {
  const { record, extraction, sourceMediaType } = params;
  const isDraft = record.status === 'draft_pending_approval';
  const firstNameOrParty = extractFirstName(record.party_name);
  const amtText =
    record.amount_inr !== null ? formatINR(record.amount_inr) : 'Amount N/A';
  const utrText = record.utr_or_ref ? ` • UTR ${record.utr_or_ref}` : '';

  // Rule V2: Mandatory Voice Echo
  if (sourceMediaType === 'audio') {
    const rawTranscript = maskPartyInText(
      extraction.transcript ?? record.transcript ?? record.description,
      record.party_name
    );
    const shortTranscript =
      rawTranscript.length > 90
        ? `${rawTranscript.slice(0, 87)}...`
        : rawTranscript;
    if (isDraft) {
      return `[RD] 🎙️ Heard: "${shortTranscript}" → Draft ${record.short_code} (Pending Approval — Owner/Manager react ✅ to confirm or reply /undo)`;
    }
    return `[RD] 🎙️ Heard: "${shortTranscript}" → Logged ${record.short_code} (reply /undo to cancel)`;
  }

  if (isDraft) {
    return `[RD] 🧾 Draft ${record.short_code}: ${amtText} (${firstNameOrParty})${utrText} — Pending Approval. Owner/Manager react ✅ to confirm or reply /undo.`;
  }

  if (sourceMediaType === 'image' || sourceMediaType === 'pdf') {
    const modeText = extraction.payment_mode ? ` ${extraction.payment_mode}` : '';
    const entityText = record.party_name ? firstNameOrParty : 'Unassigned';
    return `[RD] 🧾 Logged ${record.short_code}: ${amtText}${modeText} (${entityText})${utrText} • Reply /undo to cancel`;
  }

  const textAmt =
    record.amount_inr !== null ? `${formatINR(record.amount_inr)} ` : '';
  return `[RD] ✅ Logged ${record.short_code}: ${textAmt}${maskPartyInText(record.description, record.party_name)} • Reply /undo to cancel`;
}

function detectPaymentMode(text: string): PaymentMode | null {
  if (/\b(upi|gpay|google\s*pay|phonepe|paytm|bhim)\b/i.test(text)) {
    return 'UPI';
  }
  if (/\bcash\b/i.test(text)) return 'CASH';
  if (/\bcard\b/i.test(text)) return 'CARD';
  if (/\b(bank|neft|imps|rtgs|transfer)\b/i.test(text)) return 'BANK';
  return null;
}

function mergeReplyIntoDraft(
  draft: AIExtractionResult & Record<string, unknown>,
  replyText: string
): AIExtractionResult {
  const trimmed = replyText.trim();
  const lower = trimmed.toLowerCase();
  const updated: AIExtractionResult = { ...draft };

  // Check if reply selects one of the disambiguation candidates
  const candidates = Array.isArray(draft._disambiguation_candidates)
    ? (draft._disambiguation_candidates as string[])
    : [];

  if (candidates.length > 0) {
    const matched = candidates.find(
      (c) =>
        c.toLowerCase() === lower ||
        c.toLowerCase().includes(lower) ||
        lower.includes(c.toLowerCase())
    );
    if (matched) {
      updated.entity_name = matched;
    } else if (trimmed.split(/\s+/).length <= 4 && !parseAmountINR(trimmed, { allowBareNumber: true })) {
      updated.entity_name = trimmed;
    }
  } else if (!updated.entity_name && /^[A-Za-z][A-Za-z.\s]{1,40}$/.test(trimmed) && !CONFIRM_WORDS.has(lower)) {
    updated.entity_name = trimmed;
  }

  const detectedMode = detectPaymentMode(trimmed);
  if (detectedMode) {
    updated.payment_mode = detectedMode;
  }

  if (updated.amount === null) {
    const parsedAmt = parseAmountINR(trimmed, { allowBareNumber: true });
    if (parsedAmt) {
      updated.amount = parsedAmt.amountInr;
    }
  }

  if (!updated.utr_or_ref) {
    const utrMatch = trimmed.match(/\b(\d{12})\b/);
    if (utrMatch) {
      updated.utr_or_ref = utrMatch[1];
    }
  }

  if (!CONFIRM_WORDS.has(lower) && !updated.entity_name?.toLowerCase().includes(lower)) {
    updated.notes = updated.notes
      ? `${updated.notes} (${trimmed})`
      : trimmed;
  }

  updated.confidence = Math.max(updated.confidence, 0.9);
  updated.clarification_question = null;
  return updated;
}

/**
 * Checks if the incoming message resolves an active 5-minute `pending_clarifications` row.
 */
export async function tryResolvePendingClarification(
  deps: ClarificationCommitDeps,
  ctx: {
    org: Organization;
    staff: StaffMember;
    event: ExtractedWhatsAppEvent;
  }
): Promise<boolean> {
  const { repo, outboundQueue } = deps;
  const { org, staff, event } = ctx;

  const text = event.bodyText?.trim();
  if (!text) return false;

  const pending: PendingClarification | null =
    await repo.findActiveClarification({
      orgId: org.id,
      groupJid: event.chatJid,
      senderPhone: staff.phone_e164,
      quotedBotMessageId: event.quotedWaMessageId,
      isGroup: event.isGroup,
    });

  if (!pending) return false;

  // Strict quoted-reply lock: in group chats a clarification binds ONLY to a
  // direct swipe-reply of the bot prompt (never by sender + TTL fallback).
  if (event.isGroup) {
    const quotedId = event.quotedWaMessageId;
    if (
      !quotedId ||
      !pending.bot_prompt_message_id ||
      pending.bot_prompt_message_id !== quotedId
    ) {
      return false;
    }
  }

  const lower = text.toLowerCase();

  if (SKIP_WORDS.has(lower)) {
    await repo.updateClarificationStatus(pending.id, 'cancelled');
    outboundQueue.enqueue({
      orgId: org.id,
      chatJid: event.chatJid,
      text: '[RD] Skipped.',
      quotedWaMessageId: event.waMessageId,
    });
    return true;
  }

  const draft = pending.draft_payload;
  const isSoftDupConfirm =
    Boolean(draft._soft_duplicate) && CONFIRM_WORDS.has(lower);

  const merged: AIExtractionResult = isSoftDupConfirm
    ? { ...draft, confidence: Math.max(draft.confidence, 0.9) }
    : mergeReplyIntoDraft(draft, text);

  const sourceMediaType =
    (draft._source_media_type as 'text' | 'audio' | 'image' | 'pdf' | undefined) ??
    'text';

  // Re-check hard UTR duplicate if a UTR was just supplied
  if (!isSoftDupConfirm && merged.utr_or_ref) {
    const dedup = await checkDuplicateEntry(repo, {
      orgId: org.id,
      extraction: merged,
      sourceMediaType,
    });
    if (dedup.status === 'hard_duplicate') {
      await repo.updateClarificationStatus(pending.id, 'cancelled');
      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: dedup.replyMessage,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }
  }

  const record = await repo.createLedgerRecord(
    {
      org_id: org.id,
      record_type: mapExtractionToRecordType(merged.record_type),
      status: mapExtractionToStatus(merged.record_type, merged.status_hint),
      amount_inr: merged.amount,
      party_name: merged.entity_name,
      description: buildLedgerDescription(merged, text),
      due_at: merged.due_date_iso,
      source_channel: 'ai_brain',
      source_chat_jid: event.chatJid,
      source_wa_message_id: pending.source_message_id,
      created_by_phone: staff.phone_e164,
      created_by_role: staff.role,
      utr_or_ref: normalizeUtr(merged.utr_or_ref),
      ai_confidence: Number(merged.confidence.toFixed(2)),
      transcript: merged.transcript,
      source_media_type: sourceMediaType,
      metadata: {
        payment_mode: merged.payment_mode,
        assignee_name: merged.assignee_name,
        clarification_id: pending.id,
        reason: merged.reason,
        requires_approval: mapExtractionToStatus(merged.record_type) === 'draft_pending_approval',
      },
    },
    {
      actorType: 'whatsapp_user',
      actorIdentifier: staff.phone_e164,
      actorRole: staff.role,
      reason: 'Resolved pending AI clarification',
    }
  );

  await repo.updateClarificationStatus(pending.id, 'resolved');

  outboundQueue.enqueue({
    orgId: org.id,
    chatJid: event.chatJid,
    text: formatLedgerConfirmation({
      record,
      extraction: merged,
      sourceMediaType,
    }),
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
