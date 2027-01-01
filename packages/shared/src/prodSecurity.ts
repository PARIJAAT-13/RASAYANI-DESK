/**
 * Pure Web-Crypto & runtime-agnostic production security utilities.
 * 100% compatible with Cloudflare Workers (nodejs_compat), Next.js middleware, and Node 20+.
 */

export const SESSION_COOKIE_NAME = 'rasayani_session';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface SessionPayload {
  orgId: string;
  role: 'clinic_operator' | 'owner';
  iat: number;
  exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function constantTimeEqualString(a: string, b: string): boolean {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function hmacSha256Bytes(data: string, secret: string): Promise<Uint8Array> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return new Uint8Array(sig);
}

export async function signSessionToken(
  payload: Omit<SessionPayload, 'iat' | 'exp'>,
  secret: string,
  options?: { nowMs?: number; ttlSeconds?: number }
): Promise<string> {
  if (!secret || secret.trim().length < 8) {
    throw new Error('Session secret must be at least 8 characters');
  }
  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const ttl = options?.ttlSeconds ?? SESSION_TTL_SECONDS;
  const fullPayload: SessionPayload = {
    orgId: payload.orgId,
    role: payload.role,
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const bodyB64 = bytesToBase64Url(encoder.encode(JSON.stringify(fullPayload)));
  const sigBytes = await hmacSha256Bytes(bodyB64, secret);
  return `${bodyB64}.${bytesToBase64Url(sigBytes)}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  secret: string,
  nowMs: number = Date.now()
): Promise<SessionPayload | null> {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  try {
    const expectedSig = bytesToBase64Url(await hmacSha256Bytes(bodyB64, secret));
    if (!constantTimeEqualString(sigB64, expectedSig)) return null;

    const json = decoder.decode(base64UrlToBytes(bodyB64));
    const parsed = JSON.parse(json) as Partial<SessionPayload>;
    if (
      typeof parsed.orgId !== 'string' ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }

    const nowSec = Math.floor(nowMs / 1000);
    if (parsed.exp <= nowSec) return null;

    return {
      orgId: parsed.orgId,
      role: parsed.role === 'owner' ? 'owner' : 'clinic_operator',
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export async function verifyMetaSignatureWeb(
  rawBody: string,
  appSecret: string,
  signatureHeader: string | null | undefined
): Promise<boolean> {
  if (!appSecret || !signatureHeader) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith('sha256=')) return false;
  const digestBytes = await hmacSha256Bytes(rawBody, appSecret);
  const expected = `sha256=${bytesToHex(digestBytes)}`;
  return constantTimeEqualString(trimmed.toLowerCase(), expected.toLowerCase());
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  check(
    key: string,
    maxRequests: number,
    windowMs: number,
    nowMs: number = Date.now()
  ): RateLimitResult {
    const cutoff = nowMs - windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= maxRequests) {
      const oldest = active[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      this.buckets.set(key, active);
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    // Opportunistic cleanup to keep memory bounded
    if (this.buckets.size > 5000) {
      for (const [k, vals] of this.buckets.entries()) {
        if (vals.every((ts) => ts <= cutoff)) this.buckets.delete(k);
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - active.length),
      retryAfterSec: 0,
    };
  }

  reset(key?: string): void {
    if (key) this.buckets.delete(key);
    else this.buckets.clear();
  }
}

export const RECONNECT_BACKOFF_STEPS_MS = [2000, 5000, 15000, 30000, 60000] as const;

export function computeReconnectBackoffMs(attempt: number): number {
  const idx = Math.max(
    0,
    Math.min(RECONNECT_BACKOFF_STEPS_MS.length - 1, Math.floor(attempt))
  );
  return RECONNECT_BACKOFF_STEPS_MS[idx];
}

export interface GatewayHeartbeatRecord {
  org_id: string;
  status: 'online' | 'connecting' | 'degraded' | 'offline';
  wa_connected: boolean;
  bot_phone_masked: string | null;
  uptime_sec: number;
  memory_mb: number;
  version: string;
  active_workers: string[];
  last_error: string | null;
  last_seen_at: string;
  updated_at: string;
}

export function formatGatewayHeartbeatPayload(input: {
  orgId: string;
  status: GatewayHeartbeatRecord['status'];
  waConnected: boolean;
  botPhone?: string | null;
  uptimeSec: number;
  memoryBytes: number;
  version?: string;
  activeWorkers: string[];
  lastError?: string | null;
  nowIso?: string;
}): GatewayHeartbeatRecord {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const digits = (input.botPhone ?? '').replace(/\D/g, '');
  const botPhoneMasked =
    digits.length >= 4 ? `••••${digits.slice(-4)}` : null;

  return {
    org_id: input.orgId,
    status: input.status,
    wa_connected: input.waConnected,
    bot_phone_masked: botPhoneMasked,
    uptime_sec: Math.max(0, Math.floor(input.uptimeSec)),
    memory_mb: Math.max(0, Math.round(input.memoryBytes / (1024 * 1024))),
    version: input.version ?? '0.1.0',
    active_workers: [...input.activeWorkers],
    last_error: input.lastError ? input.lastError.slice(0, 240) : null,
    last_seen_at: nowIso,
    updated_at: nowIso,
  };
}
