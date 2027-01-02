/**
 * Shared runtime-agnostic helpers for Update 14 (Live WhatsApp QR Pairing)
 * and Update 15 (Instant Zero-Refresh Watermark Sync).
 * 100% compatible with Cloudflare Workers, Next.js browser client, and Node 20+.
 */

export type GatewayConnectionState =
  | 'offline'
  | 'connecting'
  | 'awaiting_qr'
  | 'connected'
  | 'logged_out';

export type GatewayControlCommand =
  | 'reconnect'
  | 'reset_session'
  | 'logout'
  | 'send_touch_menu';

export const QR_EXPIRY_TTL_MS = 55_000;
export const GATEWAY_ALIVE_TTL_MS = 90_000;

export interface GatewayQrApiStatus {
  state: GatewayConnectionState;
  isGatewayAlive: boolean;
  waConnected: boolean;
  botPhoneMasked: string | null;
  qrCode: string | null;
  qrExpiresAt: string | null;
  qrSecondsRemaining: number;
  lastSeenAt: string | null;
  uptimeSec: number;
  pendingCommand: GatewayControlCommand | null;
  lastError: string | null;
}

export interface GatewayHeartbeatQrRow {
  status?: string | null;
  wa_connected?: boolean | null;
  connection_state?: string | null;
  bot_phone_masked?: string | null;
  qr_code?: string | null;
  qr_generated_at?: string | null;
  qr_expires_at?: string | null;
  uptime_sec?: number | null;
  last_seen_at?: string | null;
  last_error?: string | null;
  control_command?: string | null;
}

const VALID_STATES = new Set<GatewayConnectionState>([
  'offline',
  'connecting',
  'awaiting_qr',
  'connected',
  'logged_out',
]);

const VALID_COMMANDS = new Set<GatewayControlCommand>([
  'reconnect',
  'reset_session',
  'logout',
  'send_touch_menu',
]);

export function evaluateGatewayQrStatus(
  row: GatewayHeartbeatQrRow | null | undefined,
  nowMs: number = Date.now()
): GatewayQrApiStatus {
  if (!row) {
    return {
      state: 'offline',
      isGatewayAlive: false,
      waConnected: false,
      botPhoneMasked: null,
      qrCode: null,
      qrExpiresAt: null,
      qrSecondsRemaining: 0,
      lastSeenAt: null,
      uptimeSec: 0,
      pendingCommand: null,
      lastError: null,
    };
  }

  const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : Number.NaN;
  const isGatewayAlive =
    Number.isFinite(lastSeenMs) && nowMs - lastSeenMs < GATEWAY_ALIVE_TTL_MS;

  const rawState = (row.connection_state ?? '').trim() as GatewayConnectionState;
  const derivedState: GatewayConnectionState = VALID_STATES.has(rawState)
    ? rawState
    : row.wa_connected
      ? 'connected'
      : row.status === 'connecting'
        ? 'connecting'
        : 'offline';

  const effectiveState: GatewayConnectionState = isGatewayAlive
    ? derivedState
    : derivedState === 'logged_out'
      ? 'logged_out'
      : 'offline';

  const qrExpiresMs = row.qr_expires_at ? Date.parse(row.qr_expires_at) : Number.NaN;
  const isQrFresh = Boolean(
    isGatewayAlive &&
      effectiveState === 'awaiting_qr' &&
      row.qr_code &&
      Number.isFinite(qrExpiresMs) &&
      qrExpiresMs > nowMs
  );

  const qrSecondsRemaining = isQrFresh
    ? Math.max(0, Math.ceil((qrExpiresMs - nowMs) / 1000))
    : 0;

  const rawCmd = (row.control_command ?? '').trim() as GatewayControlCommand;
  const pendingCommand = VALID_COMMANDS.has(rawCmd) ? rawCmd : null;

  return {
    state: effectiveState,
    isGatewayAlive,
    waConnected: isGatewayAlive && Boolean(row.wa_connected) && effectiveState === 'connected',
    botPhoneMasked: row.bot_phone_masked ?? null,
    qrCode: isQrFresh ? (row.qr_code ?? null) : null,
    qrExpiresAt: isQrFresh ? (row.qr_expires_at ?? null) : null,
    qrSecondsRemaining,
    lastSeenAt: row.last_seen_at ?? null,
    uptimeSec: Math.max(0, Math.floor(row.uptime_sec ?? 0)),
    pendingCommand,
    lastError: row.last_error ?? null,
  };
}

// ─── Update 15: Watermark Live Sync Types & Pure Helpers ─────────────────────

export const SYNC_DOMAINS = [
  'inbox',
  'ledger',
  'drafts',
  'desk_logs',
  'media',
  'queue',
  'calendar',
  'calls',
  'leads',
  'reminders',
  'assistant',
  'gateway',
] as const;

export type SyncDomain = (typeof SYNC_DOMAINS)[number];

export type SyncVersionMap = Record<SyncDomain, number>;

export interface SyncPulseResponse {
  ok: boolean;
  versions: SyncVersionMap;
  lastEventSummary: string | null;
  serverTime: string;
}

export function createZeroSyncVersions(): SyncVersionMap {
  return {
    inbox: 0,
    ledger: 0,
    drafts: 0,
    desk_logs: 0,
    media: 0,
    queue: 0,
    calendar: 0,
    calls: 0,
    leads: 0,
    reminders: 0,
    assistant: 0,
    gateway: 0,
  };
}

export function rowToSyncVersions(
  row: Partial<Record<`${SyncDomain}_ver`, number | string | null>> | null | undefined
): SyncVersionMap {
  if (!row) return createZeroSyncVersions();
  const out = createZeroSyncVersions();
  for (const domain of SYNC_DOMAINS) {
    const raw = row[`${domain}_ver`];
    const num = typeof raw === 'string' ? Number(raw) : raw;
    out[domain] = typeof num === 'number' && Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0;
  }
  return out;
}

/**
 * Computes ONLY domains whose version counter changed between prev and next.
 * Returns [] when prev is null (initial snapshot establishes baseline without
 * triggering redundant re-fetches on initial page mount).
 */
export function computeChangedDomains(
  prev: SyncVersionMap | null,
  next: SyncVersionMap
): SyncDomain[] {
  if (!prev) return [];
  const changed: SyncDomain[] = [];
  for (const domain of SYNC_DOMAINS) {
    if (next[domain] !== prev[domain]) {
      changed.push(domain);
    }
  }
  return changed;
}

export const SYNC_POLL_BASE_MS = 1500;
export const SYNC_BACKOFF_STEPS_MS = [3000, 6000, 12000] as const;

export function computeSyncPollDelayMs(
  consecutiveFailures: number,
  isVisible: boolean
): number | null {
  if (!isVisible) return null;
  if (consecutiveFailures <= 0) return SYNC_POLL_BASE_MS;
  const idx = Math.min(
    SYNC_BACKOFF_STEPS_MS.length - 1,
    Math.floor(consecutiveFailures) - 1
  );
  return SYNC_BACKOFF_STEPS_MS[idx];
}

export function getSyncDomainToastLabel(domain: SyncDomain): string {
  switch (domain) {
    case 'inbox':
      return 'New WhatsApp message';
    case 'ledger':
      return 'Payment or ledger updated';
    case 'drafts':
      return 'New Rough Draft saved';
    case 'desk_logs':
      return 'New hashtag log saved';
    case 'media':
      return 'New photo or voice log';
    case 'queue':
      return 'Walk-in token updated';
    case 'calendar':
      return 'Appointment updated';
    case 'calls':
      return 'Call list updated';
    case 'leads':
      return 'Lead pipeline updated';
    case 'reminders':
      return 'Reminder updated';
    case 'assistant':
      return 'Clinic tool updated';
    case 'gateway':
      return 'WhatsApp connection updated';
  }
}
