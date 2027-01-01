import type { SupabaseClient } from '@supabase/supabase-js';
import { computeNextOccurrenceIst } from '@rasayani/shared/reminders';
import type {
  AuditAction,
  LedgerRecord,
  RecurrenceRule,
  ReminderCreatedVia,
  ReminderDeliveryMode,
  ReminderPrefs,
  ReminderPriority,
  ReminderRecord,
  ReminderType,
  VoiceLocale,
  VoiceProfile,
  VoiceProfileMode,
} from '@rasayani/shared/types';

export interface CreateReminderInput {
  org_id: string;
  reminder_type: ReminderType;
  title: string;
  description?: string | null;
  party_name?: string | null;
  linked_ledger_id?: string | null;
  linked_booking_id?: string | null;
  assignee_name?: string | null;
  assignee_staff_id?: string | null;
  target_chat_jid: string;
  due_at: string;
  recurrence_rule?: RecurrenceRule;
  recurrence_interval_days?: number | null;
  priority?: ReminderPriority;
  pre_alert_minutes?: number;
  created_via: ReminderCreatedVia;
  created_by_staff_id?: string | null;
  delivery_mode?: ReminderDeliveryMode;
  voice_profile_id?: string | null;
  voice_locale?: VoiceLocale;
  escalation_enabled?: boolean;
  escalation_max_steps?: number;
}

export interface SaveVoiceProfileInput {
  org_id: string;
  created_by_staff_id?: string | null;
  name: string;
  slug: string;
  mode: VoiceProfileMode;
  language_code?: VoiceLocale;
  audio_mime_type?: string | null;
  audio_size_bytes?: number | null;
  audio_duration_sec?: number | null;
  audio_base64?: string | null;
  external_voice_id?: string | null;
  is_default?: boolean;
}

export interface ClinicSearchResults {
  reminders: ReminderRecord[];
  ledgerRecords: LedgerRecord[];
  bookings: Array<{
    id: string;
    lead_code: string;
    patient_first_name: string;
    service_requested: string;
    preferred_date: string;
    preferred_time: string;
    status: string;
  }>;
}

export interface ReminderRepoInterface {
  getOrCreatePrefs(orgId: string): Promise<ReminderPrefs>;
  createReminder(input: CreateReminderInput): Promise<ReminderRecord>;
  findActiveConflicts(
    orgId: string,
    targetDueAt: Date,
    excludeId?: string,
    windowMinutes?: number
  ): Promise<ReminderRecord[]>;
  findByShortCode(orgId: string, shortCode: string): Promise<ReminderRecord | null>;
  findByAlertMessageId(orgId: string, waMessageId: string): Promise<ReminderRecord | null>;
  listByWindow(orgId: string, startIso: string, endIso: string): Promise<ReminderRecord[]>;
  listOverdue(orgId: string, nowIso: string): Promise<ReminderRecord[]>;
  markDone(
    orgId: string,
    reminderId: string,
    actorIdentifier: string
  ): Promise<{ completed: ReminderRecord; nextOccurrence: ReminderRecord | null }>;
  snoozeReminder(
    orgId: string,
    reminderId: string,
    newDueAtIso: string,
    actorIdentifier: string
  ): Promise<ReminderRecord>;
  rescheduleReminder(
    orgId: string,
    reminderId: string,
    newDueAtIso: string,
    actorIdentifier: string
  ): Promise<ReminderRecord>;
  cancelReminder(
    orgId: string,
    reminderId: string,
    actorIdentifier: string
  ): Promise<ReminderRecord>;
  getDuePreAlerts(orgId: string, nowIso: string): Promise<ReminderRecord[]>;
  claimPreAlertAtomically(orgId: string, reminderId: string): Promise<boolean>;
  getDueReminders(orgId: string, nowIso: string): Promise<ReminderRecord[]>;
  claimReminderAtomically(orgId: string, reminderId: string): Promise<boolean>;
  saveAlertMessageId(orgId: string, reminderId: string, waMessageId: string): Promise<void>;
  getPendingEscalations(
    orgId: string,
    cutoffIso: string
  ): Promise<ReminderRecord[]>;
  claimEscalationAtomically(orgId: string, reminderId: string): Promise<boolean>;
  searchAcrossClinic(orgId: string, query: string): Promise<ClinicSearchResults>;
  getLowStockCount(orgId: string): Promise<number>;
  getOpenDuesSummary(orgId: string): Promise<{ count: number; totalInr: number }>;

  // Update 9 — Voice Profiles & 4-Stage Repeat-Ping Escalation Ladder
  listVoiceProfiles?(orgId: string): Promise<VoiceProfile[]>;
  getVoiceProfileById?(orgId: string, profileId: string): Promise<VoiceProfile | null>;
  getVoiceProfileBySlug?(orgId: string, slug: string): Promise<VoiceProfile | null>;
  getDefaultVoiceProfile?(orgId: string): Promise<VoiceProfile | null>;
  saveVoiceProfile?(input: SaveVoiceProfileInput): Promise<VoiceProfile>;
  setDefaultVoiceProfile?(orgId: string, slugOrId: string): Promise<VoiceProfile | null>;
  findByAnySentMessageId?(orgId: string, waMessageId: string): Promise<ReminderRecord | null>;
  appendSentMessageId?(orgId: string, reminderId: string, waMessageId: string): Promise<void>;
  updateVoiceDeliveryState?(
    orgId: string,
    reminderId: string,
    patch: {
      escalation_step?: number;
      next_escalation_at?: string | null;
      voice_fallback_reason?: string | null;
    }
  ): Promise<void>;
  getDueEscalationSteps?(orgId: string, nowIso: string): Promise<ReminderRecord[]>;
  claimEscalationStepAtomically?(
    orgId: string,
    reminderId: string,
    expectedStep: number,
    nextStep: number,
    nextEscalationAtIso: string | null
  ): Promise<boolean>;
  acknowledgeReminder?(
    orgId: string,
    reminderId: string,
    actorIdentifier: string
  ): Promise<ReminderRecord | null>;
  writeVoiceAudit?(
    orgId: string,
    action: AuditAction,
    actorIdentifier: string,
    state: Record<string, unknown>,
    reason: string
  ): Promise<void>;
}

const DEFAULT_PREFS = (orgId: string): ReminderPrefs => ({
  org_id: orgId,
  quiet_hours_enabled: true,
  quiet_start_ist: '22:00',
  quiet_end_ist: '07:30',
  default_pre_alert_minutes: 15,
  high_priority_nudge_minutes: 30,
  auto_due_followup_days: 3,
  auto_due_followup_enabled: true,
  auto_booking_prep_minutes: 60,
  auto_booking_checkin_enabled: true,
  default_delivery_mode: 'text',
  default_voice_profile_id: null,
  default_voice_locale: 'auto',
  urgent_override_quiet_hours: false,
  updated_at: new Date().toISOString(),
});

export class SupabaseReminderRepository implements ReminderRepoInterface {
  constructor(private readonly client: SupabaseClient) {}

  private async writeAudit(
    orgId: string,
    action: AuditAction,
    actorIdentifier: string,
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
        actor_identifier: actorIdentifier,
        new_state: state,
        reason,
      })
      .then(() => undefined, () => undefined);
  }

  async writeVoiceAudit(
    orgId: string,
    action: AuditAction,
    actorIdentifier: string,
    state: Record<string, unknown>,
    reason: string
  ): Promise<void> {
    await this.writeAudit(orgId, action, actorIdentifier, state, reason);
  }

  async getOrCreatePrefs(orgId: string): Promise<ReminderPrefs> {
    const { data, error } = await this.client
      .from('reminder_prefs')
      .select('*')
      .eq('org_id', orgId)
      .maybeSingle();

    if (error) {
      return DEFAULT_PREFS(orgId);
    }
    if (data) return { ...DEFAULT_PREFS(orgId), ...(data as ReminderPrefs) };

    const { data: inserted } = await this.client
      .from('reminder_prefs')
      .upsert({ org_id: orgId }, { onConflict: 'org_id' })
      .select('*')
      .single();

    return inserted
      ? { ...DEFAULT_PREFS(orgId), ...(inserted as ReminderPrefs) }
      : DEFAULT_PREFS(orgId);
  }

  private async allocateShortCode(): Promise<string> {
    const { data, error } = await this.client.rpc('next_reminder_short_code');
    if (!error && typeof data === 'string' && data.startsWith('RM-')) {
      return data;
    }
    return `RM-${Math.floor(1000 + Math.random() * 8999)}`;
  }

  async createReminder(input: CreateReminderInput): Promise<ReminderRecord> {
    const shortCode = await this.allocateShortCode();
    const baseRow: Record<string, unknown> = {
      org_id: input.org_id,
      short_code: shortCode,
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
      created_via: input.created_via,
      created_by_staff_id: input.created_by_staff_id ?? null,
    };

    const hasVoiceCols =
      (input.delivery_mode && input.delivery_mode !== 'text') ||
      Boolean(input.voice_profile_id) ||
      Boolean(input.escalation_enabled) ||
      (input.voice_locale && input.voice_locale !== 'auto');

    const fullRow = hasVoiceCols
      ? {
          ...baseRow,
          delivery_mode: input.delivery_mode ?? 'text',
          voice_profile_id: input.voice_profile_id ?? null,
          voice_locale: input.voice_locale ?? 'auto',
          escalation_enabled: Boolean(input.escalation_enabled),
          escalation_max_steps: input.escalation_max_steps ?? 3,
        }
      : baseRow;

    let { data, error } = await this.client
      .from('reminders')
      .insert(fullRow)
      .select('*')
      .single();

    // Graceful fallback if migration 013 has not been applied yet
    if (error && hasVoiceCols && error.code === '42703') {
      const retry = await this.client
        .from('reminders')
        .insert(baseRow)
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data) {
      throw new Error(`Failed to create reminder: ${error?.message ?? 'unknown'}`);
    }

    const row = data as ReminderRecord;
    await this.writeAudit(
      input.org_id,
      'reminder_created',
      input.created_by_staff_id ?? 'system',
      {
        short_code: row.short_code,
        due_at: row.due_at,
        type: row.reminder_type,
        delivery_mode: row.delivery_mode ?? 'text',
      },
      `Created reminder ${row.short_code}`
    );
    return row;
  }

  async findActiveConflicts(
    orgId: string,
    targetDueAt: Date,
    excludeId?: string,
    windowMinutes = 30
  ): Promise<ReminderRecord[]> {
    const start = new Date(targetDueAt.getTime() - windowMinutes * 60_000).toISOString();
    const end = new Date(targetDueAt.getTime() + windowMinutes * 60_000).toISOString();
    let query = this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .in('status', ['scheduled', 'snoozed', 'fired'])
      .gte('due_at', start)
      .lte('due_at', end);

    if (excludeId) query = query.neq('id', excludeId);

    const { data, error } = await query;
    if (error || !data) return [];
    return data as ReminderRecord[];
  }

  async findByShortCode(
    orgId: string,
    shortCode: string
  ): Promise<ReminderRecord | null> {
    const normalized = shortCode.trim().toUpperCase();
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .eq('short_code', normalized)
      .maybeSingle();

    if (error || !data) return null;
    return data as ReminderRecord;
  }

  async findByAlertMessageId(
    orgId: string,
    waMessageId: string
  ): Promise<ReminderRecord | null> {
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .eq('alert_wa_message_id', waMessageId)
      .maybeSingle();

    if (!error && data) return data as ReminderRecord;
    return null;
  }

  async findByAnySentMessageId(
    orgId: string,
    waMessageId: string
  ): Promise<ReminderRecord | null> {
    const direct = await this.findByAlertMessageId(orgId, waMessageId);
    if (direct) return direct;

    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .contains('sent_wa_msg_ids', [waMessageId])
      .limit(1)
      .maybeSingle();

    if (error || !data) return null;
    return data as ReminderRecord;
  }

  async listByWindow(
    orgId: string,
    startIso: string,
    endIso: string
  ): Promise<ReminderRecord[]> {
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .in('status', ['scheduled', 'snoozed', 'fired'])
      .gte('due_at', startIso)
      .lte('due_at', endIso)
      .order('due_at', { ascending: true });

    if (error || !data) return [];
    return data as ReminderRecord[];
  }

  async listOverdue(orgId: string, nowIso: string): Promise<ReminderRecord[]> {
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .in('status', ['scheduled', 'snoozed', 'fired'])
      .lt('due_at', nowIso)
      .order('due_at', { ascending: true });

    if (error || !data) return [];
    return data as ReminderRecord[];
  }

  async markDone(
    orgId: string,
    reminderId: string,
    actorIdentifier: string
  ): Promise<{ completed: ReminderRecord; nextOccurrence: ReminderRecord | null }> {
    const nowIso = new Date().toISOString();
    let { data, error } = await this.client
      .from('reminders')
      .update({
        status: 'done',
        completed_at: nowIso,
        acknowledged_at: nowIso,
        next_escalation_at: null,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .select('*')
      .single();

    if (error && error.code === '42703') {
      const retry = await this.client
        .from('reminders')
        .update({
          status: 'done',
          completed_at: nowIso,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', reminderId)
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data) {
      throw new Error(`Failed to mark reminder done: ${error?.message ?? 'not found'}`);
    }

    const completed = data as ReminderRecord;
    await this.writeAudit(
      orgId,
      'reminder_done',
      actorIdentifier,
      { short_code: completed.short_code },
      `Marked ${completed.short_code} done`
    );

    let nextOccurrence: ReminderRecord | null = null;
    if (completed.recurrence_rule !== 'none') {
      const nextDue = computeNextOccurrenceIst(
        new Date(completed.due_at),
        completed.recurrence_rule,
        completed.recurrence_interval_days
      );
      if (nextDue) {
        nextOccurrence = await this.createReminder({
          org_id: completed.org_id,
          reminder_type: completed.reminder_type,
          title: completed.title,
          description: completed.description,
          party_name: completed.party_name,
          assignee_name: completed.assignee_name,
          assignee_staff_id: completed.assignee_staff_id,
          target_chat_jid: completed.target_chat_jid,
          due_at: nextDue.toISOString(),
          recurrence_rule: completed.recurrence_rule,
          recurrence_interval_days: completed.recurrence_interval_days,
          priority: completed.priority,
          pre_alert_minutes: completed.pre_alert_minutes,
          created_via: completed.created_via,
          created_by_staff_id: completed.created_by_staff_id,
          delivery_mode: completed.delivery_mode,
          voice_profile_id: completed.voice_profile_id,
          voice_locale: completed.voice_locale,
          escalation_enabled: completed.escalation_enabled,
          escalation_max_steps: completed.escalation_max_steps,
        });
      }
    }

    return { completed, nextOccurrence };
  }

  async snoozeReminder(
    orgId: string,
    reminderId: string,
    newDueAtIso: string,
    actorIdentifier: string
  ): Promise<ReminderRecord> {
    const { data: existing } = await this.client
      .from('reminders')
      .select('snooze_count, short_code')
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .single();

    const nextCount = Number(existing?.snooze_count ?? 0) + 1;
    const nowIso = new Date().toISOString();
    let { data, error } = await this.client
      .from('reminders')
      .update({
        status: 'snoozed',
        due_at: newDueAtIso,
        fired_at: null,
        pre_alert_sent_at: null,
        escalation_sent_at: null,
        escalation_step: 0,
        next_escalation_at: null,
        acknowledged_at: null,
        snooze_count: nextCount,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .select('*')
      .single();

    if (error && error.code === '42703') {
      const retry = await this.client
        .from('reminders')
        .update({
          status: 'snoozed',
          due_at: newDueAtIso,
          fired_at: null,
          pre_alert_sent_at: null,
          escalation_sent_at: null,
          snooze_count: nextCount,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', reminderId)
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data) {
      throw new Error(`Failed to snooze reminder: ${error?.message ?? 'not found'}`);
    }

    const row = data as ReminderRecord;
    await this.writeAudit(
      orgId,
      'reminder_snoozed',
      actorIdentifier,
      { short_code: row.short_code, new_due_at: newDueAtIso, snooze_count: nextCount },
      `Snoozed ${row.short_code}`
    );
    return row;
  }

  async rescheduleReminder(
    orgId: string,
    reminderId: string,
    newDueAtIso: string,
    actorIdentifier: string
  ): Promise<ReminderRecord> {
    const nowIso = new Date().toISOString();
    let { data, error } = await this.client
      .from('reminders')
      .update({
        status: 'scheduled',
        due_at: newDueAtIso,
        fired_at: null,
        pre_alert_sent_at: null,
        escalation_sent_at: null,
        escalation_step: 0,
        next_escalation_at: null,
        acknowledged_at: null,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .select('*')
      .single();

    if (error && error.code === '42703') {
      const retry = await this.client
        .from('reminders')
        .update({
          status: 'scheduled',
          due_at: newDueAtIso,
          fired_at: null,
          pre_alert_sent_at: null,
          escalation_sent_at: null,
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', reminderId)
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data) {
      throw new Error(`Failed to reschedule reminder: ${error?.message ?? 'not found'}`);
    }

    const row = data as ReminderRecord;
    await this.writeAudit(
      orgId,
      'reminder_rescheduled',
      actorIdentifier,
      { short_code: row.short_code, new_due_at: newDueAtIso },
      `Rescheduled ${row.short_code}`
    );
    return row;
  }

  async cancelReminder(
    orgId: string,
    reminderId: string,
    actorIdentifier: string
  ): Promise<ReminderRecord> {
    const nowIso = new Date().toISOString();
    let { data, error } = await this.client
      .from('reminders')
      .update({
        status: 'cancelled',
        acknowledged_at: nowIso,
        next_escalation_at: null,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .select('*')
      .single();

    if (error && error.code === '42703') {
      const retry = await this.client
        .from('reminders')
        .update({
          status: 'cancelled',
          updated_at: nowIso,
        })
        .eq('org_id', orgId)
        .eq('id', reminderId)
        .select('*')
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error || !data) {
      throw new Error(`Failed to cancel reminder: ${error?.message ?? 'not found'}`);
    }

    const row = data as ReminderRecord;
    await this.writeAudit(
      orgId,
      'reminder_cancelled',
      actorIdentifier,
      { short_code: row.short_code },
      `Cancelled ${row.short_code}`
    );
    return row;
  }

  async acknowledgeReminder(
    orgId: string,
    reminderId: string,
    actorIdentifier: string
  ): Promise<ReminderRecord | null> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('reminders')
      .update({
        acknowledged_at: nowIso,
        next_escalation_at: null,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .select('*')
      .maybeSingle();

    if (error || !data) return null;
    const row = data as ReminderRecord;
    await this.writeAudit(
      orgId,
      'reminder_acknowledged',
      actorIdentifier,
      { short_code: row.short_code },
      `Acknowledged ${row.short_code} and stopped escalation pings`
    );
    return row;
  }

  async getDuePreAlerts(orgId: string, nowIso: string): Promise<ReminderRecord[]> {
    const lookaheadIso = new Date(new Date(nowIso).getTime() + 180 * 60_000).toISOString();
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'scheduled')
      .gt('pre_alert_minutes', 0)
      .is('pre_alert_sent_at', null)
      .gt('due_at', nowIso)
      .lte('due_at', lookaheadIso);

    if (error || !data) return [];
    const nowMs = new Date(nowIso).getTime();
    return (data as ReminderRecord[]).filter((r) => {
      const dueMs = new Date(r.due_at).getTime();
      return nowMs >= dueMs - r.pre_alert_minutes * 60_000;
    });
  }

  async claimPreAlertAtomically(orgId: string, reminderId: string): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('reminders')
      .update({ pre_alert_sent_at: nowIso, updated_at: nowIso })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .is('pre_alert_sent_at', null)
      .select('id');

    return !error && Array.isArray(data) && data.length > 0;
  }

  async getDueReminders(orgId: string, nowIso: string): Promise<ReminderRecord[]> {
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .in('status', ['scheduled', 'snoozed'])
      .is('fired_at', null)
      .lte('due_at', nowIso)
      .order('due_at', { ascending: true });

    if (error || !data) return [];
    return data as ReminderRecord[];
  }

  async claimReminderAtomically(orgId: string, reminderId: string): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('reminders')
      .update({ status: 'fired', fired_at: nowIso, updated_at: nowIso })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .in('status', ['scheduled', 'snoozed'])
      .is('fired_at', null)
      .select('id');

    return !error && Array.isArray(data) && data.length > 0;
  }

  async saveAlertMessageId(
    orgId: string,
    reminderId: string,
    waMessageId: string
  ): Promise<void> {
    await this.appendSentMessageId(orgId, reminderId, waMessageId, true);
  }

  async appendSentMessageId(
    orgId: string,
    reminderId: string,
    waMessageId: string,
    setPrimaryAlert = false
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const { data: existing } = await this.client
      .from('reminders')
      .select('alert_wa_message_id, sent_wa_msg_ids')
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .maybeSingle();

    const prevIds = Array.isArray(existing?.sent_wa_msg_ids)
      ? (existing!.sent_wa_msg_ids as string[])
      : [];
    const nextIds = prevIds.includes(waMessageId)
      ? prevIds
      : [...prevIds, waMessageId];

    const patch: Record<string, unknown> = {
      sent_wa_msg_ids: nextIds,
      updated_at: nowIso,
    };
    if (setPrimaryAlert || !existing?.alert_wa_message_id) {
      patch.alert_wa_message_id = waMessageId;
    }

    const { error } = await this.client
      .from('reminders')
      .update(patch)
      .eq('org_id', orgId)
      .eq('id', reminderId);

    if (error && error.code === '42703') {
      await this.client
        .from('reminders')
        .update({ alert_wa_message_id: waMessageId, updated_at: nowIso })
        .eq('org_id', orgId)
        .eq('id', reminderId);
    }
  }

  async updateVoiceDeliveryState(
    orgId: string,
    reminderId: string,
    patch: {
      escalation_step?: number;
      next_escalation_at?: string | null;
      voice_fallback_reason?: string | null;
    }
  ): Promise<void> {
    await this.client
      .from('reminders')
      .update({
        ...patch,
        updated_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .then(() => undefined, () => undefined);
  }

  async getDueEscalationSteps(
    orgId: string,
    nowIso: string
  ): Promise<ReminderRecord[]> {
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'fired')
      .eq('escalation_enabled', true)
      .is('acknowledged_at', null)
      .not('next_escalation_at', 'is', null)
      .lte('next_escalation_at', nowIso)
      .order('next_escalation_at', { ascending: true });

    if (error || !data) return [];
    return data as ReminderRecord[];
  }

  async claimEscalationStepAtomically(
    orgId: string,
    reminderId: string,
    expectedStep: number,
    nextStep: number,
    nextEscalationAtIso: string | null
  ): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('reminders')
      .update({
        escalation_step: nextStep,
        next_escalation_at: nextEscalationAtIso,
        escalation_sent_at: nowIso,
        updated_at: nowIso,
      })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .eq('status', 'fired')
      .eq('escalation_step', expectedStep)
      .is('acknowledged_at', null)
      .select('id');

    return !error && Array.isArray(data) && data.length > 0;
  }

  async getPendingEscalations(
    orgId: string,
    cutoffIso: string
  ): Promise<ReminderRecord[]> {
    const { data, error } = await this.client
      .from('reminders')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'fired')
      .in('priority', ['high', 'urgent'])
      .is('escalation_sent_at', null)
      .lte('fired_at', cutoffIso);

    if (error || !data) return [];
    return (data as ReminderRecord[]).filter((r) => !r.escalation_enabled);
  }

  async claimEscalationAtomically(
    orgId: string,
    reminderId: string
  ): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('reminders')
      .update({ escalation_sent_at: nowIso, updated_at: nowIso })
      .eq('org_id', orgId)
      .eq('id', reminderId)
      .eq('status', 'fired')
      .is('escalation_sent_at', null)
      .select('id');

    return !error && Array.isArray(data) && data.length > 0;
  }

  // ─── Voice Profile Repository Methods ───
  async listVoiceProfiles(orgId: string): Promise<VoiceProfile[]> {
    const { data, error } = await this.client
      .from('voice_profiles')
      .select(
        'id, org_id, created_by_staff_id, name, slug, mode, language_code, audio_mime_type, audio_size_bytes, audio_duration_sec, external_voice_id, is_default, created_at, updated_at'
      )
      .eq('org_id', orgId)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: false });

    if (error || !data) return [];
    return data as VoiceProfile[];
  }

  async getVoiceProfileById(
    orgId: string,
    profileId: string
  ): Promise<VoiceProfile | null> {
    const { data, error } = await this.client
      .from('voice_profiles')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', profileId)
      .maybeSingle();

    if (error || !data) return null;
    return data as VoiceProfile;
  }

  async getVoiceProfileBySlug(
    orgId: string,
    slug: string
  ): Promise<VoiceProfile | null> {
    const { data, error } = await this.client
      .from('voice_profiles')
      .select('*')
      .eq('org_id', orgId)
      .eq('slug', slug.trim().toLowerCase())
      .maybeSingle();

    if (error || !data) return null;
    return data as VoiceProfile;
  }

  async getDefaultVoiceProfile(orgId: string): Promise<VoiceProfile | null> {
    const { data } = await this.client
      .from('voice_profiles')
      .select('*')
      .eq('org_id', orgId)
      .eq('is_default', true)
      .maybeSingle();

    if (data) return data as VoiceProfile;

    const { data: fallback } = await this.client
      .from('voice_profiles')
      .select('*')
      .eq('org_id', orgId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    return (fallback as VoiceProfile | null) ?? null;
  }

  async saveVoiceProfile(input: SaveVoiceProfileInput): Promise<VoiceProfile> {
    const existingList = await this.listVoiceProfiles(input.org_id);
    const shouldBeDefault =
      input.is_default === true || existingList.length === 0;

    if (shouldBeDefault && existingList.some((p) => p.is_default)) {
      await this.client
        .from('voice_profiles')
        .update({ is_default: false, updated_at: new Date().toISOString() })
        .eq('org_id', input.org_id)
        .eq('is_default', true);
    }

    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('voice_profiles')
      .upsert(
        {
          org_id: input.org_id,
          created_by_staff_id: input.created_by_staff_id ?? null,
          name: input.name,
          slug: input.slug,
          mode: input.mode,
          language_code: input.language_code ?? 'en-IN',
          audio_mime_type: input.audio_mime_type ?? null,
          audio_size_bytes: input.audio_size_bytes ?? null,
          audio_duration_sec: input.audio_duration_sec ?? null,
          audio_base64: input.audio_base64 ?? null,
          external_voice_id: input.external_voice_id ?? null,
          is_default: shouldBeDefault,
          updated_at: nowIso,
        },
        { onConflict: 'org_id,slug' }
      )
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`Failed to save voice profile: ${error?.message ?? 'unknown'}`);
    }

    const profile = data as VoiceProfile;
    await this.writeAudit(
      input.org_id,
      'voice_profile_uploaded',
      input.created_by_staff_id ?? 'whatsapp_user',
      {
        slug: profile.slug,
        mode: profile.mode,
        size_bytes: profile.audio_size_bytes,
        is_default: profile.is_default,
      },
      `Uploaded voice profile "${profile.name}" (${profile.slug})`
    );
    return profile;
  }

  async setDefaultVoiceProfile(
    orgId: string,
    slugOrId: string
  ): Promise<VoiceProfile | null> {
    const clean = slugOrId.trim().toLowerCase();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      clean
    );
    const target = isUuid
      ? await this.getVoiceProfileById(orgId, clean)
      : await this.getVoiceProfileBySlug(orgId, clean);

    if (!target) return null;

    const nowIso = new Date().toISOString();
    await this.client
      .from('voice_profiles')
      .update({ is_default: false, updated_at: nowIso })
      .eq('org_id', orgId)
      .eq('is_default', true);

    const { data, error } = await this.client
      .from('voice_profiles')
      .update({ is_default: true, updated_at: nowIso })
      .eq('org_id', orgId)
      .eq('id', target.id)
      .select('*')
      .single();

    if (error || !data) return null;
    return data as VoiceProfile;
  }

  async searchAcrossClinic(
    orgId: string,
    query: string
  ): Promise<ClinicSearchResults> {
    const q = query.trim();
    const pattern = `%${q}%`;

    const [remRes, ledRes, bookRes] = await Promise.all([
      this.client
        .from('reminders')
        .select('*')
        .eq('org_id', orgId)
        .in('status', ['scheduled', 'snoozed', 'fired'])
        .or(`title.ilike.${pattern},party_name.ilike.${pattern},short_code.ilike.${pattern}`)
        .order('due_at', { ascending: true })
        .limit(8),
      this.client
        .from('ledger_records')
        .select('*')
        .eq('org_id', orgId)
        .neq('status', 'void')
        .or(`party_name.ilike.${pattern},description.ilike.${pattern},short_code.ilike.${pattern}`)
        .order('created_at', { ascending: false })
        .limit(8),
      this.client
        .from('booking_requests')
        .select('id, lead_code, patient_first_name, service_requested, preferred_date, preferred_time, status')
        .eq('org_id', orgId)
        .or(`patient_first_name.ilike.${pattern},service_requested.ilike.${pattern},lead_code.ilike.${pattern}`)
        .order('created_at', { ascending: false })
        .limit(5),
    ]);

    return {
      reminders: (remRes.data ?? []) as ReminderRecord[],
      ledgerRecords: (ledRes.data ?? []) as LedgerRecord[],
      bookings: (bookRes.data ?? []) as ClinicSearchResults['bookings'],
    };
  }

  async getLowStockCount(orgId: string): Promise<number> {
    const { data, error } = await this.client
      .from('inventory_items')
      .select('current_stock, low_stock_threshold')
      .eq('org_id', orgId);

    if (error || !data) return 0;
    return data.filter(
      (i) => Number(i.current_stock) <= Number(i.low_stock_threshold)
    ).length;
  }

  async getOpenDuesSummary(
    orgId: string
  ): Promise<{ count: number; totalInr: number }> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('amount_inr')
      .eq('org_id', orgId)
      .eq('record_type', 'due')
      .eq('status', 'open');

    if (error || !data) return { count: 0, totalInr: 0 };
    return {
      count: data.length,
      totalInr: data.reduce((sum, r) => sum + Number(r.amount_inr ?? 0), 0),
    };
  }
}
