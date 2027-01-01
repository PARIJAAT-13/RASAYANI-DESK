import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type {
  DeskCategoryLog,
  HashtagRoute,
  Organization,
  StaffMember,
} from '@rasayani/shared/types';
import {
  DeskLogDispatcher,
  type DeskLogStore,
} from '../logging/deskLogDispatcher.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue, type OutboundSendTask } from '../whatsapp/outboundQueue.js';

const logger = pino({ level: 'silent' });
const GROUP_JID = '120363000000000001@g.us';

const org: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  assistant_jid: null,
  admin_alert_jid: null,
  owner_group_jid: GROUP_JID,
  ops_group_jids: [GROUP_JID],
  patient_group_jids: [],
  modules: {
    core: true,
    ai_brain: true,
    voice_ocr: false,
    reminders: true,
    analytics: false,
  },
  created_at: '2027-01-01T00:00:00Z',
  updated_at: '2027-01-01T00:00:00Z',
};

const owner: StaffMember = {
  id: 'st-owner',
  org_id: org.id,
  display_name: 'Dr. Hegde',
  phone_e164: '919701137948',
  jid: '919701137948@s.whatsapp.net',
  lid: null,
  role: 'owner',
  is_active: true,
  created_at: '2027-01-01T00:00:00Z',
  updated_at: '2027-01-01T00:00:00Z',
};

const staffMember: StaffMember = {
  ...owner,
  id: 'st-staff',
  display_name: 'Kavya',
  phone_e164: '919876543210',
  role: 'staff',
};

function makeEvent(text: string): ExtractedWhatsAppEvent {
  return {
    waMessageId: `WA-${Math.random().toString(36).slice(2, 8)}`,
    chatJid: GROUP_JID,
    senderJid: staffMember.jid!,
    senderPhone: staffMember.phone_e164,
    isGroup: true,
    fromMe: false,
    messageType: 'text',
    bodyText: text,
    quotedWaMessageId: null,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
  };
}

function makeHarness() {
  let seq = 1;
  const routes: HashtagRoute[] = [
    {
      id: 'rt-income',
      org_id: org.id,
      hashtag: '#income',
      aliases: ['#in'],
      display_label: 'Income',
      target_bucket: 'income',
      default_category: 'consultation',
      requires_amount: true,
      requires_party: false,
      requires_approval: true,
      description: null,
      is_active: true,
      is_system: true,
      created_by_staff_id: null,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
    },
    {
      id: 'rt-vendor',
      org_id: org.id,
      hashtag: '#vendor',
      aliases: ['#herbs'],
      display_label: 'Vendor Payments',
      target_bucket: 'vendor_payment',
      default_category: 'vendor_payment',
      requires_amount: true,
      requires_party: true,
      requires_approval: true,
      description: null,
      is_active: true,
      is_system: true,
      created_by_staff_id: null,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
    },
    {
      id: 'rt-therapy',
      org_id: org.id,
      hashtag: '#therapy',
      aliases: [],
      display_label: 'Therapy Logs',
      target_bucket: 'therapy',
      default_category: 'panchakarma',
      requires_amount: false,
      requires_party: false,
      requires_approval: false,
      description: null,
      is_active: true,
      is_system: true,
      created_by_staff_id: null,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
    },
    {
      id: 'rt-notes',
      org_id: org.id,
      hashtag: '#notes',
      aliases: ['#note'],
      display_label: 'Clinic Notes',
      target_bucket: 'notes',
      default_category: 'note',
      requires_amount: false,
      requires_party: false,
      requires_approval: false,
      description: null,
      is_active: true,
      is_system: true,
      created_by_staff_id: null,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
    },
    {
      id: 'rt-reminder',
      org_id: org.id,
      hashtag: '#reminder',
      aliases: ['#remind'],
      display_label: 'Reminders',
      target_bucket: 'reminders',
      default_category: 'followup',
      requires_amount: false,
      requires_party: false,
      requires_approval: false,
      description: null,
      is_active: true,
      is_system: true,
      created_by_staff_id: null,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
    },
  ];

  const ledger: Array<{ id: string; short_code: string; status: string; amount_inr: number | null }> = [];
  const catLogs: DeskCategoryLog[] = [];
  const notes: Array<{ id: string; title: string }> = [];
  const sent: OutboundSendTask[] = [];

  const store: DeskLogStore = {
    async listActiveRoutes() {
      return routes.filter((r) => r.is_active);
    },
    async upsertRoute(input) {
      const existing = routes.find((r) => r.hashtag === input.hashtag);
      if (existing) {
        Object.assign(existing, input, { is_active: true });
        return existing;
      }
      const row: HashtagRoute = {
        id: `rt-${seq++}`,
        aliases: [],
        description: null,
        is_active: true,
        is_system: false,
        created_at: '2027-01-01T00:00:00Z',
        updated_at: '2027-01-01T00:00:00Z',
        ...input,
      };
      routes.push(row);
      return row;
    },
    async disableRoute(_orgId, hashtag) {
      const r = routes.find((x) => x.hashtag === hashtag);
      if (!r) return { ok: false };
      r.is_active = false;
      return { ok: true, isSystem: r.is_system };
    },
    async insertLedgerRecord(input) {
      const row = {
        id: `led-${seq++}`,
        short_code: `RD-${1000 + seq}`,
        status: input.status,
        amount_inr: input.amount_inr,
      };
      ledger.push(row);
      return row;
    },
    async insertDeskCategoryLog(input) {
      const row: DeskCategoryLog = {
        id: `cat-${seq++}`,
        log_ref: `DL-${1000 + seq}`,
        created_at: '2027-01-01T00:00:00Z',
        ...input,
      };
      catLogs.push(row);
      return row;
    },
    async insertAssistantNote(input) {
      const row = { id: `nt-${seq++}`, title: input.title };
      notes.push(row);
      return row;
    },
  };

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    logger,
    sendFn: async (task) => {
      sent.push(task);
      return `SENT-${sent.length}`;
    },
  });

  const dispatcher = new DeskLogDispatcher({
    store,
    outboundQueue,
    botReplyPrefix: '[RD]',
    logger,
  });

  return {
    dispatcher,
    routes,
    ledger,
    catLogs,
    notes,
    sent,
    flush: () => new Promise((r) => setTimeout(r, 15)),
  };
}

describe('Update 12A DeskLogDispatcher (offline)', () => {
  it('routes income, vendor_payment, therapy, notes, and reminders with financial approval safety', async () => {
    const h = makeHarness();

    // Staff #income -> draft_pending_approval
    const inc = await h.dispatcher.inspectAndMaybeDispatch({
      org,
      staff: staffMember,
      event: makeEvent('#income 1500 Suresh'),
    });
    expect(inc.status).toBe('dispatched');
    expect(h.ledger[0].status).toBe('draft_pending_approval');

    // Owner #vendor -> auto-confirmed + desk_category_logs row
    const ven = await h.dispatcher.inspectAndMaybeDispatch({
      org,
      staff: owner,
      event: makeEvent('#vendor Sharma Herbs ₹3,500'),
    });
    expect(ven.status).toBe('dispatched');
    expect(h.ledger[1].status).toBe('open');
    expect(h.catLogs[0].target_bucket).toBe('vendor_payment');

    // #therapy -> desk_category_logs
    const th = await h.dispatcher.inspectAndMaybeDispatch({
      org,
      staff: staffMember,
      event: makeEvent('#therapy Rajesh Abhyanga done'),
    });
    expect(th.status).toBe('dispatched');
    expect(h.catLogs[1].target_bucket).toBe('therapy');

    // #notes -> assistant_notes
    const nt = await h.dispatcher.inspectAndMaybeDispatch({
      org,
      staff: staffMember,
      event: makeEvent('#notes Order sesame oil tomorrow'),
    });
    expect(nt.status).toBe('dispatched');
    expect(h.notes).toHaveLength(1);

    // #reminder -> desk_category_logs
    const rm = await h.dispatcher.inspectAndMaybeDispatch({
      org,
      staff: staffMember,
      event: makeEvent('#reminder call vendor kal 11am'),
    });
    expect(rm.status).toBe('dispatched');
  });

  it('supports /tag add custom_log with live cache invalidation', async () => {
    const h = makeHarness();

    // Warm cache first
    const before = await h.dispatcher.inspectAndMaybeDispatch({
      org,
      staff: owner,
      event: makeEvent('#laundry 10 towels'),
    });
    expect(before.status).toBe('unknown_hashtag');

    // Owner adds #laundry
    const cmdOk = await h.dispatcher.tryHandleTagAdminCommand({
      org,
      staff: owner,
      event: makeEvent('/tag add #laundry custom_log'),
    });
    expect(cmdOk).toBe(true);

    // Immediate routing must work without waiting for 30s TTL
    const after = await h.dispatcher.inspectAndMaybeDispatch({
      org,
      staff: staffMember,
      event: makeEvent('#laundry 10 towels'),
    });
    expect(after.status).toBe('dispatched');
    expect(h.catLogs[0].target_bucket).toBe('custom_log');
  });
});
