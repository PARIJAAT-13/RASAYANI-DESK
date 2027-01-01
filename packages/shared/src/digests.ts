import {
  formatINR,
  getISTDateString,
  getISTDayBounds,
} from './parser.js';
import { extractFirstName, sanitizeForStaffGroup } from './privacy.js';
import type { LedgerRecord, PaymentMode } from './types.js';

export interface OwnerDigestItemSummary {
  shortCode: string;
  partyName: string | null;
  amountInr: number | null;
  description: string;
  overdueDays: number;
}

export interface OwnerDigestMetrics {
  orgName: string;
  collectionsTotalInr: number;
  transactionCount: number;
  cashTotalInr: number;
  upiTotalInr: number;
  cardBankTotalInr: number;
  otherModeTotalInr: number;
  patientPendingTotalInr: number;
  patientPendingItems: OwnerDigestItemSummary[];
  vendorDueTotalInr: number;
  vendorDueItems: OwnerDigestItemSummary[];
  completedTodayCount: number;
  missedOverdueCount: number;
  missedOverdueItems: OwnerDigestItemSummary[];
  openEscalationsCount: number;
  draftsAwaitingCount: number;
  draftsAwaitingTotalInr: number;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function getRecordPaymentMode(rec: LedgerRecord): PaymentMode | null {
  if (rec.payment_mode) return rec.payment_mode;
  const metaMode = rec.metadata?.payment_mode;
  if (
    metaMode === 'UPI' ||
    metaMode === 'CASH' ||
    metaMode === 'CARD' ||
    metaMode === 'BANK'
  ) {
    return metaMode;
  }
  return null;
}

export function getRecordAssignee(rec: LedgerRecord): string {
  const top = rec.assignee_name?.trim();
  if (top) return top;
  const meta = rec.metadata?.assignee_name;
  if (typeof meta === 'string' && meta.trim()) {
    return meta.trim();
  }
  return 'Unassigned';
}

export function isRecordPatientSensitive(rec: LedgerRecord): boolean {
  if (rec.is_patient_sensitive === true) return true;
  return rec.metadata?.is_patient_sensitive === true;
}

function isVendorDueRecord(rec: LedgerRecord): boolean {
  if (rec.record_type === 'expense') return true;
  if (rec.category?.toLowerCase() === 'vendor') return true;
  if (rec.metadata?.is_vendor === true) return true;
  if (rec.metadata?.party_kind === 'vendor') return true;
  return false;
}

function isOpenOrPending(rec: LedgerRecord): boolean {
  const st = rec.status as string;
  return st === 'open' || st === 'pending';
}

export function computeOverdueDaysIST(
  dueAtIso: string | null | undefined,
  now: Date = new Date()
): number {
  if (!dueAtIso) return 0;
  const dueDate = new Date(dueAtIso);
  if (Number.isNaN(dueDate.getTime())) return 0;

  const dueIst = new Date(dueDate.getTime() + IST_OFFSET_MS);
  const nowIst = new Date(now.getTime() + IST_OFFSET_MS);

  const dueDayUtc = Date.UTC(
    dueIst.getUTCFullYear(),
    dueIst.getUTCMonth(),
    dueIst.getUTCDate()
  );
  const nowDayUtc = Date.UTC(
    nowIst.getUTCFullYear(),
    nowIst.getUTCMonth(),
    nowIst.getUTCDate()
  );

  const diffDays = Math.floor((nowDayUtc - dueDayUtc) / DAY_MS);
  return Math.max(0, diffDays);
}

function formatDueTimeHintIST(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

export function computeOwnerDigestMetrics(
  orgName: string,
  records: LedgerRecord[],
  now: Date = new Date()
): OwnerDigestMetrics {
  const { startIso, endIso } = getISTDayBounds(now);
  const startMs = new Date(startIso).getTime();
  const endMs = new Date(endIso).getTime();

  let collectionsTotalInr = 0;
  let transactionCount = 0;
  let cashTotalInr = 0;
  let upiTotalInr = 0;
  let cardBankTotalInr = 0;
  let otherModeTotalInr = 0;

  let patientPendingTotalInr = 0;
  const patientPendingItems: OwnerDigestItemSummary[] = [];
  let vendorDueTotalInr = 0;
  const vendorDueItems: OwnerDigestItemSummary[] = [];

  let completedTodayCount = 0;
  const missedOverdueItems: OwnerDigestItemSummary[] = [];
  let openEscalationsCount = 0;
  let draftsAwaitingCount = 0;
  let draftsAwaitingTotalInr = 0;

  for (const rec of records) {
    if (rec.status === 'void') continue;

    const createdMs = new Date(rec.created_at).getTime();
    const updatedMs = new Date(rec.updated_at).getTime();
    const createdToday = createdMs >= startMs && createdMs <= endMs;
    const updatedToday = updatedMs >= startMs && updatedMs <= endMs;
    const amt = rec.amount_inr !== null ? Number(rec.amount_inr) : 0;

    // Unverified AI drafts are NEVER part of confirmed collections or dues
    if (rec.status === 'draft_pending_approval') {
      draftsAwaitingCount += 1;
      draftsAwaitingTotalInr += amt;
      continue;
    }

    // 1. Today's Collections (paid records created or settled today)
    if (
      (rec.status === 'paid' || rec.record_type === 'payment') &&
      (createdToday || updatedToday)
    ) {
      collectionsTotalInr += amt;
      transactionCount += 1;

      const mode = getRecordPaymentMode(rec);
      if (mode === 'CASH') {
        cashTotalInr += amt;
      } else if (mode === 'UPI') {
        upiTotalInr += amt;
      } else if (mode === 'CARD' || mode === 'BANK') {
        cardBankTotalInr += amt;
      } else {
        otherModeTotalInr += amt;
      }
    }

    // 2. Pending Dues (Patient Collections Pending vs Vendor Payments Due)
    if (isOpenOrPending(rec) && (rec.record_type === 'due' || rec.record_type === 'expense')) {
      const item: OwnerDigestItemSummary = {
        shortCode: rec.short_code,
        partyName: rec.party_name,
        amountInr: rec.amount_inr,
        description: rec.description,
        overdueDays: computeOverdueDaysIST(rec.due_at, now),
      };
      if (isVendorDueRecord(rec)) {
        vendorDueTotalInr += amt;
        vendorDueItems.push(item);
      } else {
        patientPendingTotalInr += amt;
        patientPendingItems.push(item);
      }
    }

    // 3. Follow-ups & Tasks: Completed today vs Missed / Overdue
    if (
      rec.record_type === 'followup' ||
      rec.record_type === 'task' ||
      rec.record_type === 'booking'
    ) {
      if (rec.status === 'done' && updatedToday) {
        completedTodayCount += 1;
      } else if (isOpenOrPending(rec) && rec.due_at) {
        const dueMs = new Date(rec.due_at).getTime();
        if (dueMs < now.getTime()) {
          missedOverdueItems.push({
            shortCode: rec.short_code,
            partyName: rec.party_name,
            amountInr: rec.amount_inr,
            description: rec.description,
            overdueDays: computeOverdueDaysIST(rec.due_at, now),
          });
        }
      }
    }

    // 4. Open Escalations
    if (rec.status === 'escalated' || (rec.record_type === 'escalation' && isOpenOrPending(rec))) {
      openEscalationsCount += 1;
    }
  }

  return {
    orgName,
    collectionsTotalInr,
    transactionCount,
    cashTotalInr,
    upiTotalInr,
    cardBankTotalInr,
    otherModeTotalInr,
    patientPendingTotalInr,
    patientPendingItems,
    vendorDueTotalInr,
    vendorDueItems,
    completedTodayCount,
    missedOverdueCount: missedOverdueItems.length,
    missedOverdueItems,
    openEscalationsCount,
    draftsAwaitingCount,
    draftsAwaitingTotalInr,
  };
}

/**
 * 09:00 PM Owner-Only WhatsApp Digest
 */
export function formatOwnerDigest(
  dateLabel: string,
  metrics: OwnerDigestMetrics
): string {
  const lines: string[] = [
    `[RD] 🌙 Nightly Owner Digest (${dateLabel} IST) — ${metrics.orgName}`,
    '',
    `💰 *Today's Collections:* ${formatINR(metrics.collectionsTotalInr)} (${metrics.transactionCount} txns)`,
    `   • Cash: ${formatINR(metrics.cashTotalInr)} | UPI: ${formatINR(metrics.upiTotalInr)} | Card/Bank: ${formatINR(metrics.cardBankTotalInr)}${metrics.otherModeTotalInr > 0 ? ` | Unspecified: ${formatINR(metrics.otherModeTotalInr)}` : ''}`,
    '',
    `⏳ *Pending Dues:* ${formatINR(metrics.patientPendingTotalInr + metrics.vendorDueTotalInr)}`,
    `   • Patient Collections Pending: ${formatINR(metrics.patientPendingTotalInr)} (${metrics.patientPendingItems.length})`,
  ];

  for (const item of metrics.patientPendingItems.slice(0, 5)) {
    const party = item.partyName ?? item.description;
    const overdue = item.overdueDays > 0 ? ` (${item.overdueDays}d overdue)` : '';
    lines.push(
      `     - ${item.shortCode}: ${party} — ${formatINR(item.amountInr)}${overdue}`
    );
  }

  lines.push(
    `   • Vendor Payments Due: ${formatINR(metrics.vendorDueTotalInr)} (${metrics.vendorDueItems.length})`
  );

  for (const item of metrics.vendorDueItems.slice(0, 5)) {
    const party = item.partyName ?? item.description;
    const overdue = item.overdueDays > 0 ? ` (${item.overdueDays}d overdue)` : '';
    lines.push(
      `     - ${item.shortCode}: ${party} — ${formatINR(item.amountInr)}${overdue}`
    );
  }

  lines.push(
    '',
    `📋 *Follow-ups & Tasks:* ${metrics.completedTodayCount} completed today | ${metrics.missedOverdueCount} missed/overdue`
  );

  for (const item of metrics.missedOverdueItems.slice(0, 5)) {
    const label = item.partyName ? `${item.partyName} — ${item.description}` : item.description;
    const overdue = item.overdueDays > 0 ? `${item.overdueDays}d overdue` : 'due earlier today';
    lines.push(`   - ${item.shortCode}: ${label} (${overdue})`);
  }

  if (metrics.draftsAwaitingCount > 0) {
    lines.push(
      '',
      `📝 *Drafts Awaiting Approval:* ${metrics.draftsAwaitingCount} (${formatINR(metrics.draftsAwaitingTotalInr)})`
    );
  }

  if (metrics.openEscalationsCount > 0) {
    lines.push('', `🚨 *Open Escalations:* ${metrics.openEscalationsCount}`);
  }

  return lines.join('\n');
}

/**
 * 08:30 AM Morning Staff Roster
 */
export function formatMorningRoster(
  dateLabel: string,
  records: LedgerRecord[],
  options: { isGeneralOpsGroup?: boolean; now?: Date } = {}
): { text: string; itemsCount: number } {
  const now = options.now ?? new Date();
  const isGeneralOps = options.isGeneralOpsGroup ?? true;
  const todayIstDate = getISTDateString(now);

  const bookings: LedgerRecord[] = [];
  const tasksAndFollowupsByAssignee = new Map<string, LedgerRecord[]>();
  const stockItems: LedgerRecord[] = [];

  for (const rec of records) {
    if (rec.status === 'void' || !isOpenOrPending(rec)) continue;
    if (isGeneralOps && isRecordPatientSensitive(rec)) continue;

    if (rec.record_type === 'booking') {
      // Include bookings scheduled for today IST or without an explicit date
      if (!rec.due_at || getISTDateString(new Date(rec.due_at)) <= todayIstDate) {
        bookings.push(rec);
      }
      continue;
    }

    if (rec.record_type === 'task' || rec.record_type === 'followup') {
      const assignee = getRecordAssignee(rec);
      const list = tasksAndFollowupsByAssignee.get(assignee) ?? [];
      list.push(rec);
      tasksAndFollowupsByAssignee.set(assignee, list);
      continue;
    }

    if (rec.record_type === 'stock') {
      stockItems.push(rec);
    }
  }

  const totalCount =
    bookings.length +
    stockItems.length +
    Array.from(tasksAndFollowupsByAssignee.values()).reduce(
      (sum, arr) => sum + arr.length,
      0
    );

  const lines: string[] = [
    `[RD] ☀️ Morning Clinic Roster (${dateLabel} IST)`,
  ];

  if (bookings.length > 0) {
    lines.push('', `📅 *Scheduled Bookings / Home Visits (${bookings.length}):*`);
    for (const b of bookings) {
      const timeHint = formatDueTimeHintIST(b.due_at);
      const party = b.party_name ? `${extractFirstName(b.party_name)} — ` : '';
      lines.push(
        `• ${b.short_code}: ${party}${b.description}${timeHint ? ` @ ${timeHint}` : ''}`
      );
    }
  }

  if (tasksAndFollowupsByAssignee.size > 0) {
    lines.push('', '👥 *Open Tasks & Follow-ups by Assignee:*');
    const sortedAssignees = Array.from(tasksAndFollowupsByAssignee.keys()).sort(
      (a, b) => {
        if (a === 'Unassigned') return 1;
        if (b === 'Unassigned') return -1;
        return a.localeCompare(b);
      }
    );
    for (const assignee of sortedAssignees) {
      const items = tasksAndFollowupsByAssignee.get(assignee) ?? [];
      lines.push(`*${assignee}* (${items.length}):`);
      for (const item of items) {
        const party = item.party_name
          ? `${extractFirstName(item.party_name)} — `
          : '';
        lines.push(`  - ${item.short_code} [${item.record_type}]: ${party}${item.description}`);
      }
    }
  }

  if (stockItems.length > 0) {
    lines.push('', `📦 *Open Stock Alerts (${stockItems.length}):*`);
    for (const s of stockItems) {
      lines.push(`• ${s.short_code}: ${s.description}`);
    }
  }

  if (totalCount === 0) {
    lines.push('', 'No open bookings, tasks, follow-ups, or stock alerts for today.');
  }

  return {
    text: sanitizeForStaffGroup(lines.join('\n')),
    itemsCount: totalCount,
  };
}

/**
 * 10:00 AM Pending Dues & Follow-Up Recall
 */
export function formatDuesRecall(
  dateLabel: string,
  records: LedgerRecord[],
  now: Date = new Date()
): { text: string; itemsCount: number } {
  const { endIso } = getISTDayBounds(now);
  const endOfTodayMs = new Date(endIso).getTime();

  const followupsDue: LedgerRecord[] = [];
  const duesDue: LedgerRecord[] = [];

  for (const rec of records) {
    if (!isOpenOrPending(rec)) continue;
    if (rec.due_at) {
      const dueMs = new Date(rec.due_at).getTime();
      if (dueMs > endOfTodayMs) continue;
    } else {
      // If due_at is omitted on a due/followup, include it in recall
      if (rec.record_type !== 'due' && rec.record_type !== 'followup') {
        continue;
      }
    }

    if (rec.record_type === 'followup') {
      followupsDue.push(rec);
    } else if (rec.record_type === 'due' || rec.record_type === 'expense') {
      duesDue.push(rec);
    }
  }

  const totalCount = followupsDue.length + duesDue.length;
  const lines: string[] = [
    `[RD] 🔔 Pending Dues & Follow-Up Recall (${dateLabel} IST)`,
  ];

  if (followupsDue.length > 0) {
    lines.push('', `📞 *Follow-Ups Due (${followupsDue.length}):*`);
    for (const f of followupsDue) {
      const overdueDays = computeOverdueDaysIST(f.due_at, now);
      const ageLabel = overdueDays > 0 ? `${overdueDays}d overdue` : 'due today';
      const entity = f.party_name
        ? extractFirstName(f.party_name)
        : f.description;
      lines.push(
        `• ${f.short_code}: ${entity}${f.party_name ? ` — ${f.description}` : ''} (${ageLabel})`
      );
    }
  }

  if (duesDue.length > 0) {
    lines.push('', `💳 *Collections / Vendor Dues (${duesDue.length}):*`);
    for (const d of duesDue) {
      const overdueDays = computeOverdueDaysIST(d.due_at, now);
      const ageLabel = overdueDays > 0 ? `${overdueDays}d overdue` : 'due today';
      const entity = d.party_name
        ? extractFirstName(d.party_name)
        : d.description;
      const amt = d.amount_inr !== null ? ` — ${formatINR(d.amount_inr)}` : '';
      lines.push(`• ${d.short_code}: ${entity}${amt} (${ageLabel})`);
    }
  }

  if (totalCount > 0) {
    lines.push('', 'Reply with `/paid <amount>` or react ✅ on the original message once settled.');
  } else {
    lines.push('', 'All dues and follow-ups are up to date!');
  }

  return {
    text: sanitizeForStaffGroup(lines.join('\n')),
    itemsCount: totalCount,
  };
}
