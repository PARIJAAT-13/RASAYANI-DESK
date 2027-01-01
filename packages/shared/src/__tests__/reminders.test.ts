import { describe, expect, it } from 'vitest';
import {
  applyQuietHoursIst,
  computeNextOccurrenceIst,
  detectConflicts,
  formatIstShort,
  parseIstDateTimeInput,
  parseRecurrenceRule,
  parseSnoozeDuration,
} from '../reminders.js';

// Fixed anchor: Wednesday, 30 Dec 2026 at 20:00 IST (14:30 UTC)
const NOW_20_IST = new Date('2026-12-30T14:30:00.000Z');
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function istParts(d: Date) {
  const s = new Date(d.getTime() + IST_OFFSET_MS);
  return {
    y: s.getUTCFullYear(),
    m: s.getUTCMonth() + 1,
    d: s.getUTCDate(),
    h: s.getUTCHours(),
    min: s.getUTCMinutes(),
    dow: s.getUTCDay(),
  };
}

describe('parseIstDateTimeInput (Asia/Kolkata)', () => {
  it('parses relative durations (15m, 2h, 2d, half hour)', () => {
    const r15 = parseIstDateTimeInput('15m call Ramesh', NOW_20_IST);
    expect(r15.dueAt!.getTime() - NOW_20_IST.getTime()).toBe(15 * 60_000);
    expect(r15.remainderText).toBe('call Ramesh');

    const r2h = parseIstDateTimeInput('in 2h check pharmacy stock', NOW_20_IST);
    expect(r2h.dueAt!.getTime() - NOW_20_IST.getTime()).toBe(2 * 3600_000);

    const r2d = parseIstDateTimeInput('2d vendor payment', NOW_20_IST);
    expect(r2d.dueAt!.getTime() - NOW_20_IST.getTime()).toBe(2 * 86400_000);

    const rHalf = parseIstDateTimeInput('half hour callback', NOW_20_IST);
    expect(rHalf.dueAt!.getTime() - NOW_20_IST.getTime()).toBe(30 * 60_000);
  });

  it('parses EN / HI / Hinglish / TE natural expressions', () => {
    const kalSubah = parseIstDateTimeInput('kal subah 10 baje open clinic', NOW_20_IST);
    expect(istParts(kalSubah.dueAt!)).toMatchObject({ y: 2026, m: 12, d: 31, h: 10, min: 0 });
    expect(kalSubah.remainderText).toContain('open clinic');

    const tomorrow4 = parseIstDateTimeInput('tomorrow 4pm meeting with Akshay', NOW_20_IST);
    expect(istParts(tomorrow4.dueAt!)).toMatchObject({ y: 2026, m: 12, d: 31, h: 16, min: 0 });

    const repoddu = parseIstDateTimeInput('repoddu 10 ki call back Suresh', NOW_20_IST);
    expect(istParts(repoddu.dueAt!)).toMatchObject({ y: 2026, m: 12, d: 31, h: 10, min: 0 });
  });

  it('rolls past same-day times forward to tomorrow automatically', () => {
    // At 20:00 IST, "4 pm" has already passed -> should roll to 31 Dec 16:00 IST
    const rolled = parseIstDateTimeInput('4 pm call vendor', NOW_20_IST);
    expect(istParts(rolled.dueAt!)).toMatchObject({ y: 2026, m: 12, d: 31, h: 16, min: 0 });
  });
});

describe('parseRecurrenceRule & computeNextOccurrenceIst', () => {
  it('detects recurrence rules accurately', () => {
    expect(parseRecurrenceRule('daily 9am open clinic').recurrence).toBe('daily');
    expect(parseRecurrenceRule('har roz 10 baje').recurrence).toBe('daily');
    expect(parseRecurrenceRule('weekdays 9am standup').recurrence).toBe('weekdays');
    expect(parseRecurrenceRule('every monday 10am review').recurrence).toBe('weekly');
    expect(parseRecurrenceRule('every 3 days check stock')).toMatchObject({
      recurrence: 'custom_days',
      recurrenceIntervalDays: 3,
    });
  });

  it('computes daily, weekdays (skipping weekend), weekly, and monthly (month-end clamping)', () => {
    // Friday 1 Jan 2027 10:00 IST
    const fri = new Date('2027-01-01T04:30:00.000Z');
    const nextWeekday = computeNextOccurrenceIst(fri, 'weekdays')!;
    // Should skip Sat 2 & Sun 3 -> Mon 4 Jan 2027
    expect(istParts(nextWeekday)).toMatchObject({ y: 2027, m: 1, d: 4, h: 10, min: 0 });

    const nextWeekly = computeNextOccurrenceIst(fri, 'weekly')!;
    expect(istParts(nextWeekly)).toMatchObject({ y: 2027, m: 1, d: 8, h: 10, min: 0 });

    // Jan 31 -> Feb 28 clamping
    const jan31 = new Date('2027-01-31T04:30:00.000Z');
    const feb28 = computeNextOccurrenceIst(jan31, 'monthly')!;
    expect(istParts(feb28)).toMatchObject({ y: 2027, m: 2, d: 28, h: 10, min: 0 });
  });
});

describe('applyQuietHoursIst', () => {
  const prefs = {
    quiet_hours_enabled: true,
    quiet_start_ist: '22:00',
    quiet_end_ist: '07:30',
  };

  it('defers normal/high reminders at 23:15 IST to 07:30 AM next morning', () => {
    // 30 Dec 2026 23:15 IST = 17:45 UTC
    const lateNight = new Date('2026-12-30T17:45:00.000Z');
    const res = applyQuietHoursIst(lateNight, 'normal', prefs);
    expect(res.deferredByQuietHours).toBe(true);
    expect(istParts(res.fireAt)).toMatchObject({ y: 2026, m: 12, d: 31, h: 7, min: 30 });
  });

  it('allows urgent reminders to bypass quiet hours immediately', () => {
    const lateNight = new Date('2026-12-30T17:45:00.000Z');
    const res = applyQuietHoursIst(lateNight, 'urgent', prefs);
    expect(res.deferredByQuietHours).toBe(false);
    expect(res.fireAt.getTime()).toBe(lateNight.getTime());
  });
});

describe('detectConflicts & parseSnoozeDuration & formatIstShort', () => {
  it('detects ±30m overlaps and ignores done/cancelled items', () => {
    const target = new Date('2026-12-31T10:30:00.000Z'); // 4:00 PM IST
    const conflicts = detectConflicts(
      target,
      [
        { shortCode: 'RM-1001', title: 'Akshay meeting', dueAt: '2026-12-31T10:45:00.000Z', status: 'scheduled' },
        { shortCode: 'RM-1002', title: 'Already done', dueAt: '2026-12-31T10:30:00.000Z', status: 'done' },
        { shortCode: 'RM-1003', title: 'Too far', dueAt: '2026-12-31T12:00:00.000Z', status: 'scheduled' },
      ],
      30
    );
    expect(conflicts.map((c) => c.shortCode)).toEqual(['RM-1001']);
  });

  it('parses snooze durations cleanly', () => {
    expect(parseSnoozeDuration('30m', NOW_20_IST)!.getTime() - NOW_20_IST.getTime()).toBe(30 * 60_000);
    expect(parseSnoozeDuration('1h', NOW_20_IST)!.getTime() - NOW_20_IST.getTime()).toBe(3600_000);
    const kal = parseSnoozeDuration('kal', NOW_20_IST)!;
    expect(istParts(kal)).toMatchObject({ y: 2026, m: 12, d: 31, h: 10, min: 0 });
    expect(formatIstShort(kal, NOW_20_IST)).toBe('Tomorrow · 10:00 AM IST');
  });
});
