import { describe, expect, it } from 'vitest';
import {
  LEAD_DRIP_SCHEDULE,
  POST_VISIT_RETENTION_SCHEDULE,
  advanceLeadDrip,
  buildMissedCallAutoReply,
  buildTokenStatusMessage,
  buildWaMeQrLink,
  computeInitialLeadDripAt,
  computeNextRetentionState,
  deferIfQuietHoursIst,
  estimateWaitMinutes,
  generateDaySlotsIst,
  hasSlotConflict,
  sortCallQueue,
  validateLeadWebhookPayload,
} from '../clinicSuite.js';

describe('Update 10 — Calendar Slot Grid & Conflict Detection', () => {
  it('generates IST slots and locks booked overlapping slots', () => {
    const bookedStart = '2027-01-05T04:30:00.000Z'; // 10:00 AM IST
    const bookedEnd = '2027-01-05T05:00:00.000Z'; // 10:30 AM IST

    const slots = generateDaySlotsIst({
      dateStr: '2027-01-05',
      startHourIst: 9,
      endHourIst: 12,
      slotDurationMin: 30,
      bookedSlots: [
        {
          id: 'appt-1',
          slot_start_at: bookedStart,
          slot_end_at: bookedEnd,
          status: 'confirmed',
          patient_name: 'Ramesh',
        },
        {
          id: 'appt-cancelled',
          slot_start_at: '2027-01-05T05:00:00.000Z',
          slot_end_at: '2027-01-05T05:30:00.000Z',
          status: 'cancelled',
        },
      ],
    });

    expect(slots).toHaveLength(6); // 9:00, 9:30, 10:00, 10:30, 11:00, 11:30
    const tenAm = slots.find((s) => s.labelIst === '10:00 AM')!;
    const tenThirty = slots.find((s) => s.labelIst === '10:30 AM')!;
    expect(tenAm.available).toBe(false);
    expect(tenThirty.available).toBe(true); // cancelled does NOT block!

    expect(
      hasSlotConflict(bookedStart, bookedEnd, [
        { id: 'appt-1', slot_start_at: bookedStart, slot_end_at: bookedEnd, status: 'confirmed' },
      ])
    ).toBe(true);
    expect(
      hasSlotConflict('2027-01-05T05:00:00.000Z', '2027-01-05T05:30:00.000Z', [
        { id: 'appt-1', slot_start_at: bookedStart, slot_end_at: bookedEnd, status: 'confirmed' },
      ])
    ).toBe(false);
  });
});

describe('Update 10 — Front-Desk Token Queue & Wait Time', () => {
  it('computes wait time and formats WhatsApp token messages', () => {
    expect(estimateWaitMinutes(0)).toBe(0);
    expect(estimateWaitMinutes(3, 12)).toBe(36);

    const waitingMsg = buildTokenStatusMessage({
      tokenNumber: 4,
      status: 'waiting',
      aheadCount: 2,
      resourceName: 'Dr. Hegde (Ayurveda OPD)',
      orgName: 'Rasayani Ayurveda',
      patientName: 'Suresh Reddy',
    });
    expect(waitingMsg).toContain('#04');
    expect(waitingMsg).toContain('~24 mins');
    expect(waitingMsg).toContain('Suresh');

    const callInMsg = buildTokenStatusMessage({
      tokenNumber: 4,
      status: 'with_doctor',
      aheadCount: 0,
      resourceName: 'Dr. Hegde (Ayurveda OPD)',
      orgName: 'Rasayani Ayurveda',
      patientName: 'Suresh Reddy',
    });
    expect(callInMsg).toContain('proceed to');
  });
});

describe('Update 10 — Call Queue Priority Sorting & Missed Call Reply', () => {
  it('pins pending missed calls and unconfirmed appointments at the top', () => {
    const sorted = sortCallQueue([
      {
        status: 'completed' as const,
        priority: 1,
        reason: 'missed_call' as const,
        due_at: '2027-01-05T04:00:00.000Z',
      },
      {
        status: 'pending' as const,
        priority: 2,
        reason: 'lead_callback' as const,
        due_at: '2027-01-05T04:00:00.000Z',
      },
      {
        status: 'pending' as const,
        priority: 1,
        reason: 'unconfirmed_appt' as const,
        due_at: '2027-01-05T05:00:00.000Z',
      },
      {
        status: 'pending' as const,
        priority: 1,
        reason: 'missed_call' as const,
        due_at: '2027-01-05T06:00:00.000Z',
      },
    ]);
    expect(sorted.map((t) => `${t.status}:${t.reason}`)).toEqual([
      'pending:missed_call',
      'pending:unconfirmed_appt',
      'pending:lead_callback',
      'completed:missed_call',
    ]);

    const reply = buildMissedCallAutoReply({ orgName: 'Rasayani Ayurveda' });
    expect(reply).toContain('missed your call');
    expect(reply).toContain('Rasayani Ayurveda');
  });
});

describe('Update 10 — Lead Drip (+2h/+24h/+3d), Post-Visit (Day 3/7/25) & Quiet Hours', () => {
  it('follows exact drip cadence and defers quiet hours (22:00-07:30 IST) to 08:00 IST', () => {
    expect(LEAD_DRIP_SCHEDULE.map((s) => s.label)).toHaveLength(3);
    expect(POST_VISIT_RETENTION_SCHEDULE.map((s) => s.stage)).toEqual([
      'day3_sent',
      'day7_review_sent',
      'day25_refill_sent',
    ]);

    // 2027-01-05T15:30:00.000Z = 21:00 IST -> +2h = 23:00 IST (quiet hours!) -> deferred to 08:00 IST next morning (02:30 UTC)
    const lateLeadCreated = new Date('2027-01-05T15:30:00.000Z');
    const firstDrip = computeInitialLeadDripAt(lateLeadCreated);
    expect(firstDrip.toISOString()).toBe('2027-01-06T02:30:00.000Z');

    // Direct quiet-hours check for 02:00 IST (20:30 UTC) -> same morning 08:00 IST (02:30 UTC)
    const overnight = deferIfQuietHoursIst(new Date('2027-01-05T20:30:00.000Z'));
    expect(overnight.deferred).toBe(true);
    expect(overnight.scheduledAt.toISOString()).toBe('2027-01-06T02:30:00.000Z');

    // Advance drip 0 -> 1 -> 2 -> completed
    const base = new Date('2027-01-05T04:30:00.000Z'); // 10:00 AM IST
    const s1 = advanceLeadDrip(0, base);
    expect(s1.dripStatus).toBe('active');
    expect(s1.nextStep).toBe(1);
    expect(s1.nextDripAt!.toISOString()).toBe('2027-01-06T04:30:00.000Z');

    const s2 = advanceLeadDrip(1, s1.nextDripAt!);
    expect(s2.dripStatus).toBe('active');
    expect(s2.nextStep).toBe(2);
    expect(s2.nextDripAt!.toISOString()).toBe('2027-01-09T04:30:00.000Z');

    const done = advanceLeadDrip(2, s2.nextDripAt!);
    expect(done.dripStatus).toBe('completed');
    expect(done.nextDripAt).toBeNull();

    // Post-visit retention cadence Day 3 / 7 / 25
    const r3 = computeNextRetentionState('none', base);
    expect(r3.nextStage).toBe('day3_sent');
    expect(r3.nextRetentionAt!.toISOString()).toBe('2027-01-08T04:30:00.000Z');

    const r7 = computeNextRetentionState('day3_sent', base);
    expect(r7.nextStage).toBe('day7_review_sent');
    expect(r7.nextRetentionAt!.toISOString()).toBe('2027-01-12T04:30:00.000Z');

    const r25 = computeNextRetentionState('day7_review_sent', base);
    expect(r25.nextStage).toBe('day25_refill_sent');
    expect(r25.nextRetentionAt!.toISOString()).toBe('2027-01-30T04:30:00.000Z');

    expect(computeNextRetentionState('day25_refill_sent', base).nextStage).toBeNull();
  });

  it('builds wa.me QR link and validates public lead webhook payload', () => {
    const link = buildWaMeQrLink({
      businessPhone: '9876543210',
      prefillMessage: 'Hi, Panchakarma inquiry',
    });
    expect(link).toBe('https://wa.me/919876543210?text=Hi%2C%20Panchakarma%20inquiry');

    const ok = validateLeadWebhookPayload({
      name: 'Anita Rao',
      phone: '98765 43210',
      treatment: 'Shirodhara',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.phone).toBe('919876543210');
      expect(ok.data.source).toBe('website_form');
    }

    expect(validateLeadWebhookPayload({ name: 'A', phone: '123' }).ok).toBe(false);
  });
});
