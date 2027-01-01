import { formatINR, formatIST } from './parser.js';
import type { LedgerRecord } from './types.js';

/**
 * Safe recursive-descent arithmetic evaluator (+, -, *, /, %, parentheses, decimals).
 * Zero eval() / new Function() usage. Rejects injection tokens and division by zero.
 */
export function evaluateSafeMath(expression: string): number {
  const cleaned = expression.replace(/,/g, '').replace(/×/g, '*').replace(/÷/g, '/').trim();
  if (!cleaned) {
    throw new Error('Empty expression');
  }
  if (!/^[0-9+\-*/().%\s]+$/.test(cleaned)) {
    throw new Error('Expression contains unsupported characters');
  }

  let pos = 0;

  const skipWs = () => {
    while (pos < cleaned.length && cleaned[pos] === ' ') pos += 1;
  };

  const parseExpression = (): number => {
    let left = parseTerm();
    while (true) {
      skipWs();
      const ch = cleaned[pos];
      if (ch === '+') {
        pos += 1;
        left += parseTerm();
      } else if (ch === '-') {
        pos += 1;
        left -= parseTerm();
      } else {
        break;
      }
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parseFactor();
    while (true) {
      skipWs();
      const ch = cleaned[pos];
      if (ch === '*') {
        pos += 1;
        left *= parseFactor();
      } else if (ch === '/') {
        pos += 1;
        const right = parseFactor();
        if (right === 0) throw new Error('Division by zero');
        left /= right;
      } else if (ch === '%') {
        pos += 1;
        const right = parseFactor();
        if (right === 0) throw new Error('Modulo by zero');
        left %= right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseFactor = (): number => {
    skipWs();
    const ch = cleaned[pos];
    if (ch === '+') {
      pos += 1;
      return parseFactor();
    }
    if (ch === '-') {
      pos += 1;
      return -parseFactor();
    }
    if (ch === '(') {
      pos += 1;
      const val = parseExpression();
      skipWs();
      if (cleaned[pos] !== ')') {
        throw new Error('Mismatched parentheses');
      }
      pos += 1;
      return val;
    }

    const start = pos;
    let hasDot = false;
    while (pos < cleaned.length) {
      const c = cleaned[pos];
      if (c >= '0' && c <= '9') {
        pos += 1;
      } else if (c === '.' && !hasDot) {
        hasDot = true;
        pos += 1;
      } else {
        break;
      }
    }
    if (pos === start) {
      throw new Error(`Unexpected token at position ${pos}`);
    }
    const num = Number(cleaned.slice(start, pos));
    if (!Number.isFinite(num)) {
      throw new Error('Invalid numeric value');
    }
    return num;
  };

  const result = parseExpression();
  skipWs();
  if (pos < cleaned.length) {
    throw new Error(`Unexpected trailing input at position ${pos}`);
  }
  if (!Number.isFinite(result)) {
    throw new Error('Calculation result is not finite');
  }

  return Math.round(result * 10000) / 10000;
}

export interface GstBreakdown {
  baseAmount: number;
  cgst: number;
  sgst: number;
  totalGst: number;
  grandTotal: number;
  ratePct: number;
  inclusive: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function computeGstBreakdown(
  amount: number,
  ratePct = 18,
  inclusive = false
): GstBreakdown {
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('Amount must be a non-negative number');
  }
  if (!Number.isFinite(ratePct) || ratePct < 0 || ratePct > 100) {
    throw new Error('GST rate must be between 0 and 100');
  }

  const baseAmount = inclusive
    ? round2(amount / (1 + ratePct / 100))
    : round2(amount);
  const totalGst = inclusive
    ? round2(amount - baseAmount)
    : round2((baseAmount * ratePct) / 100);
  const cgst = round2(totalGst / 2);
  const sgst = round2(totalGst - cgst);
  const grandTotal = inclusive ? round2(amount) : round2(baseAmount + totalGst);

  return { baseAmount, cgst, sgst, totalGst, grandTotal, ratePct, inclusive };
}

export function formatReceiptText(
  record: Pick<
    LedgerRecord,
    | 'short_code'
    | 'record_type'
    | 'status'
    | 'amount_inr'
    | 'party_name'
    | 'description'
    | 'payment_mode'
    | 'utr_or_ref'
    | 'created_at'
  >,
  clinicName = 'Rasayani Ayurveda, Hyderabad'
): string {
  const lines = [
    `🧾 *PAYMENT RECEIPT*`,
    `${clinicName}`,
    `──────────────────`,
    `Receipt ID: *${record.short_code}*`,
    `Date: ${formatIST(record.created_at)}`,
    `Received From: ${record.party_name ?? 'Valued Patient'}`,
    `For: ${record.description}`,
    `Amount: *${formatINR(record.amount_inr)}*`,
  ];
  if (record.payment_mode) lines.push(`Mode: ${record.payment_mode}`);
  if (record.utr_or_ref) lines.push(`Ref/UTR: ${record.utr_or_ref}`);
  lines.push(`Status: ${record.status.toUpperCase()}`);
  lines.push(`──────────────────`);
  lines.push(`Thank you for visiting ${clinicName}! 🙏`);
  return lines.join('\n');
}

export function renderProgressBar(pct: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);
  return `${'█'.repeat(filled)}${'░'.repeat(empty)} ${clamped}%`;
}

function parseYmdUtc(ymd: string): number | null {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function computeHabitStreak(
  lastDateIst: string | null,
  todayIst: string,
  currentStreak: number,
  bestStreak: number
): {
  currentStreak: number;
  bestStreak: number;
  alreadyDoneToday: boolean;
  lastCompletedDateIst: string;
} {
  if (lastDateIst === todayIst) {
    return {
      currentStreak,
      bestStreak,
      alreadyDoneToday: true,
      lastCompletedDateIst: todayIst,
    };
  }

  const todayMs = parseYmdUtc(todayIst);
  const lastMs = lastDateIst ? parseYmdUtc(lastDateIst) : null;
  const diffDays =
    todayMs !== null && lastMs !== null
      ? Math.round((todayMs - lastMs) / 86_400_000)
      : null;

  const nextStreak = diffDays === 1 ? currentStreak + 1 : 1;
  return {
    currentStreak: nextStreak,
    bestStreak: Math.max(bestStreak, nextStreak),
    alreadyDoneToday: false,
    lastCompletedDateIst: todayIst,
  };
}

export interface ParsedPollInput {
  question: string;
  options: string[];
}

export function parsePollCommand(args: string): ParsedPollInput | null {
  const parts = args
    .split('|')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (parts.length < 3 || parts.length > 7) {
    return null;
  }

  return {
    question: parts[0],
    options: parts.slice(1),
  };
}

export function substituteTemplate(
  body: string,
  vars: Record<string, string>
): string {
  return body.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, key: string) => {
    return vars[key] ?? vars[key.toLowerCase()] ?? full;
  });
}

export interface PnlSnapshot {
  confirmedRevenue: number;
  approvedExpenses: number;
  netCashflow: number;
  pendingDrafts: number;
  openDues: number;
  text: string;
}

export function formatPnlSnapshot(
  records: Pick<
    LedgerRecord,
    'record_type' | 'status' | 'amount_inr'
  >[],
  periodLabel: string
): PnlSnapshot {
  let confirmedRevenue = 0;
  let approvedExpenses = 0;
  let pendingDrafts = 0;
  let openDues = 0;

  for (const r of records) {
    const amt = Number(r.amount_inr ?? 0);
    if (r.status === 'void') continue;
    if (r.status === 'draft_pending_approval') {
      pendingDrafts += amt;
      continue;
    }
    if (r.record_type === 'payment' && r.status === 'paid') {
      confirmedRevenue += amt;
    } else if (r.record_type === 'expense' && (r.status === 'open' || r.status === 'paid' || r.status === 'done')) {
      approvedExpenses += amt;
    } else if (r.record_type === 'due' && r.status === 'open') {
      openDues += amt;
    }
  }

  const netCashflow = confirmedRevenue - approvedExpenses;
  const lines = [
    `📊 *P&L Snapshot (${periodLabel})*`,
    `• Confirmed Revenue: ${formatINR(confirmedRevenue)}`,
    `• Approved Expenses: ${formatINR(approvedExpenses)}`,
    `• *Net Cashflow: ${formatINR(netCashflow)}*`,
    `• Open Dues to Collect: ${formatINR(openDues)}`,
    `• Pending Financial Drafts: ${formatINR(pendingDrafts)}`,
  ];

  return {
    confirmedRevenue,
    approvedExpenses,
    netCashflow,
    pendingDrafts,
    openDues,
    text: lines.join('\n'),
  };
}
