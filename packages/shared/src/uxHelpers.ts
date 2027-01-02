export type UiMode = 'simple' | 'admin';

export type SelfCheckSeverity = 'ok' | 'warning' | 'error';

export interface SelfCheckItem {
  id: string;
  label: string;
  status: SelfCheckSeverity;
  summary: string;
  fixHint?: string;
}

export interface SelfCheckAggregate {
  overallStatus: SelfCheckSeverity;
  okCount: number;
  warningCount: number;
  errorCount: number;
  headline: string;
}

export type AdvancedPanelId =
  | 'mcp_server'
  | 'erp_bus'
  | 'dlq_audit_json'
  | 'workflow_rules'
  | 'broadcast_throttling'
  | 'voice_clone_endpoint'
  | 'raw_jids';

const ADMIN_ONLY_PANELS: ReadonlySet<AdvancedPanelId> = new Set([
  'mcp_server',
  'erp_bus',
  'dlq_audit_json',
  'workflow_rules',
  'broadcast_throttling',
  'voice_clone_endpoint',
  'raw_jids',
]);

export function isPanelVisibleInMode(panelId: AdvancedPanelId, mode: UiMode): boolean {
  if (mode === 'admin') return true;
  return !ADMIN_ONLY_PANELS.has(panelId);
}

export function isValidUiMode(value: unknown): value is UiMode {
  return value === 'simple' || value === 'admin';
}

export function getIstGreeting(date: Date = new Date()): string {
  const hourStr = new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    hour12: false,
    timeZone: 'Asia/Kolkata',
  }).format(date);
  const hour = Number(hourStr);
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export function formatFriendlyChannelLabel(channel: string): string {
  switch (channel) {
    case 'meta_cloud':
      return 'Patient WhatsApp';
    case 'baileys_group':
      return 'Staff WhatsApp Group';
    case 'baileys_dm':
      return 'Staff WhatsApp';
    default:
      return 'WhatsApp';
  }
}

export function formatFriendlyError(
  error: unknown,
  fallback = 'Something did not go through. Please try again in a moment.'
): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'error' in error
          ? String((error as { error?: unknown }).error ?? '')
          : '';

  const text = raw.trim();
  if (!text) return fallback;

  if (/failed to fetch|networkerror|load failed|econnrefused|fetch failed/i.test(text)) {
    return 'Could not reach the clinic server. Please check your internet or make sure Rasayani Desk is running, then try again.';
  }
  if (/42p01|relation .* does not exist|schema cache/i.test(text)) {
    return 'This screen needs a quick database setup step first. Open Setup → Check System Health to see which file to run.';
  }
  if (/23505|duplicate key|unique constraint|already booked|conflict guard/i.test(text)) {
    return 'That slot or entry already exists. Please choose a different time or refresh the page.';
  }
  if (/401|unauthorized|admin pin|invalid pin/i.test(text)) {
    return 'Please enter your Admin PIN to unlock this section.';
  }
  if (/supabase is not configured|missing supabase/i.test(text)) {
    return 'The clinic database is not connected yet. Open Setup → Check System Health for help.';
  }
  if (/invalid json|unexpected token|syntaxerror|json\.parse/i.test(text)) {
    return 'The server sent an unexpected reply. Please refresh and try again.';
  }
  if (/timeout|timed out|abort/i.test(text)) {
    return 'That took a bit too long to respond. Please try again.';
  }
  // Hide raw JSON blobs, stack traces, or Postgres technical strings
  if (/^[\[{]/.test(text) || /postgres|supabase|sqlstate|column .* of relation/i.test(text)) {
    return fallback;
  }
  if (text.length > 180) {
    return fallback;
  }

  return text;
}

export function aggregateSelfCheckStatus(items: SelfCheckItem[]): SelfCheckAggregate {
  let okCount = 0;
  let warningCount = 0;
  let errorCount = 0;

  for (const item of items) {
    if (item.status === 'ok') okCount += 1;
    else if (item.status === 'warning') warningCount += 1;
    else errorCount += 1;
  }

  if (errorCount > 0) {
    return {
      overallStatus: 'error',
      okCount,
      warningCount,
      errorCount,
      headline: `${errorCount} item${errorCount === 1 ? ' needs' : 's need'} attention right now`,
    };
  }
  if (warningCount > 0) {
    return {
      overallStatus: 'warning',
      okCount,
      warningCount,
      errorCount,
      headline: `Almost ready — ${warningCount} quick setup tip${warningCount === 1 ? '' : 's'}`,
    };
  }
  return {
    overallStatus: 'ok',
    okCount,
    warningCount,
    errorCount,
    headline: 'All systems working smoothly',
  };
}

/**
 * Bug #3: Validates Meta WhatsApp Phone Number ID strictly.
 * Rejects placeholders like PASTE_META_WA_PHONE_NUMBER_ID_HERE, YOUR_..., or sample values.
 */
export function isValidMetaPhoneNumberId(raw: string | null | undefined): boolean {
  const val = (raw ?? '').trim();
  if (!val) return false;
  if (/paste_|your_|placeholder|to-?do|\btodo\b|changeme|example|xxx/i.test(val)) return false;
  return /^\d{8,20}$/.test(val);
}

/**
 * Bug #6: Detects a potential duplicate record (same amount + normalized party within 24h).
 */
export function findDuplicateLedgerRecord<
  T extends {
    id: string;
    short_code: string;
    amount_inr: number | null;
    party_name: string | null;
    status: string;
    created_at: string;
  }
>(target: T, allRecords: T[]): T | null {
  if (target.amount_inr === null || target.amount_inr <= 0) return null;
  const targetParty = (target.party_name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const targetMs = new Date(target.created_at).getTime();
  const windowMs = 24 * 60 * 60 * 1000;

  for (const cand of allRecords) {
    if (cand.id === target.id) continue;
    if (cand.status === 'void') continue;
    if (cand.amount_inr !== target.amount_inr) continue;
    const candParty = (cand.party_name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (targetParty !== candParty) continue;
    const candMs = new Date(cand.created_at).getTime();
    if (Number.isFinite(targetMs) && Number.isFinite(candMs) && Math.abs(targetMs - candMs) <= windowMs) {
      return cand;
    }
  }
  return null;
}

/**
 * Bug #11: Derives real staff online status from last_seen_at / activity within 15 minutes.
 */
export function isStaffRecentlyOnline(
  lastSeenAt: string | null | undefined,
  nowMs: number = Date.now(),
  thresholdMs = 15 * 60 * 1000
): boolean {
  if (!lastSeenAt) return false;
  const ts = new Date(lastSeenAt).getTime();
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts >= 0 && nowMs - ts <= thresholdMs;
}

export function isPlaceholderPilotStaff(displayName: string | null | undefined): boolean {
  const n = (displayName ?? '').trim().toLowerCase();
  return n === 'dr. owner (pilot)' || n === 'pilot owner';
}
