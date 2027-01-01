import { describe, expect, it, vi } from 'vitest';
import type { WAMessage } from '@whiskeysockets/baileys';
import pino from 'pino';
import type {
  AIExtractionResult,
  LedgerRecord,
  Organization,
  PendingClarification,
  RawMessage,
  StaffMember,
} from '@rasayani/shared/types';
import { BrainOrchestrator } from '../ai/brainOrchestrator.js';
import { tryResolvePendingClarification } from '../ai/clarificationHandler.js';
import type { GeminiExtractor } from '../ai/geminiClient.js';
import type { SupabaseRepo } from '../db/supabase.js';
import { DlqWorker } from '../reliability/dlqWorker.js';
import { handleEmojiReaction } from '../router/emojiHandler.js';
import { DomainEventBus } from '../stateMachine/eventBus.js';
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
  owner_group_jid: '120363000000000002@g.us',
  ops_group_jids: ['120363000000000001@g.us'],
  patient_group_jids: ['120363000000000099@g.us'],
  modules: {
    core: true,
    ai_brain: true,
    digests: true,
    cross_group: true,
    erp_bus: false,
    voice_ocr: false,
    reminders: false,
    analytics: false,
  },
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const staffUser: StaffMember = {
  id: 'staff-1',
  org_id: baseOrg.id,
  display_name: 'Front Desk',
  phone_e164: '919000000003',
  jid: '919000000003@s.whatsapp.net',
  lid: null,
  role: 'staff',
  is_active: true,
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const ownerUser: StaffMember = {
  ...staffUser,
  id: 'owner-1',
  display_name: 'Dr. Owner',
  phone_e164: '919000000001',
  jid: '919000000001@s.whatsapp.net',
  role: 'owner',
};

const managerUser: StaffMember = {
  ...staffUser,
  id: 'mgr-1',
  display_name: 'Clinic Manager',
  phone_e164: '919000000002',
  jid: '919000000002@s.whatsapp.net',
  role: 'manager',
};

function makeRaw(waMessageId: string, bodyText: string | null): RawMessage {
  return {
    id: `raw-${waMessageId}`,
    org_id: baseOrg.id,
    wa_message_id: waMessageId,
    chat_jid: '120363000000000001@g.us',
    sender_jid: staffUser.jid!,
    sender_phone: staffUser.phone_e164,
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
    waMessageId: 'WA-H-1',
    chatJid: '120363000000000001@g.us',
    senderJid: staffUser.jid!,
    senderPhone: staffUser.phone_e164,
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

describe('Update 1 Hardening', () => {
  it('saves Hinglish text, voice note, and UPI screenshot payments ALL as draft_pending_approval without emitting payment.logged', async () => {
    const createdRecords: LedgerRecord[] = [];
    const emittedEvents: string[] = [];
    const sentTexts: string[] = [];
    let seq = 3001;

    const baseExtraction: AIExtractionResult = {
      is_actionable: true,
      record_type: 'payment',
      status_hint: 'paid',
      entity_name: 'Preeti Sharma',
      amount: 2500,
      payment_mode: 'UPI',
      utr_or_ref: null,
      due_date_iso: null,
      assignee_name: null,
      notes: 'Abhyanga consultation +91 98765 43210',
      transcript: null,
      confidence: 0.96,
      clarification_question: null,
      reason: 'High-confidence payment',
    };

    const repoMock = {
      updateRawMessageStatus: vi.fn().mockResolvedValue(undefined),
      findRecordByUtr: vi.fn().mockResolvedValue(null),
      findRecentSimilarRecord: vi.fn().mockResolvedValue(null),
      findMatchingEntityNames: vi.fn().mockResolvedValue([]),
      findActiveClarification: vi.fn().mockResolvedValue(null),
      createLedgerRecord: vi.fn().mockImplementation(async (input) => {
        const rec: LedgerRecord = {
          id: `rec-${seq}`,
          short_code: `RD-${seq++}`,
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
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        sentTexts.push(task.text);
        return `BOT-${sentTexts.length}`;
      },
      logger: silentLogger,
    });

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const eventBus = new DomainEventBus(silentLogger);
    eventBus.subscribe((ev) => {
      emittedEvents.push(ev.type);
    });

    const geminiMock: GeminiExtractor = {
      extractFromText: vi.fn().mockResolvedValue(baseExtraction),
      extractFromAudio: vi.fn().mockResolvedValue({
        ...baseExtraction,
        transcript: 'Preeti Sharma ne 2500 UPI kiya',
      }),
      extractFromImage: vi.fn().mockResolvedValue({
        ...baseExtraction,
        utr_or_ref: '436512890123',
      }),
    };

    const orchestrator = new BrainOrchestrator({
      repo: repoMock,
      outboundQueue,
      dlqWorker,
      geminiClient: geminiMock,
      eventBus,
      downloadMediaFn: vi.fn().mockResolvedValue(Buffer.from('media')),
      logger: silentLogger,
    });

    await orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRaw('WA-T', 'Preeti Sharma paid 2500'),
      event: makeEvent({
        waMessageId: 'WA-T',
        bodyText: 'Preeti Sharma paid 2500',
      }),
    });

    await orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRaw('WA-A', null),
      event: makeEvent({
        waMessageId: 'WA-A',
        messageType: 'audio',
        mediaSeconds: 15,
        mediaMimeType: 'audio/ogg',
        waMessage: {} as WAMessage,
      }),
    });

    await orchestrator.handleUnmatched({
      org: baseOrg,
      staff: staffUser,
      rawMessage: makeRaw('WA-I', 'GPay receipt'),
      event: makeEvent({
        waMessageId: 'WA-I',
        messageType: 'image',
        mediaMimeType: 'image/jpeg',
        bodyText: 'GPay receipt',
        waMessage: {} as WAMessage,
      }),
    });

    await outboundQueue.drain(500);

    expect(createdRecords).toHaveLength(3);
    for (const rec of createdRecords) {
      expect(rec.status).toBe('draft_pending_approval');
    }
    expect(emittedEvents).toEqual([]);
    expect(sentTexts[0]).toContain('Draft RD-3001');
    expect(sentTexts[0]).toContain('Pending Approval');
    expect(sentTexts[0]).toContain('(Preeti)');
    expect(sentTexts[0]).not.toContain('Sharma');
    expect(sentTexts[1]).toContain('🎙️ Heard:');
    expect(sentTexts[1]).toContain('Draft RD-3002 (Pending Approval');
    expect(sentTexts[2]).toContain('UTR 436512890123');
    expect(sentTexts[2]).toContain('Draft RD-3003');
  });

  it('rejects staff ✅ on financial drafts, allows owner/manager ✅ to approve_draft & emit payment.logged', async () => {
    const draftRecord: LedgerRecord = {
      id: 'rec-draft-1',
      short_code: 'RD-3050',
      org_id: baseOrg.id,
      record_type: 'payment',
      status: 'draft_pending_approval',
      amount_inr: 2500,
      currency: 'INR',
      party_name: 'Preeti Sharma',
      party_phone: null,
      description: 'Abhyanga UPI',
      category: null,
      due_at: null,
      source_channel: 'ai_brain',
      source_chat_jid: baseOrg.ops_group_jids[0],
      source_wa_message_id: 'WA-ORIG-1',
      created_by_phone: staffUser.phone_e164,
      created_by_role: 'staff',
      utr_or_ref: '436512890123',
      ai_confidence: 0.95,
      transcript: null,
      source_media_type: 'image',
      metadata: {},
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const auditActions: string[] = [];
    const emitted: string[] = [];
    const sentTexts: string[] = [];

    const repoMock = {
      findRecordByWaMessageId: vi.fn().mockResolvedValue(draftRecord),
      getRawMessageByWaId: vi.fn().mockResolvedValue(null),
      updateLedgerRecord: vi.fn().mockImplementation(async (rec, patch, action) => {
        auditActions.push(action);
        Object.assign(rec, patch);
        return { ...rec };
      }),
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        sentTexts.push(task.text);
        return `BOT-${sentTexts.length}`;
      },
      logger: silentLogger,
    });

    const eventBus = new DomainEventBus(silentLogger);
    eventBus.subscribe((ev) => {
      emitted.push(ev.type);
    });

    const reactionEvt = makeEvent({
      waMessageId: 'WA-REACT-1',
      messageType: 'reaction',
      reactionEmoji: '✅',
      targetWaMessageId: 'WA-ORIG-1',
    });

    // 1. Staff tries to approve -> rejected
    await handleEmojiReaction(
      { repo: repoMock, outboundQueue, botReplyPrefix: '[RD]', eventBus },
      {
        org: baseOrg,
        staff: staffUser,
        event: reactionEvt,
        parsed: { kind: 'emoji_reaction', emoji: '✅', intent: 'mark_done_or_paid' },
      }
    );

    expect(draftRecord.status).toBe('draft_pending_approval');
    expect(emitted).toEqual([]);
    expect(auditActions).toEqual([]);

    // 2. Owner approves -> promoted to paid, audit logged approve_draft, payment.logged emitted
    await handleEmojiReaction(
      { repo: repoMock, outboundQueue, botReplyPrefix: '[RD]', eventBus },
      {
        org: baseOrg,
        staff: ownerUser,
        event: { ...reactionEvt, senderJid: ownerUser.jid!, senderPhone: ownerUser.phone_e164 },
        parsed: { kind: 'emoji_reaction', emoji: '✅', intent: 'mark_done_or_paid' },
      }
    );

    // 3. Manager approval on a second due draft -> promoted to 'open'
    const dueDraft: LedgerRecord = {
      ...draftRecord,
      id: 'rec-draft-2',
      short_code: 'RD-3051',
      record_type: 'due',
      status: 'draft_pending_approval',
    };
    (repoMock.findRecordByWaMessageId as ReturnType<typeof vi.fn>).mockResolvedValueOnce(dueDraft);

    await handleEmojiReaction(
      { repo: repoMock, outboundQueue, botReplyPrefix: '[RD]', eventBus },
      {
        org: baseOrg,
        staff: managerUser,
        event: { ...reactionEvt, senderJid: managerUser.jid!, senderPhone: managerUser.phone_e164 },
        parsed: { kind: 'emoji_reaction', emoji: '✅', intent: 'mark_done_or_paid' },
      }
    );

    await outboundQueue.drain(500);

    expect(sentTexts[0]).toBe(
      '[RD] ⚠️ Only Owner/Manager can approve financial drafts (RD-3050).'
    );
    expect(draftRecord.status).toBe('paid');
    expect(dueDraft.status).toBe('open');
    expect(auditActions).toEqual(['approve_draft', 'approve_draft']);
    expect(emitted).toEqual(['payment.logged']);
    expect(sentTexts[1]).toBe(
      '[RD] ✅ Approved RD-3050 — confirmed in clinic ledger.'
    );
    expect(sentTexts[2]).toBe(
      '[RD] ✅ Approved RD-3051 — confirmed in clinic ledger.'
    );
  });

  it('enforces strict quoted-reply lock in group chats (ignores unquoted same-sender messages)', async () => {
    const activeClarification: PendingClarification = {
      id: 'clar-lock-1',
      org_id: baseOrg.id,
      group_jid: baseOrg.ops_group_jids[0],
      sender_phone: staffUser.phone_e164,
      source_message_id: 'WA-SRC-1',
      bot_prompt_message_id: 'BOT-PROMPT-99',
      draft_payload: {
        is_actionable: true,
        record_type: 'payment',
        status_hint: 'paid',
        entity_name: 'Ramesh',
        amount: 800,
        payment_mode: 'UPI',
        utr_or_ref: null,
        due_date_iso: null,
        assignee_name: null,
        notes: null,
        transcript: null,
        confidence: 0.72,
        clarification_question: null,
        reason: 'Ambiguous name',
        _disambiguation_candidates: ['Ramesh Kumar', 'Ramesh Reddy'],
      },
      question_text: '[RD] Which Ramesh is this?',
      status: 'waiting',
      expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      created_at: new Date().toISOString(),
    };

    const created: LedgerRecord[] = [];
    const repoMock = {
      findActiveClarification: vi.fn().mockImplementation(async ({ isGroup, quotedBotMessageId }) => {
        if (isGroup) {
          return quotedBotMessageId === activeClarification.bot_prompt_message_id
            ? activeClarification
            : null;
        }
        return activeClarification;
      }),
      createLedgerRecord: vi.fn().mockImplementation(async (input) => {
        const rec = { ...input, id: 'rec-new', short_code: 'RD-3099' } as LedgerRecord;
        created.push(rec);
        return rec;
      }),
      updateClarificationStatus: vi.fn().mockResolvedValue(undefined),
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async () => 'BOT-REPLY',
      logger: silentLogger,
    });

    // 1. Unquoted message from same sender in GROUP -> MUST NOT match
    const unquoted = await tryResolvePendingClarification(
      { repo: repoMock, outboundQueue },
      {
        org: baseOrg,
        staff: staffUser,
        event: makeEvent({
          waMessageId: 'WA-NOISE',
          isGroup: true,
          bodyText: 'Ramesh Kumar',
          quotedWaMessageId: null,
        }),
      }
    );
    expect(unquoted).toBe(false);
    expect(created).toHaveLength(0);

    // 2. Quoted reply to a DIFFERENT message in GROUP -> MUST NOT match
    const wrongQuote = await tryResolvePendingClarification(
      { repo: repoMock, outboundQueue },
      {
        org: baseOrg,
        staff: staffUser,
        event: makeEvent({
          waMessageId: 'WA-WRONG-QUOTE',
          isGroup: true,
          bodyText: 'Ramesh Kumar',
          quotedWaMessageId: 'SOME-OTHER-MSG',
        }),
      }
    );
    expect(wrongQuote).toBe(false);
    expect(created).toHaveLength(0);

    // 3. Explicitly quoted reply to bot prompt -> resolves cleanly as draft
    const validQuote = await tryResolvePendingClarification(
      { repo: repoMock, outboundQueue },
      {
        org: baseOrg,
        staff: staffUser,
        event: makeEvent({
          waMessageId: 'WA-VALID-QUOTE',
          isGroup: true,
          bodyText: 'Ramesh Kumar',
          quotedWaMessageId: 'BOT-PROMPT-99',
        }),
      }
    );
    await outboundQueue.drain(500);

    expect(validQuote).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0].party_name).toBe('Ramesh Kumar');
    expect(created[0].status).toBe('draft_pending_approval');
  });
});
