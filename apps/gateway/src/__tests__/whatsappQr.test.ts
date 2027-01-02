import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { GatewayControlCommand } from '@rasayani/shared/liveSync';
import { GatewayHeartbeatService, type WaGatewayLiveState } from '../health/heartbeat.js';

function createMockSupabase(initialCommand: GatewayControlCommand | null = null) {
  const upserts: Array<Record<string, unknown>> = [];
  const updates: Array<Record<string, unknown>> = [];
  let currentCommand: GatewayControlCommand | null = initialCommand;

  const client = {
    from: () => ({
      upsert: async (payload: Record<string, unknown>) => {
        upserts.push(payload);
        return { error: null };
      },
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { control_command: currentCommand },
            error: null,
          }),
        }),
      }),
      update: (payload: Record<string, unknown>) => ({
        eq: () => ({
          eq: async () => {
            updates.push(payload);
            currentCommand = null;
            return { error: null };
          },
        }),
      }),
    }),
  } as unknown as SupabaseClient;

  return {
    client,
    upserts,
    updates,
    setCommand: (cmd: GatewayControlCommand | null) => {
      currentCommand = cmd;
    },
  };
}

describe('Update 14 — Gateway QR Publisher & Remote Control Poller', () => {
  const logger = pino({ level: 'silent' });

  it('publishes QR when awaiting_qr and clears qr_code=null immediately on connected', async () => {
    const db = createMockSupabase();
    let waState: WaGatewayLiveState = {
      connected: false,
      connecting: false,
      connectionState: 'awaiting_qr',
      botPhone: null,
      lastError: null,
      qrCode: '2@LIVE_PAIR_QR',
      qrGeneratedAt: '2027-01-02T12:00:00.000Z',
      qrExpiresAt: '2027-01-02T12:00:55.000Z',
    };

    const service = new GatewayHeartbeatService({
      orgId: 'org_rasayani_hyd',
      supabase: db.client,
      logger,
      healthPort: 0,
      activeWorkers: ['dlqWorker'],
      getWaState: () => waState,
    });

    await service.pushHeartbeat();
    expect(db.upserts[0]?.connection_state).toBe('awaiting_qr');
    expect(db.upserts[0]?.qr_code).toBe('2@LIVE_PAIR_QR');
    expect(db.upserts[0]?.wa_connected).toBe(false);

    // Simulate connection === 'open'
    waState = {
      connected: true,
      connecting: false,
      connectionState: 'connected',
      botPhone: '919701137948',
      lastError: null,
      qrCode: null,
      qrGeneratedAt: null,
      qrExpiresAt: null,
    };

    await service.pushHeartbeat();
    expect(db.upserts[1]?.connection_state).toBe('connected');
    expect(db.upserts[1]?.wa_connected).toBe(true);
    expect(db.upserts[1]?.qr_code).toBeNull();
    expect(db.upserts[1]?.qr_generated_at).toBeNull();
    expect(db.upserts[1]?.qr_expires_at).toBeNull();
    expect(db.upserts[1]?.bot_phone_masked).toBe('••••7948');
  });

  it('acknowledges and executes remote reconnect, reset_session, and logout commands once', async () => {
    const db = createMockSupabase('reset_session');
    const executed: GatewayControlCommand[] = [];
    const onControlCommand = vi.fn(async (cmd: GatewayControlCommand) => {
      executed.push(cmd);
    });

    const service = new GatewayHeartbeatService({
      orgId: 'org_rasayani_hyd',
      supabase: db.client,
      logger,
      healthPort: 0,
      activeWorkers: ['outboundApiPoller'],
      getWaState: () => ({
        connected: false,
        connecting: false,
        connectionState: 'logged_out',
        botPhone: null,
        lastError: null,
        qrCode: null,
        qrGeneratedAt: null,
        qrExpiresAt: null,
      }),
      onControlCommand,
    });

    const first = await service.pollControlCommand();
    expect(first).toBe('reset_session');
    expect(db.updates[0]?.control_command).toBeNull();
    expect(typeof db.updates[0]?.control_command_ack_at).toBe('string');

    // Second poll must NOT re-execute after atomic ack
    const second = await service.pollControlCommand();
    expect(second).toBeNull();

    db.setCommand('reconnect');
    expect(await service.pollControlCommand()).toBe('reconnect');

    db.setCommand('logout');
    expect(await service.pollControlCommand()).toBe('logout');

    expect(executed).toEqual(['reset_session', 'reconnect', 'logout']);
    expect(onControlCommand).toHaveBeenCalledTimes(3);
  });
});
