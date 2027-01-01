import { describe, expect, it, vi } from 'vitest';
import type { WAMessage } from '@whiskeysockets/baileys';
import pino from 'pino';
import type {
  AIExtractionResult,
  AIReviewQueueItem,
  LedgerRecord,
  Organization,
  PendingClarification,
  RawMessage,
  StaffMember,
} from '@rasayani/shared/types';
import { BrainOrchestrator } from '../ai/brainOrchestrator.js';
import type { GeminiExtractor } from '../ai/geminiClient.js';
import type { SupabaseRepo } from '../db/supabase.js';
import {
  onUnmatchedMessage,
  registerModule1Hook,
} from '../hooks/onUnmatchedMessage.js';
import { DlqWorker } from '../reliability/dlqWorker.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue } from '../whatsapp/outboundQueue.js';

const silentLogger = pino({ level: 'silent' });

const baseOrg: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda, Hyderabad',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  assistant_jid: '919999999999@s.whatsapp.net',
  admin_alert_jid: '919000000001@s.whatsapp.net',
  ops_group_jids: ['120363000000000001@g.us'],
  patient_group_jids: ['120363000000000099@g.us'],
  modules: {
    core: true,
    ai_brain: true,
    voice_ocr: false,
    reminders: false,
    analytics: false,
  },
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const staffUser: StaffMember = {
  id: 'staff-1',
  org_id: 'org_rasayani_hyd',
  display_name: 'Front Desk',
  phone_e164: '919000000003',
  jid: '919000000003@s.whatsapp.net',
  lid: null,
  role: 'staff',
  is_active: true,
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

function makeRawMessage(waMessageId: string, bodyText: string | null): RawMessage {
  return {
    id: `raw-${waMessageId}`,
    org_id: baseOrg.id,
    wa_message_id: waMessageId,
    chat_jid: '120363000000000001@g.us',
    sender_jid: '919000000003@s.whatsapp.net',
    sender_phone: '919000000003',
    message_type: 'text',
    body_text: bodyText,
    quoted_wa_message_id: null,
    quoted_text: null,
    reaction_emoji: null,
    target_wa_message_id: null,
    raw_payload: {},
    is_group: true,
    processing_status: 'unmatched_hook',
    created_at: new Date().toISOString(),
  };
}

function makeEvent(
  overrides: Partial<ExtractedWhatsAppEvent>
): ExtractedWhatsAppEvent {
  return {
    waMessageId: 'WA-1',
    chatJid: '120363000000000001@g.us',
    senderJid: '919000000003@s.whatsapp.net',
    senderPhone: '919000000003',
    isGroup: true,
    fromMe: false,
    messageType: 'text',
    bodyText: null,
    quotedWaMessageId: null,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
    ...overrides,
  };
}

function createHarness(options?: {
  gemini?: Partial<GeminiExtractor>;
  existingUtrRecords?: Record<string, LedgerRecord>;
  recentSimilarRecord?: LedgerRecord | null;
  matchingEntityNames?: string[];
}) {
  let shortSeq = 2001;
  const createdRecords: LedgerRecord[] = [];
  const clarifications: PendingClarification[] = [];
  const reviewQueue: AIReviewQueueItem[] = [];
  const sentMessages: Array<{ text: string; quoted?: string }> = [];

  const repoMock = {
    updateRawMessageStatus: vi.fn().mockResolvedValue(undefined),
    findRecordByUtr: vi.fn().mockImplementation(async (_orgId, utr) => {
      return options?.existingUtrRecords?.[utr] ?? null;
    }),
    findRecentSimilarRecord: vi
      .fn()
      .mockResolvedValue(options?.recentSimilarRecord ?? null),
    findMatchingEntityNames: vi
      .fn()
      .mockResolvedValue(options?.matchingEntityNames ?? []),
    createLedgerRecord: vi.fn().mockImplementation(async (input) => {
      const rec: LedgerRecord = {
        id: `rec-${shortSeq}`,
        short_code: `RD-${shortSeq++}`,
        org_id: input.org_id,
        record_type: input.record_type,
        status: input.status,
        amount_inr: input.amount_inr,
        currency: 'INR',
        party_name: input.party_name,
        party_phone: null,
        description: input.description,
        category: null,
        due_at: input.due_at ?? null,
        source_channel: input.source_channel,
        source_chat_jid: input.source_chat_jid,
        source_wa_message_id: input.source_wa_message_id,
        created_by_phone: input.created_by_phone,
        created_by_role: input.created_by_role,
        utr_or_ref: input.utr_or_ref ?? null,
        ai_confidence: input.ai_confidence ?? null,
        transcript: input.transcript ?? null,
        source_media_type: input.source_media_type ?? null,
        metadata: input.metadata ?? {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      createdRecords.push(rec);
      return rec;
    }),
    createPendingClarification: vi.fn().mockImplementation(async (input) => {
      const item: PendingClarification = {
        id: `clar-${clarifications.length + 1}`,
        org_id: input.org_id,
        group_jid: input.group_jid,
        sender_phone: input.sender_phone,
        source_message_id: input.source_message_id,
        bot_prompt_message_id: null,
        draft_payload: input.draft_payload,
        question_text: input.question_text,
        status: 'waiting',
        expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        created_at: new Date().toISOString(),
      };
      clarifications.push(item);
      return item;
    }),
    setClarificationBotMessageId: vi
      .fn()
      .mockImplementation(async (id, botId) => {
        const found = clarifications.find((c) => c.id === id);
        if (found) found.bot_prompt_message_id = botId;
      }),
    findActiveClarification: vi
      .fn()
      .mockImplementation(async ({ orgId, groupJid, senderPhone, quotedBotMessageId }) => {
        const active = clarifications.filter(
          (c) =>
            c.org_id === orgId &&
            c.status === 'waiting' &&
            new Date(c.expires_at).getTime() > Date.now()
        );
        if (quotedBotMessageId) {
          const byBot = active.find(
            (c) => c.bot_prompt_message_id === quotedBotMessageId
          );
          if (byBot) return byBot;
        }
        return (
          active.find(
            (c) => c.group_jid === groupJid && c.sender_phone === senderPhone
          ) ?? null
        );
      }),
    updateClarificationStatus: vi
      .fn()
      .mockImplementation(async (id, status) => {
        const found = clarifications.find((c) => c.id === id);
        if (found) found.status = status;
      }),
    enqueueAIReviewItem: vi.fn().mockImplementation(async (input) => {
      const item: AIReviewQueueItem = {
        id: `rq-${reviewQueue.length + 1}`,
        org_id: input.org_id,
        group_jid: input.group_jid,
        source_message_id: input.source_message_id,
        sender_phone: input.sender_phone,
        raw_text: input.raw_text,
        transcript: input.transcript,
        media_type: input.media_type,
        suggested_payload: input.suggested_payload,
        confidence: input.confidence,
        reason: input.reason,
        status: 'pending',
        promoted_record_id: null,
        created_at: new Date().toISOString(),
      };
      reviewQueue.push(item);
      return item;
    }),
  } as unknown as SupabaseRepo;

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    sendFn: async (task) => {
      sentMessages.push({
        text: task.text,
        quoted: task.quotedWaMessageId,
      });
      return `BOT-MSG-${sentMessages.length}`;
    },
    logger: silentLogger,
  });

  const dlqWorker = new DlqWorker({
    repo: repoMock,
    logger: silentLogger,
    pollIntervalMs: 5000,
    handlers: {},
  });

  const defaultExtraction: AIExtractionResult = {
    is_actionable: true,
    record_type: 'payment',
    status_hint: 'paid',
    entity_name: 'Suresh Nair',
    amount: 1500,
    payment_mode: 'UPI',
    utr_or_ref: null,
    due_date_iso: null,
    assignee_name: null,
    notes: 'Abhyanga session',
    transcript: null,
    confidence: 0.92,
    clarification_question: null,
    reason: 'Clear payment confirmation',
  };

  const geminiMock: GeminiExtractor = {
    extractFromText:
      options?.gemini?.extractFromText ??
      vi.fn().mockResolvedValue(defaultExtraction),
    extractFromAudio:
      options?.gemini?.extractFromAudio ??
      vi.fn().mockResolvedValue({
        ...defaultExtraction,
        transcript: 'Suresh Nair ne 1500 GPay kiya Abhyanga ka',
        confidence: 0.91,
      }),
    extractFromImage:
      options?.gemini?.extractFromImage ??
      vi.fn().mockResolvedValue({
        ...defaultExtraction,
        utr_or_ref: '412345678901',
        confidence: 0.96,
      }),
  };

  const downloadMediaFn = vi.fn().mockResolvedValue(Buffer.from('fake-media'));

  const orchestrator = new BrainOrchestrator({
    repo: repoMock,
    outboundQueue,
    dlqWorker,
    geminiClient: geminiMock,
    downloadMediaFn,
    logger: silentLogger,
    nowFn: () => new Date('2026-12-30T07:30:00.000Z'),
  });

  return {
    orchestrator,
    repoMock,
    outboundQueue,
    geminiMock,
    downloadMediaFn,
    createdRecords,
    clarifications,
    reviewQueue,
    sentMessages,
  };
}

describe('Module 1 AI Brain (BrainOrchestrator)', () => {
  it('auto-logs free-form Hinglish text with confidence >= 0.85 and replies with RD-xxxx', async () => {
    const h = createHarness();
    const res = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-HI-1', 'Suresh Nair ne 1500 GPay kar diya abhyanga ka'),
      event: makeEvent({
        waMessageId: 'WA-HI-1',
        bodyText: 'Suresh Nair ne 1500 GPay kar diya abhyanga ka',
      }),
    });

    await h.outboundQueue.drain(500);

    expect(res).toEqual({ handled: true, reason: 'ai_auto_logged' });
    expect(h.createdRecords).toHaveLength(1);
    expect(h.createdRecords[0].short_code).toBe('RD-2001');
    expect(h.createdRecords[0].status).toBe('draft_pending_approval');
    expect(h.createdRecords[0].source_channel).toBe('ai_brain');
    expect(h.createdRecords[0].ai_confidence).toBe(0.92);
    expect(h.sentMessages[0].text).toContain('[RD] 🧾 Draft RD-2001:');
    expect(h.sentMessages[0].text).toContain('Pending Approval');
  });

  it('rejects voice notes > 90s BEFORE downloading or calling Gemini (Rule V1)', async () => {
    const h = createHarness();
    const res = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-AUD-LONG', null),
      event: makeEvent({
        waMessageId: 'WA-AUD-LONG',
        messageType: 'audio',
        mediaSeconds: 105,
        mediaMimeType: 'audio/ogg; codecs=opus',
        waMessage: {} as WAMessage,
      }),
    });

    await h.outboundQueue.drain(500);

    expect(res).toEqual({ handled: true, reason: 'voice_too_long' });
    expect(h.downloadMediaFn).not.toHaveBeenCalled();
    expect(h.geminiMock.extractFromAudio).not.toHaveBeenCalled();
    expect(h.sentMessages[0].text).toBe(
      '[RD] 🎙️ Voice note is over 90s (105s). Please send a shorter note (under 90s) or text summary.'
    );
  });

  it('transcribes voice notes < 90s via extractFromAudio and emits mandatory 🎙️ Heard confirmation echo (Rule V2)', async () => {
    const h = createHarness();
    const res = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-AUD-OK', null),
      event: makeEvent({
        waMessageId: 'WA-AUD-OK',
        messageType: 'audio',
        mediaSeconds: 18,
        mediaMimeType: 'audio/ogg; codecs=opus',
        waMessage: {} as WAMessage,
      }),
    });

    await h.outboundQueue.drain(500);

    expect(res).toEqual({ handled: true, reason: 'ai_auto_logged' });
    expect(h.geminiMock.extractFromAudio).toHaveBeenCalledTimes(1);
    expect(h.createdRecords[0].transcript).toBe(
      'Suresh Nair ne 1500 GPay kiya Abhyanga ka'
    );
    expect(h.createdRecords[0].status).toBe('draft_pending_approval');
    expect(h.createdRecords[0].source_media_type).toBe('audio');
    expect(h.sentMessages[0].text).toBe(
      '[RD] 🎙️ Heard: "Suresh ne 1500 GPay kiya Abhyanga ka" → Draft RD-2001 (Pending Approval — Owner/Manager react ✅ to confirm or reply /undo)'
    );
  });

  it('blocks UPI screenshot with existing utr_or_ref as hard duplicate without inserting (Rule V3)', async () => {
    const existing = {
      id: 'rec-prev',
      short_code: 'RD-1099',
      utr_or_ref: '412345678901',
      status: 'paid',
    } as LedgerRecord;

    const h = createHarness({
      existingUtrRecords: { '412345678901': existing },
    });

    const res = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-IMG-DUP', 'GPay screenshot'),
      event: makeEvent({
        waMessageId: 'WA-IMG-DUP',
        messageType: 'image',
        mediaMimeType: 'image/jpeg',
        bodyText: 'GPay screenshot',
        waMessage: {} as WAMessage,
      }),
    });

    await h.outboundQueue.drain(500);

    expect(res).toEqual({ handled: true, reason: 'hard_duplicate_utr' });
    expect(h.createdRecords).toHaveLength(0);
    expect(h.sentMessages[0].text).toBe(
      '[RD] ⚠️ Duplicate UPI skipped — UTR 412345678901 was already logged as RD-1099.'
    );
  });

  it('creates pending_clarifications prompt for soft duplicate (same amount + entity within 10 mins, no UTR)', async () => {
    const recentSimilar = {
      id: 'rec-sim',
      short_code: 'RD-1088',
      amount_inr: 1500,
      party_name: 'Suresh Nair',
      status: 'paid',
    } as LedgerRecord;

    const h = createHarness({ recentSimilarRecord: recentSimilar });

    const res = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-SOFT-DUP', 'Suresh Nair paid 1500'),
      event: makeEvent({
        waMessageId: 'WA-SOFT-DUP',
        bodyText: 'Suresh Nair paid 1500',
      }),
    });

    await h.outboundQueue.drain(500);

    expect(res).toEqual({
      handled: true,
      reason: 'soft_duplicate_clarification',
    });
    expect(h.createdRecords).toHaveLength(0);
    expect(h.clarifications).toHaveLength(1);
    expect(h.sentMessages[0].text).toContain('Looks similar to RD-1088');
  });

  it('triggers disambiguation for ambiguous single-token name and resolves on follow-up reply', async () => {
    const h = createHarness({
      matchingEntityNames: ['Ramesh Kumar', 'Ramesh Reddy'],
      gemini: {
        extractFromText: vi.fn().mockResolvedValue({
          is_actionable: true,
          record_type: 'due',
          status_hint: 'pending',
          entity_name: 'Ramesh',
          amount: 800,
          payment_mode: null,
          utr_or_ref: null,
          due_date_iso: '2026-12-31T10:00:00+05:30',
          assignee_name: null,
          notes: 'Panchakarma balance',
          transcript: null,
          confidence: 0.9,
          clarification_question: null,
          reason: 'Patient due',
        }),
      },
    });

    // Step 1: Ambiguous message
    const firstRes = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-AMB-1', 'Ramesh ka 800 baaki hai'),
      event: makeEvent({
        waMessageId: 'WA-AMB-1',
        bodyText: 'Ramesh ka 800 baaki hai',
      }),
    });

    // Let first outbound message send so bot_prompt_message_id is saved
    await new Promise((r) => setTimeout(r, 20));

    expect(firstRes).toEqual({ handled: true, reason: 'pending_clarification' });
    expect(h.clarifications).toHaveLength(1);
    expect(h.clarifications[0].bot_prompt_message_id).toBe('BOT-MSG-1');
    expect(h.sentMessages[0].text).toBe(
      '[RD] Which Ramesh is this — Ramesh Kumar or Ramesh Reddy? (Reply directly to this message)'
    );

    // Step 2: Follow-up reply resolving disambiguation without calling Gemini again
    const secondRes = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-AMB-2', 'Ramesh Kumar'),
      event: makeEvent({
        waMessageId: 'WA-AMB-2',
        bodyText: 'Ramesh Kumar',
        quotedWaMessageId: 'BOT-MSG-1',
      }),
    });

    await h.outboundQueue.drain(500);

    expect(secondRes).toEqual({ handled: true, reason: 'clarification_resolved' });
    expect(h.geminiMock.extractFromText).toHaveBeenCalledTimes(1);
    expect(h.createdRecords).toHaveLength(1);
    expect(h.createdRecords[0].party_name).toBe('Ramesh Kumar');
    expect(h.createdRecords[0].status).toBe('draft_pending_approval');
    expect(h.clarifications[0].status).toBe('resolved');
    expect(h.sentMessages[1].text).toContain('[RD] 🧾 Draft RD-2001:');
    expect(h.sentMessages[1].text).toContain('Pending Approval');
  });

  it('queues low-confidence (0.35) silently to ai_review_queue and ignores chatter (0.08)', async () => {
    const h = createHarness({
      gemini: {
        extractFromText: vi
          .fn()
          .mockResolvedValueOnce({
            is_actionable: false,
            record_type: 'stock',
            status_hint: 'open',
            entity_name: null,
            amount: null,
            payment_mode: null,
            utr_or_ref: null,
            due_date_iso: null,
            assignee_name: null,
            notes: 'Shayad churna kam hai check karna padega',
            transcript: null,
            confidence: 0.35,
            clarification_question: null,
            reason: 'Uncertain stock mention',
          })
          .mockResolvedValueOnce({
            is_actionable: false,
            record_type: 'none',
            status_hint: 'open',
            entity_name: null,
            amount: null,
            payment_mode: null,
            utr_or_ref: null,
            due_date_iso: null,
            assignee_name: null,
            notes: null,
            transcript: null,
            confidence: 0.08,
            clarification_question: null,
            reason: 'Greeting / social chatter',
          }),
      },
    });

    const lowRes = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-LOW-1', 'Shayad churna kam hai'),
      event: makeEvent({
        waMessageId: 'WA-LOW-1',
        bodyText: 'Shayad churna kam hai',
      }),
    });

    const chatterRes = await h.orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRawMessage('WA-CHAT-1', 'Good morning ji'),
      event: makeEvent({
        waMessageId: 'WA-CHAT-1',
        bodyText: 'Good morning ji',
      }),
    });

    await h.outboundQueue.drain(500);

    expect(lowRes).toEqual({ handled: true, reason: 'queued_for_ai_review' });
    expect(h.reviewQueue).toHaveLength(1);
    expect(h.reviewQueue[0].confidence).toBe(0.35);

    expect(chatterRes).toEqual({
      handled: false,
      reason: 'social_chatter_ignored',
    });
    expect(h.sentMessages).toHaveLength(0);
    expect(h.createdRecords).toHaveLength(0);
  });

  it('is a clean no-op with zero Gemini calls when org.modules.ai_brain is false', async () => {
    const h = createHarness();
    const disabledOrg: Organization = {
      ...baseOrg,
      modules: { ...baseOrg.modules, ai_brain: false },
    };

    registerModule1Hook((ctx) => h.orchestrator.handleUnmatched(ctx));

    try {
      const res = await onUnmatchedMessage(
        {
          org: disabledOrg,
          staff: staffUser,
          rawMessage: makeRawMessage('WA-OFF-1', 'Ramesh paid 500'),
          event: makeEvent({
            waMessageId: 'WA-OFF-1',
            bodyText: 'Ramesh paid 500',
          }),
        },
        silentLogger
      );

      expect(res).toEqual({
        handled: false,
        reason: 'module_1_ai_brain_disabled',
      });
      expect(h.geminiMock.extractFromText).not.toHaveBeenCalled();
    } finally {
      registerModule1Hook(null);
    }
  });
});
