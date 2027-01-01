import { describe, expect, it, vi } from 'vitest';
import type { WAMessage } from '@whiskeysockets/baileys';
import pino from 'pino';
import type {
  FailedEvent,
  LedgerRecord,
  Organization,
  RawMessage,
  StaffMember,
} from '@rasayani/shared/types';
import { evaluateLoopGuard } from '../whatsapp/loopGuard.js';
import { extractWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue } from '../whatsapp/outboundQueue.js';
import { evaluateAccess } from '../router/roleGuard.js';
import { computeBackoffMs, DlqWorker } from '../reliability/dlqWorker.js';
import { onUnmatchedMessage } from '../hooks/onUnmatchedMessage.js';
import { IngressRouter } from '../router/index.js';
import type { SupabaseRepo } from '../db/supabase.js';

const silentLogger = pino({ level: 'silent' });

const mockOrg: Organization = {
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
    ai_brain: false,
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

const ownerUser: StaffMember = {
  ...staffUser,
  id: 'owner-1',
  display_name: 'Dr. Owner',
  phone_e164: '919000000001',
  jid: '919000000001@s.whatsapp.net',
  role: 'owner',
};

describe('loopGuard', () => {
  it('ignores fromMe, assistant_jid, and bot prefixes', () => {
    expect(
      evaluateLoopGuard({
        fromMe: true,
        senderJid: '919000000003@s.whatsapp.net',
        assistantJid: mockOrg.assistant_jid,
        text: '/paid 500',
        botReplyPrefix: '[Rasayani Desk]',
      }).shouldIgnore
    ).toBe(true);

    expect(
      evaluateLoopGuard({
        fromMe: false,
        senderJid: '919999999999:12@s.whatsapp.net',
        assistantJid: mockOrg.assistant_jid,
        text: 'hello',
        botReplyPrefix: '[Rasayani Desk]',
      }).shouldIgnore
    ).toBe(true);

    expect(
      evaluateLoopGuard({
        fromMe: false,
        senderJid: '919000000003@s.whatsapp.net',
        assistantJid: mockOrg.assistant_jid,
        text: '[Rasayani Desk] ✅ Logged RD-1001',
        botReplyPrefix: '[Rasayani Desk]',
      }).shouldIgnore
    ).toBe(true);

    expect(
      evaluateLoopGuard({
        fromMe: false,
        senderJid: '919000000003@s.whatsapp.net',
        assistantJid: mockOrg.assistant_jid,
        text: '/paid 500 Ramesh',
        botReplyPrefix: '[Rasayani Desk]',
      }).shouldIgnore
    ).toBe(false);
  });
});

describe('extractor', () => {
  it('unwraps nested ephemeral/viewOnce text, quoted text, and resolves @lid via alt JID', async () => {
    const persistLidMapping = vi.fn().mockResolvedValue(undefined);
    const msg = {
      key: {
        remoteJid: '120363000000000001@g.us',
        id: 'WA-MSG-1',
        participant: '1234567890@lid',
        participantAlt: '919000000003@s.whatsapp.net',
        fromMe: false,
      },
      message: {
        ephemeralMessage: {
          message: {
            viewOnceMessageV2: {
              message: {
                extendedTextMessage: {
                  text: '/paid 1200',
                  contextInfo: {
                    stanzaId: 'WA-QUOTED-0',
                    quotedMessage: {
                      conversation: 'Ramesh panchakarma ₹1200',
                    },
                  },
                },
              },
            },
          },
        },
      },
    } as unknown as WAMessage;

    const extracted = await extractWhatsAppEvent(msg, {
      getCachedPhoneJid: () => undefined,
      resolveLidFromDb: async () => null,
      persistLidMapping,
    });

    expect(extracted?.bodyText).toBe('/paid 1200');
    expect(extracted?.quotedWaMessageId).toBe('WA-QUOTED-0');
    expect(extracted?.quotedText).toBe('Ramesh panchakarma ₹1200');
    expect(extracted?.senderPhone).toBe('919000000003');
    expect(persistLidMapping).toHaveBeenCalledWith(
      '1234567890@lid',
      '919000000003@s.whatsapp.net',
      '919000000003'
    );
  });
});

describe('outboundQueue', () => {
  it('dispatches strictly FIFO with 1500-3000ms jitter and routes errors to DLQ', async () => {
    const sent: string[] = [];
    const delays: number[] = [];
    const failed: string[] = [];

    const queue = new OutboundQueue({
      minJitterMs: 1500,
      maxJitterMs: 3000,
      logger: silentLogger,
      randomFn: () => 0.5,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
      sendFn: async (task) => {
        if (task.text === 'FAIL') throw new Error('Network timeout');
        sent.push(task.text);
      },
      onSendFailure: async (task) => {
        failed.push(task.text);
      },
    });

    queue.enqueue({ orgId: 'org_rasayani_hyd', chatJid: 'a', text: '1' });
    queue.enqueue({ orgId: 'org_rasayani_hyd', chatJid: 'a', text: 'FAIL' });
    queue.enqueue({ orgId: 'org_rasayani_hyd', chatJid: 'a', text: '2' });

    await queue.drain(1000);

    expect(sent).toEqual(['1', '2']);
    expect(failed).toEqual(['FAIL']);
    expect(delays).toHaveLength(3);
    for (const d of delays) {
      expect(d).toBeGreaterThanOrEqual(1500);
      expect(d).toBeLessThanOrEqual(3000);
    }
  });
});

describe('roleGuard', () => {
  it('blocks all internal ledger ops in patient groups', () => {
    const decision = evaluateAccess({
      org: mockOrg,
      chatJid: '120363000000000099@g.us',
      isGroup: true,
      staff: ownerUser,
      action: 'read_today',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.suppressReply).toBe(true);
    expect(decision.reason).toBe('patient_group_privacy_guard');
  });

  it('prevents staff from voiding someone else record while allowing owner', () => {
    const otherRecord = {
      id: 'rec-1',
      created_by_phone: '919000000002',
    } as LedgerRecord;

    const staffDecision = evaluateAccess({
      org: mockOrg,
      chatJid: '120363000000000001@g.us',
      isGroup: true,
      staff: staffUser,
      action: 'void_record',
      targetRecord: otherRecord,
    });
    expect(staffDecision.allowed).toBe(false);
    expect(staffDecision.suppressReply).toBe(false);

    const ownerDecision = evaluateAccess({
      org: mockOrg,
      chatJid: '120363000000000001@g.us',
      isGroup: true,
      staff: ownerUser,
      action: 'void_record',
      targetRecord: otherRecord,
    });
    expect(ownerDecision.allowed).toBe(true);
  });
});

describe('dlqWorker', () => {
  it('uses 5s / 15s / 45s exponential backoff and marks dead after 3 retries', async () => {
    expect(computeBackoffMs(0)).toBe(5000);
    expect(computeBackoffMs(1)).toBe(15000);
    expect(computeBackoffMs(2)).toBe(45000);

    const fakeEvent: FailedEvent = {
      id: 'fe-1',
      org_id: 'org_rasayani_hyd',
      event_type: 'outbound_reply',
      payload: { chatJid: 'x', text: 'hi', orgId: 'org_rasayani_hyd' },
      error_message: 'init',
      retry_count: 2,
      max_retries: 3,
      next_retry_at: new Date(Date.now() - 1000).toISOString(),
      status: 'pending',
      last_error_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const markDead = vi.fn().mockResolvedValue(undefined);
    const repoMock = {
      fetchDueFailedEvents: vi.fn().mockResolvedValue([fakeEvent]),
      markFailedEventProcessing: vi.fn().mockResolvedValue(true),
      markFailedEventDead: markDead,
    } as unknown as SupabaseRepo;

    const worker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {
        outbound_reply: async () => {
          throw new Error('Still down');
        },
      },
    });

    await worker.processDueEvents();
    expect(markDead).toHaveBeenCalledWith('fe-1', 3, 'Still down');
  });
});

describe('onUnmatchedMessage & IngressRouter', () => {
  it('returns disabled reason when org.modules.ai_brain is false', async () => {
    const res = await onUnmatchedMessage(
      {
        org: mockOrg,
        staff: staffUser,
        rawMessage: { id: 'raw-1' } as RawMessage,
        event: { waMessageId: 'wa-1' } as never,
      },
      silentLogger
    );
    expect(res).toEqual({
      handled: false,
      reason: 'module_1_ai_brain_disabled',
    });
  });

  it('routes /paid command end-to-end and enqueues confirmation reply', async () => {
    const createdRecords: LedgerRecord[] = [];
    const statusUpdates: Array<{ id: string; status: string }> = [];

    const repoMock = {
      getOrganization: vi.fn().mockResolvedValue(mockOrg),
      insertRawMessage: vi.fn().mockResolvedValue({
        row: { id: 'raw-100', processing_status: 'received' },
        duplicate: false,
      }),
      getStaffMember: vi.fn().mockResolvedValue(staffUser),
      createLedgerRecord: vi.fn().mockImplementation(async (input) => {
        const rec: LedgerRecord = {
          id: 'rec-100',
          short_code: 'RD-1001',
          org_id: input.org_id,
          record_type: input.record_type,
          status: input.status,
          amount_inr: input.amount_inr,
          currency: 'INR',
          party_name: input.party_name,
          party_phone: null,
          description: input.description,
          category: null,
          due_at: null,
          source_channel: input.source_channel,
          source_chat_jid: input.source_chat_jid,
          source_wa_message_id: input.source_wa_message_id,
          created_by_phone: input.created_by_phone,
          created_by_role: input.created_by_role,
          utr_or_ref: null,
          ai_confidence: null,
          transcript: null,
          source_media_type: null,
          metadata: {},
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        createdRecords.push(rec);
        return rec;
      }),
      updateRawMessageStatus: vi.fn().mockImplementation(async (id, status) => {
        statusUpdates.push({ id, status });
      }),
    } as unknown as SupabaseRepo;

    const sentReplies: string[] = [];
    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        sentReplies.push(task.text);
      },
      logger: silentLogger,
    });

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const router = new IngressRouter({
      config: {
        supabaseUrl: 'https://example.supabase.co',
        supabaseServiceRoleKey: 'key',
        orgId: 'org_rasayani_hyd',
        timezone: 'Asia/Kolkata',
        waAuthDir: './.baileys_auth',
        logLevel: 'silent',
        botReplyPrefix: '[Rasayani Desk]',
        disconnectAlertMs: 60000,
        dlqPollIntervalMs: 5000,
        queueMinJitterMs: 1500,
        queueMaxJitterMs: 3000,
        adminAlertWebhookUrl: null,
        geminiApiKey: null,
        geminiModel: 'gemini-2.5-flash',
      },
      repo: repoMock,
      outboundQueue,
      dlqWorker,
      logger: silentLogger,
    });

    await router.routeExtractedEvent({
      waMessageId: 'WA-PAID-1',
      chatJid: '120363000000000001@g.us',
      senderJid: '919000000003@s.whatsapp.net',
      senderPhone: '919000000003',
      isGroup: true,
      fromMe: false,
      messageType: 'text',
      bodyText: '/paid 1500 Ramesh - consultation',
      quotedWaMessageId: null,
      quotedText: null,
      reactionEmoji: null,
      targetWaMessageId: null,
      rawPayload: {},
    });

    await outboundQueue.drain(500);

    expect(createdRecords).toHaveLength(1);
    expect(createdRecords[0].short_code).toBe('RD-1001');
    expect(createdRecords[0].amount_inr).toBe(1500);
    expect(statusUpdates).toEqual([{ id: 'raw-100', status: 'matched_core' }]);
    expect(sentReplies[0]).toContain('RD-1001');
    expect(sentReplies[0]).toContain('1,500');
  });
});
