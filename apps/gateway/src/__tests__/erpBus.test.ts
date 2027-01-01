import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type {
  LedgerRecord,
  Organization,
  OutboundApiRequest,
  WebhookDelivery,
  WebhookEndpoint,
} from '@rasayani/shared/types';
import { verifyWebhookSignature } from '@rasayani/shared/webhooks';
import type { SupabaseRepo } from '../db/supabase.js';
import { OutboundApiPoller } from '../erpBus/outboundApiPoller.js';
import {
  WebhookDispatcher,
  type FetchLike,
} from '../erpBus/webhookDispatcher.js';
import { DlqWorker } from '../reliability/dlqWorker.js';
import { DomainEventBus } from '../stateMachine/eventBus.js';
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
    erp_bus: true,
    voice_ocr: false,
    reminders: false,
    analytics: false,
  },
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const samplePayment: LedgerRecord = {
  id: 'rec-pay-1',
  short_code: 'RD-0104',
  org_id: baseOrg.id,
  record_type: 'payment',
  status: 'paid',
  amount_inr: 2500,
  currency: 'INR',
  party_name: 'Ramesh Kumar',
  party_phone: null,
  description: 'Panchakarma consultation',
  category: null,
  due_at: null,
  source_channel: 'emoji_reaction',
  source_chat_jid: '120363000000000001@g.us',
  source_wa_message_id: 'BAE5F29',
  created_by_phone: '919876543210',
  created_by_role: 'staff',
  utr_or_ref: '436512890123',
  ai_confidence: 1.0,
  transcript: null,
  source_media_type: null,
  payment_mode: 'UPI',
  metadata: { emoji: '🧾' },
  created_at: '2026-12-30T02:15:00.000Z',
  updated_at: '2026-12-30T02:15:00.000Z',
};

const sampleEndpoint: WebhookEndpoint = {
  id: 'ep-1',
  org_id: baseOrg.id,
  name: 'n8n Production',
  target_url: 'https://n8n.example.com/webhook/rasayani',
  signing_secret: 'whsec_test_abc123',
  event_filters: ['payment.*', 'stock.*'],
  is_active: true,
  created_at: '2026-12-30T00:00:00.000Z',
};

describe('Module 4 WebhookDispatcher', () => {
  it('delivers signed JSON envelope with X-Rasayani-Signature when erp_bus is true', async () => {
    const deliveries: WebhookDelivery[] = [];
    const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: string }> = [];

    const repoMock = {
      getOrganization: vi.fn().mockResolvedValue(baseOrg),
      getActiveWebhookEndpoints: vi.fn().mockResolvedValue([sampleEndpoint]),
      recordWebhookDelivery: vi.fn().mockImplementation(async (input) => {
        const del: WebhookDelivery = {
          id: `del-${deliveries.length + 1}`,
          ...input,
          created_at: new Date().toISOString(),
        };
        deliveries.push(del);
        return del;
      }),
    } as unknown as SupabaseRepo;

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const fetchMock: FetchLike = async (url, init) => {
      capturedRequests.push({
        url,
        headers: init.headers as Record<string, string>,
        body: String(init.body),
      });
      return {
        status: 200,
        ok: true,
        text: async () => '{"received":true}',
      };
    };

    const bus = new DomainEventBus(silentLogger);
    const dispatcher = new WebhookDispatcher({
      repo: repoMock,
      dlqWorker,
      logger: silentLogger,
      fetchFn: fetchMock,
      sleepFn: async () => {},
      retryDelaysMs: [1, 1, 1],
    });
    dispatcher.subscribeToBus(bus);

    await bus.emit({
      type: 'payment.logged',
      orgId: baseOrg.id,
      record: samplePayment,
      sourceGroupJid: '120363000000000001@g.us',
    });

    expect(capturedRequests).toHaveLength(1);
    const req = capturedRequests[0];
    expect(req.url).toBe(sampleEndpoint.target_url);
    expect(req.headers['X-Rasayani-Event']).toBe('payment.logged');
    expect(
      verifyWebhookSignature(
        req.body,
        sampleEndpoint.signing_secret,
        req.headers['X-Rasayani-Signature']
      )
    ).toBe(true);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].status).toBe('delivered');
    expect(deliveries[0].http_status).toBe(200);
  });

  it('skips webhook delivery completely when org.modules.erp_bus is false', async () => {
    const disabledOrg: Organization = {
      ...baseOrg,
      modules: { ...baseOrg.modules, erp_bus: false },
    };

    const fetchMock = vi.fn() as unknown as FetchLike;
    const repoMock = {
      getOrganization: vi.fn().mockResolvedValue(disabledOrg),
      getActiveWebhookEndpoints: vi.fn(),
    } as unknown as SupabaseRepo;

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const dispatcher = new WebhookDispatcher({
      repo: repoMock,
      dlqWorker,
      logger: silentLogger,
      fetchFn: fetchMock,
    });

    const res = await dispatcher.handleDomainEvent({
      type: 'payment.logged',
      orgId: disabledOrg.id,
      record: samplePayment,
      sourceGroupJid: '120363000000000001@g.us',
    });

    expect(res).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries 3 times on HTTP 500, logs failed delivery, and enqueues to DLQ', async () => {
    const deliveries: WebhookDelivery[] = [];
    const dlqEnqueues: unknown[] = [];

    const repoMock = {
      getOrganization: vi.fn().mockResolvedValue(baseOrg),
      getActiveWebhookEndpoints: vi.fn().mockResolvedValue([sampleEndpoint]),
      recordWebhookDelivery: vi.fn().mockImplementation(async (input) => {
        const del: WebhookDelivery = {
          id: `del-${deliveries.length + 1}`,
          ...input,
          created_at: new Date().toISOString(),
        };
        deliveries.push(del);
        return del;
      }),
      enqueueFailedEvent: vi.fn().mockImplementation(async (...args) => {
        dlqEnqueues.push(args);
        return {} as never;
      }),
    } as unknown as SupabaseRepo;

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const fetchMock = vi.fn().mockResolvedValue({
      status: 500,
      ok: false,
      text: async () => 'Internal Server Error',
    }) as unknown as FetchLike;

    const dispatcher = new WebhookDispatcher({
      repo: repoMock,
      dlqWorker,
      logger: silentLogger,
      fetchFn: fetchMock,
      sleepFn: async () => {},
      retryDelaysMs: [1, 1, 1],
    });

    const res = await dispatcher.handleDomainEvent({
      type: 'payment.logged',
      orgId: baseOrg.id,
      record: samplePayment,
      sourceGroupJid: '120363000000000001@g.us',
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res).toHaveLength(1);
    expect(res[0].status).toBe('failed');
    expect(res[0].attempt_count).toBe(3);
    expect(deliveries.map((d) => d.status)).toEqual([
      'retrying',
      'retrying',
      'failed',
    ]);
    expect(dlqEnqueues).toHaveLength(1);
  });
});

describe('Module 4 OutboundApiPoller', () => {
  it('dispatches queued /v1/messages/send rows via FIFO jitter queue and marks sent', async () => {
    const queuedRow: OutboundApiRequest = {
      id: 'api-req-1',
      org_id: baseOrg.id,
      api_key_id: 'key-1',
      target_group_jid: '120363000000000001@g.us',
      message_text: 'Appointment confirmed for 5 PM',
      media_url: null,
      status: 'queued',
      sent_message_id: null,
      error_message: null,
      created_at: new Date().toISOString(),
      sent_at: null,
    };

    const sentLogs: Array<{ id: string; msgId: string | null }> = [];
    const waDispatched: Array<{ chatJid: string; text: string }> = [];

    const repoMock = {
      fetchQueuedOutboundApiRequests: vi
        .fn()
        .mockResolvedValueOnce([queuedRow])
        .mockResolvedValue([]),
      getOrganization: vi.fn().mockResolvedValue(baseOrg),
      markOutboundApiRequestSent: vi
        .fn()
        .mockImplementation(async (id, msgId) => {
          queuedRow.status = 'sent';
          queuedRow.sent_message_id = msgId;
          sentLogs.push({ id, msgId });
        }),
      markOutboundApiRequestFailed: vi.fn(),
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        waDispatched.push({ chatJid: task.chatJid, text: task.text });
        return 'WA-API-OUT-1';
      },
      logger: silentLogger,
    });

    const poller = new OutboundApiPoller({
      repo: repoMock,
      outboundQueue,
      logger: silentLogger,
    });

    const count = await poller.tick();
    await outboundQueue.drain(500);

    expect(count).toBe(1);
    expect(waDispatched).toEqual([
      {
        chatJid: '120363000000000001@g.us',
        text: 'Appointment confirmed for 5 PM',
      },
    ]);
    expect(sentLogs).toEqual([{ id: 'api-req-1', msgId: 'WA-API-OUT-1' }]);
  });

  it('dispatches privacy-safe bridge alerts when ai_receptionist is true even if erp_bus is false (Update 3 fix)', async () => {
    const receptionistOnlyOrg: Organization = {
      ...baseOrg,
      modules: {
        ...baseOrg.modules,
        erp_bus: false,
        ai_receptionist: true,
      },
    };

    const queuedRow: OutboundApiRequest = {
      id: 'bridge-req-1',
      org_id: receptionistOnlyOrg.id,
      api_key_id: null,
      target_group_jid: '120363000000000001@g.us',
      message_text: '[RD] 📩 Booking Request (LD-1001)\n• Name: Preeti',
      media_url: null,
      status: 'queued',
      sent_message_id: null,
      error_message: null,
      created_at: new Date().toISOString(),
      sent_at: null,
    };

    const waDispatched: string[] = [];
    const sentLogs: Array<{ id: string; msgId: string | null }> = [];
    const failedCalls: unknown[] = [];

    const repoMock = {
      fetchQueuedOutboundApiRequests: vi
        .fn()
        .mockResolvedValueOnce([queuedRow])
        .mockResolvedValue([]),
      getOrganization: vi.fn().mockResolvedValue(receptionistOnlyOrg),
      markOutboundApiRequestSent: vi.fn().mockImplementation(async (id, msgId) => {
        sentLogs.push({ id, msgId });
      }),
      markOutboundApiRequestFailed: vi.fn().mockImplementation(async (...args) => {
        failedCalls.push(args);
      }),
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        waDispatched.push(task.text);
        return 'WA-BRIDGE-1';
      },
      logger: silentLogger,
    });

    const poller = new OutboundApiPoller({
      repo: repoMock,
      outboundQueue,
      logger: silentLogger,
    });

    const count = await poller.tick();
    await outboundQueue.drain(500);

    expect(count).toBe(1);
    expect(failedCalls).toHaveLength(0);
    expect(waDispatched).toEqual([queuedRow.message_text]);
    expect(sentLogs).toEqual([{ id: 'bridge-req-1', msgId: 'WA-BRIDGE-1' }]);
  });
});
