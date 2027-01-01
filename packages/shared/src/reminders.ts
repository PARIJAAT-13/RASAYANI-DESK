import type {
  RecurrenceRule,
  ReminderPrefs,
  ReminderPriority,
} from './types.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0,
  sun: 0,
  raviwar: 0,
  ravivar: 0,
  monday: 1,
  mon: 1,
  somwar: 1,
  somvar: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  mangalwar: 2,
  mangalvar: 2,
  wednesday: 3,
  wed: 3,
  budhwar: 3,
  budhvar: 3,
  thursday: 4,
  thu: 4,
  thurs: 4,
  guruwar: 4,
  guruvar: 4,
  friday: 5,
  fri: 5,
  shukrawar: 5,
  shukravar: 5,
  saturday: 6,
  sat: 6,
  shaniwar: 6,
  shanivar: 6,
};

function toIstShifted(date: Date): Date {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

function fromIstWallClock(
  year: number,
  monthZero: number,
  day: number,
  hour: number,
  minute: number,
  second = 0
): Date {
  return new Date(
    Date.UTC(year, monthZero, day, hour, minute, second, 0) - IST_OFFSET_MS
  );
}

function parseHHMM(hhmm: string): { h: number; m: number } {
  const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return { h: 0, m: 0 };
  return {
    h: Math.max(0, Math.min(23, Number(match[1]))),
    m: Math.max(0, Math.min(59, Number(match[2]))),
  };
}

function daysInMonth(year: number, monthZero: number): number {
  return new Date(Date.UTC(year, monthZero + 1, 0)).getUTCDate();
}

export interface ParsedRecurrence {
  recurrence: RecurrenceRule;
  recurrenceIntervalDays: number | null;
  matchedText: string | null;
}

export function parseRecurrenceRule(input: string): ParsedRecurrence {
  const text = input.trim();

  const customDays = text.match(
    /\b(?:every|har)\s+(\d{1,3})\s*(?:days?|din)\b/i
  );
  if (customDays) {
    const interval = Math.max(1, Number(customDays[1]));
    return {
      recurrence: 'custom_days',
      recurrenceIntervalDays: interval,
      matchedText: customDays[0],
    };
  }

  const biweekly = text.match(/\b(?:biweekly|bi-weekly|every\s+2\s+weeks?|every\s+two\s+weeks?)\b/i);
  if (biweekly) {
    return {
      recurrence: 'biweekly',
      recurrenceIntervalDays: 14,
      matchedText: biweekly[0],
    };
  }

  const weekdays = text.match(/\b(?:weekdays?|mon\s*[-–to]+\s*fri|every\s+weekday)\b/i);
  if (weekdays) {
    return {
      recurrence: 'weekdays',
      recurrenceIntervalDays: null,
      matchedText: weekdays[0],
    };
  }

  const daily = text.match(/\b(?:daily|every\s*day|har\s+roz|rozana|pratidin|roju)\b/i);
  if (daily) {
    return {
      recurrence: 'daily',
      recurrenceIntervalDays: null,
      matchedText: daily[0],
    };
  }

  const weekly = text.match(
    /\b(?:weekly|every\s+week|har\s+hafte|every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun))\b/i
  );
  if (weekly) {
    return {
      recurrence: 'weekly',
      recurrenceIntervalDays: null,
      matchedText: weekly[0],
    };
  }

  const monthly = text.match(/\b(?:monthly|every\s+month|har\s+mahine)\b/i);
  if (monthly) {
    return {
      recurrence: 'monthly',
      recurrenceIntervalDays: null,
      matchedText: monthly[0],
    };
  }

  return {
    recurrence: 'none',
    recurrenceIntervalDays: null,
    matchedText: null,
  };
}

export interface ParsedIstDateTimeResult {
  dueAt: Date | null;
  recurrence: RecurrenceRule;
  recurrenceIntervalDays: number | null;
  remainderText: string;
}

/**
 * Parses relative and natural IST expressions in EN / HI / Hinglish / TE.
 * Always computes wall-clock math strictly in Asia/Kolkata (+05:30).
 */
export function parseIstDateTimeInput(
  input: string,
  now: Date = new Date()
): ParsedIstDateTimeResult {
  let working = input.trim();
  const rec = parseRecurrenceRule(working);
  if (rec.matchedText) {
    // Keep weekday name when expression is "every monday"
    const keepWeekday = rec.matchedText.match(
      /every\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)/i
    );
    working = keepWeekday
      ? working.replace(rec.matchedText, keepWeekday[1])
      : working.replace(rec.matchedText, ' ');
  }

  // 1. Relative durations (highest priority: "in 10m", "15 min", "30 minute baad", "2 hours", "half hour", "2d", "1 week")
  const halfHourMatch = working.match(/\b(?:in\s+)?(?:a\s+)?(?:half\s*(?:an\s*)?hour|aadha\s+ghanta)\b/i);
  if (halfHourMatch) {
    working = working.replace(halfHourMatch[0], ' ');
    return {
      dueAt: new Date(now.getTime() + 30 * 60 * 1000),
      recurrence: rec.recurrence,
      recurrenceIntervalDays: rec.recurrenceIntervalDays,
      remainderText: cleanRemainder(working),
    };
  }

  const relMatch = working.match(
    /\b(?:in\s+)?(\d{1,3})\s*(weeks?|w|days?|d|hours?|hrs?|hr|h|ghant[ae]|minutes?|mins?|min|m)(?:\s+baad|\s+later|\s+mein)?\b/i
  );
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    let offsetMs = 0;
    if (unit.startsWith('w')) offsetMs = qty * 7 * DAY_MS;
    else if (unit.startsWith('d')) offsetMs = qty * DAY_MS;
    else if (unit.startsWith('h') || unit.startsWith('ghant'))
      offsetMs = qty * 60 * 60 * 1000;
    else offsetMs = qty * 60 * 1000;

    working = working.replace(relMatch[0], ' ');
    return {
      dueAt: new Date(now.getTime() + offsetMs),
      recurrence: rec.recurrence,
      recurrenceIntervalDays: rec.recurrenceIntervalDays,
      remainderText: cleanRemainder(working),
    };
  }

  const nowIst = toIstShifted(now);
  let targetYear = nowIst.getUTCFullYear();
  let targetMonth = nowIst.getUTCMonth();
  let targetDay = nowIst.getUTCDate();
  let dateExplicit = false;

  // 2. Explicit date: DD/MM/YYYY or DD-MM or "5 Jan"
  const numDateMatch = working.match(
    /\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/
  );
  if (numDateMatch) {
    const d = Number(numDateMatch[1]);
    const m = Number(numDateMatch[2]) - 1;
    const rawY = numDateMatch[3];
    let y = rawY ? Number(rawY) : targetYear;
    if (y < 100) y += 2000;
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) {
      targetYear = y;
      targetMonth = m;
      targetDay = Math.min(d, daysInMonth(y, m));
      dateExplicit = true;
      working = working.replace(numDateMatch[0], ' ');
    }
  } else {
    const namedDateMatch = working.match(
      /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i
    );
    if (namedDateMatch) {
      const d = Number(namedDateMatch[1]);
      const m = MONTH_NAME_MAP[namedDateMatch[2].toLowerCase()];
      if (m !== undefined && d >= 1 && d <= 31) {
        let y = targetYear;
        const candidate = fromIstWallClock(y, m, Math.min(d, daysInMonth(y, m)), 23, 59);
        if (candidate.getTime() < now.getTime()) {
          y += 1;
        }
        targetYear = y;
        targetMonth = m;
        targetDay = Math.min(d, daysInMonth(y, m));
        dateExplicit = true;
        working = working.replace(namedDateMatch[0], ' ');
      }
    }
  }

  // 3. Relative day keywords (EN / HI / Hinglish / TE)
  if (!dateExplicit) {
    const dayAfterMatch = working.match(/\b(?:day\s+after\s+tomorrow|parso|ellundi)\b/i);
    const tomorrowMatch = working.match(/\b(?:tomorrow|tmrw|kal|repoddu|repu)\b/i);
    const todayMatch = working.match(/\b(?:today|tonight|aaj|ivala)\b/i);
    const weekdayMatch = working.match(
      /\b(?:(next)\s+)?(monday|mon|somwar|somvar|tuesday|tue|tues|mangalwar|mangalvar|wednesday|wed|budhwar|budhvar|thursday|thu|thurs|guruwar|guruvar|friday|fri|shukrawar|shukravar|saturday|sat|shaniwar|shanivar|sunday|sun|raviwar|ravivar)\b/i
    );

    if (dayAfterMatch) {
      const d = new Date(nowIst.getTime() + 2 * DAY_MS);
      targetYear = d.getUTCFullYear();
      targetMonth = d.getUTCMonth();
      targetDay = d.getUTCDate();
      dateExplicit = true;
      working = working.replace(dayAfterMatch[0], ' ');
    } else if (tomorrowMatch) {
      const d = new Date(nowIst.getTime() + DAY_MS);
      targetYear = d.getUTCFullYear();
      targetMonth = d.getUTCMonth();
      targetDay = d.getUTCDate();
      dateExplicit = true;
      working = working.replace(tomorrowMatch[0], ' ');
    } else if (todayMatch) {
      dateExplicit = true;
      const isTonight = /tonight/i.test(todayMatch[0]);
      working = working.replace(todayMatch[0], isTonight ? ' night ' : ' ');
    } else if (weekdayMatch) {
      const hasNext = Boolean(weekdayMatch[1]);
      const desiredDow = WEEKDAY_MAP[weekdayMatch[2].toLowerCase()];
      const currentDow = nowIst.getUTCDay();
      let delta = (desiredDow - currentDow + 7) % 7;
      if (delta === 0 || (hasNext && delta < 7)) {
        delta += hasNext && delta > 0 ? 7 : 7;
      }
      const d = new Date(nowIst.getTime() + delta * DAY_MS);
      targetYear = d.getUTCFullYear();
      targetMonth = d.getUTCMonth();
      targetDay = d.getUTCDate();
      dateExplicit = true;
      working = working.replace(weekdayMatch[0], ' ');
    }
  }

  // 4. Time-of-day hints (subah/morning, dopahar/afternoon, shaam/evening, raat/night)
  let todPeriod: 'morning' | 'afternoon' | 'evening' | 'night' | null = null;
  const todMatch = working.match(
    /\b(subah|morning|dopahar|afternoon|shaam|sham|evening|raat|night)\b/i
  );
  if (todMatch) {
    const token = todMatch[1].toLowerCase();
    if (token === 'subah' || token === 'morning') todPeriod = 'morning';
    else if (token === 'dopahar' || token === 'afternoon') todPeriod = 'afternoon';
    else if (token === 'shaam' || token === 'sham' || token === 'evening')
      todPeriod = 'evening';
    else todPeriod = 'night';
    working = working.replace(todMatch[0], ' ');
  }

  // 5. Explicit time: "4 pm", "11:30 AM", "16:00", "4 baje", "10 ki"
  let hour: number | null = null;
  let minute = 0;
  let timeExplicit = false;

  const ampmMatch = working.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  const hhmmMatch = !ampmMatch ? working.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/) : null;
  const bajeMatch =
    !ampmMatch && !hhmmMatch
      ? working.match(/\b(\d{1,2})(?::(\d{2}))?\s*(?:baje|bje|ki)\b/i)
      : null;

  if (ampmMatch) {
    let h = Number(ampmMatch[1]);
    minute = ampmMatch[2] ? Number(ampmMatch[2]) : 0;
    const isPm = ampmMatch[3].toLowerCase() === 'pm';
    if (isPm && h < 12) h += 12;
    if (!isPm && h === 12) h = 0;
    hour = h;
    timeExplicit = true;
    working = working.replace(ampmMatch[0], ' ');
  } else if (hhmmMatch) {
    hour = Number(hhmmMatch[1]);
    minute = Number(hhmmMatch[2]);
    timeExplicit = true;
    working = working.replace(hhmmMatch[0], ' ');
  } else if (bajeMatch) {
    let h = Number(bajeMatch[1]);
    minute = bajeMatch[2] ? Number(bajeMatch[2]) : 0;
    if (todPeriod === 'evening' || todPeriod === 'night' || todPeriod === 'afternoon') {
      if (h < 12) h += 12;
    } else if (!todPeriod && h >= 1 && h <= 7) {
      // Ambiguous "4 baje" defaults to 4 PM for clinic hours unless "subah" is present
      h += 12;
    }
    hour = h;
    timeExplicit = true;
    working = working.replace(bajeMatch[0], ' ');
  }

  if (!dateExplicit && !timeExplicit && !todPeriod) {
    return {
      dueAt: null,
      recurrence: rec.recurrence,
      recurrenceIntervalDays: rec.recurrenceIntervalDays,
      remainderText: cleanRemainder(working),
    };
  }

  if (hour === null) {
    if (todPeriod === 'morning') {
      hour = 9;
      minute = 30;
    } else if (todPeriod === 'afternoon') {
      hour = 14;
      minute = 0;
    } else if (todPeriod === 'evening') {
      hour = 17;
      minute = 30;
    } else if (todPeriod === 'night') {
      hour = 20;
      minute = 30;
    } else {
      // Date given without time -> default 10:00 AM IST
      hour = 10;
      minute = 0;
    }
  }

  let dueAt = fromIstWallClock(targetYear, targetMonth, targetDay, hour, minute);

  // If no explicit date and today's time already passed, roll forward to tomorrow automatically
  if (!dateExplicit && dueAt.getTime() <= now.getTime()) {
    dueAt = new Date(dueAt.getTime() + DAY_MS);
  }

  return {
    dueAt,
    recurrence: rec.recurrence,
    recurrenceIntervalDays: rec.recurrenceIntervalDays,
    remainderText: cleanRemainder(working),
  };
}

function cleanRemainder(raw: string): string {
  return raw
    .replace(/\b(?:at|on|ko|ke|par|mein|to)\s*$/i, '')
    .replace(/^\s*(?:at|on|ko|to|for|with)\b/i, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:-]+|[\s,;:-]+$/g, '')
    .trim();
}

/**
 * Computes the next occurrence strictly in IST (Asia/Kolkata, +05:30).
 * Clamps month-end dates (e.g. Jan 31 -> Feb 28) and skips Sat/Sun for `weekdays`.
 */
export function computeNextOccurrenceIst(
  currentDueAt: Date,
  rule: RecurrenceRule,
  intervalDays?: number | null
): Date | null {
  if (rule === 'none') return null;

  const ist = toIstShifted(currentDueAt);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate();
  const h = ist.getUTCHours();
  const min = ist.getUTCMinutes();
  const sec = ist.getUTCSeconds();

  switch (rule) {
    case 'daily':
      return new Date(currentDueAt.getTime() + DAY_MS);
    case 'weekly':
      return new Date(currentDueAt.getTime() + 7 * DAY_MS);
    case 'biweekly':
      return new Date(currentDueAt.getTime() + 14 * DAY_MS);
    case 'custom_days': {
      const step = Math.max(1, intervalDays ?? 1);
      return new Date(currentDueAt.getTime() + step * DAY_MS);
    }
    case 'weekdays': {
      let next = new Date(currentDueAt.getTime() + DAY_MS);
      let nextIst = toIstShifted(next);
      while (nextIst.getUTCDay() === 0 || nextIst.getUTCDay() === 6) {
        next = new Date(next.getTime() + DAY_MS);
        nextIst = toIstShifted(next);
      }
      return next;
    }
    case 'monthly': {
      const totalMonths = y * 12 + m + 1;
      const nextYear = Math.floor(totalMonths / 12);
      const nextMonth = totalMonths % 12;
      const clampedDay = Math.min(d, daysInMonth(nextYear, nextMonth));
      return fromIstWallClock(nextYear, nextMonth, clampedDay, h, min, sec);
    }
    default:
      return null;
  }
}

/**
 * Defers non-urgent reminders falling inside quiet hours to the upcoming morning's `quiet_end_ist`.
 * Supports overnight wrap (e.g., 22:00 -> 07:30). Urgent reminders bypass quiet hours immediately.
 */
export function applyQuietHoursIst(
  dueAt: Date,
  priority: ReminderPriority,
  prefs: Pick<
    ReminderPrefs,
    'quiet_hours_enabled' | 'quiet_start_ist' | 'quiet_end_ist'
  >
): { fireAt: Date; deferredByQuietHours: boolean } {
  if (!prefs.quiet_hours_enabled || priority === 'urgent') {
    return { fireAt: dueAt, deferredByQuietHours: false };
  }

  const start = parseHHMM(prefs.quiet_start_ist);
  const end = parseHHMM(prefs.quiet_end_ist);
  const startMins = start.h * 60 + start.m;
  const endMins = end.h * 60 + end.m;

  const ist = toIstShifted(dueAt);
  const curMins = ist.getUTCHours() * 60 + ist.getUTCMinutes();

  const isOvernight = startMins > endMins;
  const inQuietWindow = isOvernight
    ? curMins >= startMins || curMins < endMins
    : curMins >= startMins && curMins < endMins;

  if (!inQuietWindow) {
    return { fireAt: dueAt, deferredByQuietHours: false };
  }

  let fireYear = ist.getUTCFullYear();
  let fireMonth = ist.getUTCMonth();
  let fireDay = ist.getUTCDate();

  // If overnight and before midnight (e.g. 23:15), push to next morning
  if (isOvernight && curMins >= startMins) {
    const next = new Date(ist.getTime() + DAY_MS);
    fireYear = next.getUTCFullYear();
    fireMonth = next.getUTCMonth();
    fireDay = next.getUTCDate();
  }

  return {
    fireAt: fromIstWallClock(fireYear, fireMonth, fireDay, end.h, end.m, 0),
    deferredByQuietHours: true,
  };
}

/**
 * Formats an IST timestamp concisely, e.g. `"Today · 4:00 PM IST"` or `"Wed, 31 Dec · 4:00 PM IST"`.
 */
export function formatIstShort(
  input: Date | string,
  now: Date = new Date()
): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) return String(input);

  const ist = toIstShifted(date);
  const nowIst = toIstShifted(now);

  let hours = ist.getUTCHours();
  const minutes = String(ist.getUTCMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const timePart = `${hours}:${minutes} ${ampm} IST`;

  const sameDay =
    ist.getUTCFullYear() === nowIst.getUTCFullYear() &&
    ist.getUTCMonth() === nowIst.getUTCMonth() &&
    ist.getUTCDate() === nowIst.getUTCDate();

  if (sameDay) {
    return `Today · ${timePart}`;
  }

  const tomorrowIst = toIstShifted(new Date(now.getTime() + DAY_MS));
  const isTomorrow =
    ist.getUTCFullYear() === tomorrowIst.getUTCFullYear() &&
    ist.getUTCMonth() === tomorrowIst.getUTCMonth() &&
    ist.getUTCDate() === tomorrowIst.getUTCDate();

  if (isTomorrow) {
    return `Tomorrow · ${timePart}`;
  }

  const dow = SHORT_DAYS[ist.getUTCDay()];
  const day = ist.getUTCDate();
  const mon = SHORT_MONTHS[ist.getUTCMonth()];
  return `${dow}, ${day} ${mon} · ${timePart}`;
}

export interface ConflictCandidate {
  shortCode: string;
  title: string;
  dueAt: string;
  status: string;
}

const ACTIVE_CONFLICT_STATUSES = new Set([
  'scheduled',
  'snoozed',
  'open',
  'fired',
]);

/**
 * Finds all active items within ±windowMinutes of targetDueAt.
 */
export function detectConflicts(
  targetDueAt: Date,
  existingItems: ConflictCandidate[],
  windowMinutes = 30
): ConflictCandidate[] {
  const targetMs = targetDueAt.getTime();
  const windowMs = windowMinutes * 60 * 1000;

  return existingItems.filter((item) => {
    if (!ACTIVE_CONFLICT_STATUSES.has(item.status)) return false;
    const itemMs = new Date(item.dueAt).getTime();
    if (Number.isNaN(itemMs)) return false;
    return Math.abs(itemMs - targetMs) <= windowMs;
  });
}

/**
 * Parses snooze expressions like `15m`, `30m`, `1h`, `2h`, `tonight`/`aaj raat`,
 * `tomorrow`/`kal`, and `next week`.
 */
export function parseSnoozeDuration(
  input: string,
  now: Date = new Date()
): Date | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;

  const relMatch = text.match(
    /^(\d{1,3})\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/
  );
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2];
    if (unit.startsWith('m')) return new Date(now.getTime() + qty * 60 * 1000);
    if (unit.startsWith('h'))
      return new Date(now.getTime() + qty * 60 * 60 * 1000);
    if (unit.startsWith('d')) return new Date(now.getTime() + qty * DAY_MS);
  }

  if (/\b(?:tonight|aaj\s+raat)\b/.test(text)) {
    const ist = toIstShifted(now);
    const candidate = fromIstWallClock(
      ist.getUTCFullYear(),
      ist.getUTCMonth(),
      ist.getUTCDate(),
      20,
      30
    );
    return candidate.getTime() > now.getTime()
      ? candidate
      : new Date(candidate.getTime() + DAY_MS);
  }

  if (/\b(?:tomorrow|tmrw|kal)\b/.test(text)) {
    const nextIst = toIstShifted(new Date(now.getTime() + DAY_MS));
    return fromIstWallClock(
      nextIst.getUTCFullYear(),
      nextIst.getUTCMonth(),
      nextIst.getUTCDate(),
      10,
      0
    );
  }

  if (/\b(?:next\s+week|agle\s+hafte)\b/.test(text)) {
    const nextIst = toIstShifted(new Date(now.getTime() + 7 * DAY_MS));
    return fromIstWallClock(
      nextIst.getUTCFullYear(),
      nextIst.getUTCMonth(),
      nextIst.getUTCDate(),
      10,
      0
    );
  }

  if (/\blater\b/.test(text)) {
    return new Date(now.getTime() + 30 * 60 * 1000);
  }

  return null;
}

export function getIstTodayDefaultReminderTime(
  daysAhead: number,
  hourIst: number,
  minuteIst: number,
  now: Date = new Date()
): Date {
  const shifted = toIstShifted(new Date(now.getTime() + daysAhead * DAY_MS));
  return fromIstWallClock(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    hourIst,
    minuteIst
  );
}
