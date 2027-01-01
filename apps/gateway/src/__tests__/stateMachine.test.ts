import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type {
  GroupRoutingRule,
  InventoryItem,
  LedgerRecord,
  Organization,
  SlaEscalation,
  StateMachineEvent,
  TherapyConsumable,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import { DlqWorker } from '../reliability/dlqWorker.js';
import {
  DomainEventBus,
  onDomainEventForWebhooks,
} from '../stateMachine/eventBus.js';
import { RoutingEngine } from '../stateMachine/routingEngine.js';
import { SlaWatchdog } from '../stateMachine/slaWatchdog.js';
import { OutboundQueue } from '../whatsapp/outboundQueue.js';

const silentLogger = pino({ level: 'silent' });

const THERAPY_GROUP_JID = '120363000000000010@g.us';
const PHARMACY_GROUP_JID = '120363000000000011@g.us';
const OWNER_GROUP_JID = '120363000000000012@g.us';
const FRONT_DESK_GROUP_JID = '120363000000000001@g.us';

const baseOrg: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda, Hyderabad',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  assistant_jid: '919999999999@s.whatsapp.net',
  admin_alert_jid: '919000000001@s.whatsapp.net',
  owner_group_jid: OWNER_GROUP_JID,
  ops_group_jids: [FRONT_DESK_GROUP_JID],
  patient_group_jids: ['120363000000000099@g.us'],
  modules: {
    core: true,
    ai_brain: true,
    digests: true,
    cross_group: true,
    voice_ocr: false,
    reminders: false,
    analytics: false,
  },
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const defaultRules: GroupRoutingRule[] = [
  {
    id: 'rule-1',
    org_id: baseOrg.id,
    source_group_role: 'front_desk',
    trigger_event: 'booking.confirmed',
    target_group_jid: THERAPY_GROUP_JID,
    action_type: 'post_therapy_checklist',
    config: {},
    is_active: true,
    created_at: '2026-12-30T00:00:00.000Z',
  },
  {
    id: 'rule-2',
    org_id: baseOrg.id,
    source_group_role: 'therapy',
    trigger_event: 'session.completed',
    target_group_jid: PHARMACY_GROUP_JID,
    action_type: 'deduct_pharmacy_stock',
    config: {},
    is_active: true,
    created_at: '2026-12-30T00:00:00.000Z',
  },
  {
    id: 'rule-3',
    org_id: baseOrg.id,
    source_group_role: 'any',
    trigger_event: 'payment.logged',
    target_group_jid: null,
    action_type: 'batch_for_owner_digest',
    config: {},
    is_active: true,
    created_at: '2026-12-30T00:00:00.000Z',
  },
  {
    id: 'rule-4',
    org_id: baseOrg.id,
    source_group_role: 'any',
    trigger_event: 'task.sla_breached',
    target_group_jid: OWNER_GROUP_JID,
    action_type: 'escalate_sla',
    config: { sla_minutes: 30 },
    is_active: true,
    created_at: '2026-12-30T00:00:00.000Z',
  },
];

function makeRecord(overrides: Partial<LedgerRecord>): LedgerRecord {
  return {
    id: 'rec-1',
    short_code: 'RD-4001',
    org_id: baseOrg.id,
    record_type: 'booking',
    status: 'open',
    amount_inr: null,
    currency: 'INR',
    party_name: 'Ramesh Sharma',
    party_phone: null,
    description: 'Abhyanga Room 2',
    category: null,
    due_at: '2026-12-30T08:30:00.000Z',
    source_channel: 'hashtag',
    source_chat_jid: FRONT_DESK_GROUP_JID,
    source_wa_message_id: 'WA-BOOK-1',
    created_by_phone: '919000000003',
    created_by_role: 'staff',
    utr_or_ref: null,
    ai_confidence: null,
    transcript: null,
    source_media_type: null,
    assignee_name: null,
    payment_mode: null,
    is_patient_sensitive: false,
    metadata: {},
    created_at: '2026-12-30T06:00:00.000Z',
    updated_at: '2026-12-30T06:00:00.000Z',
    ...overrides,
  };
}

function createHarness(options?: {
  org?: Organization;
  inventory?: InventoryItem[];
  openSlaRecords?: LedgerRecord[];
}) {
  const org = options?.org ?? baseOrg;
  const inventory: InventoryItem[] = options?.inventory ?? [
    {
      id: 'inv-oil',
      org_id: org.id,
      sku: 'OIL-ABH',
      name: 'Dhanwantharam Thailam (Abhyanga Oil)',
      unit: 'ml',
      current_stock: 300,
      low_stock_threshold: 250,
      updated_at: '2026-12-30T00:00:00.000Z',
    },
    {
      id: 'inv-sheet',
      org_id: org.id,
      sku: 'CON-SHT',
      name: 'Disposable Therapy Sheets',
      unit: 'pcs',
      current_stock: 20,
      low_stock_threshold: 10,
      updated_at: '2026-12-30T00:00:00.000Z',
    },
  ];

  const consumables: TherapyConsumable[] = [
    {
      id: 'tc-1',
      org_id: org.id,
      therapy_keyword: 'abhyanga',
      inventory_item_id: inventory[0].id,
      qty_per_session: 100,
      inventory_item: inventory[0],
    },
    {
      id: 'tc-2',
      org_id: org.id,
      therapy_keyword: 'abhyanga',
      inventory_item_id: inventory[1].id,
      qty_per_session: 1,
      inventory_item: inventory[1],
    },
  ];

  const sentMessages: Array<{ chatJid: string; text: string }> = [];
  const stateEvents: StateMachineEvent[] = [];
  const escalations: SlaEscalation[] = [];
  const auditLogs: Array<Record<string, unknown>> = [];

  const repoMock = {
    getOrganization: vi.fn().mockResolvedValue(org),
    getActiveRoutingRules: vi.fn().mockImplementation(async (_orgId, eventType) => {
      return defaultRules.filter(
        (r) => r.trigger_event === eventType && r.is_active
      );
    }),
    listActiveSlaRules: vi.fn().mockImplementation(async () => {
      return defaultRules.filter(
        (r) => r.trigger_event === 'task.sla_breached' && r.is_active
      );
    }),
    getTherapyConsumablesWithItems: vi.fn().mockResolvedValue(consumables),
    updateInventoryStock: vi.fn().mockImplementation(async (itemId, _orgId, nextStock, audit) => {
      const target = inventory.find((i) => i.id === itemId)!;
      target.current_stock = nextStock;
      auditLogs.push({ action: 'stock_deduct', itemId, nextStock, audit });
      return target;
    }),
    findBreachedSlaRecords: vi.fn().mockImplementation(async (_orgId, cutoffIso) => {
      const cutoffMs = new Date(cutoffIso).getTime();
      return (options?.openSlaRecords ?? []).filter(
        (r) =>
          new Date(r.created_at).getTime() <= cutoffMs &&
          !escalations.some((e) => e.record_id === r.id)
      );
    }),
    createSlaEscalation: vi.fn().mockImplementation(async (input) => {
      if (escalations.some((e) => e.org_id === input.org_id && e.record_id === input.record_id)) {
        return null;
      }
      const esc: SlaEscalation = {
        id: `esc-${escalations.length + 1}`,
        org_id: input.org_id,
        record_id: input.record_id,
        short_code: input.short_code,
        age_minutes: input.age_minutes,
        target_jid: input.target_jid,
        sent_message_id: null,
        escalated_at: new Date().toISOString(),
      };
      escalations.push(esc);
      return esc;
    }),
    updateSlaEscalationSentMessageId: vi.fn().mockImplementation(async (id, msgId) => {
      const found = escalations.find((e) => e.id === id);
      if (found) found.sent_message_id = msgId;
    }),
    logStateMachineEvent: vi.fn().mockImplementation(async (input) => {
      const ev: StateMachineEvent = {
        id: `sme-${stateEvents.length + 1}`,
        ...input,
        details: input.details ?? {},
        created_at: new Date().toISOString(),
      };
      stateEvents.push(ev);
      return ev;
    }),
    writeAuditLog: vi.fn().mockImplementation(async (entry) => {
      auditLogs.push(entry);
    }),
  } as unknown as SupabaseRepo;

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    sendFn: async (task) => {
      sentMessages.push({ chatJid: task.chatJid, text: task.text });
      return `WA-OUT-${sentMessages.length}`;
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
  const routingEngine = new RoutingEngine({
    repo: repoMock,
    outboundQueue,
    dlqWorker,
    logger: silentLogger,
  });
  eventBus.subscribe((ev) => routingEngine.handleEvent(ev));

  const slaWatchdog = new SlaWatchdog({
    repo: repoMock,
    outboundQueue,
    dlqWorker,
    eventBus,
    logger: silentLogger,
  });

  return {
    org,
    inventory,
    sentMessages,
    stateEvents,
    escalations,
    auditLogs,
    outboundQueue,
    eventBus,
    routingEngine,
    slaWatchdog,
  };
}

describe('Module 3 Cross-Group State Machine & SLA Watchdog', () => {
  it('booking.confirmed posts checklist with patient first name only (no surname leaked) to Therapy group', async () => {
    const h = createHarness();
    const record = makeRecord({
      short_code: 'RD-4001',
      record_type: 'booking',
      party_name: 'Ramesh Sharma',
      description: 'Abhyanga Room 2',
    });

    await h.eventBus.emit({
      type: 'booking.confirmed',
      orgId: h.org.id,
      record,
      sourceGroupJid: FRONT_DESK_GROUP_JID,
      senderJid: '919000000003@s.whatsapp.net',
      rawText: '#book Ramesh Sharma Abhyanga Room 2',
    });

    await h.outboundQueue.drain(500);

    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0].chatJid).toBe(THERAPY_GROUP_JID);
    expect(h.sentMessages[0].text).toContain('[RD] 🌿 New Therapy Checklist (RD-4001)');
    expect(h.sentMessages[0].text).toContain('• Patient: Ramesh');
    expect(h.sentMessages[0].text).not.toContain('Sharma');
    expect(h.sentMessages[0].text).toContain('• Therapy: Abhyanga');
    expect(h.stateEvents[0].status).toBe('dispatched');
  });

  it('session.completed for Abhyanga deducts 100 ml Oil & 1 pcs Sheet and fires Low-Stock Alert when <= threshold', async () => {
    const h = createHarness(); // OIL-ABH starts at 300ml (threshold 250ml) -> after -100ml = 200ml <= 250ml!
    const record = makeRecord({
      short_code: 'RD-4002',
      record_type: 'booking',
      status: 'done',
      description: 'Abhyanga session for Ramesh',
    });

    await h.eventBus.emit({
      type: 'session.completed',
      orgId: h.org.id,
      record,
      sourceGroupJid: THERAPY_GROUP_JID,
      senderJid: '919000000003@s.whatsapp.net',
    });

    await h.outboundQueue.drain(500);

    expect(h.inventory[0].current_stock).toBe(200);
    expect(h.inventory[1].current_stock).toBe(19);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0].chatJid).toBe(PHARMACY_GROUP_JID);
    expect(h.sentMessages[0].text).toContain(
      '[RD] 📦 Low Stock Alert: Dhanwantharam Thailam (Abhyanga Oil) is at 200 ml (Threshold: 250 ml) — triggered by RD-4002'
    );
    expect(h.auditLogs.some((a) => a.action === 'stock_deduct')).toBe(true);
  });

  it('payment.logged logs batched_for_digest and sends 0 immediate WhatsApp messages', async () => {
    const h = createHarness();
    const record = makeRecord({
      short_code: 'RD-4003',
      record_type: 'payment',
      status: 'paid',
      amount_inr: 1500,
    });

    await h.eventBus.emit({
      type: 'payment.logged',
      orgId: h.org.id,
      record,
      sourceGroupJid: FRONT_DESK_GROUP_JID,
      senderJid: '919000000003@s.whatsapp.net',
    });

    await h.outboundQueue.drain(500);

    expect(h.sentMessages).toHaveLength(0);
    expect(h.stateEvents).toHaveLength(1);
    expect(h.stateEvents[0].status).toBe('batched_for_digest');
  });

  it('slaWatchdog escalates open task > 30 mins ONCE and never duplicates on a second tick', async () => {
    const staleTask = makeRecord({
      id: 'rec-stale-1',
      short_code: 'RD-4004',
      record_type: 'task',
      status: 'open',
      description: 'Prepare Basti Kashayam',
      source_wa_message_id: 'WA-TASK-4004',
      created_at: '2026-12-30T06:00:00.000Z',
    });

    const h = createHarness({ openSlaRecords: [staleTask] });
    const now45MinLater = new Date('2026-12-30T06:45:00.000Z');
    const now60MinLater = new Date('2026-12-30T07:00:00.000Z');

    const firstCount = await h.slaWatchdog.tick(now45MinLater);
    const secondCount = await h.slaWatchdog.tick(now60MinLater);

    await h.outboundQueue.drain(500);

    expect(firstCount).toBe(1);
    expect(secondCount).toBe(0);
    expect(h.escalations).toHaveLength(1);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0].chatJid).toBe(OWNER_GROUP_JID);
    expect(h.sentMessages[0].text).toBe(
      '[RD] ⏱️ SLA Alert (RD-4004): Open for 45 mins • Prepare Basti Kashayam (Msg Ref: WA-TASK-4004)'
    );
  });

  it('performs zero routing sends and zero SLA escalations when org.modules.cross_group is false', async () => {
    const disabledOrg: Organization = {
      ...baseOrg,
      modules: { ...baseOrg.modules, cross_group: false },
    };
    const staleTask = makeRecord({
      id: 'rec-stale-2',
      short_code: 'RD-4005',
      record_type: 'task',
      status: 'open',
      created_at: '2026-12-30T06:00:00.000Z',
    });

    const h = createHarness({ org: disabledOrg, openSlaRecords: [staleTask] });

    await h.eventBus.emit({
      type: 'booking.confirmed',
      orgId: disabledOrg.id,
      record: makeRecord({ record_type: 'booking' }),
      sourceGroupJid: FRONT_DESK_GROUP_JID,
    });
    const slaCount = await h.slaWatchdog.tick(new Date('2026-12-30T07:00:00.000Z'));

    await h.outboundQueue.drain(500);

    expect(slaCount).toBe(0);
    expect(h.sentMessages).toHaveLength(0);
    expect(h.escalations).toHaveLength(0);
  });

  it('[RD] bot-prefixed messages never trigger cross-group ping-pong loops', async () => {
    const h = createHarness();

    await h.eventBus.emit({
      type: 'booking.confirmed',
      orgId: h.org.id,
      record: makeRecord({ record_type: 'booking' }),
      sourceGroupJid: THERAPY_GROUP_JID,
      senderJid: '919000000003@s.whatsapp.net',
      rawText: '[RD] 🌿 New Therapy Checklist (RD-4001)',
    });

    await h.outboundQueue.drain(500);

    expect(h.sentMessages).toHaveLength(0);
    expect(h.stateEvents).toHaveLength(0);
  });

  it('onDomainEventForWebhooks seam cleanly receives emitted domain events for Module 4', async () => {
    const h = createHarness();
    const captured: string[] = [];
    const unsubscribe = onDomainEventForWebhooks(h.eventBus, (ev) => {
      captured.push(ev.type);
    });

    await h.eventBus.emit({
      type: 'payment.logged',
      orgId: h.org.id,
      record: makeRecord({ record_type: 'payment', status: 'paid' }),
      sourceGroupJid: FRONT_DESK_GROUP_JID,
    });

    unsubscribe();
    expect(captured).toEqual(['payment.logged']);
  });
});
