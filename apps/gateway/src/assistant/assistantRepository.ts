import type { SupabaseClient } from '@supabase/supabase-js';
import { getISTDateString } from '@rasayani/shared/parser';
import { computeHabitStreak } from '@rasayani/shared/superAssistant';
import type {
  AssistantChecklistItem,
  AssistantContact,
  AssistantGoal,
  AssistantHabit,
  AssistantNote,
  AssistantNoteCategory,
  AssistantPoll,
  AuditAction,
  FocusSession,
  LedgerRecord,
  RecurringBill,
  ReminderPriority,
  StaffAttendance,
  StaffLeaveRequest,
  StaffTask,
} from '@rasayani/shared/types';

export interface AskContextBundle {
  notes: AssistantNote[];
  openTasks: StaffTask[];
  activeBills: RecurringBill[];
  recentLedger: LedgerRecord[];
  lowStockItems: Array<{ name: string; current_stock: number; unit: string }>;
  clinicTimings: string | null;
}

export interface AssistantRepoInterface {
  // Notes / SOPs / Templates / Handovers / Media OCR
  saveNote(input: {
    org_id: string;
    topic_key: string;
    category: AssistantNoteCategory;
    title: string;
    content: string;
    tags?: string[];
    created_by_staff_id?: string | null;
  }): Promise<AssistantNote>;
  findNotes(
    orgId: string,
    category: AssistantNoteCategory,
    topicQuery?: string
  ): Promise<AssistantNote[]>;
  getLatestNote(orgId: string, category: AssistantNoteCategory): Promise<AssistantNote | null>;

  // Checklists
  addChecklistItem(
    orgId: string,
    listName: string,
    itemText: string,
    staffId?: string | null
  ): Promise<AssistantChecklistItem>;
  getChecklist(orgId: string, listName: string): Promise<AssistantChecklistItem[]>;
  checkChecklistItem(
    orgId: string,
    listName: string,
    matchText: string
  ): Promise<AssistantChecklistItem | null>;
  clearChecklist(orgId: string, listName: string): Promise<number>;

  // Contacts
  saveAssistantContact(input: {
    org_id: string;
    display_name: string;
    phone_e164: string;
    role_or_tag?: string | null;
    notes?: string | null;
    is_private?: boolean;
  }): Promise<AssistantContact>;
  findAssistantContacts(orgId: string, query: string): Promise<AssistantContact[]>;

  // Recurring Bills
  addRecurringBill(input: {
    org_id: string;
    bill_name: string;
    amount_inr: number;
    due_day_of_month: number;
    category?: string | null;
  }): Promise<RecurringBill>;
  listRecurringBills(orgId: string): Promise<RecurringBill[]>;
  markBillPaid(orgId: string, nameQuery: string, monthKey: string): Promise<RecurringBill | null>;
  claimBillReminder(orgId: string, billId: string, monthKey: string): Promise<boolean>;

  // Staff Tasks (TK-xxxx)
  createStaffTask(input: {
    org_id: string;
    assignee_name: string;
    title: string;
    due_at?: string | null;
    priority?: ReminderPriority;
    created_by_staff_id?: string | null;
  }): Promise<StaffTask>;
  listStaffTasks(orgId: string, assigneeFilter?: string): Promise<StaffTask[]>;
  completeStaffTask(orgId: string, shortCode: string): Promise<StaffTask | null>;

  // Attendance
  recordCheckIn(orgId: string, staffId: string, staffName: string, workDateIst: string, nowIso: string, note?: string | null): Promise<StaffAttendance>;
  recordCheckOut(orgId: string, staffId: string, workDateIst: string, nowIso: string, note?: string | null): Promise<StaffAttendance | null>;
  listAttendance(orgId: string, workDateIst?: string): Promise<StaffAttendance[]>;

  // Leave Requests
  createLeaveRequest(input: {
    org_id: string;
    staff_id: string | null;
    staff_name: string;
    date_range_text: string;
    reason: string;
  }): Promise<StaffLeaveRequest>;
  saveLeaveRequestMessageId(orgId: string, leaveId: string, waMessageId: string): Promise<void>;
  findLeaveByMessageId(orgId: string, waMessageId: string): Promise<StaffLeaveRequest | null>;
  decideLeaveRequest(
    orgId: string,
    leaveId: string,
    status: 'approved' | 'rejected',
    decidedBy: string
  ): Promise<StaffLeaveRequest | null>;

  // Habits
  addHabit(orgId: string, habitName: string): Promise<AssistantHabit>;
  completeHabit(orgId: string, habitName: string, todayIst: string): Promise<{ habit: AssistantHabit; alreadyDoneToday: boolean } | null>;
  listHabits(orgId: string): Promise<AssistantHabit[]>;

  // Focus Sessions
  startFocusSession(input: {
    org_id: string;
    staff_id: string | null;
    target_chat_jid: string;
    task_label: string;
    duration_minutes: number;
    ends_at: string;
  }): Promise<FocusSession>;
  stopActiveFocus(orgId: string, staffId?: string | null): Promise<FocusSession | null>;
  getExpiredFocusSessions(orgId: string, nowIso: string): Promise<FocusSession[]>;
  claimFocusCompletion(orgId: string, sessionId: string): Promise<boolean>;
  hasActiveFocus(orgId: string): Promise<boolean>;

  // Polls (PL-xxxx)
  createPoll(input: {
    org_id: string;
    chat_jid: string;
    question: string;
    options: string[];
  }): Promise<AssistantPoll>;
  votePoll(orgId: string, shortCode: string, voterKey: string, optionIdx: number): Promise<AssistantPoll | null>;
  closePoll(orgId: string, shortCode: string): Promise<AssistantPoll | null>;

  // Goals (GL-xxxx)
  addGoal(orgId: string, title: string, targetDateText: string | null): Promise<AssistantGoal>;
  updateGoalProgress(orgId: string, shortCode: string, pct: number): Promise<AssistantGoal | null>;
  listGoals(orgId: string): Promise<AssistantGoal[]>;

  // Shared context helpers
  getRecentGroupMessages(orgId: string, chatJid: string, sinceIso: string): Promise<Array<{ sender_phone: string | null; body_text: string; created_at: string }>>;
  getLedgerRecordsSince(orgId: string, sinceIso: string): Promise<LedgerRecord[]>;
  findLedgerByShortCode(orgId: string, shortCode: string): Promise<LedgerRecord | null>;
  logExpenseRecord(input: {
    org_id: string;
    amount_inr: number;
    category: string;
    description: string;
    status: 'open' | 'draft_pending_approval';
    created_by_phone: string;
    created_by_role: 'owner' | 'manager' | 'staff';
    source_chat_jid: string;
    source_wa_message_id: string;
  }): Promise<LedgerRecord>;
  getAskContext(orgId: string): Promise<AskContextBundle>;
  writeAudit(orgId: string, action: AuditAction, actor: string, state: Record<string, unknown>, reason: string): Promise<void>;
}

export class SupabaseAssistantRepository implements AssistantRepoInterface {
  constructor(private readonly client: SupabaseClient) {}

  async writeAudit(
    orgId: string,
    action: AuditAction,
    actor: string,
    state: Record<string, unknown>,
    reason: string
  ): Promise<void> {
    await this.client
      .from('audit_logs')
      .insert({
        org_id: orgId,
        record_id: null,
        action,
        actor_type: 'whatsapp_user',
        actor_identifier: actor,
        new_state: state,
        reason,
      })
      .then(() => undefined, () => undefined);
  }

  private async rpcCode(rpcName: string, prefix: string): Promise<string> {
    const { data, error } = await this.client.rpc(rpcName);
    if (!error && typeof data === 'string' && data.startsWith(prefix)) {
      return data;
    }
    return `${prefix}${Math.floor(1000 + Math.random() * 8999)}`;
  }

  async saveNote(input: {
    org_id: string;
    topic_key: string;
    category: AssistantNoteCategory;
    title: string;
    content: string;
    tags?: string[];
    created_by_staff_id?: string | null;
  }): Promise<AssistantNote> {
    const topicKey = input.topic_key.trim().toLowerCase().replace(/\s+/g, '_');
    const { data, error } = await this.client
      .from('assistant_notes')
      .insert({
        org_id: input.org_id,
        topic_key: topicKey,
        category: input.category,
        title: input.title,
        content: input.content,
        tags: input.tags ?? [input.category],
        created_by_staff_id: input.created_by_staff_id ?? null,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`saveNote failed: ${error?.message}`);
    return data as AssistantNote;
  }

  async findNotes(
    orgId: string,
    category: AssistantNoteCategory,
    topicQuery?: string
  ): Promise<AssistantNote[]> {
    let query = this.client
      .from('assistant_notes')
      .select('*')
      .eq('org_id', orgId)
      .eq('category', category)
      .order('updated_at', { ascending: false })
      .limit(20);

    if (topicQuery?.trim()) {
      const p = `%${topicQuery.trim()}%`;
      query = query.or(`topic_key.ilike.${p},title.ilike.${p},content.ilike.${p}`);
    }

    const { data } = await query;
    return (data ?? []) as AssistantNote[];
  }

  async getLatestNote(
    orgId: string,
    category: AssistantNoteCategory
  ): Promise<AssistantNote | null> {
    const { data } = await this.client
      .from('assistant_notes')
      .select('*')
      .eq('org_id', orgId)
      .eq('category', category)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    return (data as AssistantNote | null) ?? null;
  }

  async addChecklistItem(
    orgId: string,
    listName: string,
    itemText: string,
    staffId?: string | null
  ): Promise<AssistantChecklistItem> {
    const { data, error } = await this.client
      .from('assistant_checklists')
      .insert({
        org_id: orgId,
        list_name: listName.trim().toLowerCase(),
        item_text: itemText.trim(),
        created_by_staff_id: staffId ?? null,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`addChecklistItem failed: ${error?.message}`);
    return data as AssistantChecklistItem;
  }

  async getChecklist(orgId: string, listName: string): Promise<AssistantChecklistItem[]> {
    const { data } = await this.client
      .from('assistant_checklists')
      .select('*')
      .eq('org_id', orgId)
      .ilike('list_name', listName.trim())
      .order('created_at', { ascending: true });

    return (data ?? []) as AssistantChecklistItem[];
  }

  async checkChecklistItem(
    orgId: string,
    listName: string,
    matchText: string
  ): Promise<AssistantChecklistItem | null> {
    const { data: match } = await this.client
      .from('assistant_checklists')
      .select('*')
      .eq('org_id', orgId)
      .ilike('list_name', listName.trim())
      .ilike('item_text', `%${matchText.trim()}%`)
      .eq('is_checked', false)
      .limit(1)
      .maybeSingle();

    if (!match) return null;
    const { data } = await this.client
      .from('assistant_checklists')
      .update({ is_checked: true, checked_at: new Date().toISOString() })
      .eq('id', match.id)
      .select('*')
      .single();

    return (data as AssistantChecklistItem | null) ?? null;
  }

  async clearChecklist(orgId: string, listName: string): Promise<number> {
    const { data } = await this.client
      .from('assistant_checklists')
      .delete()
      .eq('org_id', orgId)
      .ilike('list_name', listName.trim())
      .select('id');

    return Array.isArray(data) ? data.length : 0;
  }

  async saveAssistantContact(input: {
    org_id: string;
    display_name: string;
    phone_e164: string;
    role_or_tag?: string | null;
    notes?: string | null;
    is_private?: boolean;
  }): Promise<AssistantContact> {
    const { data, error } = await this.client
      .from('assistant_contacts')
      .insert({
        org_id: input.org_id,
        display_name: input.display_name.trim(),
        phone_e164: input.phone_e164.trim(),
        role_or_tag: input.role_or_tag ?? null,
        notes: input.notes ?? null,
        is_private: input.is_private ?? true,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`saveAssistantContact failed: ${error?.message}`);
    return data as AssistantContact;
  }

  async findAssistantContacts(orgId: string, query: string): Promise<AssistantContact[]> {
    const p = `%${query.trim()}%`;
    const { data } = await this.client
      .from('assistant_contacts')
      .select('*')
      .eq('org_id', orgId)
      .or(`display_name.ilike.${p},role_or_tag.ilike.${p}`)
      .limit(10);

    return (data ?? []) as AssistantContact[];
  }

  async addRecurringBill(input: {
    org_id: string;
    bill_name: string;
    amount_inr: number;
    due_day_of_month: number;
    category?: string | null;
  }): Promise<RecurringBill> {
    const { data, error } = await this.client
      .from('recurring_bills')
      .insert({
        org_id: input.org_id,
        bill_name: input.bill_name.trim(),
        amount_inr: input.amount_inr,
        due_day_of_month: Math.min(31, Math.max(1, input.due_day_of_month)),
        category: input.category ?? 'operations',
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`addRecurringBill failed: ${error?.message}`);
    return data as RecurringBill;
  }

  async listRecurringBills(orgId: string): Promise<RecurringBill[]> {
    const { data } = await this.client
      .from('recurring_bills')
      .select('*')
      .eq('org_id', orgId)
      .eq('is_active', true)
      .order('due_day_of_month', { ascending: true });

    return ((data ?? []) as RecurringBill[]).map((b) => ({
      ...b,
      amount_inr: Number(b.amount_inr),
    }));
  }

  async markBillPaid(
    orgId: string,
    nameQuery: string,
    monthKey: string
  ): Promise<RecurringBill | null> {
    const { data: match } = await this.client
      .from('recurring_bills')
      .select('*')
      .eq('org_id', orgId)
      .ilike('bill_name', `%${nameQuery.trim()}%`)
      .limit(1)
      .maybeSingle();

    if (!match) return null;
    const { data } = await this.client
      .from('recurring_bills')
      .update({ last_paid_month: monthKey })
      .eq('id', match.id)
      .select('*')
      .single();

    return data
      ? { ...(data as RecurringBill), amount_inr: Number(data.amount_inr) }
      : null;
  }

  async claimBillReminder(
    orgId: string,
    billId: string,
    monthKey: string
  ): Promise<boolean> {
    const { data, error } = await this.client
      .from('recurring_bills')
      .update({ last_reminded_month: monthKey })
      .eq('org_id', orgId)
      .eq('id', billId)
      .or(`last_reminded_month.is.null,last_reminded_month.neq.${monthKey}`)
      .select('id');

    return !error && Array.isArray(data) && data.length > 0;
  }

  async createStaffTask(input: {
    org_id: string;
    assignee_name: string;
    title: string;
    due_at?: string | null;
    priority?: ReminderPriority;
    created_by_staff_id?: string | null;
  }): Promise<StaffTask> {
    const shortCode = await this.rpcCode('next_task_short_code', 'TK-');
    const { data, error } = await this.client
      .from('staff_tasks')
      .insert({
        org_id: input.org_id,
        short_code: shortCode,
        assignee_name: input.assignee_name.trim(),
        title: input.title.trim(),
        due_at: input.due_at ?? null,
        priority: input.priority ?? 'normal',
        status: 'open',
        created_by_staff_id: input.created_by_staff_id ?? null,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`createStaffTask failed: ${error?.message}`);
    return data as StaffTask;
  }

  async listStaffTasks(orgId: string, assigneeFilter?: string): Promise<StaffTask[]> {
    let query = this.client
      .from('staff_tasks')
      .select('*')
      .eq('org_id', orgId)
      .in('status', ['open', 'in_progress'])
      .order('created_at', { ascending: false })
      .limit(30);

    if (assigneeFilter?.trim()) {
      query = query.ilike('assignee_name', `%${assigneeFilter.trim()}%`);
    }

    const { data } = await query;
    return (data ?? []) as StaffTask[];
  }

  async completeStaffTask(orgId: string, shortCode: string): Promise<StaffTask | null> {
    const { data } = await this.client
      .from('staff_tasks')
      .update({ status: 'done', completed_at: new Date().toISOString() })
      .eq('org_id', orgId)
      .eq('short_code', shortCode.trim().toUpperCase())
      .select('*')
      .maybeSingle();

    return (data as StaffTask | null) ?? null;
  }

  async recordCheckIn(
    orgId: string,
    staffId: string,
    staffName: string,
    workDateIst: string,
    nowIso: string,
    note?: string | null
  ): Promise<StaffAttendance> {
    const { data, error } = await this.client
      .from('staff_attendance')
      .upsert(
        {
          org_id: orgId,
          staff_id: staffId,
          staff_name: staffName,
          work_date_ist: workDateIst,
          checkin_at: nowIso,
          note: note ?? null,
        },
        { onConflict: 'org_id,staff_id,work_date_ist' }
      )
      .select('*')
      .single();

    if (error || !data) throw new Error(`recordCheckIn failed: ${error?.message}`);
    return data as StaffAttendance;
  }

  async recordCheckOut(
    orgId: string,
    staffId: string,
    workDateIst: string,
    nowIso: string,
    note?: string | null
  ): Promise<StaffAttendance | null> {
    const { data: existing } = await this.client
      .from('staff_attendance')
      .select('*')
      .eq('org_id', orgId)
      .eq('staff_id', staffId)
      .eq('work_date_ist', workDateIst)
      .maybeSingle();

    if (!existing || !existing.checkin_at) return null;
    const totalMinutes = Math.max(
      1,
      Math.round(
        (new Date(nowIso).getTime() - new Date(existing.checkin_at).getTime()) /
          60_000
      )
    );
    const { data } = await this.client
      .from('staff_attendance')
      .update({
        checkout_at: nowIso,
        total_minutes: totalMinutes,
        note: note ?? existing.note,
      })
      .eq('id', existing.id)
      .select('*')
      .single();

    return (data as StaffAttendance | null) ?? null;
  }

  async listAttendance(orgId: string, workDateIst?: string): Promise<StaffAttendance[]> {
    let query = this.client
      .from('staff_attendance')
      .select('*')
      .eq('org_id', orgId)
      .order('work_date_ist', { ascending: false })
      .limit(50);

    if (workDateIst) query = query.eq('work_date_ist', workDateIst);
    const { data } = await query;
    return (data ?? []) as StaffAttendance[];
  }

  async createLeaveRequest(input: {
    org_id: string;
    staff_id: string | null;
    staff_name: string;
    date_range_text: string;
    reason: string;
  }): Promise<StaffLeaveRequest> {
    const { data, error } = await this.client
      .from('staff_leave_requests')
      .insert({
        org_id: input.org_id,
        staff_id: input.staff_id,
        staff_name: input.staff_name,
        date_range_text: input.date_range_text,
        reason: input.reason,
        status: 'pending',
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`createLeaveRequest failed: ${error?.message}`);
    return data as StaffLeaveRequest;
  }

  async saveLeaveRequestMessageId(
    orgId: string,
    leaveId: string,
    waMessageId: string
  ): Promise<void> {
    await this.client
      .from('staff_leave_requests')
      .update({ request_wa_message_id: waMessageId })
      .eq('org_id', orgId)
      .eq('id', leaveId);
  }

  async findLeaveByMessageId(
    orgId: string,
    waMessageId: string
  ): Promise<StaffLeaveRequest | null> {
    const { data } = await this.client
      .from('staff_leave_requests')
      .select('*')
      .eq('org_id', orgId)
      .eq('request_wa_message_id', waMessageId)
      .eq('status', 'pending')
      .maybeSingle();

    return (data as StaffLeaveRequest | null) ?? null;
  }

  async decideLeaveRequest(
    orgId: string,
    leaveId: string,
    status: 'approved' | 'rejected',
    decidedBy: string
  ): Promise<StaffLeaveRequest | null> {
    const { data } = await this.client
      .from('staff_leave_requests')
      .update({
        status,
        decided_by: decidedBy,
        decided_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('id', leaveId)
      .select('*')
      .maybeSingle();

    return (data as StaffLeaveRequest | null) ?? null;
  }

  async addHabit(orgId: string, habitName: string): Promise<AssistantHabit> {
    const { data: existing } = await this.client
      .from('assistant_habits')
      .select('*')
      .eq('org_id', orgId)
      .ilike('habit_name', habitName.trim())
      .maybeSingle();

    if (existing) return existing as AssistantHabit;

    const { data, error } = await this.client
      .from('assistant_habits')
      .insert({ org_id: orgId, habit_name: habitName.trim() })
      .select('*')
      .single();

    if (error || !data) throw new Error(`addHabit failed: ${error?.message}`);
    return data as AssistantHabit;
  }

  async completeHabit(
    orgId: string,
    habitName: string,
    todayIst: string
  ): Promise<{ habit: AssistantHabit; alreadyDoneToday: boolean } | null> {
    const { data: existing } = await this.client
      .from('assistant_habits')
      .select('*')
      .eq('org_id', orgId)
      .ilike('habit_name', `%${habitName.trim()}%`)
      .limit(1)
      .maybeSingle();

    if (!existing) return null;
    const h = existing as AssistantHabit;
    const next = computeHabitStreak(
      h.last_completed_date_ist,
      todayIst,
      h.current_streak,
      h.best_streak
    );
    if (next.alreadyDoneToday) {
      return { habit: h, alreadyDoneToday: true };
    }

    const { data } = await this.client
      .from('assistant_habits')
      .update({
        current_streak: next.currentStreak,
        best_streak: next.bestStreak,
        last_completed_date_ist: next.lastCompletedDateIst,
      })
      .eq('id', h.id)
      .select('*')
      .single();

    return { habit: data as AssistantHabit, alreadyDoneToday: false };
  }

  async listHabits(orgId: string): Promise<AssistantHabit[]> {
    const { data } = await this.client
      .from('assistant_habits')
      .select('*')
      .eq('org_id', orgId)
      .eq('is_active', true)
      .order('current_streak', { ascending: false });

    return (data ?? []) as AssistantHabit[];
  }

  async startFocusSession(input: {
    org_id: string;
    staff_id: string | null;
    target_chat_jid: string;
    task_label: string;
    duration_minutes: number;
    ends_at: string;
  }): Promise<FocusSession> {
    const { data, error } = await this.client
      .from('focus_sessions')
      .insert({
        org_id: input.org_id,
        staff_id: input.staff_id,
        target_chat_jid: input.target_chat_jid,
        task_label: input.task_label,
        duration_minutes: input.duration_minutes,
        ends_at: input.ends_at,
        status: 'active',
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`startFocusSession failed: ${error?.message}`);
    return data as FocusSession;
  }

  async stopActiveFocus(orgId: string, staffId?: string | null): Promise<FocusSession | null> {
    let query = this.client
      .from('focus_sessions')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(1);

    if (staffId) query = query.eq('staff_id', staffId);
    const { data: active } = await query.maybeSingle();
    if (!active) return null;

    const { data } = await this.client
      .from('focus_sessions')
      .update({ status: 'cancelled' })
      .eq('id', active.id)
      .select('*')
      .single();

    return (data as FocusSession | null) ?? null;
  }

  async getExpiredFocusSessions(orgId: string, nowIso: string): Promise<FocusSession[]> {
    const { data } = await this.client
      .from('focus_sessions')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'active')
      .is('notified_at', null)
      .lte('ends_at', nowIso);

    return (data ?? []) as FocusSession[];
  }

  async claimFocusCompletion(orgId: string, sessionId: string): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('focus_sessions')
      .update({ status: 'completed', notified_at: nowIso })
      .eq('org_id', orgId)
      .eq('id', sessionId)
      .eq('status', 'active')
      .is('notified_at', null)
      .select('id');

    return !error && Array.isArray(data) && data.length > 0;
  }

  async hasActiveFocus(orgId: string): Promise<boolean> {
    const { data } = await this.client
      .from('focus_sessions')
      .select('id')
      .eq('org_id', orgId)
      .eq('status', 'active')
      .gt('ends_at', new Date().toISOString())
      .limit(1);

    return Array.isArray(data) && data.length > 0;
  }

  async createPoll(input: {
    org_id: string;
    chat_jid: string;
    question: string;
    options: string[];
  }): Promise<AssistantPoll> {
    const shortCode = await this.rpcCode('next_poll_short_code', 'PL-');
    const { data, error } = await this.client
      .from('assistant_polls')
      .insert({
        org_id: input.org_id,
        short_code: shortCode,
        chat_jid: input.chat_jid,
        question: input.question,
        options: input.options,
        votes: {},
        is_open: true,
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`createPoll failed: ${error?.message}`);
    return data as AssistantPoll;
  }

  async votePoll(
    orgId: string,
    shortCode: string,
    voterKey: string,
    optionIdx: number
  ): Promise<AssistantPoll | null> {
    const { data: poll } = await this.client
      .from('assistant_polls')
      .select('*')
      .eq('org_id', orgId)
      .eq('short_code', shortCode.trim().toUpperCase())
      .eq('is_open', true)
      .maybeSingle();

    if (!poll) return null;
    const options = (poll.options ?? []) as string[];
    if (optionIdx < 1 || optionIdx > options.length) return null;

    const nextVotes = { ...((poll.votes ?? {}) as Record<string, number>), [voterKey]: optionIdx };
    const { data } = await this.client
      .from('assistant_polls')
      .update({ votes: nextVotes })
      .eq('id', poll.id)
      .select('*')
      .single();

    return (data as AssistantPoll | null) ?? null;
  }

  async closePoll(orgId: string, shortCode: string): Promise<AssistantPoll | null> {
    const { data } = await this.client
      .from('assistant_polls')
      .update({ is_open: false })
      .eq('org_id', orgId)
      .eq('short_code', shortCode.trim().toUpperCase())
      .select('*')
      .maybeSingle();

    return (data as AssistantPoll | null) ?? null;
  }

  async addGoal(
    orgId: string,
    title: string,
    targetDateText: string | null
  ): Promise<AssistantGoal> {
    const shortCode = await this.rpcCode('next_goal_short_code', 'GL-');
    const { data, error } = await this.client
      .from('assistant_goals')
      .insert({
        org_id: orgId,
        short_code: shortCode,
        title: title.trim(),
        target_date_text: targetDateText,
        progress_pct: 0,
        status: 'active',
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`addGoal failed: ${error?.message}`);
    return data as AssistantGoal;
  }

  async updateGoalProgress(
    orgId: string,
    shortCode: string,
    pct: number
  ): Promise<AssistantGoal | null> {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    const { data } = await this.client
      .from('assistant_goals')
      .update({
        progress_pct: clamped,
        status: clamped >= 100 ? 'achieved' : 'active',
        updated_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('short_code', shortCode.trim().toUpperCase())
      .select('*')
      .maybeSingle();

    return (data as AssistantGoal | null) ?? null;
  }

  async listGoals(orgId: string): Promise<AssistantGoal[]> {
    const { data } = await this.client
      .from('assistant_goals')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(20);

    return (data ?? []) as AssistantGoal[];
  }

  async getRecentGroupMessages(
    orgId: string,
    chatJid: string,
    sinceIso: string
  ): Promise<Array<{ sender_phone: string | null; body_text: string; created_at: string }>> {
    const { data } = await this.client
      .from('raw_messages')
      .select('sender_phone, body_text, created_at')
      .eq('org_id', orgId)
      .eq('chat_jid', chatJid)
      .not('body_text', 'is', null)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: true })
      .limit(120);

    return (data ?? []) as Array<{ sender_phone: string | null; body_text: string; created_at: string }>;
  }

  async getLedgerRecordsSince(orgId: string, sinceIso: string): Promise<LedgerRecord[]> {
    const { data } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false });

    return ((data ?? []) as LedgerRecord[]).map((r) => ({
      ...r,
      amount_inr: r.amount_inr === null ? null : Number(r.amount_inr),
    }));
  }

  async findLedgerByShortCode(orgId: string, shortCode: string): Promise<LedgerRecord | null> {
    const { data } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .eq('short_code', shortCode.trim().toUpperCase())
      .maybeSingle();

    return data
      ? { ...(data as LedgerRecord), amount_inr: data.amount_inr === null ? null : Number(data.amount_inr) }
      : null;
  }

  async logExpenseRecord(input: {
    org_id: string;
    amount_inr: number;
    category: string;
    description: string;
    status: 'open' | 'draft_pending_approval';
    created_by_phone: string;
    created_by_role: 'owner' | 'manager' | 'staff';
    source_chat_jid: string;
    source_wa_message_id: string;
  }): Promise<LedgerRecord> {
    const { data, error } = await this.client
      .from('ledger_records')
      .insert({
        org_id: input.org_id,
        record_type: 'expense',
        status: input.status,
        amount_inr: input.amount_inr,
        category: input.category,
        description: input.description,
        source_channel: 'slash_command',
        source_chat_jid: input.source_chat_jid,
        source_wa_message_id: input.source_wa_message_id,
        created_by_phone: input.created_by_phone,
        created_by_role: input.created_by_role,
        metadata: { command: '/expense', category: input.category },
      })
      .select('*')
      .single();

    if (error || !data) throw new Error(`logExpenseRecord failed: ${error?.message}`);
    return { ...(data as LedgerRecord), amount_inr: Number(data.amount_inr) };
  }

  async getAskContext(orgId: string): Promise<AskContextBundle> {
    const todayIso = getISTDateString();
    const [notesRes, tasksRes, billsRes, ledgerRes, invRes, kbRes] =
      await Promise.all([
        this.client
          .from('assistant_notes')
          .select('*')
          .eq('org_id', orgId)
          .order('updated_at', { ascending: false })
          .limit(30),
        this.client
          .from('staff_tasks')
          .select('*')
          .eq('org_id', orgId)
          .in('status', ['open', 'in_progress'])
          .limit(20),
        this.client
          .from('recurring_bills')
          .select('*')
          .eq('org_id', orgId)
          .eq('is_active', true),
        this.client
          .from('ledger_records')
          .select('*')
          .eq('org_id', orgId)
          .neq('status', 'void')
          .order('created_at', { ascending: false })
          .limit(20),
        this.client
          .from('inventory_items')
          .select('name, current_stock, low_stock_threshold, unit')
          .eq('org_id', orgId),
        this.client
          .from('clinic_knowledge_base')
          .select('timings')
          .eq('org_id', orgId)
          .maybeSingle(),
      ]);

    const lowStockItems = (invRes.data ?? [])
      .filter((i) => Number(i.current_stock) <= Number(i.low_stock_threshold))
      .map((i) => ({
        name: String(i.name),
        current_stock: Number(i.current_stock),
        unit: String(i.unit),
      }));

    void todayIso;
    return {
      notes: (notesRes.data ?? []) as AssistantNote[],
      openTasks: (tasksRes.data ?? []) as StaffTask[],
      activeBills: (billsRes.data ?? []) as RecurringBill[],
      recentLedger: (ledgerRes.data ?? []) as LedgerRecord[],
      lowStockItems,
      clinicTimings: (kbRes.data?.timings as string | null) ?? null,
    };
  }
}
