import { z } from 'zod';
import { extractFirstName } from './privacy.js';
import type {
  ClinicAppointment,
  ClinicLeadSource,
  PatientCallTask,
  PostVisitStage,
  QueueTokenStatus,
} from './types.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function toIstShifted(d: Date): Date {
  return new Date(d.getTime() + IST_OFFSET_MS);
}

function fromIstWallClock(
  year: number,
  monthZero: number,
  day: number,
  hour: number,
  minute: number
): Date {
  return new Date(
    Date.UTC(year, monthZero, day, hour, minute, 0, 0) - IST_OFFSET_MS
  );
}

/**
 * Normalizes Indian phone numbers to digits-only `91XXXXXXXXXX` when possible.
 */
export function normalizeIndianPhone(raw: string | null | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  return digits;
}

export function phoneToWhatsappJid(raw: string | null | undefined): string | null {
  const norm = normalizeIndianPhone(raw);
  if (norm.length < 10 || norm.length > 15) return null;
  return `${norm}@s.whatsapp.net`;
}

/**
 * Strict 22:00–07:30 IST quiet-hours deferral for outbound clinic drips & reminders.
 * Any timestamp landing inside 22:00–07:30 IST is pushed cleanly to 08:00 IST next morning.
 */
export function deferIfQuietHoursIst(targetDate: Date): {
  scheduledAt: Date;
  deferred: boolean;
} {
  const ist = toIstShifted(targetDate);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const inQuiet = mins >= 22 * 60 || mins < 7 * 60 + 30;
  if (!inQuiet) {
    return { scheduledAt: targetDate, deferred: false };
  }

  let y = ist.getUTCFullYear();
  let m = ist.getUTCMonth();
  let d = ist.getUTCDate();
  if (mins >= 22 * 60) {
    const next = new Date(ist.getTime() + DAY_MS);
    y = next.getUTCFullYear();
    m = next.getUTCMonth();
    d = next.getUTCDate();
  }

  return {
    scheduledAt: fromIstWallClock(y, m, d, 8, 0),
    deferred: true,
  };
}

// ============================================================================
// Pillar 2: Calendar Slot Grid & Conflict Engine
// ============================================================================

export interface SlotBookingLite {
  id: string;
  slot_start_at: string;
  slot_end_at: string;
  status: string;
  patient_name?: string;
  treatment_label?: string;
  appt_ref?: string;
  patient_confirmed_at?: string | null;
}

export interface GeneratedDaySlot {
  startIso: string;
  endIso: string;
  labelIst: string;
  available: boolean;
  booking: SlotBookingLite | null;
}

const LOCKING_STATUSES = new Set(['confirmed', 'checked_in']);

export function hasSlotConflict(
  proposedStart: Date | string,
  proposedEnd: Date | string,
  existingBookings: SlotBookingLite[]
): boolean {
  const pStart =
    typeof proposedStart === 'string'
      ? new Date(proposedStart).getTime()
      : proposedStart.getTime();
  const pEnd =
    typeof proposedEnd === 'string'
      ? new Date(proposedEnd).getTime()
      : proposedEnd.getTime();

  return existingBookings.some((b) => {
    if (!LOCKING_STATUSES.has(b.status)) return false;
    const bStart = new Date(b.slot_start_at).getTime();
    const bEnd = new Date(b.slot_end_at).getTime();
    if (Number.isNaN(bStart) || Number.isNaN(bEnd)) return false;
    return pStart < bEnd && pEnd > bStart;
  });
}

function formatSlotLabelIst(date: Date): string {
  const ist = toIstShifted(date);
  let h = ist.getUTCHours();
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${min} ${ampm}`;
}

export const CLINIC_OPEN_HOUR_IST = 9;
export const CLINIC_OPEN_MINUTE_IST = 30;
export const CLINIC_CLOSE_HOUR_IST = 19;
export const CLINIC_CLOSE_MINUTE_IST = 30;
export const CLINIC_TIMINGS_DISPLAY = 'Mon to Sat, 9:30 AM to 7:30 PM';

export function isClinicClosedDayIst(dateStr: string): boolean {
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]) - 1;
  const d = Number(match[3]);
  // Check weekday in IST noon so timezone offset never flips day
  const utcNoon = new Date(Date.UTC(y, m, d, 6, 30, 0, 0));
  const istDow = toIstShifted(utcNoon).getUTCDay();
  return istDow === 0; // Sunday closed
}

export function getNextOpenClinicDateIst(dateStr: string): string {
  const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateStr;
  let cur = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 6, 30));
  for (let i = 0; i < 7; i += 1) {
    const shifted = toIstShifted(cur);
    const str = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
    if (!isClinicClosedDayIst(str)) return str;
    cur = new Date(cur.getTime() + DAY_MS);
  }
  return dateStr;
}

export function generateDaySlotsIst(input: {
  dateStr: string; // YYYY-MM-DD in IST
  startHourIst?: number;
  startMinuteIst?: number;
  endHourIst?: number;
  endMinuteIst?: number;
  slotDurationMin: number;
  bookedSlots: SlotBookingLite[];
}): GeneratedDaySlot[] {
  const match = input.dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return [];
  // Strict Clinic Hours: Closed Sundays (0 bookable slots)
  if (isClinicClosedDayIst(input.dateStr)) return [];

  const y = Number(match[1]);
  const m = Number(match[2]) - 1;
  const d = Number(match[3]);

  // Clamp strictly within clinic hours: Mon to Sat, 9:30 AM to 7:30 PM IST
  const reqStartMins =
    (input.startHourIst ?? CLINIC_OPEN_HOUR_IST) * 60 +
    (input.startMinuteIst ?? CLINIC_OPEN_MINUTE_IST);
  const reqEndMins =
    (input.endHourIst ?? CLINIC_CLOSE_HOUR_IST) * 60 +
    (input.endMinuteIst ?? CLINIC_CLOSE_MINUTE_IST);
  const clinicOpenMins = CLINIC_OPEN_HOUR_IST * 60 + CLINIC_OPEN_MINUTE_IST;
  const clinicCloseMins = CLINIC_CLOSE_HOUR_IST * 60 + CLINIC_CLOSE_MINUTE_IST;

  const effStartMins = Math.max(reqStartMins, clinicOpenMins);
  const effEndMins = Math.min(reqEndMins, clinicCloseMins);
  if (effEndMins <= effStartMins) return [];

  const startMs = fromIstWallClock(
    y,
    m,
    d,
    Math.floor(effStartMins / 60),
    effStartMins % 60
  ).getTime();
  const endMs = fromIstWallClock(
    y,
    m,
    d,
    Math.floor(effEndMins / 60),
    effEndMins % 60
  ).getTime();
  const stepMs = Math.max(10, input.slotDurationMin) * 60_000;

  const slots: GeneratedDaySlot[] = [];
  for (let t = startMs; t + stepMs <= endMs; t += stepMs) {
    const sDate = new Date(t);
    const eDate = new Date(t + stepMs);
    const matchingBooking =
      input.bookedSlots.find((b) => {
        if (!LOCKING_STATUSES.has(b.status)) return false;
        const bStart = new Date(b.slot_start_at).getTime();
        const bEnd = new Date(b.slot_end_at).getTime();
        return t < bEnd && t + stepMs > bStart;
      }) ?? null;

    slots.push({
      startIso: sDate.toISOString(),
      endIso: eDate.toISOString(),
      labelIst: formatSlotLabelIst(sDate),
      available: !matchingBooking,
      booking: matchingBooking,
    });
  }
  return slots;
}

export function buildAppointmentReminderMessage(input: {
  orgName: string;
  patientName: string;
  treatmentLabel: string;
  slotStartAt: string;
  windowLabel: '24h' | '2h';
}): string {
  const first = extractFirstName(input.patientName);
  const istTime = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(new Date(input.slotStartAt));

  return [
    `Namaste ${first}! 🙏`,
    `Friendly ${input.windowLabel === '24h' ? 'tomorrow' : 'upcoming'} reminder for your *${input.treatmentLabel}* at *${input.orgName}*.`,
    `• Slot: *${istTime} IST*`,
    '',
    'Reply *1* to Confirm · *2* to Reschedule.',
  ].join('\n');
}

// ============================================================================
// Pillar 1: Front-Desk Token Queue Helpers
// ============================================================================

export function formatTokenCode(tokenNumber: number): string {
  return `#${String(Math.max(1, tokenNumber)).padStart(2, '0')}`;
}

export function estimateWaitMinutes(
  aheadCount: number,
  avgMinPerPatient = 12
): number {
  if (aheadCount <= 0) return 0;
  return Math.round(aheadCount * Math.max(5, avgMinPerPatient));
}

export function buildTokenStatusMessage(input: {
  tokenNumber: number;
  status: QueueTokenStatus;
  aheadCount: number;
  resourceName: string;
  orgName: string;
  patientName?: string;
}): string {
  const code = formatTokenCode(input.tokenNumber);
  const first = input.patientName ? extractFirstName(input.patientName) : 'Guest';
  const wait = estimateWaitMinutes(input.aheadCount);

  if (input.status === 'waiting') {
    return [
      `Namaste ${first}! Your token at *${input.orgName}* is *${code}* (${input.resourceName}).`,
      input.aheadCount > 0
        ? `• Patients ahead: ${input.aheadCount} (~${wait} mins wait)`
        : '• You are next in line!',
    ].join('\n');
  }
  if (input.status === 'with_doctor') {
    return `Namaste ${first}! Token *${code}* — please proceed to *${input.resourceName}* now. 🙏`;
  }
  if (input.status === 'billing') {
    return `Token *${code}* — please visit the Front Desk for billing & pharmacy pickup. Thank you!`;
  }
  if (input.status === 'done') {
    return `Thank you for visiting *${input.orgName}*, ${first}! Wishing you great health. Reply anytime if you need assistance.`;
  }
  return `Token *${code}* has been skipped. Please contact the Front Desk to be re-queued.`;
}

// ============================================================================
// Pillar 3: Patient Calling Hub & Missed-Call Helpers
// ============================================================================

const REASON_ORDER: Record<PatientCallTask['reason'], number> = {
  missed_call: 0,
  unconfirmed_appt: 1,
  lead_callback: 2,
  post_visit_checkin: 3,
  refill_due: 4,
  manual: 5,
};

export function sortCallQueue<
  T extends Pick<PatientCallTask, 'status' | 'priority' | 'reason' | 'due_at'>
>(tasks: T[]): T[] {
  return [...tasks].sort((a, b) => {
    const statusWeight = (s: string) =>
      s === 'pending' ? 0 : s === 'snoozed' ? 1 : 2;
    const sw = statusWeight(a.status) - statusWeight(b.status);
    if (sw !== 0) return sw;

    if (a.priority !== b.priority) return a.priority - b.priority;

    const rw = (REASON_ORDER[a.reason] ?? 9) - (REASON_ORDER[b.reason] ?? 9);
    if (rw !== 0) return rw;

    return new Date(a.due_at).getTime() - new Date(b.due_at).getTime();
  });
}

export interface DeduplicatedCallTask<T> {
  task: T;
  missedCount: number;
  latestAt: string;
}

/**
 * Deduplicates pending missed_call tasks by normalized phone number per org,
 * keeping the latest entry and counting total missed attempts (`missedCount`).
 */
export function deduplicateCallTasks<
  T extends Pick<PatientCallTask, 'id' | 'patient_phone' | 'reason' | 'status' | 'due_at' | 'created_at'>
>(tasks: T[]): Array<DeduplicatedCallTask<T>> {
  const missedMap = new Map<string, { task: T; missedCount: number; latestMs: number; latestAt: string }>();
  const others: Array<DeduplicatedCallTask<T>> = [];

  for (const t of tasks) {
    if (t.reason === 'missed_call' && t.status === 'pending') {
      const key = normalizeIndianPhone(t.patient_phone) || t.id;
      const ts = new Date(t.created_at || t.due_at).getTime();
      const existing = missedMap.get(key);
      if (!existing) {
        missedMap.set(key, {
          task: t,
          missedCount: 1,
          latestMs: ts,
          latestAt: t.created_at || t.due_at,
        });
      } else {
        existing.missedCount += 1;
        if (ts > existing.latestMs) {
          existing.task = t;
          existing.latestMs = ts;
          existing.latestAt = t.created_at || t.due_at;
        }
      }
    } else {
      others.push({ task: t, missedCount: 1, latestAt: t.created_at || t.due_at });
    }
  }

  return [
    ...Array.from(missedMap.values()).map((v) => ({
      task: v.task,
      missedCount: v.missedCount,
      latestAt: v.latestAt,
    })),
    ...others,
  ];
}

export function buildMissedCallAutoReply(input: {
  orgName: string;
  bookingHint?: string;
}): string {
  const hint =
    input.bookingHint ??
    'Reply *BOOK* to schedule a consultation or share your preferred time.';
  return [
    `Namaste! 🙏 Sorry we missed your call at *${input.orgName}*.`,
    'Our desk will call you right back.',
    hint,
  ].join('\n');
}

// ============================================================================
// Pillar 4: ★ Lead Drip & Post-Visit Retention State Machine
// ============================================================================

/**
 * Offsets from lead creation / previous step:
 * - Step 0: +2 hours  (Warm intro + clinic info + credentials)
 * - Step 1: +24 hours (Treatment FAQ / patient trust note)
 * - Step 2: +3 days   (Gentle slot check-in -> marks drip_status = 'completed')
 */
export const LEAD_DRIP_SCHEDULE: ReadonlyArray<{
  step: number;
  offsetFromPrevMs: number;
  label: string;
}> = [
  { step: 0, offsetFromPrevMs: 2 * HOUR_MS, label: '+2h Intro & Location' },
  { step: 1, offsetFromPrevMs: 24 * HOUR_MS, label: '+24h FAQ & Trust' },
  { step: 2, offsetFromPrevMs: 3 * DAY_MS, label: '+3d Slot Check-In' },
] as const;

export const POST_VISIT_RETENTION_SCHEDULE: ReadonlyArray<{
  stage: Exclude<PostVisitStage, 'none'>;
  offsetFromVisitMs: number;
  label: string;
}> = [
  { stage: 'day3_sent', offsetFromVisitMs: 3 * DAY_MS, label: 'Day 3 Recovery Check-In' },
  { stage: 'day7_review_sent', offsetFromVisitMs: 7 * DAY_MS, label: 'Day 7 Google Review' },
  { stage: 'day25_refill_sent', offsetFromVisitMs: 25 * DAY_MS, label: 'Day 25 Refill / Follow-Up' },
] as const;

export function computeInitialLeadDripAt(createdAt: Date = new Date()): Date {
  const raw = new Date(createdAt.getTime() + LEAD_DRIP_SCHEDULE[0].offsetFromPrevMs);
  return deferIfQuietHoursIst(raw).scheduledAt;
}

export function advanceLeadDrip(
  currentStep: number,
  now: Date = new Date()
): {
  nextStep: number;
  dripStatus: 'active' | 'completed';
  nextDripAt: Date | null;
} {
  if (currentStep === 0) {
    const raw = new Date(now.getTime() + LEAD_DRIP_SCHEDULE[1].offsetFromPrevMs);
    return {
      nextStep: 1,
      dripStatus: 'active',
      nextDripAt: deferIfQuietHoursIst(raw).scheduledAt,
    };
  }
  if (currentStep === 1) {
    const raw = new Date(now.getTime() + LEAD_DRIP_SCHEDULE[2].offsetFromPrevMs);
    return {
      nextStep: 2,
      dripStatus: 'active',
      nextDripAt: deferIfQuietHoursIst(raw).scheduledAt,
    };
  }
  return {
    nextStep: 3,
    dripStatus: 'completed',
    nextDripAt: null,
  };
}

export function buildLeadDripMessage(input: {
  step: number;
  patientName: string;
  treatmentInterest: string;
  orgName: string;
}): string {
  const first = extractFirstName(input.patientName);
  const treatment = input.treatmentInterest || 'Ayurvedic Consultation';

  if (input.step === 0) {
    return [
      `Namaste ${first}! 🙏 Thank you for reaching out to *${input.orgName}* regarding *${treatment}*.`,
      'Our senior Vaidyas offer personalized consultations & authentic Panchakarma therapies (Mon to Sat, 9:30 AM to 7:30 PM IST).',
      'Reply anytime with your preferred day/time and we will hold a slot for you.',
      '',
      '_Reply STOP to opt out._',
    ].join('\n');
  }
  if (input.step === 1) {
    return [
      `Hi ${first}, quick note from *${input.orgName}*.`,
      `Many patients ask about duration & comfort before booking *${treatment}* — sessions are guided 1-on-1 by our doctors and tailored to your prakriti.`,
      'Happy to answer any question or share available timings this week!',
      '',
      '_Reply STOP to opt out._',
    ].join('\n');
  }
  return [
    `Namaste ${first}, checking in gently from *${input.orgName}*.`,
    `Would you like us to reserve a consultation slot for *${treatment}* this week? Just reply with morning or evening.`,
    '',
    '_Reply STOP to opt out._',
  ].join('\n');
}

export function computeNextRetentionState(
  currentStage: PostVisitStage,
  visitedAt: Date
): {
  nextStage: PostVisitStage | null;
  nextRetentionAt: Date | null;
} {
  if (currentStage === 'none') {
    const raw = new Date(visitedAt.getTime() + POST_VISIT_RETENTION_SCHEDULE[0].offsetFromVisitMs);
    return {
      nextStage: 'day3_sent',
      nextRetentionAt: deferIfQuietHoursIst(raw).scheduledAt,
    };
  }
  if (currentStage === 'day3_sent') {
    const raw = new Date(visitedAt.getTime() + POST_VISIT_RETENTION_SCHEDULE[1].offsetFromVisitMs);
    return {
      nextStage: 'day7_review_sent',
      nextRetentionAt: deferIfQuietHoursIst(raw).scheduledAt,
    };
  }
  if (currentStage === 'day7_review_sent') {
    const raw = new Date(visitedAt.getTime() + POST_VISIT_RETENTION_SCHEDULE[2].offsetFromVisitMs);
    return {
      nextStage: 'day25_refill_sent',
      nextRetentionAt: deferIfQuietHoursIst(raw).scheduledAt,
    };
  }
  return { nextStage: null, nextRetentionAt: null };
}

export function buildPostVisitRetentionMessage(input: {
  stage: Exclude<PostVisitStage, 'none'>;
  patientName: string;
  orgName: string;
  treatmentInterest: string;
}): string {
  const first = extractFirstName(input.patientName);
  if (input.stage === 'day3_sent') {
    return [
      `Namaste ${first}! 🙏 How are you feeling after your recent visit to *${input.orgName}*?`,
      'Reply if you have any questions about your medicines or diet chart.',
      '',
      '_Reply STOP to opt out._',
    ].join('\n');
  }
  if (input.stage === 'day7_review_sent') {
    return [
      `Namaste ${first}! We hope you are feeling much better. 🌿`,
      `If you had a great experience at *${input.orgName}*, a quick Google review helps local families discover authentic Ayurveda! Feel free to refer friends & family anytime.`,
      '',
      '_Reply STOP to opt out._',
    ].join('\n');
  }
  return [
    `Namaste ${first}! Friendly wellness check-in from *${input.orgName}*.`,
    `It has been ~25 days since your *${input.treatmentInterest}* visit — would you like a medicine refill or quick follow-up slot with our Vaidya?`,
    '',
    '_Reply STOP to opt out._',
  ].join('\n');
}

export function buildWaMeQrLink(input: {
  businessPhone: string;
  prefillMessage: string;
}): string {
  const phone = normalizeIndianPhone(input.businessPhone) || '919000000000';
  const encoded = encodeURIComponent(
    input.prefillMessage.trim() || 'Namaste, I want to book an appointment at Rasayani Ayurveda.'
  );
  return `https://wa.me/${phone}?text=${encoded}`;
}

export const LeadWebhookPayloadSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  phone: z.string().trim().min(8, 'Valid phone number is required').max(20),
  treatment: z.string().trim().max(160).optional(),
  source: z
    .enum([
      'whatsapp',
      'website_form',
      'qr_poster',
      'meta_ctwa',
      'missed_call',
      'walk_in',
      'referral',
    ])
    .optional(),
  notes: z.string().trim().max(500).optional(),
  estimated_value_inr: z.number().int().min(0).max(500000).optional(),
});

export function validateLeadWebhookPayload(body: unknown):
  | {
      ok: true;
      data: {
        name: string;
        phone: string;
        treatment: string;
        source: ClinicLeadSource;
        notes: string | null;
        estimated_value_inr: number;
      };
    }
  | { ok: false; error: string } {
  const parsed = LeadWebhookPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? 'Invalid lead webhook payload',
    };
  }
  const phone = normalizeIndianPhone(parsed.data.phone);
  if (phone.length < 10) {
    return { ok: false, error: 'Phone number must have at least 10 digits.' };
  }
  return {
    ok: true,
    data: {
      name: parsed.data.name,
      phone,
      treatment: parsed.data.treatment || 'General Consultation',
      source: parsed.data.source ?? 'website_form',
      notes: parsed.data.notes ?? null,
      estimated_value_inr: parsed.data.estimated_value_inr ?? 1500,
    },
  };
}
