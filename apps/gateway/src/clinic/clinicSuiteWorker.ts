import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getISTDateString } from '@rasayani/shared/parser';
import { extractFirstName, sanitizeForStaffGroup } from '@rasayani/shared/privacy';
import {
  advanceLeadDrip,
  buildAppointmentReminderMessage,
  buildLeadDripMessage,
  buildMissedCallAutoReply,
  buildPostVisitRetentionMessage,
  buildTokenStatusMessage,
  computeInitialLeadDripAt,
  computeNextRetentionState,
  deferIfQuietHoursIst,
  formatTokenCode,
  normalizeIndianPhone,
  phoneToWhatsappJid,
} from '@rasayani/shared/clinicSuite';
import type {
  ClinicAppointment,
  ClinicLead,
  ClinicQueueToken,
  Organization,
  PatientCallTask,
  PostVisitStage,
  StaffMember,
} from '@rasayani/shared/types';
import { evaluateAccess } from '../router/roleGuard.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';

export interface ClinicSuiteStore {
  getDueAppointmentReminders(
    orgId: string,
    window24Start: string,
    window24End: string,
    window2Start: string,
    window2End: string
  ): Promise<{ r24: ClinicAppointment[]; r2: ClinicAppointment[] }>;
  claimAppointmentReminder(
    orgId: string,
    apptId: string,
    kind: '24h' | '2h'
  ): Promise<boolean>;
  getUnconfirmedAppointmentsWithin4h(
    orgId: string,
    nowIso: string,
    cutoff4hIso: string
  ): Promise<ClinicAppointment[]>;
  hasPendingCallTaskForAppointment(orgId: string, apptId: string): Promise<boolean>;
  createCallTask(input: {
    org_id: string;
    patient_name: string;
    patient_phone: string;
    patient_jid?: string | null;
    reason: PatientCallTask['reason'];
    priority: number;
    linked_appointment_id?: string | null;
    wa_auto_reply_sent_at?: string | null;
  }): Promise<PatientCallTask>;
  getDueLeadDrips(orgId: string, nowIso: string): Promise<ClinicLead[]>;
  claimLeadDrip(
    orgId: string,
    leadId: string,
    expectedStep: number,
    nextStep: number,
    nextStatus: 'active' | 'completed',
    nextDripAtIso: string | null
  ): Promise<boolean>;
  getDueRetentionLeads(orgId: string, nowIso: string): Promise<ClinicLead[]>;
  claimLeadRetention(
    orgId: string,
    leadId: string,
    expectedStage: PostVisitStage,
    nextStage: PostVisitStage,
    nextRetentionAtIso: string | null
  ): Promise<boolean>;
  isPhoneOptedOut(orgId: string, phoneDigits: string): Promise<boolean>;
  stopActiveDripsForSender(
    orgId: string,
    phoneDigits: string | null,
    senderJid: string | null
  ): Promise<number>;
  findLatestRemindedAppointmentForSender(
    orgId: string,
    phoneDigits: string | null,
    senderJid: string | null
  ): Promise<ClinicAppointment | null>;
  confirmAppointmentByPatient(orgId: string, apptId: string): Promise<void>;
  issueNextToken(input: {
    org_id: string;
    queue_date: string;
    patient_name: string;
    resource_name: string;
    patient_phone?: string | null;
    patient_jid?: string | null;
  }): Promise<ClinicQueueToken>;
  advanceNextWaitingToken(
    orgId: string,
    queueDate: string,
    resourceFilter?: string | null
  ): Promise<{ token: ClinicQueueToken | null; aheadRemaining: number }>;
  createLead(input: {
    org_id: string;
    patient_name: string;
    patient_phone: string;
    patient_jid: string | null;
    treatment_interest: string;
    source: ClinicLead['source'];
    next_drip_at: string;
  }): Promise<ClinicLead>;
}

export class SupabaseClinicSuiteStore implements ClinicSuiteStore {
  constructor(private readonly client: SupabaseClient) {}

  async getDueAppointmentReminders(
    orgId: string,
    window24Start: string,
    window24End: string,
    window2Start: string,
    window2End: string
  ): Promise<{ r24: ClinicAppointment[]; r2: ClinicAppointment[] }> {
    const [res24, res2] = await Promise.all([
      this.client
        .from('clinic_appointments')
        .select('*')
        .eq('org_id', orgId)
        .eq('status', 'confirmed')
        .is('reminder_24h_sent_at', null)
        .gte('slot_start_at', window24Start)
        .lte('slot_start_at', window24End),
      this.client
        .from('clinic_appointments')
        .select('*')
        .eq('org_id', orgId)
        .eq('status', 'confirmed')
        .is('reminder_2h_sent_at', null)
        .gte('slot_start_at', window2Start)
        .lte('slot_start_at', window2End),
    ]);
    return {
      r24: (res24.data ?? []) as ClinicAppointment[],
      r2: (res2.data ?? []) as ClinicAppointment[],
    };
  }

  async claimAppointmentReminder(
    orgId: string,
    apptId: string,
    kind: '24h' | '2h'
  ): Promise<boolean> {
    const col = kind === '24h' ? 'reminder_24h_sent_at' : 'reminder_2h_sent_at';
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('clinic_appointments')
      .update({ [col]: nowIso, updated_at: nowIso })
      .eq('org_id', orgId)
      .eq('id', apptId)
      .is(col, null)
      .select('id');
    return !error && Array.isArray(data) && data.length > 0;
  }

  async getUnconfirmedAppointmentsWithin4h(
    orgId: string,
    nowIso: string,
    cutoff4hIso: string
  ): Promise<ClinicAppointment[]> {
    const { data, error } = await this.client
      .from('clinic_appointments')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'confirmed')
      .is('patient_confirmed_at', null)
      .gte('slot_start_at', nowIso)
      .lte('slot_start_at', cutoff4hIso);
    if (error || !data) return [];
    return data as ClinicAppointment[];
  }

  async hasPendingCallTaskForAppointment(
    orgId: string,
    apptId: string
  ): Promise<boolean> {
    const { data } = await this.client
      .from('patient_call_tasks')
      .select('id')
      .eq('org_id', orgId)
      .eq('linked_appointment_id', apptId)
      .limit(1);
    return Array.isArray(data) && data.length > 0;
  }

  async createCallTask(input: {
    org_id: string;
    patient_name: string;
    patient_phone: string;
    patient_jid?: string | null;
    reason: PatientCallTask['reason'];
    priority: number;
    linked_appointment_id?: string | null;
    wa_auto_reply_sent_at?: string | null;
  }): Promise<PatientCallTask> {
    const { data, error } = await this.client
      .from('patient_call_tasks')
      .insert({
        org_id: input.org_id,
        patient_name: input.patient_name,
        patient_phone: normalizeIndianPhone(input.patient_phone),
        patient_jid: input.patient_jid ?? phoneToWhatsappJid(input.patient_phone),
        reason: input.reason,
        priority: input.priority,
        status: 'pending',
        linked_appointment_id: input.linked_appointment_id ?? null,
        wa_auto_reply_sent_at: input.wa_auto_reply_sent_at ?? null,
      })
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`Failed to create call task: ${error?.message ?? 'unknown'}`);
    }
    return data as PatientCallTask;
  }

  async getDueLeadDrips(orgId: string, nowIso: string): Promise<ClinicLead[]> {
    const { data, error } = await this.client
      .from('clinic_leads')
      .select('*')
      .eq('org_id', orgId)
      .eq('drip_status', 'active')
      .not('next_drip_at', 'is', null)
      .lte('next_drip_at', nowIso)
      .order('next_drip_at', { ascending: true })
      .limit(20);
    if (error || !data) return [];
    return data as ClinicLead[];
  }

  async claimLeadDrip(
    orgId: string,
    leadId: string,
    expectedStep: number,
    nextStep: number,
    nextStatus: 'active' | 'completed',
    nextDripAtIso: string | null
  ): Promise<boolean> {
    const { data, error } = await this.client
      .from('clinic_leads')
      .update({
        drip_step: nextStep,
        drip_status: nextStatus,
        next_drip_at: nextDripAtIso,
        updated_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('id', leadId)
      .eq('drip_status', 'active')
      .eq('drip_step', expectedStep)
      .select('id');
    return !error && Array.isArray(data) && data.length > 0;
  }

  async getDueRetentionLeads(
    orgId: string,
    nowIso: string
  ): Promise<ClinicLead[]> {
    const { data, error } = await this.client
      .from('clinic_leads')
      .select('*')
      .eq('org_id', orgId)
      .not('next_retention_at', 'is', null)
      .lte('next_retention_at', nowIso)
      .order('next_retention_at', { ascending: true })
      .limit(20);
    if (error || !data) return [];
    return data as ClinicLead[];
  }

  async claimLeadRetention(
    orgId: string,
    leadId: string,
    expectedStage: PostVisitStage,
    nextStage: PostVisitStage,
    nextRetentionAtIso: string | null
  ): Promise<boolean> {
    const { data, error } = await this.client
      .from('clinic_leads')
      .update({
        post_visit_stage: nextStage,
        next_retention_at: nextRetentionAtIso,
        updated_at: new Date().toISOString(),
      })
      .eq('org_id', orgId)
      .eq('id', leadId)
      .eq('post_visit_stage', expectedStage)
      .select('id');
    return !error && Array.isArray(data) && data.length > 0;
  }

  async isPhoneOptedOut(orgId: string, phoneDigits: string): Promise<boolean> {
    if (!phoneDigits) return false;
    const { data } = await this.client
      .from('receptionist_contacts')
      .select('opted_out_broadcast')
      .eq('org_id', orgId)
      .or(`phone_e164.eq.+${phoneDigits},phone_e164.eq.${phoneDigits}`)
      .limit(1)
      .maybeSingle();
    return Boolean(data?.opted_out_broadcast);
  }

  async stopActiveDripsForSender(
    orgId: string,
    phoneDigits: string | null,
    senderJid: string | null
  ): Promise<number> {
    if (!phoneDigits && !senderJid) return 0;
    const filters: string[] = [];
    if (phoneDigits) filters.push(`patient_phone.eq.${phoneDigits}`);
    if (senderJid) filters.push(`patient_jid.eq.${senderJid}`);
    const { data: active } = await this.client
      .from('clinic_leads')
      .select('id, stage')
      .eq('org_id', orgId)
      .eq('drip_status', 'active')
      .or(filters.join(','));

    if (!active || active.length === 0) return 0;
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const row of active) {
      await this.client
        .from('clinic_leads')
        .update({
          drip_status: 'stopped_replied',
          next_drip_at: null,
          stage: row.stage === 'new' ? 'contacted' : row.stage,
          updated_at: nowIso,
        })
        .eq('id', row.id);
      count += 1;
    }
    return count;
  }

  async findLatestRemindedAppointmentForSender(
    orgId: string,
    phoneDigits: string | null,
    senderJid: string | null
  ): Promise<ClinicAppointment | null> {
    if (!phoneDigits && !senderJid) return null;
    const filters: string[] = [];
    if (phoneDigits) filters.push(`patient_phone.eq.${phoneDigits}`);
    if (senderJid) filters.push(`patient_jid.eq.${senderJid}`);

    const { data, error } = await this.client
      .from('clinic_appointments')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'confirmed')
      .or('reminder_24h_sent_at.not.is.null,reminder_2h_sent_at.not.is.null')
      .or(filters.join(','))
      .order('slot_start_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error || !data) return null;
    return data as ClinicAppointment;
  }

  async confirmAppointmentByPatient(orgId: string, apptId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.client
      .from('clinic_appointments')
      .update({ patient_confirmed_at: nowIso, updated_at: nowIso })
      .eq('org_id', orgId)
      .eq('id', apptId);
  }

  async issueNextToken(input: {
    org_id: string;
    queue_date: string;
    patient_name: string;
    resource_name: string;
    patient_phone?: string | null;
    patient_jid?: string | null;
  }): Promise<ClinicQueueToken> {
    const { data: latest } = await this.client
      .from('clinic_queue_tokens')
      .select('token_number')
      .eq('org_id', input.org_id)
      .eq('queue_date', input.queue_date)
      .order('token_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextNum = Number(latest?.token_number ?? 0) + 1;
    const { data, error } = await this.client
      .from('clinic_queue_tokens')
      .insert({
        org_id: input.org_id,
        queue_date: input.queue_date,
        token_number: nextNum,
        patient_name: input.patient_name,
        patient_phone: input.patient_phone ? normalizeIndianPhone(input.patient_phone) : null,
        patient_jid: input.patient_jid ?? (input.patient_phone ? phoneToWhatsappJid(input.patient_phone) : null),
        resource_name: input.resource_name || 'OPD Doctor',
        visit_type: 'walk_in',
        status: 'waiting',
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(`Failed to issue token: ${error?.message ?? 'unknown'}`);
    }
    return data as ClinicQueueToken;
  }

  async advanceNextWaitingToken(
    orgId: string,
    queueDate: string,
    resourceFilter?: string | null
  ): Promise<{ token: ClinicQueueToken | null; aheadRemaining: number }> {
    let query = this.client
      .from('clinic_queue_tokens')
      .select('*')
      .eq('org_id', orgId)
      .eq('queue_date', queueDate)
      .eq('status', 'waiting')
      .order('token_number', { ascending: true });

    if (resourceFilter && resourceFilter.trim()) {
      query = query.ilike('resource_name', `%${resourceFilter.trim()}%`);
    }

    const { data: waiting } = await query;
    if (!waiting || waiting.length === 0) {
      return { token: null, aheadRemaining: 0 };
    }

    const next = waiting[0] as ClinicQueueToken;
    const { data: updated, error } = await this.client
      .from('clinic_queue_tokens')
      .update({
        status: 'with_doctor',
        called_at: new Date().toISOString(),
        wa_last_notified_status: 'with_doctor',
      })
      .eq('id', next.id)
      .select('*')
      .single();

    if (error || !updated) return { token: null, aheadRemaining: waiting.length };
    return {
      token: updated as ClinicQueueToken,
      aheadRemaining: Math.max(0, waiting.length - 1),
    };
  }

  async createLead(input: {
    org_id: string;
    patient_name: string;
    patient_phone: string;
    patient_jid: string | null;
    treatment_interest: string;
    source: ClinicLead['source'];
    next_drip_at: string;
  }): Promise<ClinicLead> {
    const leadRef = `LG-${Math.floor(1000 + Math.random() * 8999)}`;
    const { data, error } = await this.client
      .from('clinic_leads')
      .insert({
        org_id: input.org_id,
        lead_ref: leadRef,
        patient_name: input.patient_name,
        patient_phone: normalizeIndianPhone(input.patient_phone),
        patient_jid: input.patient_jid,
        treatment_interest: input.treatment_interest,
        source: input.source,
        stage: 'new',
        drip_status: 'active',
        drip_step: 0,
        next_drip_at: input.next_drip_at,
      })
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`Failed to create lead: ${error?.message ?? 'unknown'}`);
    }
    return data as ClinicLead;
  }
}

export interface ClinicSuiteWorkerDeps {
  store: ClinicSuiteStore;
  outboundQueue: OutboundQueue;
  getOrg: () => Promise<Organization>;
  orgId: string;
  botReplyPrefix: string;
  logger: Logger;
  pollIntervalMs?: number;
  nowFn?: () => Date;
}

export class ClinicSuiteWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly pollIntervalMs: number;

  constructor(private readonly deps: ClinicSuiteWorkerDeps) {
    this.pollIntervalMs = deps.pollIntervalMs ?? 30_000;
  }

  private now(): Date {
    return this.deps.nowFn ? this.deps.nowFn() : new Date();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.deps.logger.info(
      { pollIntervalMs: this.pollIntervalMs },
      'Update 10 ClinicSuiteWorker started (30s IST polling)'
    );
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<{
    apptReminders: number;
    unconfirmedTasks: number;
    dripsSent: number;
    retentionSent: number;
  }> {
    if (this.running) {
      return { apptReminders: 0, unconfirmedTasks: 0, dripsSent: 0, retentionSent: 0 };
    }
    this.running = true;
    const stats = {
      apptReminders: 0,
      unconfirmedTasks: 0,
      dripsSent: 0,
      retentionSent: 0,
    };

    try {
      const org = await this.deps.getOrg();
      const now = this.now();
      const quiet = deferIfQuietHoursIst(now);
      const { store, outboundQueue, orgId } = this.deps;

      // 1. Unconfirmed appointments within 4h -> auto-create priority-1 call task
      const cutoff4hIso = new Date(now.getTime() + 4 * 3600_000).toISOString();
      const unconfirmed = await store.getUnconfirmedAppointmentsWithin4h(
        orgId,
        now.toISOString(),
        cutoff4hIso
      );
      for (const appt of unconfirmed) {
        if (!appt.patient_phone) continue;
        const already = await store.hasPendingCallTaskForAppointment(orgId, appt.id);
        if (already) continue;
        await store.createCallTask({
          org_id: orgId,
          patient_name: appt.patient_name,
          patient_phone: appt.patient_phone,
          patient_jid: appt.patient_jid,
          reason: 'unconfirmed_appt',
          priority: 1,
          linked_appointment_id: appt.id,
        });
        stats.unconfirmedTasks += 1;
      }

      // Skip outbound patient messages during 22:00–07:30 IST quiet hours
      if (quiet.deferred) {
        return stats;
      }

      // 2. 24h & 2h Appointment Reminders
      const w24Start = new Date(now.getTime() + 23.5 * 3600_000).toISOString();
      const w24End = new Date(now.getTime() + 24.5 * 3600_000).toISOString();
      const w2Start = new Date(now.getTime() + 1.75 * 3600_000).toISOString();
      const w2End = new Date(now.getTime() + 2.25 * 3600_000).toISOString();

      const { r24, r2 } = await store.getDueAppointmentReminders(
        orgId,
        w24Start,
        w24End,
        w2Start,
        w2End
      );

      for (const appt of r24) {
        const dest = appt.patient_jid ?? phoneToWhatsappJid(appt.patient_phone);
        if (!dest) continue;
        const claimed = await store.claimAppointmentReminder(orgId, appt.id, '24h');
        if (!claimed) continue;
        outboundQueue.enqueue({
          orgId,
          chatJid: dest,
          text: buildAppointmentReminderMessage({
            orgName: org.name,
            patientName: appt.patient_name,
            treatmentLabel: appt.treatment_label,
            slotStartAt: appt.slot_start_at,
            windowLabel: '24h',
          }),
        });
        stats.apptReminders += 1;
      }

      for (const appt of r2) {
        const dest = appt.patient_jid ?? phoneToWhatsappJid(appt.patient_phone);
        if (!dest) continue;
        const claimed = await store.claimAppointmentReminder(orgId, appt.id, '2h');
        if (!claimed) continue;
        outboundQueue.enqueue({
          orgId,
          chatJid: dest,
          text: buildAppointmentReminderMessage({
            orgName: org.name,
            patientName: appt.patient_name,
            treatmentLabel: appt.treatment_label,
            slotStartAt: appt.slot_start_at,
            windowLabel: '2h',
          }),
        });
        stats.apptReminders += 1;
      }

      // 3. ★ Lead Auto-Drip Runner (+2h / +24h / +3d)
      const dueDrips = await store.getDueLeadDrips(orgId, now.toISOString());
      for (const lead of dueDrips) {
        const dest = lead.patient_jid ?? phoneToWhatsappJid(lead.patient_phone);
        const normPhone = normalizeIndianPhone(lead.patient_phone);
        if (!dest) continue;

        if (normPhone && (await store.isPhoneOptedOut(orgId, normPhone))) {
          await store.claimLeadDrip(
            orgId,
            lead.id,
            lead.drip_step,
            lead.drip_step,
            'completed',
            null
          );
          continue;
        }

        const next = advanceLeadDrip(lead.drip_step, now);
        const claimed = await store.claimLeadDrip(
          orgId,
          lead.id,
          lead.drip_step,
          next.nextStep,
          next.dripStatus,
          next.nextDripAt ? next.nextDripAt.toISOString() : null
        );
        if (!claimed) continue;

        outboundQueue.enqueue({
          orgId,
          chatJid: dest,
          text: buildLeadDripMessage({
            step: lead.drip_step,
            patientName: lead.patient_name,
            treatmentInterest: lead.treatment_interest,
            orgName: org.name,
          }),
        });
        stats.dripsSent += 1;
      }

      // 4. Post-Visit Retention Runner (Day 3 / Day 7 Review / Day 25 Refill)
      const dueRetention = await store.getDueRetentionLeads(orgId, now.toISOString());
      for (const lead of dueRetention) {
        const dest = lead.patient_jid ?? phoneToWhatsappJid(lead.patient_phone);
        const normPhone = normalizeIndianPhone(lead.patient_phone);
        if (!dest) continue;
        if (normPhone && (await store.isPhoneOptedOut(orgId, normPhone))) continue;

        const visitedBase = lead.visited_at ? new Date(lead.visited_at) : now;
        const transition = computeNextRetentionState(lead.post_visit_stage, visitedBase);
        if (!transition.nextStage) continue;

        const claimed = await store.claimLeadRetention(
          orgId,
          lead.id,
          lead.post_visit_stage,
          transition.nextStage,
          transition.nextRetentionAt ? transition.nextRetentionAt.toISOString() : null
        );
        if (!claimed) continue;

        outboundQueue.enqueue({
          orgId,
          chatJid: dest,
          text: buildPostVisitRetentionMessage({
            stage: transition.nextStage as Exclude<PostVisitStage, 'none'>,
            patientName: lead.patient_name,
            orgName: org.name,
            treatmentInterest: lead.treatment_interest,
          }),
        });
        stats.retentionSent += 1;
      }
    } catch (err) {
      this.deps.logger.error({ err }, 'ClinicSuiteWorker tick failed');
    } finally {
      this.running = false;
    }

    return stats;
  }

  /**
   * Inbound Auto-Stop & 1-Tap Patient 1/2 Appointment Confirmation.
   * Returns true if message was consumed as a patient 1/2 confirmation.
   */
  async handleInboundPatientSignal(
    org: Organization,
    event: ExtractedWhatsAppEvent
  ): Promise<boolean> {
    if (event.isGroup) return false;
    const phoneDigits = normalizeIndianPhone(event.senderPhone);

    // Always auto-stop active lead drips the instant a lead replies!
    await this.deps.store
      .stopActiveDripsForSender(org.id, phoneDigits || null, event.senderJid)
      .catch(() => 0);

    const text = (event.bodyText ?? '').trim().toLowerCase();
    if (!/^(?:1|2|confirm|confirmed|reschedule)$/.test(text)) {
      return false;
    }

    const appt = await this.deps.store.findLatestRemindedAppointmentForSender(
      org.id,
      phoneDigits || null,
      event.senderJid
    );
    if (!appt) return false;

    if (text === '1' || text === 'confirm' || text === 'confirmed') {
      await this.deps.store.confirmAppointmentByPatient(org.id, appt.id);
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `✅ Confirmed! We look forward to seeing you at *${org.name}*.`,
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    // 2 / reschedule -> create priority-1 call task & alert staff group
    await this.deps.store.createCallTask({
      org_id: org.id,
      patient_name: appt.patient_name,
      patient_phone: appt.patient_phone || phoneDigits || 'unknown',
      patient_jid: event.senderJid,
      reason: 'unconfirmed_appt',
      priority: 1,
      linked_appointment_id: appt.id,
    });
    this.deps.outboundQueue.enqueue({
      orgId: org.id,
      chatJid: event.chatJid,
      text: `🙏 Noted! Our front desk will call you shortly to reschedule your *${appt.treatment_label}* slot.`,
      quotedWaMessageId: event.waMessageId,
    });
    const opsJid = org.ops_group_jids?.[0] ?? org.owner_group_jid;
    if (opsJid) {
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: opsJid,
        text: sanitizeForStaffGroup(
          `${this.deps.botReplyPrefix} 📅 *Reschedule Requested:* ${extractFirstName(appt.patient_name)} (${appt.appt_ref}) — added to Patient Calling Hub.`
        ),
      });
    }
    return true;
  }

  /**
   * Staff WhatsApp slash commands:
   * - `/token <patient name> [doctor/room]`
   * - `/next [doctor/room]`
   * - `/lead <name> <phone> <treatment>`
   * - `/missed <phone> [name]`
   */
  async tryHandleStaffCommand(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    const rawText = (event.bodyText ?? '').trim();
    const match = rawText.match(/^\/(token|next|lead|missed)(?:\s+([\s\S]*))?$/i);
    if (!match) return false;

    const cmd = match[1].toLowerCase();
    const args = (match[2] ?? '').trim();

    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'create_record',
    });
    if (!access.allowed || !staff) return false;

    const queueDate = getISTDateString(this.now());

    if (cmd === 'token') {
      if (!args) {
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${this.deps.botReplyPrefix} ⚠️ Usage: /token Ramesh Kumar [Dr. Hegde]`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }
      const parts = args.split(/\s*[|,]\s*/);
      const patientName = parts[0].trim();
      const resourceName = (parts[1] ?? 'OPD Doctor').trim();
      const tok = await this.deps.store.issueNextToken({
        org_id: org.id,
        queue_date: queueDate,
        patient_name: extractFirstName(patientName),
        resource_name: resourceName,
      });
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: sanitizeForStaffGroup(
          `${this.deps.botReplyPrefix} 🎫 Issued Token *${formatTokenCode(tok.token_number)}* for *${tok.patient_name}* (${tok.resource_name})`
        ),
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    if (cmd === 'next') {
      const { token, aheadRemaining } = await this.deps.store.advanceNextWaitingToken(
        org.id,
        queueDate,
        args || null
      );
      if (!token) {
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${this.deps.botReplyPrefix} ✅ Zero patients waiting in the queue.`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }
      if (token.patient_jid) {
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: token.patient_jid,
          text: buildTokenStatusMessage({
            tokenNumber: token.token_number,
            status: 'with_doctor',
            aheadCount: aheadRemaining,
            resourceName: token.resource_name,
            orgName: org.name,
            patientName: token.patient_name,
          }),
        });
      }
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: sanitizeForStaffGroup(
          `${this.deps.botReplyPrefix} 📢 Calling *${formatTokenCode(token.token_number)}* — *${extractFirstName(token.patient_name)}* → *${token.resource_name}* (${aheadRemaining} waiting)`
        ),
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    if (cmd === 'lead') {
      const leadMatch = args.match(/^(\S+(?:\s+[A-Za-z]+)?)\s+(\+?\d[\d\s-]{8,15})\s+(.+)$/);
      if (!leadMatch) {
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${this.deps.botReplyPrefix} ⚠️ Usage: /lead Anita 9876543210 Shirodhara`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }
      const [, name, rawPhone, treatment] = leadMatch;
      const phone = normalizeIndianPhone(rawPhone);
      const nextDrip = computeInitialLeadDripAt(this.now());
      const created = await this.deps.store.createLead({
        org_id: org.id,
        patient_name: name.trim(),
        patient_phone: phone,
        patient_jid: phoneToWhatsappJid(phone),
        treatment_interest: treatment.trim(),
        source: 'whatsapp',
        next_drip_at: nextDrip.toISOString(),
      });
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: sanitizeForStaffGroup(
          `${this.deps.botReplyPrefix} ★ Lead *${created.lead_ref}* saved (${extractFirstName(created.patient_name)} · ${created.treatment_interest}). Auto-drip scheduled!`
        ),
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    if (cmd === 'missed') {
      const mMatch = args.match(/^(\+?\d[\d\s-]{8,15})(?:\s+([\s\S]+))?$/);
      if (!mMatch) {
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: `${this.deps.botReplyPrefix} ⚠️ Usage: /missed 9876543210 [Patient Name]`,
          quotedWaMessageId: event.waMessageId,
        });
        return true;
      }
      const phone = normalizeIndianPhone(mMatch[1]);
      const name = (mMatch[2] ?? 'Missed Caller').trim();
      const destJid = phoneToWhatsappJid(phone);
      const nowIso = this.now().toISOString();

      await this.deps.store.createCallTask({
        org_id: org.id,
        patient_name: name,
        patient_phone: phone,
        patient_jid: destJid,
        reason: 'missed_call',
        priority: 1,
        wa_auto_reply_sent_at: destJid ? nowIso : null,
      });
      if (destJid) {
        this.deps.outboundQueue.enqueue({
          orgId: org.id,
          chatJid: destJid,
          text: buildMissedCallAutoReply({ orgName: org.name }),
        });
      }
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: sanitizeForStaffGroup(
          `${this.deps.botReplyPrefix} 📞 Missed-call task created for *${extractFirstName(name)}* — 5s WhatsApp auto-reply queued.`
        ),
        quotedWaMessageId: event.waMessageId,
      });
      return true;
    }

    return false;
  }
}
