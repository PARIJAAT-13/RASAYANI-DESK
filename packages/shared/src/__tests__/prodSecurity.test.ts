import { describe, expect, it } from 'vitest';
import {
  SlidingWindowRateLimiter,
  computeReconnectBackoffMs,
  constantTimeEqualString,
  formatGatewayHeartbeatPayload,
  signSessionToken,
  verifyMetaSignatureWeb,
  verifySessionToken,
} from '../prodSecurity.js';

describe('Update 13 prodSecurity', () => {
  const SECRET = 'super_secret_session_key_12345';

  it('signs, verifies, rejects tampered, and rejects expired session tokens', async () => {
    const now = 1_700_000_000_000;
    const token = await signSessionToken(
      { orgId: 'org_rasayani_hyd', role: 'clinic_operator' },
      SECRET,
      { nowMs: now, ttlSeconds: 60 }
    );

    const valid = await verifySessionToken(token, SECRET, now + 10_000);
    expect(valid?.orgId).toBe('org_rasayani_hyd');

    const tampered = `${token.slice(0, -2)}xx`;
    expect(await verifySessionToken(tampered, SECRET, now + 10_000)).toBeNull();

    expect(await verifySessionToken(token, 'wrong_secret_99999', now + 10_000)).toBeNull();

    // Expired
    expect(await verifySessionToken(token, SECRET, now + 61_000)).toBeNull();
  });

  it('performs constant-time string comparison for PINs', () => {
    expect(constantTimeEqualString('482910', '482910')).toBe(true);
    expect(constantTimeEqualString('482910', '482911')).toBe(false);
    expect(constantTimeEqualString('482910', '4829')).toBe(false);
  });

  it('enforces sliding-window rate limits with Retry-After seconds', () => {
    const rl = new SlidingWindowRateLimiter();
    const t0 = 100_000;
    expect(rl.check('ip:1', 2, 10_000, t0).allowed).toBe(true);
    expect(rl.check('ip:1', 2, 10_000, t0 + 1000).allowed).toBe(true);

    const blocked = rl.check('ip:1', 2, 10_000, t0 + 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(8);

    // After window slides past first request
    expect(rl.check('ip:1', 2, 10_000, t0 + 11_000).allowed).toBe(true);
  });

  it('verifies Meta X-Hub-Signature-256 via Web Crypto timing-safe HMAC', async () => {
    const body = '{"object":"whatsapp_business_account"}';
    const appSecret = 'meta_app_secret_test';
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(appSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(body));
    const hex = Array.from(new Uint8Array(sigBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    expect(await verifyMetaSignatureWeb(body, appSecret, `sha256=${hex}`)).toBe(true);
    expect(await verifyMetaSignatureWeb(body, appSecret, `sha256=${'0'.repeat(64)}`)).toBe(false);
    expect(await verifyMetaSignatureWeb(body, appSecret, 'invalid')).toBe(false);
  });

  it('computes capped exponential reconnect backoff and formats masked heartbeats', () => {
    expect(computeReconnectBackoffMs(0)).toBe(2000);
    expect(computeReconnectBackoffMs(1)).toBe(5000);
    expect(computeReconnectBackoffMs(2)).toBe(15000);
    expect(computeReconnectBackoffMs(3)).toBe(30000);
    expect(computeReconnectBackoffMs(4)).toBe(60000);
    expect(computeReconnectBackoffMs(25)).toBe(60000);

    const hb = formatGatewayHeartbeatPayload({
      orgId: 'org_rasayani_hyd',
      status: 'online',
      waConnected: true,
      botPhone: '+91 98765 43210',
      uptimeSec: 124.8,
      memoryBytes: 128 * 1024 * 1024,
      activeWorkers: ['dlqWorker', 'clinicSuiteWorker'],
    });
    expect(hb.bot_phone_masked).toBe('••••3210');
    expect(hb.uptime_sec).toBe(124);
    expect(hb.memory_mb).toBe(128);
    expect(hb.status).toBe('online');
  });
});
