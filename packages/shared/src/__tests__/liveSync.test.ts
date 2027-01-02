import { describe, expect, it } from 'vitest';
import {
  SYNC_POLL_BASE_MS,
  computeChangedDomains,
  computeSyncPollDelayMs,
  createZeroSyncVersions,
  evaluateGatewayQrStatus,
  rowToSyncVersions,
} from '../liveSync.js';

describe('Update 14 — evaluateGatewayQrStatus', () => {
  const nowMs = Date.parse('2027-01-02T12:00:00.000Z');

  it('returns offline defaults when row is null', () => {
    const res = evaluateGatewayQrStatus(null, nowMs);
    expect(res.state).toBe('offline');
    expect(res.isGatewayAlive).toBe(false);
    expect(res.waConnected).toBe(false);
    expect(res.qrCode).toBeNull();
  });

  it('exposes fresh QR code when awaiting_qr and unexpired', () => {
    const res = evaluateGatewayQrStatus(
      {
        status: 'connecting',
        wa_connected: false,
        connection_state: 'awaiting_qr',
        qr_code: '2@FAKE_QR_STRING',
        qr_expires_at: new Date(nowMs + 40_000).toISOString(),
        last_seen_at: new Date(nowMs - 5_000).toISOString(),
        uptime_sec: 12,
      },
      nowMs
    );
    expect(res.state).toBe('awaiting_qr');
    expect(res.isGatewayAlive).toBe(true);
    expect(res.qrCode).toBe('2@FAKE_QR_STRING');
    expect(res.qrSecondsRemaining).toBe(40);
  });

  it('filters out expired QR code when qr_expires_at is in the past', () => {
    const res = evaluateGatewayQrStatus(
      {
        status: 'connecting',
        wa_connected: false,
        connection_state: 'awaiting_qr',
        qr_code: '2@EXPIRED_QR',
        qr_expires_at: new Date(nowMs - 10_000).toISOString(),
        last_seen_at: new Date(nowMs - 2_000).toISOString(),
      },
      nowMs
    );
    expect(res.isGatewayAlive).toBe(true);
    expect(res.qrCode).toBeNull();
    expect(res.qrSecondsRemaining).toBe(0);
  });

  it('clears QR and marks connected when gateway heartbeat is stale (>90s)', () => {
    const stale = evaluateGatewayQrStatus(
      {
        status: 'online',
        wa_connected: true,
        connection_state: 'connected',
        bot_phone_masked: '••••7948',
        qr_code: '2@SHOULD_HIDE',
        qr_expires_at: new Date(nowMs + 30_000).toISOString(),
        last_seen_at: new Date(nowMs - 120_000).toISOString(),
      },
      nowMs
    );
    expect(stale.isGatewayAlive).toBe(false);
    expect(stale.state).toBe('offline');
    expect(stale.waConnected).toBe(false);
    expect(stale.qrCode).toBeNull();
  });
});

describe('Update 15 — Watermark Live Sync helpers', () => {
  it('returns empty array on initial baseline snapshot (prev=null)', () => {
    const next = createZeroSyncVersions();
    next.inbox = 5;
    expect(computeChangedDomains(null, next)).toEqual([]);
  });

  it('fires ONLY changed domains and ignores unchanged ones', () => {
    const prev = createZeroSyncVersions();
    const next = { ...prev, inbox: 2, drafts: 4, gateway: 1 };
    expect(computeChangedDomains(prev, next)).toEqual(['inbox', 'drafts', 'gateway']);
    expect(computeChangedDomains(next, { ...next })).toEqual([]);
  });

  it('parses Postgres BIGINT string columns safely via rowToSyncVersions', () => {
    const parsed = rowToSyncVersions({
      inbox_ver: '12',
      ledger_ver: 7,
      queue_ver: '3',
    });
    expect(parsed.inbox).toBe(12);
    expect(parsed.ledger).toBe(7);
    expect(parsed.queue).toBe(3);
    expect(parsed.media).toBe(0);
  });

  it('pauses when tab hidden and applies exponential backoff on failures', () => {
    expect(computeSyncPollDelayMs(0, false)).toBeNull();
    expect(computeSyncPollDelayMs(3, false)).toBeNull();
    expect(computeSyncPollDelayMs(0, true)).toBe(SYNC_POLL_BASE_MS);
    expect(computeSyncPollDelayMs(1, true)).toBe(3000);
    expect(computeSyncPollDelayMs(2, true)).toBe(6000);
    expect(computeSyncPollDelayMs(3, true)).toBe(12000);
    expect(computeSyncPollDelayMs(10, true)).toBe(12000);
  });
});
