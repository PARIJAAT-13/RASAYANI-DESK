import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { computeHabitStreak } from '@rasayani/shared/superAssistant';
import type {
  AssistantChecklistItem,
  AssistantContact,
  AssistantGoal,
  AssistantHabit,
  AssistantNote,
  AssistantPoll,
  FocusSession,
  LedgerRecord,
  Organization,
  RecurringBill,
  StaffAttendance,
  StaffLeaveRequest,
  StaffMember,
  StaffTask,
} from '@rasayani/shared/types';
import type { AssistantRepoInterface } from '../assistant/assistantRepository.js';
import { AssistantScheduler } from '../assistant/assistantScheduler.js';
import { SuperAssistantEngine } from '../assistant/superAssistantEngine.js';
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
  owner_group_jid: '120363999999999999@g.us',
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
    super_assistant: true,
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
  lid: null,
  role: 'owner',
  is_active: true,
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const regularStaff: StaffMember = {
  ...ownerStaff,
  id: 'st-front',
  display_name: 'Front Desk',
  phone_e164: '919000000003',
  jid: '919000000003@s.whatsapp.net',
  role: 'staff',
};

function makeEvent(overrides: Partial<ExtractedWhatsAppEvent> = {}): ExtractedWhatsAppEvent {
  return {
    waMessageId: `WA-${Math.random().toString(36).slice(2, 9)}`,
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

function makeHarness() {
  let idSeq = 1;
  let tkSeq = 1001;
  let plSeq = 1001;
  let glSeq = 1001;
  let currentNow = new Date('2026-12-30T05:00:00.000Z'); // 10:30 AM IST

  const notes: AssistantNote[] = [];
  const checklists: AssistantChecklistItem[] = [];
  const contacts: AssistantContact[] = [];
  const bills: RecurringBill[] = [];
  const tasks: StaffTask[] = [];
  const attendance: StaffAttendance[] = [];
  const leaves: StaffLeaveRequest[] = [];
  const habits: AssistantHabit[] = [];
  const focuses: FocusSession[] = [];
  const polls: AssistantPoll[] = [];
  const goals: AssistantGoal[] = [];
  const ledger: LedgerRecord[] = [];
  const sent: Array<{ text: string; id: string }> = [];

  const assistantRepo: AssistantRepoInterface = {
    async saveNote(input) {
      const n: AssistantNote = {
        id: `n-${idSeq++}`,
        org_id: input.org_id,
        topic_key: input.topic_key.toLowerCase(),
        category: input.category,
        title: input.title,
        content: input.content,
        tags: input.tags ?? [],
        created_by_staff_id: input.created_by_staff_id ?? null,
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      notes.push(n);
      return n;
    },
    async findNotes(_org, category, topicQuery) {
      return notes.filter((n) => {
        if (n.category !== category) return false;
        if (!topicQuery) return true;
        const q = topicQuery.toLowerCase();
        return n.topic_key.includes(q) || n.content.toLowerCase().includes(q);
      });
    },
    async getLatestNote(_org, category) {
      const list = notes.filter((n) => n.category === category);
      return list[list.length - 1] ?? null;
    },
    async addChecklistItem(orgId, listName, itemText, staffId) {
      const item: AssistantChecklistItem = {
        id: `cl-${idSeq++}`,
        org_id: orgId,
        list_name: listName.toLowerCase(),
        item_text: itemText,
        is_checked: false,
        checked_at: null,
        created_by_staff_id: staffId ?? null,
        created_at: currentNow.toISOString(),
      };
      checklists.push(item);
      return item;
    },
    async getChecklist(_org, listName) {
      return checklists.filter((c) => c.list_name === listName.toLowerCase());
    },
    async checkChecklistItem(_org, listName, matchText) {
      const item = checklists.find(
        (c) =>
          c.list_name === listName.toLowerCase() &&
          !c.is_checked &&
          c.item_text.toLowerCase().includes(matchText.toLowerCase())
      );
      if (!item) return null;
      item.is_checked = true;
      item.checked_at = currentNow.toISOString();
      return item;
    },
    async clearChecklist(_org, listName) {
      const before = checklists.length;
      for (let i = checklists.length - 1; i >= 0; i--) {
        if (checklists[i].list_name === listName.toLowerCase()) checklists.splice(i, 1);
      }
      return before - checklists.length;
    },
    async saveAssistantContact(input) {
      const c: AssistantContact = {
        id: `ct-${idSeq++}`,
        org_id: input.org_id,
        display_name: input.display_name,
        phone_e164: input.phone_e164,
        role_or_tag: input.role_or_tag ?? null,
        notes: input.notes ?? null,
        is_private: input.is_private ?? true,
        created_at: currentNow.toISOString(),
      };
      contacts.push(c);
      return c;
    },
    async findAssistantContacts(_org, q) {
      return contacts.filter((c) => c.display_name.toLowerCase().includes(q.toLowerCase()));
    },
    async addRecurringBill(input) {
      const b: RecurringBill = {
        id: `b-${idSeq++}`,
        org_id: input.org_id,
        bill_name: input.bill_name,
        amount_inr: input.amount_inr,
        due_day_of_month: input.due_day_of_month,
        category: input.category ?? 'ops',
        last_paid_month: null,
        last_reminded_month: null,
        is_active: true,
        created_at: currentNow.toISOString(),
      };
      bills.push(b);
      return b;
    },
    async listRecurringBills() {
      return bills.filter((b) => b.is_active);
    },
    async markBillPaid(_org, q, monthKey) {
      const b = bills.find((x) => x.bill_name.toLowerCase().includes(q.toLowerCase()));
      if (!b) return null;
      b.last_paid_month = monthKey;
      return b;
    },
    async claimBillReminder(_org, id, monthKey) {
      const b = bills.find((x) => x.id === id);
      if (!b || b.last_reminded_month === monthKey) return false;
      b.last_reminded_month = monthKey;
      return true;
    },
    async createStaffTask(input) {
      const t: StaffTask = {
        id: `tk-${idSeq++}`,
        org_id: input.org_id,
        short_code: `TK-${tkSeq++}`,
        assignee_name: input.assignee_name,
        assignee_staff_id: null,
        title: input.title,
        due_at: input.due_at ?? null,
        priority: input.priority ?? 'normal',
        status: 'open',
        created_by_staff_id: input.created_by_staff_id ?? null,
        completed_at: null,
        created_at: currentNow.toISOString(),
      };
      tasks.push(t);
      return t;
    },
    async listStaffTasks() {
      return tasks.filter((t) => t.status === 'open' || t.status === 'in_progress');
    },
    async completeStaffTask(_org, code) {
      const t = tasks.find((x) => x.short_code === code.toUpperCase());
      if (!t) return null;
      t.status = 'done';
      return t;
    },
    async recordCheckIn(orgId, staffId, staffName, workDateIst, nowIso, note) {
      const a: StaffAttendance = {
        id: `att-${idSeq++}`,
        org_id: orgId,
        staff_id: staffId,
        staff_name: staffName,
        work_date_ist: workDateIst,
        checkin_at: nowIso,
        checkout_at: null,
        total_minutes: null,
        note: note ?? null,
      };
      attendance.push(a);
      return a;
    },
    async recordCheckOut(_org, staffId, workDateIst, nowIso) {
      const a = attendance.find((x) => x.staff_id === staffId && x.work_date_ist === workDateIst);
      if (!a || !a.checkin_at) return null;
      a.checkout_at = nowIso;
      a.total_minutes = Math.max(
        1,
        Math.round((new Date(nowIso).getTime() - new Date(a.checkin_at).getTime()) / 60_000)
      );
      return a;
    },
    async listAttendance() {
      return attendance;
    },
    async createLeaveRequest(input) {
      const l: StaffLeaveRequest = {
        id: `lv-${idSeq++}`,
        org_id: input.org_id,
        staff_id: input.staff_id,
        staff_name: input.staff_name,
        date_range_text: input.date_range_text,
        reason: input.reason,
        status: 'pending',
        request_wa_message_id: null,
        decided_by: null,
        decided_at: null,
        created_at: currentNow.toISOString(),
      };
      leaves.push(l);
      return l;
    },
    async saveLeaveRequestMessageId(_org, id, msgId) {
      const l = leaves.find((x) => x.id === id);
      if (l) l.request_wa_message_id = msgId;
    },
    async findLeaveByMessageId(_org, msgId) {
      return leaves.find((x) => x.request_wa_message_id === msgId && x.status === 'pending') ?? null;
    },
    async decideLeaveRequest(_org, id, status, decidedBy) {
      const l = leaves.find((x) => x.id === id);
      if (!l) return null;
      l.status = status;
      l.decided_by = decidedBy;
      return l;
    },
    async addHabit(orgId, habitName) {
      const h: AssistantHabit = {
        id: `hb-${idSeq++}`,
        org_id: orgId,
        habit_name: habitName,
        current_streak: 0,
        best_streak: 0,
        last_completed_date_ist: null,
        is_active: true,
        created_at: currentNow.toISOString(),
      };
      habits.push(h);
      return h;
    },
    async completeHabit(_org, name, todayIst) {
      const h = habits.find((x) => x.habit_name.toLowerCase().includes(name.toLowerCase()));
      if (!h) return null;
      const res = computeHabitStreak(h.last_completed_date_ist, todayIst, h.current_streak, h.best_streak);
      h.current_streak = res.currentStreak;
      h.best_streak = res.bestStreak;
      h.last_completed_date_ist = res.lastCompletedDateIst;
      return { habit: h, alreadyDoneToday: res.alreadyDoneToday };
    },
    async listHabits() {
      return habits;
    },
    async startFocusSession(input) {
      const f: FocusSession = {
        id: `fc-${idSeq++}`,
        ...input,
        status: 'active',
        notified_at: null,
        created_at: currentNow.toISOString(),
      };
      focuses.push(f);
      return f;
    },
    async stopActiveFocus() {
      const f = focuses.find((x) => x.status === 'active');
      if (!f) return null;
      f.status = 'cancelled';
      return f;
    },
    async getExpiredFocusSessions(_org, nowIso) {
      const ms = new Date(nowIso).getTime();
      return focuses.filter((f) => f.status === 'active' && !f.notified_at && new Date(f.ends_at).getTime() <= ms);
    },
    async claimFocusCompletion(_org, id) {
      const f = focuses.find((x) => x.id === id);
      if (!f || f.notified_at) return false;
      f.status = 'completed';
      f.notified_at = currentNow.toISOString();
      return true;
    },
    async hasActiveFocus() {
      return focuses.some((f) => f.status === 'active');
    },
    async createPoll(input) {
      const p: AssistantPoll = {
        id: `pl-${idSeq++}`,
        org_id: input.org_id,
        short_code: `PL-${plSeq++}`,
        chat_jid: input.chat_jid,
        question: input.question,
        options: input.options,
        votes: {},
        is_open: true,
        created_at: currentNow.toISOString(),
      };
      polls.push(p);
      return p;
    },
    async votePoll(_org, code, voterKey, idx) {
      const p = polls.find((x) => x.short_code === code.toUpperCase() && x.is_open);
      if (!p || idx < 1 || idx > p.options.length) return null;
      p.votes[voterKey] = idx;
      return p;
    },
    async closePoll(_org, code) {
      const p = polls.find((x) => x.short_code === code.toUpperCase());
      if (!p) return null;
      p.is_open = false;
      return p;
    },
    async addGoal(orgId, title, targetDateText) {
      const g: AssistantGoal = {
        id: `gl-${idSeq++}`,
        org_id: orgId,
        short_code: `GL-${glSeq++}`,
        title,
        target_date_text: targetDateText,
        progress_pct: 0,
        status: 'active',
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      goals.push(g);
      return g;
    },
    async updateGoalProgress(_org, code, pct) {
      const g = goals.find((x) => x.short_code === code.toUpperCase());
      if (!g) return null;
      g.progress_pct = pct;
      g.status = pct >= 100 ? 'achieved' : 'active';
      return g;
    },
    async listGoals() {
      return goals;
    },
    async getRecentGroupMessages() {
      return [
        { sender_phone: '919701137948', body_text: '/paid 2500 Ramesh', created_at: currentNow.toISOString() },
        { sender_phone: '919701137948', body_text: '/remind tomorrow 4pm call Akshay', created_at: currentNow.toISOString() },
      ];
    },
    async getLedgerRecordsSince() {
      return ledger;
    },
    async findLedgerByShortCode(_org, code) {
      return ledger.find((r) => r.short_code === code.toUpperCase()) ?? null;
    },
    async logExpenseRecord(input) {
      const rec: LedgerRecord = {
        id: `lr-${idSeq++}`,
        short_code: `RD-${1000 + idSeq}`,
        org_id: input.org_id,
        record_type: 'expense',
        status: input.status,
        amount_inr: input.amount_inr,
        currency: 'INR',
        party_name: null,
        party_phone: null,
        description: input.description,
        category: input.category,
        due_at: null,
        source_channel: 'slash_command',
        source_chat_jid: input.source_chat_jid,
        source_wa_message_id: input.source_wa_message_id,
        created_by_phone: input.created_by_phone,
        created_by_role: input.created_by_role,
        utr_or_ref: null,
        ai_confidence: null,
        transcript: null,
        source_media_type: null,
        metadata: {},
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      ledger.push(rec);
      return rec;
    },
    async getAskContext() {
      return {
        notes,
        openTasks: tasks,
        activeBills: bills,
        recentLedger: ledger,
        lowStockItems: [{ name: 'Abhyanga Oil', current_stock: 100, unit: 'ml' }],
        clinicTimings: 'Mon–Sat 9:30 AM – 7:30 PM',
      };
    },
    async writeAudit() {},
  };

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    sendFn: async (t) => {
      const id = `BOT-SA-${sent.length + 1}`;
      sent.push({ text: t.text, id });
      return id;
    },
    logger: silentLogger,
  });

  const engine = new SuperAssistantEngine({
    assistantRepo,
    outboundQueue,
    botReplyPrefix: '[RD]',
    ocrFn: async () => '• Bullet 1: Purchase order\n• Bullet 2: ₹1200\n• Bullet 3: Deliver Fri',
    nowFn: () => currentNow,
  });

  const scheduler = new AssistantScheduler({
    repo: { getOrganization: vi.fn().mockResolvedValue(baseOrg) },
    assistantRepo,
    outboundQueue,
    orgId: baseOrg.id,
    logger: silentLogger,
    nowFn: () => currentNow,
  });

  async function flushQueue() {
    while (outboundQueue.isBusy()) {
      await new Promise((r) => setTimeout(r, 1));
    }
  }

  async function run(bodyText: string, staff = ownerStaff, extra: Partial<ExtractedWhatsAppEvent> = {}) {
    await engine.tryHandleCommand({
      org: baseOrg,
      staff,
      event: makeEvent({ bodyText, senderJid: staff.jid!, senderPhone: staff.phone_e164, ...extra }),
    });
    await flushQueue();
    return sent[sent.length - 1]?.text ?? '';
  }

  return {
    engine,
    scheduler,
    assistantRepo,
    outboundQueue,
    notes,
    checklists,
    contacts,
    bills,
    tasks,
    attendance,
    leaves,
    habits,
    focuses,
    polls,
    goals,
    ledger,
    sent,
    run,
    flushQueue,
    advanceMinutes(m: number) {
      currentNow = new Date(currentNow.getTime() + m * 60_000);
    },
  };
}

describe('Update 6 — 25-Task Super-Assistant Verification Suite', () => {
  it('Pillar 1 (Tasks 1–5): /remember, /ask, /list, /contact (privacy mask), media #note OCR', async () => {
    const h = makeHarness();

    expect(await h.run('/remember wifi RasayaniGuest2026')).toContain('Remembered');
    expect(await h.run('/ask what is the wifi password?')).toContain('RasayaniGuest2026');

    expect(await h.run('/list shopping add turmeric')).toContain('Added to');
    expect(await h.run('/list shopping check turmeric')).toContain('Checked');
    expect(await h.run('/list shopping clear')).toContain('Cleared 1');

    await h.run('/contact save Ramesh 9876543210 supplier');
    // Privacy invariant: ops group MUST mask the phone number!
    const contactReply = await h.run('/contact Ramesh');
    expect(contactReply).toContain('Ramesh');
    expect(contactReply).not.toContain('9876543210');

    const okMedia = await h.engine.tryHandleMediaNote({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ messageType: 'image', bodyText: '#note Supplier Invoice' }),
      buffer: Buffer.from('fake-img'),
    });
    await h.outboundQueue.drain(500);
    expect(okMedia).toBe(true);
    expect(h.notes.some((n) => n.category === 'media_note')).toBe(true);
  });

  it('Pillar 2 (Tasks 6–10): /draft, /translate, /summarize, /catchup, /template', async () => {
    const h = makeHarness();

    expect(await h.run('/draft polite payment reminder for Ramesh 1500')).toContain('Ramesh');
    expect(await h.run('/translate hi Welcome to clinic')).toContain('[HI]');
    expect(await h.run('/summarize', ownerStaff, { quotedText: 'First point. Second point. Third point.' })).toContain('First point');
    expect(await h.run('/catchup 12')).toContain('Total messages: 2');
    await h.run('/template save welcome Namaste {name}, welcome to {clinic}!');
    expect(await h.run('/template welcome name=Preeti clinic=Rasayani')).toBe('Namaste Preeti, welcome to Rasayani!');
  });

  it('Pillar 3 (Tasks 11–15): /expense (+ Update 1 hardening), /bill + 3-day alert, /pnl, /calc, /gst, /receipt', async () => {
    const h = makeHarness();

    // Owner expense -> open; Staff expense -> draft_pending_approval (Update 1 hardening preserved!)
    await h.run('/expense 500 utilities Electricity', ownerStaff);
    await h.run('/expense 300 supplies Cotton', regularStaff);
    expect(h.ledger[0].status).toBe('open');
    expect(h.ledger[1].status).toBe('draft_pending_approval');

    await h.run('/bill add ClinicRent 25000 31');
    const tick = await h.scheduler.tick();
    await h.flushQueue();
    expect(tick.billAlerts).toBe(1);
    expect(await h.run('/bill paid ClinicRent')).toContain('Marked');

    expect(await h.run('/pnl today')).toContain('P&L Snapshot');
    expect(await h.run('/calc (1800*2)+400')).toContain('4000');
    expect(await h.run('/gst 1000 18')).toContain('1,180');
    expect(await h.run(`/receipt ${h.ledger[0].short_code}`)).toContain('PAYMENT RECEIPT');
  });

  it('Pillar 4 (Tasks 16–20): /assign + /my-tasks, /checkin + /checkout + /attendance, /leave + ✅/❌, /sop, /handover', async () => {
    const h = makeHarness();

    expect(await h.run('/assign Preeti Sterilize therapy room')).toContain('TK-1001');
    expect(await h.run('/my-tasks')).toContain('TK-1001');
    expect(await h.run('/task done TK-1001')).toContain('marked done');

    expect(await h.run('/checkin Morning shift')).toContain('Checked in');
    h.advanceMinutes(480);
    expect(await h.run('/checkout Done for day')).toContain('8h 0m');
    expect(await h.run('/attendance today')).toContain('8h 0m');

    await h.run('/leave 2027-01-05 Family function', regularStaff);
    const leaveMsgId = h.leaves[0].request_wa_message_id!;
    expect(leaveMsgId).toBeTruthy();
    await h.engine.tryHandleLeaveReaction({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ messageType: 'reaction', targetWaMessageId: leaveMsgId, reactionEmoji: '✅' }),
    });
    expect(h.leaves[0].status).toBe('approved');

    await h.run('/sop save sterilization Boil tools 20 mins');
    expect(await h.run('/sop sterilization')).toContain('Boil tools');

    await h.run('/handover Steam unit refilled, 2 pending callbacks');
    expect(await h.run('/handover')).toContain('Steam unit refilled');
  });

  it('Pillar 5 (Tasks 21–25): /habit, /focus + completion ping, /poll + /vote, /goal, /help + /status + /pause-ai + /resume-ai', async () => {
    const h = makeHarness();

    await h.run('/habit add Morning Walk');
    expect(await h.run('/habit done Morning Walk')).toContain('1d');

    await h.run('/focus 25 Write clinic report');
    h.advanceMinutes(30);
    const tick = await h.scheduler.tick();
    await h.flushQueue();
    expect(tick.focusCompleted).toBe(1);
    expect(h.sent[h.sent.length - 1].text).toContain('Focus Sprint Complete');

    expect(await h.run('/poll Team lunch? | South Indian | North Indian')).toContain('PL-1001');
    expect(await h.run('/vote PL-1001 1')).toContain('*1* vote(s)');
    expect(await h.run('/poll close PL-1001')).toContain('Closed poll');

    expect(await h.run('/goal add 100 Monthly Consults | 2027-01-31')).toContain('GL-1001');
    expect(await h.run('/goal progress GL-1001 60')).toContain('██████░░░░ 60%');

    expect(await h.run('/help')).toContain('25-Task Super-Assistant');
    expect(await h.run('/status')).toContain('Online (IST)');
    await h.run('/pause-ai 15');
    expect(h.engine.isAiPaused(baseOrg.id)).toBe(true);
    await h.run('/resume-ai');
    expect(h.engine.isAiPaused(baseOrg.id)).toBe(false);
  });
});
