import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { computeNextOccurrenceIst } from '@rasayani/shared/reminders';
import type {
  LedgerRecord,
  Organization,
  ReminderPrefs,
  ReminderRecord,
  StaffMember,
} from '@rasayani/shared/types';
import { ReminderEngine } from '../reminders/reminderEngine.js';
import type {
  ClinicSearchResults,
  CreateReminderInput,
  ReminderRepoInterface,
} from '../reminders/reminderRepository.js';
import { ReminderScheduler } from '../reminders/reminderScheduler.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue } from '../whatsapp/outboundQueue.js';

const silentLogger = pino({ level: 'silent' });
const GROUP_JID = '120363433180240590@g.us';

const baseOrg: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda, Hyderabad',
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
    digests: true,
    cross_group: true,
    erp_bus: false,
    ai_receptionist: true,
    voice_ocr: false,
    reminders: true,
    analytics: false,
  },
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const ownerStaff: StaffMember = {
  id: 'st-owner',
  org_id: baseOrg.id,
  display_name: 'Parijaat Srivastava',
  phone_e164: '919701137948',
  jid: '919701137948@s.whatsapp.net',
  lid: '130962377691286@lid',
  role: 'owner',
  is_active: true,
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

function makeEvent(overrides: Partial<ExtractedWhatsAppEvent> = {}): ExtractedWhatsAppEvent {
  return {
    waMessageId: `WA-${Math.random().toString(36).slice(2, 8)}`,
    chatJid: GROUP_JID,
    senderJid: ownerStaff.jid!,
    senderPhone: ownerStaff.phone_e164,
    isGroup: true,
    fromMe: false,
    messageType: 'text',
    bodyText: '',
    quotedWaMessageId: null,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
    ...overrides,
  };
}

function makeHarness(opts: {
  nowIso?: string;
  prefs?: Partial<ReminderPrefs>;
  ledgerRecords?: LedgerRecord[];
} = {}) {
  let seq = 1001;
  let idSeq = 1;
  let currentNow = new Date(opts.nowIso ?? '2026-12-30T10:00:00.000Z'); // 15:30 IST
  const rows: ReminderRecord[] = [];
  const prefs: ReminderPrefs = {
    org_id: baseOrg.id,
    quiet_hours_enabled: true,
    quiet_start_ist: '22:00',
    quiet_end_ist: '07:30',
    default_pre_alert_minutes: 15,
    high_priority_nudge_minutes: 30,
    auto_due_followup_days: 3,
    auto_due_followup_enabled: true,
    auto_booking_prep_minutes: 60,
    auto_booking_checkin_enabled: true,
    updated_at: currentNow.toISOString(),
    ...(opts.prefs ?? {}),
  };

  const sent: Array<{ chatJid: string; text: string; id: string }> = [];

  const reminderRepo: ReminderRepoInterface = {
    async getOrCreatePrefs() {
      return prefs;
    },
    async createReminder(input: CreateReminderInput) {
      const r: ReminderRecord = {
        id: `rem-${idSeq++}`,
        org_id: input.org_id,
        short_code: `RM-${seq++}`,
        reminder_type: input.reminder_type,
        title: input.title,
        description: input.description ?? null,
        party_name: input.party_name ?? null,
        linked_ledger_id: input.linked_ledger_id ?? null,
        linked_booking_id: input.linked_booking_id ?? null,
        assignee_name: input.assignee_name ?? null,
        assignee_staff_id: input.assignee_staff_id ?? null,
        target_chat_jid: input.target_chat_jid,
        due_at: input.due_at,
        timezone: 'Asia/Kolkata',
        recurrence_rule: input.recurrence_rule ?? 'none',
        recurrence_interval_days: input.recurrence_interval_days ?? null,
        priority: input.priority ?? 'normal',
        status: 'scheduled',
        pre_alert_minutes: input.pre_alert_minutes ?? 15,
        pre_alert_sent_at: null,
        fired_at: null,
        alert_wa_message_id: null,
        snooze_count: 0,
        escalation_sent_at: null,
        completed_at: null,
        created_via: input.created_via,
        created_by_staff_id: input.created_by_staff_id ?? null,
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      rows.push(r);
      return r;
    },
    async findActiveConflicts(_orgId, targetDueAt, excludeId, windowMinutes = 30) {
      const targetMs = targetDueAt.getTime();
      return rows.filter(
        (r) =>
          r.id !== excludeId &&
          ['scheduled', 'snoozed', 'fired'].includes(r.status) &&
          Math.abs(new Date(r.due_at).getTime() - targetMs) <= windowMinutes * 60_000
      );
    },
    async findByShortCode(_orgId, shortCode) {
      return rows.find((r) => r.short_code === shortCode.toUpperCase()) ?? null;
    },
    async findByAlertMessageId(_orgId, waMessageId) {
      return rows.find((r) => r.alert_wa_message_id === waMessageId) ?? null;
    },
    async listByWindow(_orgId, startIso, endIso) {
      const s = new Date(startIso).getTime();
      const e = new Date(endIso).getTime();
      return rows.filter((r) => {
        const ms = new Date(r.due_at).getTime();
        return ['scheduled', 'snoozed', 'fired'].includes(r.status) && ms >= s && ms <= e;
      });
    },
    async listOverdue(_orgId, nowIso) {
      const n = new Date(nowIso).getTime();
      return rows.filter(
        (r) =>
          ['scheduled', 'snoozed', 'fired'].includes(r.status) &&
          new Date(r.due_at).getTime() < n
      );
    },
    async markDone(_orgId, reminderId) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'done';
      r.completed_at = currentNow.toISOString();
      let nextOccurrence: ReminderRecord | null = null;
      if (r.recurrence_rule !== 'none') {
        const nextDue = computeNextOccurrenceIst(
          new Date(r.due_at),
          r.recurrence_rule,
          r.recurrence_interval_days
        );
        if (nextDue) {
          nextOccurrence = await reminderRepo.createReminder({
            org_id: r.org_id,
            reminder_type: r.reminder_type,
            title: r.title,
            target_chat_jid: r.target_chat_jid,
            due_at: nextDue.toISOString(),
            recurrence_rule: r.recurrence_rule,
            priority: r.priority,
            created_via: r.created_via,
          });
        }
      }
      return { completed: r, nextOccurrence };
    },
    async snoozeReminder(_orgId, reminderId, newDueAtIso) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'snoozed';
      r.due_at = newDueAtIso;
      r.fired_at = null;
      r.snooze_count += 1;
      return r;
    },
    async rescheduleReminder(_orgId, reminderId, newDueAtIso) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'scheduled';
      r.due_at = newDueAtIso;
      r.fired_at = null;
      return r;
    },
    async cancelReminder(_orgId, reminderId) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'cancelled';
      return r;
    },
    async getDuePreAlerts(_orgId, nowIso) {
      const nowMs = new Date(nowIso).getTime();
      return rows.filter(
        (r) =>
          r.status === 'scheduled' &&
          r.pre_alert_minutes > 0 &&
          !r.pre_alert_sent_at &&
          new Date(r.due_at).getTime() > nowMs &&
          nowMs >= new Date(r.due_at).getTime() - r.pre_alert_minutes * 60_000
      );
    },
    async claimPreAlertAtomically(_orgId, id) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.pre_alert_sent_at) return false;
      r.pre_alert_sent_at = currentNow.toISOString();
      return true;
    },
    async getDueReminders(_orgId, nowIso) {
      const nowMs = new Date(nowIso).getTime();
      return rows.filter(
        (r) =>
          ['scheduled', 'snoozed'].includes(r.status) &&
          !r.fired_at &&
          new Date(r.due_at).getTime() <= nowMs
      );
    },
    async claimReminderAtomically(_orgId, id) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.fired_at || !['scheduled', 'snoozed'].includes(r.status)) return false;
      r.status = 'fired';
      r.fired_at = currentNow.toISOString();
      return true;
    },
    async saveAlertMessageId(_orgId, id, waMessageId) {
      const r = rows.find((x) => x.id === id);
      if (r) r.alert_wa_message_id = waMessageId;
    },
    async getPendingEscalations(_orgId, cutoffIso) {
      const c = new Date(cutoffIso).getTime();
      return rows.filter(
        (r) =>
          r.status === 'fired' &&
          ['high', 'urgent'].includes(r.priority) &&
          !r.escalation_sent_at &&
          r.fired_at !== null &&
          new Date(r.fired_at).getTime() <= c
      );
    },
    async claimEscalationAtomically(_orgId, id) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.escalation_sent_at) return false;
      r.escalation_sent_at = currentNow.toISOString();
      return true;
    },
    async searchAcrossClinic(_orgId, query): Promise<ClinicSearchResults> {
      const q = query.toLowerCase();
      return {
        reminders: rows.filter(
          (r) =>
            r.title.toLowerCase().includes(q) ||
            (r.party_name?.toLowerCase().includes(q) ?? false)
        ),
        ledgerRecords: (opts.ledgerRecords ?? []).filter(
          (l) =>
            l.description.toLowerCase().includes(q) ||
            (l.party_name?.toLowerCase().includes(q) ?? false)
        ),
        bookings: [],
      };
    },
    async getLowStockCount() {
      return 1;
    },
    async getOpenDuesSummary() {
      return { count: 2, totalInr: 2300 };
    },
  };

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    sendFn: async (task) => {
      const id = `BOT-RM-${sent.length + 1}`;
      sent.push({ chatJid: task.chatJid, text: task.text, id });
      return id;
    },
    logger: silentLogger,
  });

  const engine = new ReminderEngine({
    reminderRepo,
    outboundQueue,
    botReplyPrefix: '[RD]',
    nowFn: () => currentNow,
  });

  const scheduler = new ReminderScheduler({
    repo: { getOrganization: vi.fn().mockResolvedValue(baseOrg) },
    reminderRepo,
    outboundQueue,
    orgId: baseOrg.id,
    logger: silentLogger,
    nowFn: () => currentNow,
  });

  return {
    rows,
    sent,
    reminderRepo,
    outboundQueue,
    engine,
    scheduler,
    advanceMinutes(mins: number) {
      currentNow = new Date(currentNow.getTime() + mins * 60_000);
    },
    setNow(iso: string) {
      currentNow = new Date(iso);
    },
  };
}

describe('Update 5 ReminderEngine Slash Commands & Conflicts', () => {
  it('handles /remind, /meeting conflict warning, /done, /snooze, /cancel, /search, and /morning', async () => {
    const h = makeHarness({
      ledgerRecords: [
        {
          id: 'l-1',
          short_code: 'RD-1001',
          org_id: baseOrg.id,
          record_type: 'due',
          status: 'open',
          amount_inr: 1500,
          currency: 'INR',
          party_name: 'Ramesh Sharma',
          party_phone: '9876543210',
          description: 'Balance for Ramesh 9876543210',
          category: null,
          due_at: null,
          source_channel: 'slash_command',
          source_chat_jid: GROUP_JID,
          source_wa_message_id: 'w1',
          created_by_phone: ownerStaff.phone_e164,
          created_by_role: 'owner',
          utr_or_ref: null,
          ai_confidence: null,
          transcript: null,
          source_media_type: null,
          metadata: {},
          created_at: '2026-12-30T00:00:00.000Z',
          updated_at: '2026-12-30T00:00:00.000Z',
        },
      ],
    });

    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/remind tomorrow 4pm call Ramesh' }),
    });
    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/meeting tomorrow 4:15pm Akshay review' }),
    });
    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/snooze RM-1002 30m' }),
    });
    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/search Ramesh' }),
    });
    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/morning' }),
    });
    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/done RM-1001' }),
    });
    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/cancel RM-1002' }),
    });
    await h.outboundQueue.drain(500);

    expect(h.sent[0].text).toContain('RM-1001');
    expect(h.sent[1].text).toContain('Overlaps with: RM-1001');
    expect(h.sent[2].text).toContain('Snoozed [RM-1002]');
    // Privacy invariant: phone number masked in staff group recall!
    expect(h.sent[3].text).toContain('RD-1001');
    expect(h.sent[3].text).not.toContain('9876543210');
    expect(h.sent[4].text).toContain('Executive Brief');
    expect(h.rows[0].status).toBe('done');
    expect(h.rows[1].status).toBe('cancelled');
  });
});

describe('Quoted-Reply & Emoji Reaction Binding + Recurrence', () => {
  it('binds quoted replies (done, snooze, move, cancel) strictly to alert_wa_message_id', async () => {
    const h = makeHarness();
    const r = await h.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Open clinic',
      target_chat_jid: GROUP_JID,
      due_at: '2026-12-30T10:30:00.000Z',
      recurrence_rule: 'daily',
      created_via: 'whatsapp_command',
    });
    await h.reminderRepo.saveAlertMessageId(baseOrg.id, r.id, 'ALERT-MSG-99');

    await h.engine.tryHandleReminderQuotedReply({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ quotedWaMessageId: 'ALERT-MSG-99', bodyText: 'snooze 30m' }),
    });
    expect(h.rows[0].status).toBe('snoozed');

    await h.engine.tryHandleReminderQuotedReply({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ quotedWaMessageId: 'ALERT-MSG-99', bodyText: 'ho gaya' }),
    });
    expect(h.rows[0].status).toBe('done');
    // Daily recurrence auto-spawned RM-1002!
    expect(h.rows).toHaveLength(2);
    expect(h.rows[1].short_code).toBe('RM-1002');
    expect(h.rows[1].status).toBe('scheduled');
  });

  it('handles emoji reactions ✅ (done + next recurrence), ⏰ (snooze +30m), ❌ (cancel)', async () => {
    const h = makeHarness();
    const r1 = await h.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Daily inventory check',
      target_chat_jid: GROUP_JID,
      due_at: '2026-12-30T10:30:00.000Z',
      recurrence_rule: 'daily',
      created_via: 'whatsapp_command',
    });
    await h.reminderRepo.saveAlertMessageId(baseOrg.id, r1.id, 'EMO-1');

    const r2 = await h.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'callback',
      title: 'Call supplier',
      target_chat_jid: GROUP_JID,
      due_at: '2026-12-30T11:00:00.000Z',
      created_via: 'whatsapp_command',
    });
    await h.reminderRepo.saveAlertMessageId(baseOrg.id, r2.id, 'EMO-2');

    await h.engine.tryHandleReminderReaction({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ messageType: 'reaction', targetWaMessageId: 'EMO-1', reactionEmoji: '✅' }),
    });
    await h.engine.tryHandleReminderReaction({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ messageType: 'reaction', targetWaMessageId: 'EMO-2', reactionEmoji: '⏰' }),
    });
    await h.engine.tryHandleReminderReaction({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ messageType: 'reaction', targetWaMessageId: 'EMO-2', reactionEmoji: '❌' }),
    });

    expect(r1.status).toBe('done');
    expect(h.rows).toHaveLength(3); // spawned daily recurrence
    expect(r2.snooze_count).toBe(1);
    expect(r2.status).toBe('cancelled');
  });
});

describe('ReminderScheduler Atomic Idempotency & Escalations', () => {
  it('fires due alert ONCE, persists alert_wa_message_id, and nudges high/urgent ONCE', async () => {
    const h = makeHarness({ nowIso: '2026-12-30T10:00:00.000Z' }); // 15:30 IST
    const r = await h.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'followup',
      title: 'Urgent vendor payment',
      target_chat_jid: GROUP_JID,
      due_at: '2026-12-30T09:59:00.000Z',
      priority: 'high',
      created_via: 'whatsapp_command',
    });

    const tick1 = await h.scheduler.tick();
    await h.outboundQueue.drain(500);
    expect(tick1.fired).toBe(1);
    expect(r.alert_wa_message_id).toBe('BOT-RM-1');

    // Second tick immediately -> MUST NOT double-fire
    const tick2 = await h.scheduler.tick();
    expect(tick2.fired).toBe(0);
    expect(tick2.escalations).toBe(0);

    // Advance 35 mins -> sends 1-time escalation nudge
    h.advanceMinutes(35);
    const tick3 = await h.scheduler.tick();
    await h.outboundQueue.drain(500);
    expect(tick3.escalations).toBe(1);

    // Subsequent tick -> MUST NOT re-escalate
    h.advanceMinutes(35);
    const tick4 = await h.scheduler.tick();
    expect(tick4.escalations).toBe(0);
  });
});

describe('Auto-Follow-Up Chains', () => {
  it('creates 3-day payment chase on due and 1h prep + next-day check-in on booking', async () => {
    const h = makeHarness({ nowIso: '2026-12-30T06:00:00.000Z' }); // 11:30 IST

    const dueRec: LedgerRecord = {
      id: 'due-1',
      short_code: 'RD-2010',
      org_id: baseOrg.id,
      record_type: 'due',
      status: 'open',
      amount_inr: 800,
      currency: 'INR',
      party_name: 'Anita Verma',
      party_phone: '9876543210',
      description: 'Panchakarma balance',
      category: null,
      due_at: null,
      source_channel: 'slash_command',
      source_chat_jid: GROUP_JID,
      source_wa_message_id: 'w-due',
      created_by_phone: ownerStaff.phone_e164,
      created_by_role: 'owner',
      utr_or_ref: null,
      ai_confidence: null,
      transcript: null,
      source_media_type: null,
      metadata: {},
      created_at: '2026-12-30T06:00:00.000Z',
      updated_at: '2026-12-30T06:00:00.000Z',
    };

    const chase = await h.engine.createAutoDueFollowup(baseOrg, dueRec, GROUP_JID);
    expect(chase?.reminder_type).toBe('payment_chase');
    expect(chase?.party_name).toBe('Anita');
    expect(chase?.created_via).toBe('auto_followup');

    const bookingRec: LedgerRecord = {
      ...dueRec,
      id: 'book-1',
      short_code: 'RD-2011',
      record_type: 'booking',
      party_name: 'Preeti Sharma',
      description: 'Abhyanga Therapy',
      due_at: '2026-12-30T10:30:00.000Z', // 4:00 PM IST (4.5h from now)
    };

    const createdBookingRems = await h.engine.createAutoBookingReminders(
      baseOrg,
      bookingRec,
      GROUP_JID
    );
    expect(createdBookingRems).toHaveLength(2);
    expect(createdBookingRems[0].title).toContain('Prep room for Preeti');
    expect(createdBookingRems[1].title).toContain('Follow up with Preeti');
    expect(createdBookingRems[0].title).not.toContain('Sharma');
    expect(createdBookingRems[0].title).not.toContain('9876543210');
  });
});
