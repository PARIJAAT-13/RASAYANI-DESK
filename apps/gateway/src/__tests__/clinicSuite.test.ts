import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type {
  ClinicAppointment,
  ClinicLead,
  ClinicQueueToken,
  Organization,
  PatientCallTask,
  PostVisitStage,
  StaffMember,
} from '@rasayani/shared/types';
import {
  ClinicSuiteWorker,
  type ClinicSuiteStore,
} from '../clinic/clinicSuiteWorker.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue, type OutboundSendTask } from '../whatsapp/outboundQueue.js';

const silentLogger = pino({ level: 'silent' });
const GROUP_JID = '120363433180240590@g.us';
const PATIENT_PHONE = '919876543210';
const PATIENT_JID = '919876543210@s.whatsapp.net';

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
  created_at: '2027-01-01T00:00:00.000Z',
  updated_at: '2027-01-01T00:00:00.000Z',
};

const ownerStaff: StaffMember = {
  id: 'st-owner',
  org_id: baseOrg.id,
  display_name: 'Dr. Hegde',
  phone_e164: '919701137948',
  jid: '919701137948@s.whatsapp.net',
  lid: null,
  role: 'owner',
  is_active: true,
  created_at: '2027-01-01T00:00:00.000Z',
  updated_at: '2027-01-01T00:00:00.000Z',
};

function makeEvent(
  overrides: Partial<ExtractedWhatsAppEvent> = {}
): ExtractedWhatsAppEvent {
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

function makeHarness(nowIso = '2027-01-10T06:30:00.000Z') {
  // 2027-01-10T06:30:00Z = 12:00 PM IST (outside quiet hours)
  let currentNow = new Date(nowIso);
  let seq = 1;
  const sent: OutboundSendTask[] = [];
  const appointments: ClinicAppointment[] = [];
  const callTasks: PatientCallTask[] = [];
  const leads: ClinicLead[] = [];
  const tokens: ClinicQueueToken[] = [];
  const optedOutPhones = new Set<string>();

  const store: ClinicSuiteStore = {
    async getDueAppointmentReminders(_orgId, w24Start, w24End, w2Start, w2End) {
      const r24 = appointments.filter(
        (a) =>
          a.status === 'confirmed' &&
          !a.reminder_24h_sent_at &&
          a.slot_start_at >= w24Start &&
          a.slot_start_at <= w24End
      );
      const r2 = appointments.filter(
        (a) =>
          a.status === 'confirmed' &&
          !a.reminder_2h_sent_at &&
          a.slot_start_at >= w2Start &&
          a.slot_start_at <= w2End
      );
      return { r24, r2 };
    },
    async claimAppointmentReminder(_orgId, apptId, kind) {
      const row = appointments.find((a) => a.id === apptId);
      if (!row) return false;
      if (kind === '24h') {
        if (row.reminder_24h_sent_at) return false;
        row.reminder_24h_sent_at = currentNow.toISOString();
        return true;
      }
      if (row.reminder_2h_sent_at) return false;
      row.reminder_2h_sent_at = currentNow.toISOString();
      return true;
    },
    async getUnconfirmedAppointmentsWithin4h(_orgId, startIso, cutoffIso) {
      return appointments.filter(
        (a) =>
          a.status === 'confirmed' &&
          !a.patient_confirmed_at &&
          a.slot_start_at >= startIso &&
          a.slot_start_at <= cutoffIso
      );
    },
    async hasPendingCallTaskForAppointment(_orgId, apptId) {
      return callTasks.some((t) => t.linked_appointment_id === apptId);
    },
    async createCallTask(input) {
      const row: PatientCallTask = {
        id: `call-${seq++}`,
        org_id: input.org_id,
        patient_name: input.patient_name,
        patient_phone: input.patient_phone,
        patient_jid: input.patient_jid ?? null,
        reason: input.reason,
        priority: input.priority,
        status: 'pending',
        outcome: null,
        outcome_notes: null,
        due_at: currentNow.toISOString(),
        callback_at: null,
        assigned_staff_id: null,
        linked_appointment_id: input.linked_appointment_id ?? null,
        linked_lead_id: null,
        wa_auto_reply_sent_at: input.wa_auto_reply_sent_at ?? null,
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      callTasks.push(row);
      return row;
    },
    async getDueLeadDrips(_orgId, isoNow) {
      return leads.filter(
        (l) => l.drip_status === 'active' && l.next_drip_at !== null && l.next_drip_at <= isoNow
      );
    },
    async claimLeadDrip(_orgId, leadId, expectedStep, nextStep, nextStatus, nextDripAtIso) {
      const row = leads.find((l) => l.id === leadId);
      if (!row || row.drip_status !== 'active' || row.drip_step !== expectedStep) return false;
      row.drip_step = nextStep;
      row.drip_status = nextStatus;
      row.next_drip_at = nextDripAtIso;
      return true;
    },
    async getDueRetentionLeads(_orgId, isoNow) {
      return leads.filter((l) => l.next_retention_at !== null && l.next_retention_at <= isoNow);
    },
    async claimLeadRetention(_orgId, leadId, expectedStage, nextStage, nextRetentionAtIso) {
      const row = leads.find((l) => l.id === leadId);
      if (!row || row.post_visit_stage !== expectedStage) return false;
      row.post_visit_stage = nextStage;
      row.next_retention_at = nextRetentionAtIso;
      return true;
    },
    async isPhoneOptedOut(_orgId, phoneDigits) {
      return optedOutPhones.has(phoneDigits);
    },
    async stopActiveDripsForSender(_orgId, phoneDigits, senderJid) {
      let stopped = 0;
      for (const l of leads) {
        if (
          l.drip_status === 'active' &&
          ((phoneDigits && l.patient_phone === phoneDigits) ||
            (senderJid && l.patient_jid === senderJid))
        ) {
          l.drip_status = 'stopped_replied';
          l.next_drip_at = null;
          if (l.stage === 'new') l.stage = 'contacted';
          stopped += 1;
        }
      }
      return stopped;
    },
    async findLatestRemindedAppointmentForSender(_orgId, phoneDigits, senderJid) {
      return (
        appointments.find(
          (a) =>
            a.status === 'confirmed' &&
            Boolean(a.reminder_24h_sent_at || a.reminder_2h_sent_at) &&
            ((phoneDigits && a.patient_phone === phoneDigits) ||
              (senderJid && a.patient_jid === senderJid))
        ) ?? null
      );
    },
    async confirmAppointmentByPatient(_orgId, apptId) {
      const row = appointments.find((a) => a.id === apptId);
      if (row) row.patient_confirmed_at = currentNow.toISOString();
    },
    async issueNextToken(input) {
      const maxNum = tokens
        .filter((t) => t.queue_date === input.queue_date)
        .reduce((m, t) => Math.max(m, t.token_number), 0);
      const row: ClinicQueueToken = {
        id: `tok-${seq++}`,
        org_id: input.org_id,
        queue_date: input.queue_date,
        token_number: maxNum + 1,
        patient_name: input.patient_name,
        patient_phone: input.patient_phone ?? null,
        patient_jid: input.patient_jid ?? null,
        visit_type: 'walk_in',
        resource_name: input.resource_name,
        status: 'waiting',
        appointment_id: null,
        notes: null,
        checked_in_at: currentNow.toISOString(),
        called_at: null,
        completed_at: null,
        wa_last_notified_status: null,
      };
      tokens.push(row);
      return row;
    },
    async advanceNextWaitingToken(_orgId, queueDate, resourceFilter) {
      const waiting = tokens
        .filter(
          (t) =>
            t.queue_date === queueDate &&
            t.status === 'waiting' &&
            (!resourceFilter ||
              t.resource_name.toLowerCase().includes(resourceFilter.toLowerCase()))
        )
        .sort((a, b) => a.token_number - b.token_number);
      if (waiting.length === 0) return { token: null, aheadRemaining: 0 };
      const next = waiting[0];
      next.status = 'with_doctor';
      next.called_at = currentNow.toISOString();
      return { token: next, aheadRemaining: waiting.length - 1 };
    },
    async createLead(input) {
      const row: ClinicLead = {
        id: `lead-${seq++}`,
        org_id: input.org_id,
        lead_ref: `LG-${1000 + seq}`,
        patient_name: input.patient_name,
        patient_phone: input.patient_phone,
        patient_jid: input.patient_jid,
        treatment_interest: input.treatment_interest,
        source: input.source,
        stage: 'new',
        estimated_value_inr: 0,
        drip_status: 'active',
        drip_step: 0,
        next_drip_at: input.next_drip_at,
        post_visit_stage: 'none',
        next_retention_at: null,
        visited_at: null,
        notes: null,
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      leads.push(row);
      return row;
    },
  };

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    logger: silentLogger,
    sendFn: async (task) => {
      sent.push(task);
      return `SENT-${sent.length}`;
    },
  });

  const worker = new ClinicSuiteWorker({
    store,
    outboundQueue,
    getOrg: async () => baseOrg,
    orgId: baseOrg.id,
    botReplyPrefix: '[RD]',
    logger: silentLogger,
    nowFn: () => currentNow,
  });

  return {
    worker,
    outboundQueue,
    sent,
    appointments,
    callTasks,
    leads,
    tokens,
    optedOutPhones,
    setNow: (iso: string) => {
      currentNow = new Date(iso);
    },
    flush: async () => {
      await new Promise((r) => setTimeout(r, 15));
    },
  };
}

describe('Update 10 ClinicSuiteWorker (offline)', () => {
  it('dispatches 24h & 2h reminders once each and handles patient 1 confirm / 2 reschedule', async () => {
    const h = makeHarness('2027-01-10T06:30:00.000Z');
    h.appointments.push({
      id: 'appt-24',
      org_id: baseOrg.id,
      resource_id: 'res-1',
      appt_ref: 'AP-1001',
      patient_name: 'Suresh Reddy',
      patient_phone: PATIENT_PHONE,
      patient_jid: PATIENT_JID,
      treatment_label: 'Abhyanga',
      slot_start_at: '2027-01-11T06:30:00.000Z', // +24h
      slot_end_at: '2027-01-11T07:00:00.000Z',
      status: 'confirmed',
      lead_id: null,
      reminder_24h_sent_at: null,
      reminder_2h_sent_at: null,
      patient_confirmed_at: null,
      created_at: '2027-01-10T00:00:00.000Z',
      updated_at: '2027-01-10T00:00:00.000Z',
    });
    h.appointments.push({
      id: 'appt-2',
      org_id: baseOrg.id,
      resource_id: 'res-1',
      appt_ref: 'AP-1002',
      patient_name: 'Kavita Rao',
      patient_phone: '919988776655',
      patient_jid: '919988776655@s.whatsapp.net',
      treatment_label: 'Shirodhara',
      slot_start_at: '2027-01-10T08:30:00.000Z', // +2h
      slot_end_at: '2027-01-10T09:00:00.000Z',
      status: 'confirmed',
      lead_id: null,
      reminder_24h_sent_at: '2027-01-09T08:30:00.000Z',
      reminder_2h_sent_at: null,
      patient_confirmed_at: null,
      created_at: '2027-01-09T00:00:00.000Z',
      updated_at: '2027-01-09T00:00:00.000Z',
    });

    const first = await h.worker.tick();
    await h.flush();
    expect(first.apptReminders).toBe(2);
    // appt-2 is unconfirmed and within 4h -> also creates a priority-1 call task
    expect(first.unconfirmedTasks).toBe(1);
    expect(h.callTasks[0].reason).toBe('unconfirmed_appt');
    expect(h.callTasks[0].priority).toBe(1);

    // Re-tick must not duplicate reminders or call tasks
    const second = await h.worker.tick();
    await h.flush();
    expect(second.apptReminders).toBe(0);
    expect(second.unconfirmedTasks).toBe(0);

    // Patient 1 replies "1" -> confirmed
    const consumedConfirm = await h.worker.handleInboundPatientSignal(
      baseOrg,
      makeEvent({
        isGroup: false,
        chatJid: PATIENT_JID,
        senderJid: PATIENT_JID,
        senderPhone: PATIENT_PHONE,
        bodyText: '1',
      })
    );
    await h.flush();
    expect(consumedConfirm).toBe(true);
    expect(h.appointments[0].patient_confirmed_at).not.toBeNull();

    // Patient 2 replies "2" -> reschedule call task + privacy-safe staff group alert (no raw phone)
    const consumedResched = await h.worker.handleInboundPatientSignal(
      baseOrg,
      makeEvent({
        isGroup: false,
        chatJid: '919988776655@s.whatsapp.net',
        senderJid: '919988776655@s.whatsapp.net',
        senderPhone: '919988776655',
        bodyText: '2',
      })
    );
    await h.flush();
    expect(consumedResched).toBe(true);
    const staffAlert = h.sent.find((t) => t.chatJid === GROUP_JID);
    expect(staffAlert).toBeDefined();
    expect(staffAlert!.text).toContain('Kavita');
    expect(staffAlert!.text).not.toContain('9988776655');
  });

  it('runs lead +2h/+24h/+3d drips with STOP text, respects quiet hours & opt-out, and stops immediately on reply', async () => {
    const h = makeHarness('2027-01-10T06:30:00.000Z');
    h.leads.push({
      id: 'lead-1',
      org_id: baseOrg.id,
      lead_ref: 'LG-1001',
      patient_name: 'Anita Sharma',
      patient_phone: PATIENT_PHONE,
      patient_jid: PATIENT_JID,
      treatment_interest: 'Panchakarma',
      source: 'website_form',
      stage: 'new',
      estimated_value_inr: 4500,
      drip_status: 'active',
      drip_step: 0,
      next_drip_at: '2027-01-10T06:00:00.000Z',
      post_visit_stage: 'none',
      next_retention_at: null,
      visited_at: null,
      notes: null,
      created_at: '2027-01-10T04:00:00.000Z',
      updated_at: '2027-01-10T04:00:00.000Z',
    });
    h.leads.push({
      id: 'lead-opted',
      org_id: baseOrg.id,
      lead_ref: 'LG-1002',
      patient_name: 'Vijay Kumar',
      patient_phone: '919111222333',
      patient_jid: '919111222333@s.whatsapp.net',
      treatment_interest: 'Abhyanga',
      source: 'qr_poster',
      stage: 'new',
      estimated_value_inr: 0,
      drip_status: 'active',
      drip_step: 0,
      next_drip_at: '2027-01-10T06:00:00.000Z',
      post_visit_stage: 'none',
      next_retention_at: null,
      visited_at: null,
      notes: null,
      created_at: '2027-01-10T04:00:00.000Z',
      updated_at: '2027-01-10T04:00:00.000Z',
    });
    h.optedOutPhones.add('919111222333');

    // Quiet hours check: 2027-01-10T18:00:00Z = 23:30 IST -> must not send drips
    h.setNow('2027-01-10T18:00:00.000Z');
    const quietStats = await h.worker.tick();
    await h.flush();
    expect(quietStats.dripsSent).toBe(0);

    // Back to daytime: 12:00 PM IST -> sends lead-1 step 0 (+2h), skips opted-out lead-2
    h.setNow('2027-01-10T06:30:00.000Z');
    const dayStats = await h.worker.tick();
    await h.flush();
    expect(dayStats.dripsSent).toBe(1);
    expect(h.sent[0].chatJid).toBe(PATIENT_JID);
    expect(h.sent[0].text).toContain('Reply STOP to opt out.');
    expect(h.leads[0].drip_step).toBe(1);
    expect(h.leads[0].drip_status).toBe('active');
    expect(h.leads[1].drip_status).toBe('completed');

    // Lead replies on WhatsApp -> drip auto-stops immediately
    const consumed = await h.worker.handleInboundPatientSignal(
      baseOrg,
      makeEvent({
        isGroup: false,
        chatJid: PATIENT_JID,
        senderJid: PATIENT_JID,
        senderPhone: PATIENT_PHONE,
        bodyText: 'Hi, what are your timings?',
      })
    );
    expect(consumed).toBe(false);
    expect(h.leads[0].drip_status).toBe('stopped_replied');
    expect(h.leads[0].next_drip_at).toBeNull();
    expect(h.leads[0].stage).toBe('contacted');
  });

  it('fires post-visit Day 3, Day 7 review, and Day 25 refill retention messages', async () => {
    const h = makeHarness('2027-01-13T06:30:00.000Z');
    const stages: Array<{ initial: PostVisitStage; expected: PostVisitStage }> = [
      { initial: 'none', expected: 'day3_sent' },
      { initial: 'day3_sent', expected: 'day7_review_sent' },
      { initial: 'day7_review_sent', expected: 'day25_refill_sent' },
    ];

    stages.forEach((s, idx) => {
      h.leads.push({
        id: `ret-${idx}`,
        org_id: baseOrg.id,
        lead_ref: `LG-200${idx}`,
        patient_name: `Patient${idx}`,
        patient_phone: `91980000000${idx}`,
        patient_jid: `91980000000${idx}@s.whatsapp.net`,
        treatment_interest: 'Shirodhara',
        source: 'walk_in',
        stage: 'visited',
        estimated_value_inr: 2500,
        drip_status: 'completed',
        drip_step: 3,
        next_drip_at: null,
        post_visit_stage: s.initial,
        next_retention_at: '2027-01-13T06:00:00.000Z',
        visited_at: '2027-01-10T06:00:00.000Z',
        notes: null,
        created_at: '2027-01-01T00:00:00.000Z',
        updated_at: '2027-01-10T06:00:00.000Z',
      });
    });

    const stats = await h.worker.tick();
    await h.flush();
    expect(stats.retentionSent).toBe(3);
    expect(h.leads[0].post_visit_stage).toBe('day3_sent');
    expect(h.leads[1].post_visit_stage).toBe('day7_review_sent');
    expect(h.leads[2].post_visit_stage).toBe('day25_refill_sent');
    expect(h.sent.every((t) => t.text.includes('Reply STOP to opt out.'))).toBe(true);
  });

  it('handles /token, /next, /lead, and /missed staff commands with privacy masking', async () => {
    const h = makeHarness('2027-01-10T06:30:00.000Z');

    // /token
    const tokHandled = await h.worker.tryHandleStaffCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/token Ramesh Kumar | Dr. Hegde' }),
    });
    await h.flush();
    expect(tokHandled).toBe(true);
    expect(h.tokens).toHaveLength(1);
    expect(h.sent.at(-1)!.text).toContain('#01');
    expect(h.sent.at(-1)!.text).toContain('Ramesh');

    // /next
    const nextHandled = await h.worker.tryHandleStaffCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/next Dr. Hegde' }),
    });
    await h.flush();
    expect(nextHandled).toBe(true);
    expect(h.tokens[0].status).toBe('with_doctor');
    expect(h.sent.at(-1)!.text).toContain('Calling *#01*');

    // /lead (must NOT leak phone into staff group message)
    const leadHandled = await h.worker.tryHandleStaffCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/lead Anita 9876543210 Shirodhara' }),
    });
    await h.flush();
    expect(leadHandled).toBe(true);
    expect(h.leads).toHaveLength(1);
    expect(h.sent.at(-1)!.text).toContain('Anita');
    expect(h.sent.at(-1)!.text).not.toContain('9876543210');

    // /missed -> queues auto-reply to patient JID + privacy-masked staff confirmation
    const missedHandled = await h.worker.tryHandleStaffCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/missed 9876543210 Mohan Rao' }),
    });
    await h.flush();
    expect(missedHandled).toBe(true);
    expect(h.callTasks).toHaveLength(1);
    expect(h.callTasks[0].reason).toBe('missed_call');
    const patientAutoReply = h.sent.find((t) => t.chatJid === PATIENT_JID);
    expect(patientAutoReply).toBeDefined();
    const staffMissedReply = h.sent.at(-1)!;
    expect(staffMissedReply.chatJid).toBe(GROUP_JID);
    expect(staffMissedReply.text).toContain('Mohan');
    expect(staffMissedReply.text).not.toContain('9876543210');
  });
});
