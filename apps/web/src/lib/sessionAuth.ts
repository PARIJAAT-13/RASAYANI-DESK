import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  constantTimeEqualString,
  signSessionToken,
  verifySessionToken,
  type SessionPayload,
} from '@rasayani/shared/prodSecurity';

export {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  constantTimeEqualString,
  signSessionToken,
  verifySessionToken,
  type SessionPayload,
};

export function getDashboardAccessPin(): string {
  return (process.env.DASHBOARD_ACCESS_PIN ?? process.env.DASHBOARD_ADMIN_PIN ?? '').trim();
}

export function getSessionSecret(): string {
  const explicit = (process.env.DASHBOARD_SESSION_SECRET ?? '').trim();
  if (explicit) return explicit;
  const fallback = (
    process.env.INTEGRATION_VAULT_SECRET ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.DASHBOARD_ACCESS_PIN ??
    ''
  ).trim();
  return fallback;
}

export function isAuthProtectionRequired(): boolean {
  if (getDashboardAccessPin().length > 0) return true;
  return process.env.NODE_ENV === 'production';
}

export function verifyAccessPin(providedPin: string): boolean {
  const expected = getDashboardAccessPin();
  if (!expected || !providedPin) return false;
  return constantTimeEqualString(providedPin.trim(), expected);
}

export function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function buildSessionCookieHeader(token: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
