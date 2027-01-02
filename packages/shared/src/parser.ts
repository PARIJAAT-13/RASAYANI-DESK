import type {
  DeterministicParseResult,
  EmojiIntent,
  HashtagName,
  ParsedEmojiReaction,
  ParsedHashtagMessage,
  ParsedSlashCommand,
  RecordStatus,
  SlashCommandName,
} from './types.js';

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export interface AmountParseResult {
  amountInr: number;
  matchedText: string;
}

export interface DateParseResult {
  isoUtc: string;
  matchedText: string;
}

export interface IstDayBounds {
  startIso: string;
  endIso: string;
  dateLabel: string;
}

function toIstShiftedDate(date: Date): Date {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

function fromIstWallClock(
  year: number,
  monthZeroBased: number,
  day: number,
  hour = 10,
  minute = 0,
  second = 0,
  ms = 0
): Date {
  const utcMs =
    Date.UTC(year, monthZeroBased, day, hour, minute, second, ms) -
    IST_OFFSET_MS;
  return new Date(utcMs);
}

export function defaultPlus24hIST(now: Date = new Date()): string {
  return new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
}

export function getISTDateString(now: Date = new Date()): string {
  const ist = toIstShiftedDate(now);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getISTHHMM(now: Date = new Date()): string {
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: DEFAULT_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  return formatted === '24:00' ? '00:00' : formatted;
}

export function getISTDayBounds(now: Date = new Date()): IstDayBounds {
  const ist = toIstShiftedDate(now);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth();
  const day = ist.getUTCDate();

  const start = fromIstWallClock(year, month, day, 0, 0, 0, 0);
  const end = fromIstWallClock(year, month, day, 23, 59, 59, 999);
  const dateLabel = `${String(day).padStart(2, '0')}-${String(month + 1).padStart(2, '0')}-${year}`;

  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    dateLabel,
  };
}

export function formatIST(input: Date | string): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) {
    return String(input);
  }
  const ist = toIstShiftedDate(date);
  const months = [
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
  const day = String(ist.getUTCDate()).padStart(2, '0');
  const month = months[ist.getUTCMonth()];
  const year = ist.getUTCFullYear();
  let hours = ist.getUTCHours();
  const minutes = String(ist.getUTCMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${day} ${month} ${year}, ${hours}:${minutes} ${ampm} IST`;
}

export function formatINR(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) {
    return '₹0';
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
}

/**
 * Deterministically parses INR amounts from text.
 * Supports: ₹500, Rs 1,250, Rs. 500.50, INR 2500, 500/-, 1.5k, or bare numbers when allowed.
 */
export function parseAmountINR(
  text: string,
  options: { allowBareNumber?: boolean } = {}
): AmountParseResult | null {
  if (!text) return null;

  // 1. Explicit currency prefix: ₹500, Rs. 1,250.50, INR 2k
  const prefixMatch = text.match(
    /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)(\s*k)?\b/i
  );
  if (prefixMatch) {
    const num = Number(prefixMatch[1].replace(/,/g, ''));
    const multiplier = prefixMatch[2] ? 1000 : 1;
    const amountInr = Math.round(num * multiplier * 100) / 100;
    if (Number.isFinite(amountInr) && amountInr > 0 && amountInr <= 10_000_000) {
      return { amountInr, matchedText: prefixMatch[0].trim() };
    }
  }

  // 2. Explicit suffix: 500/-, 1500 rs, 2.5k
  const suffixMatch = text.match(
    /\b([\d,]+(?:\.\d{1,2})?)\s*(?:(\/-)|(?:(rs\.?|inr|k)\b))/i
  );
  if (suffixMatch) {
    const num = Number(suffixMatch[1].replace(/,/g, ''));
    const unit = (suffixMatch[2] ?? suffixMatch[3] ?? '').toLowerCase();
    const isK = unit === 'k';
    const amountInr = Math.round(num * (isK ? 1000 : 1) * 100) / 100;
    if (Number.isFinite(amountInr) && amountInr > 0 && amountInr <= 10_000_000) {
      return { amountInr, matchedText: suffixMatch[0].trim() };
    }
  }

  // 3. Bare number in structured command context (e.g., `/paid 1200 Ramesh`)
  if (options.allowBareNumber) {
    const tokens = text.trim().split(/\s+/);
    for (const rawToken of tokens) {
      const token = rawToken.replace(/^[₹(\[]+|[)\],.;:]+$/g, '');
      if (!/^\d{1,7}(?:,\d{2,3})*(?:\.\d{1,2})?$/.test(token)) {
        continue;
      }
      const digitsOnly = token.replace(/,/g, '');
      // Skip likely 10-digit phone numbers
      if (/^[6-9]\d{9}$/.test(digitsOnly)) {
        continue;
      }
      const num = Number(digitsOnly);
      if (Number.isFinite(num) && num > 0 && num <= 1_000_000) {
        return { amountInr: Math.round(num * 100) / 100, matchedText: rawToken };
      }
    }
  }

  return null;
}

function parseTimeHint(text: string): { hour: number; minute: number } | null {
  const ampmMatch = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (ampmMatch) {
    let hour = Number(ampmMatch[1]);
    const minute = ampmMatch[2] ? Number(ampmMatch[2]) : 0;
    const meridiem = ampmMatch[3].toLowerCase();
    if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
      if (meridiem === 'pm' && hour < 12) hour += 12;
      if (meridiem === 'am' && hour === 12) hour = 0;
      return { hour, minute };
    }
  }

  const hhmmMatch = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (hhmmMatch) {
    return { hour: Number(hhmmMatch[1]), minute: Number(hhmmMatch[2]) };
  }

  return null;
}

/**
 * Deterministically parses dates/relative times in Asia/Kolkata (+05:30).
 */
export function parseDateIST(
  text: string,
  now: Date = new Date()
): DateParseResult | null {
  if (!text) return null;

  const timeHint = parseTimeHint(text);
  const istNow = toIstShiftedDate(now);
  const curYear = istNow.getUTCFullYear();
  const curMonth = istNow.getUTCMonth();
  const curDay = istNow.getUTCDate();

  // +24h / +48h / +12h
  const plusHoursMatch = text.match(/\+(\d{1,3})\s*h(?:ours?|rs?)?\b/i);
  if (plusHoursMatch) {
    const hours = Number(plusHoursMatch[1]);
    if (hours > 0 && hours <= 720) {
      return {
        isoUtc: new Date(now.getTime() + hours * 3600 * 1000).toISOString(),
        matchedText: plusHoursMatch[0],
      };
    }
  }

  // "in N hours/days"
  const relMatch = text.match(
    /\bin\s+(\d{1,3})\s*(hour|hours|hr|hrs|day|days)\b/i
  );
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const multMs = unit.startsWith('h') ? 3600 * 1000 : 24 * 3600 * 1000;
    if (qty > 0 && qty <= 365) {
      return {
        isoUtc: new Date(now.getTime() + qty * multMs).toISOString(),
        matchedText: relMatch[0],
      };
    }
  }

  // today / aaj
  const todayMatch = text.match(/\b(today|aaj)\b/i);
  if (todayMatch) {
    const h = timeHint?.hour ?? 18;
    const m = timeHint?.minute ?? 0;
    return {
      isoUtc: fromIstWallClock(curYear, curMonth, curDay, h, m).toISOString(),
      matchedText: todayMatch[0],
    };
  }

  // tomorrow / tom / kal
  const tomMatch = text.match(/\b(tomorrow|tom|kal)\b/i);
  if (tomMatch) {
    const h = timeHint?.hour ?? 10;
    const m = timeHint?.minute ?? 0;
    return {
      isoUtc: fromIstWallClock(curYear, curMonth, curDay + 1, h, m).toISOString(),
      matchedText: tomMatch[0],
    };
  }

  // parso (day after tomorrow)
  const parsoMatch = text.match(/\b(parso)\b/i);
  if (parsoMatch) {
    const h = timeHint?.hour ?? 10;
    const m = timeHint?.minute ?? 0;
    return {
      isoUtc: fromIstWallClock(curYear, curMonth, curDay + 2, h, m).toISOString(),
      matchedText: parsoMatch[0],
    };
  }

  // YYYY-MM-DD
  const isoDateMatch = text.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (isoDateMatch) {
    const y = Number(isoDateMatch[1]);
    const mo = Number(isoDateMatch[2]) - 1;
    const d = Number(isoDateMatch[3]);
    if (mo >= 0 && mo <= 11 && d >= 1 && d <= 31) {
      const h = timeHint?.hour ?? 10;
      const mi = timeHint?.minute ?? 0;
      return {
        isoUtc: fromIstWallClock(y, mo, d, h, mi).toISOString(),
        matchedText: isoDateMatch[0],
      };
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD/MM or DD-MM
  const dmyMatch = text.match(/\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](20\d{2}|\d{2}))?\b/);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const mo = Number(dmyMatch[2]) - 1;
    let y = curYear;
    if (dmyMatch[3]) {
      const rawYear = Number(dmyMatch[3]);
      y = rawYear < 100 ? 2000 + rawYear : rawYear;
    }
    if (mo >= 0 && mo <= 11 && d >= 1 && d <= 31) {
      const h = timeHint?.hour ?? 10;
      const mi = timeHint?.minute ?? 0;
      let target = fromIstWallClock(y, mo, d, h, mi);
      if (!dmyMatch[3] && target.getTime() < now.getTime() - 12 * 3600 * 1000) {
        target = fromIstWallClock(y + 1, mo, d, h, mi);
      }
      return {
        isoUtc: target.toISOString(),
        matchedText: dmyMatch[0],
      };
    }
  }

  // Weekday names
  const weekdayMap: Record<string, number> = {
    sun: 0,
    sunday: 0,
    mon: 1,
    monday: 1,
    tue: 2,
    tuesday: 2,
    wed: 3,
    wednesday: 3,
    thu: 4,
    thursday: 4,
    fri: 5,
    friday: 5,
    sat: 6,
    saturday: 6,
  };
  const weekdayMatch = text.match(
    /\b(sunday|sun|monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat)\b/i
  );
  if (weekdayMatch) {
    const targetDow = weekdayMap[weekdayMatch[1].toLowerCase()];
    const curDow = istNow.getUTCDay();
    let delta = (targetDow - curDow + 7) % 7;
    if (delta === 0) delta = 7;
    const h = timeHint?.hour ?? 10;
    const mi = timeHint?.minute ?? 0;
    return {
      isoUtc: fromIstWallClock(curYear, curMonth, curDay + delta, h, mi).toISOString(),
      matchedText: weekdayMatch[0],
    };
  }

  // Time-only hint today in IST (or tomorrow if already passed)
  if (timeHint) {
    let candidate = fromIstWallClock(
      curYear,
      curMonth,
      curDay,
      timeHint.hour,
      timeHint.minute
    );
    if (candidate.getTime() <= now.getTime()) {
      candidate = fromIstWallClock(
        curYear,
        curMonth,
        curDay + 1,
        timeHint.hour,
        timeHint.minute
      );
    }
    return {
      isoUtc: candidate.toISOString(),
      matchedText: `${timeHint.hour}:${String(timeHint.minute).padStart(2, '0')}`,
    };
  }

  return null;
}

export function extractShortCode(text: string): string | null {
  const match = text.match(/\b(RD-\d+)\b/i);
  return match ? match[1].toUpperCase() : null;
}

function cleanTextForDescription(
  raw: string,
  removals: Array<string | null | undefined>
): string {
  let out = raw;
  for (const r of removals) {
    if (!r) continue;
    out = out.replace(r, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function extractPartyName(cleanedText: string): string | null {
  if (!cleanedText) return null;
  // Pattern: "Ramesh Kumar - panchakarma" or "Ramesh: consultation"
  const dashSplit = cleanedText.split(/\s+[-–:]\s+/);
  if (dashSplit.length >= 2 && dashSplit[0].trim().length >= 2) {
    const candidate = dashSplit[0].trim();
    if (candidate.split(/\s+/).length <= 4) {
      return candidate;
    }
  }

  // Pattern: "from Ramesh" / "to Ramesh" / "for Ramesh" / "patient Ramesh"
  const prepMatch = cleanedText.match(
    /\b(?:from|to|patient|mr\.?|mrs\.?|ms\.?|dr\.?)\s+([A-Za-z][A-Za-z.\s]{1,35}?)(?=\s+(?:for|on|at|consultation|panchakarma|medicine|follow|due|paid|stock|$)|[,.-]|$)/i
  );
  if (prepMatch?.[1]) {
    return prepMatch[1].trim();
  }

  // Fallback: first 1-2 capitalized words if followed by lowercase service words
  const words = cleanedText.split(/\s+/);
  if (words.length >= 2 && /^[A-Z][a-zA-Z.]{1,20}$/.test(words[0])) {
    if (/^[A-Z][a-zA-Z.]{1,20}$/.test(words[1])) {
      return `${words[0]} ${words[1]}`;
    }
    return words[0];
  }
  return null;
}

const EXPENSE_HINT_RE =
  /\b(?:paid\s+to|paid\s+for|gave\s+to|given\s+to|sent\s+to|transfer(?:red)?\s+to|to\s+[a-z]+|for\s+[a-z]+|diya|de\s+diya|diye|kharcha|expense|payout|debit|spent|bought|purchased|vendor|supplier|bill\s+paid|salary|rent)\b/i;
const INCOME_HINT_RE =
  /\b(?:received\s+from|collected\s+from|paid\s+from|payment\s+from|fee\s+from|received|collected|from\s+[a-z]+|aaya|aaye|mila|mile|mil\s+gaya|credit|collection|income)\b/i;

/**
 * Determines whether a financial message is an Outflow ('expense') or Inflow ('income').
 * Rules:
 * - Explicit inflow commands (/income, /collect, /received, #income) -> 'income'
 * - Explicit outflow commands (/expense, #expense, #vendor) -> 'expense'
 * - For /paid or #paid:
 *   - Explicit inflow phrases ('from <party>', 'received', 'collected', 'aaya', 'mila') -> 'income'
 *   - Outflow phrases ('to <party>', 'for ...', 'gave to', 'diya', etc.) -> 'expense'
 *   - Bare '/paid <amount> <party>' defaults safely to 'expense' (Paid Out)
 */
export function classifyFinancialDirection(
  text: string,
  commandOrTag?: string | null
): 'expense' | 'income' {
  const cmd = (commandOrTag ?? '').trim().toLowerCase().replace(/^[/#]+/, '');
  if (cmd === 'income' || cmd === 'collect' || cmd === 'received' || cmd === 'collection') {
    return 'income';
  }
  if (cmd === 'expense' || cmd === 'vendor' || cmd === 'vendor_payment' || cmd === 'payout') {
    return 'expense';
  }

  const trimmed = (text ?? '').trim();
  if (INCOME_HINT_RE.test(trimmed) && !/\b(?:paid\s+to|gave\s+to|diya|de\s+diya)\b/i.test(trimmed)) {
    return 'income';
  }
  if (EXPENSE_HINT_RE.test(trimmed)) {
    return 'expense';
  }

  // Bare /paid <amount> <party> defaults to expense (Paid Out)
  return 'expense';
}

export interface FinancialRecordLike {
  record_type?: string | null;
  status?: string | null;
  category?: string | null;
  amount_inr?: number | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string | null;
}

const EXPENSE_CATEGORIES = new Set([
  'expense',
  'clinic_expense',
  'vendor_payment',
  'payout',
  'debit',
  'supplies',
  'utilities',
  'salary',
  'rent',
]);

const INCOME_CATEGORIES = new Set(['income', 'collection', 'credit']);

export function isExpenseRecord(rec: FinancialRecordLike): boolean {
  const type = (rec.record_type ?? '').toLowerCase();
  const cat = (rec.category ?? '').toLowerCase();
  const metaDir =
    rec.metadata && typeof rec.metadata.direction === 'string'
      ? rec.metadata.direction.toLowerCase()
      : '';
  return (
    type === 'expense' ||
    type === 'payout' ||
    type === 'debit' ||
    metaDir === 'expense' ||
    EXPENSE_CATEGORIES.has(cat)
  );
}

export function isIncomeRecord(rec: FinancialRecordLike): boolean {
  if (rec.status === 'void' || rec.status === 'draft_pending_approval') {
    return false;
  }
  if (isExpenseRecord(rec)) return false;

  const type = (rec.record_type ?? '').toLowerCase();
  const cat = (rec.category ?? '').toLowerCase();
  const metaDir =
    rec.metadata && typeof rec.metadata.direction === 'string'
      ? rec.metadata.direction.toLowerCase()
      : '';

  if (metaDir === 'income') return true;
  if (INCOME_CATEGORIES.has(cat)) return true;
  if (type === 'income' || type === 'collection' || type === 'credit') return true;
  if (type === 'payment') return true;
  return rec.status === 'paid' && type !== 'due' && type !== 'booking' && type !== 'stock' && type !== 'followup' && type !== 'task' && type !== 'escalation';
}

export interface FinancialTotals {
  collectionTotal: number;
  collectionCount: number;
  expenseTotal: number;
  expenseCount: number;
  netTotal: number;
}

export function computeFinancialTotals(
  records: FinancialRecordLike[],
  options?: { onlyDateIst?: string }
): FinancialTotals {
  let collectionTotal = 0;
  let collectionCount = 0;
  let expenseTotal = 0;
  let expenseCount = 0;

  for (const r of records) {
    if (r.status === 'void' || r.status === 'draft_pending_approval') continue;
    if (options?.onlyDateIst && r.created_at) {
      const createdDate = getISTDateString(new Date(r.created_at));
      if (createdDate !== options.onlyDateIst) continue;
    }
    const amt = typeof r.amount_inr === 'number' && Number.isFinite(r.amount_inr) ? r.amount_inr : 0;
    if (isExpenseRecord(r)) {
      expenseTotal += amt;
      expenseCount += 1;
    } else if (isIncomeRecord(r)) {
      collectionTotal += amt;
      collectionCount += 1;
    }
  }

  return {
    collectionTotal,
    collectionCount,
    expenseTotal,
    expenseCount,
    netTotal: collectionTotal - expenseTotal,
  };
}

/**
 * Parses slash commands: /paid, /income, /collect, /received, /due, /undo, /edit, /today
 */
export function parseSlashCommand(
  text: string,
  now: Date = new Date()
): ParsedSlashCommand | null {
  const trimmed = text.trim();
  const cmdMatch = trimmed.match(
    /^\/(paid|income|collect|received|due|undo|edit|today|digest|roster|recall)\b([\s\S]*)$/i
  );
  if (!cmdMatch) return null;

  const command = cmdMatch[1].toLowerCase() as SlashCommandName;
  const rawArgs = (cmdMatch[2] ?? '').trim();

  if (
    command === 'today' ||
    command === 'digest' ||
    command === 'roster' ||
    command === 'recall'
  ) {
    return {
      kind: 'slash_command',
      command,
      shortCode: null,
      amountInr: null,
      partyName: null,
      description: `IST ${command} request`,
      dueAtIso: null,
      statusPatch: null,
      direction: null,
      rawArgs,
    };
  }

  if (command === 'undo') {
    return {
      kind: 'slash_command',
      command,
      shortCode: extractShortCode(rawArgs),
      amountInr: null,
      partyName: null,
      description: rawArgs || 'Undo last record',
      dueAtIso: null,
      statusPatch: null,
      direction: null,
      rawArgs,
    };
  }

  if (command === 'edit') {
    const shortCode = extractShortCode(rawArgs);
    const withoutCode = shortCode
      ? rawArgs.replace(new RegExp(shortCode, 'i'), '').trim()
      : rawArgs;

    let statusPatch: RecordStatus | null = null;
    const statusMatch = withoutCode.match(
      /\bstatus\s*=\s*(open|paid|done|void|escalated)\b/i
    );
    if (statusMatch) {
      statusPatch = statusMatch[1].toLowerCase() as RecordStatus;
    }

    const noteMatch = withoutCode.match(/\bnote\s*=\s*(.+)$/i);
    const amountRes = parseAmountINR(withoutCode, { allowBareNumber: true });
    const description = noteMatch
      ? noteMatch[1].trim()
      : cleanTextForDescription(withoutCode, [
          statusMatch?.[0],
          amountRes?.matchedText,
        ]);

    return {
      kind: 'slash_command',
      command,
      shortCode,
      amountInr: amountRes?.amountInr ?? null,
      partyName: null,
      description,
      dueAtIso: null,
      statusPatch,
      direction: null,
      rawArgs,
    };
  }

  // /paid, /income, /collect, /received, or /due
  const amountRes = parseAmountINR(rawArgs, { allowBareNumber: true });
  const dateRes = command === 'due' ? parseDateIST(rawArgs, now) : null;
  const cleaned = cleanTextForDescription(rawArgs, [
    amountRes?.matchedText,
    dateRes?.matchedText,
  ]);
  const partyName = extractPartyName(cleaned);
  const direction =
    command === 'due' ? null : classifyFinancialDirection(rawArgs, command);
  const fallbackDesc =
    command === 'due'
      ? 'Due recorded'
      : direction === 'expense'
        ? 'Expense paid out'
        : 'Collection received';

  return {
    kind: 'slash_command',
    command,
    shortCode: null,
    amountInr: amountRes?.amountInr ?? null,
    partyName,
    description: cleaned || fallbackDesc,
    dueAtIso:
      command === 'due'
        ? (dateRes?.isoUtc ?? defaultPlus24hIST(now))
        : null,
    statusPatch: null,
    direction,
    rawArgs,
  };
}

const VALID_HASHTAGS: ReadonlyArray<HashtagName> = [
  'ignore',
  'paid',
  'due',
  'book',
  'stock',
  'followup',
];

/**
 * Parses operational hashtags: #paid, #due, #book, #stock, #followup, #ignore
 */
export function parseHashtagMessage(
  text: string,
  now: Date = new Date()
): ParsedHashtagMessage | null {
  if (!text) return null;
  const matches = Array.from(
    text.matchAll(/(?:^|\s)#(paid|due|book|stock|followup|ignore)\b/gi)
  );
  if (matches.length === 0) return null;

  const allTags = Array.from(
    new Set(matches.map((m) => m[1].toLowerCase() as HashtagName))
  );
  const tag: HashtagName = allTags.includes('ignore')
    ? 'ignore'
    : (VALID_HASHTAGS.find((t) => allTags.includes(t)) ?? allTags[0]);

  const allowBare = tag === 'paid' || tag === 'due';
  const amountRes = parseAmountINR(text, { allowBareNumber: allowBare });
  const dateRes =
    tag === 'due' || tag === 'book' || tag === 'followup'
      ? parseDateIST(text, now)
      : null;

  const stripTags = text.replace(
    /#(paid|due|book|stock|followup|ignore)\b/gi,
    ' '
  );
  const cleaned = cleanTextForDescription(stripTags, [
    amountRes?.matchedText,
    dateRes?.matchedText,
  ]);
  const partyName = tag === 'stock' || tag === 'ignore' ? null : extractPartyName(cleaned);

  const dueAtIso =
    dateRes?.isoUtc ??
    (tag === 'followup' || tag === 'due' ? defaultPlus24hIST(now) : null);
  const direction =
    tag === 'paid' ? classifyFinancialDirection(cleaned, tag) : null;

  return {
    kind: 'hashtag',
    tag,
    allTags,
    amountInr: amountRes?.amountInr ?? null,
    partyName,
    description: cleaned || `#${tag} entry`,
    dueAtIso,
    direction,
  };
}

const EMOJI_INTENT_MAP: Record<string, EmojiIntent> = {
  '🧾': 'receipt_capture',
  '⏰': 'followup_24h',
  '✅': 'mark_done_or_paid',
  '🚨': 'escalate',
  '❌': 'void_or_ignore',
};

export function normalizeEmoji(emoji: string): string {
  return emoji.replace(/\uFE0F/g, '').trim();
}

/**
 * Parses supported WhatsApp emoji reactions: 🧾 ⏰ ✅ 🚨 ❌
 */
export function parseEmojiReaction(emoji: string): ParsedEmojiReaction | null {
  if (!emoji) return null;
  const normalized = normalizeEmoji(emoji);
  const intent = EMOJI_INTENT_MAP[normalized];
  if (!intent) return null;
  return {
    kind: 'emoji_reaction',
    emoji: normalized,
    intent,
  };
}

/**
 * Top-level deterministic parser for Module 0.
 * Priority: Emoji Reaction -> Slash Command -> Hashtag -> null (triggers Module 1 hook).
 */
export function parseDeterministicMessage(
  input: { text?: string | null; reactionEmoji?: string | null },
  now: Date = new Date()
): DeterministicParseResult {
  if (input.reactionEmoji) {
    const emojiParsed = parseEmojiReaction(input.reactionEmoji);
    if (emojiParsed) return emojiParsed;
  }

  const text = input.text?.trim() ?? '';
  if (!text) return null;

  const slashParsed = parseSlashCommand(text, now);
  if (slashParsed) return slashParsed;

  const hashtagParsed = parseHashtagMessage(text, now);
  if (hashtagParsed) return hashtagParsed;

  return null;
}
