import http from 'node:http';
import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  formatGatewayHeartbeatPayload,
  type GatewayHeartbeatRecord,
} from '@rasayani/shared/prodSecurity';
import type {
  GatewayConnectionState,
  GatewayControlCommand,
} from '@rasayani/shared/liveSync';

export interface WaGatewayLiveState {
  connected: boolean;
  connecting: boolean;
  connectionState: GatewayConnectionState;
  botPhone: string | null;
  lastError: string | null;
  qrCode: string | null;
  qrGeneratedAt: string | null;
  qrExpiresAt: string | null;
}

export interface GatewayHeartbeatOptions {
  orgId: string;
  supabase: SupabaseClient;
  logger: Logger;
  healthPort?: number;
  intervalMs?: number;
  controlPollIntervalMs?: number;
  activeWorkers: string[];
  getWaState: () => WaGatewayLiveState;
  onControlCommand?: (
    command: GatewayControlCommand,
    payload?: Record<string, unknown> | null
  ) => Promise<void>;
}

const VALID_CONTROL_COMMANDS = new Set<GatewayControlCommand>([
  'reconnect',
  'reset_session',
  'logout',
  'send_touch_menu',
]);

export class GatewayHeartbeatService {
  private timer: NodeJS.Timeout | null = null;
  private controlTimer: NodeJS.Timeout | null = null;
  private controlPolling = false;
  private server: http.Server | null = null;
  private readonly startedAt = Date.now();
  private lastPayload: GatewayHeartbeatRecord | null = null;
  private readonly healthPort: number;
  private readonly intervalMs: number;
  private readonly controlPollIntervalMs: number;

  constructor(private readonly opts: GatewayHeartbeatOptions) {
    this.healthPort = opts.healthPort ?? Number(process.env.GATEWAY_HEALTH_PORT ?? 8080);
    this.intervalMs = opts.intervalMs ?? 30_000;
    // Polling Fix #6: Calm 15s remote control poll (was 3s)
    this.controlPollIntervalMs = opts.controlPollIntervalMs ?? 15_000;
  }

  private buildPayload(overrideStatus?: GatewayHeartbeatRecord['status']) {
    const wa = this.opts.getWaState();
    const status: GatewayHeartbeatRecord['status'] =
      overrideStatus ??
      (wa.connected ? 'online' : wa.connecting || wa.connectionState === 'awaiting_qr' ? 'connecting' : 'degraded');

    const base = formatGatewayHeartbeatPayload({
      orgId: this.opts.orgId,
      status,
      waConnected: wa.connected,
      botPhone: wa.botPhone,
      uptimeSec: (Date.now() - this.startedAt) / 1000,
      memoryBytes: process.memoryUsage().rss,
      version: '0.1.0',
      activeWorkers: this.opts.activeWorkers,
      lastError: wa.lastError,
    });

    const isConnected = wa.connected && wa.connectionState === 'connected';
    const isAwaitingQr = !isConnected && wa.connectionState === 'awaiting_qr' && Boolean(wa.qrCode);

    const extended = {
      ...base,
      connection_state: overrideStatus === 'offline' ? 'offline' : wa.connectionState,
      qr_code: overrideStatus === 'offline' || !isAwaitingQr ? null : wa.qrCode,
      qr_generated_at: overrideStatus === 'offline' || !isAwaitingQr ? null : wa.qrGeneratedAt,
      qr_expires_at: overrideStatus === 'offline' || !isAwaitingQr ? null : wa.qrExpiresAt,
    };

    return { base, extended };
  }

  async pushHeartbeat(overrideStatus?: GatewayHeartbeatRecord['status']): Promise<void> {
    const { base, extended } = this.buildPayload(overrideStatus);
    this.lastPayload = base;
    try {
      const { error } = await this.opts.supabase
        .from('gateway_heartbeats')
        .upsert(extended, { onConflict: 'org_id' });

      if (error) {
        // Gracefully fall back if migration 019 columns are not yet applied
        if (error.code === '42703' || error.code === 'PGRST204') {
          const fallback = await this.opts.supabase
            .from('gateway_heartbeats')
            .upsert(base, { onConflict: 'org_id' });
          if (fallback.error && fallback.error.code !== '42P01') {
            this.opts.logger.warn({ err: fallback.error.message }, 'Heartbeat fallback upsert failed');
          }
          return;
        }
        if (error.code !== '42P01') {
          this.opts.logger.warn({ err: error.message }, 'Heartbeat upsert failed');
        }
      }
    } catch (err) {
      this.opts.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Heartbeat upsert error'
      );
    }
  }

  async pollControlCommand(): Promise<GatewayControlCommand | null> {
    if (!this.opts.onControlCommand || this.controlPolling) return null;
    this.controlPolling = true;
    try {
      const { data, error } = await this.opts.supabase
        .from('gateway_heartbeats')
        .select('control_command, control_command_payload')
        .eq('org_id', this.opts.orgId)
        .maybeSingle();

      if (error) {
        if (error.code === '42703' || error.code === 'PGRST204') {
          const basic = await this.opts.supabase
            .from('gateway_heartbeats')
            .select('control_command')
            .eq('org_id', this.opts.orgId)
            .maybeSingle();
          const basicCmd = (basic.data as { control_command?: string | null } | null)?.control_command;
          if (!basicCmd || !VALID_CONTROL_COMMANDS.has(basicCmd as GatewayControlCommand)) {
            return null;
          }
          const ackAt = new Date().toISOString();
          await this.opts.supabase
            .from('gateway_heartbeats')
            .update({ control_command: null, control_command_ack_at: ackAt, updated_at: ackAt })
            .eq('org_id', this.opts.orgId)
            .eq('control_command', basicCmd);
          await this.opts.onControlCommand(basicCmd as GatewayControlCommand, null);
          await this.pushHeartbeat();
          return basicCmd as GatewayControlCommand;
        }
        if (error.code !== '42P01') {
          this.opts.logger.warn({ err: error.message }, 'Control command poll failed');
        }
        return null;
      }

      const row = data as {
        control_command?: string | null;
        control_command_payload?: Record<string, unknown> | null;
      } | null;
      const rawCmd = row?.control_command;
      if (!rawCmd || !VALID_CONTROL_COMMANDS.has(rawCmd as GatewayControlCommand)) {
        return null;
      }

      const command = rawCmd as GatewayControlCommand;
      const payload = row?.control_command_payload ?? null;
      const ackAt = new Date().toISOString();

      // Atomically acknowledge before executing so duplicate polls never re-fire
      const { error: ackError } = await this.opts.supabase
        .from('gateway_heartbeats')
        .update({
          control_command: null,
          control_command_payload: null,
          control_command_ack_at: ackAt,
          updated_at: ackAt,
        })
        .eq('org_id', this.opts.orgId)
        .eq('control_command', command);

      if (ackError) {
        this.opts.logger.warn({ err: ackError.message, command }, 'Control command ack failed');
        return null;
      }

      this.opts.logger.info({ command }, 'Executing remote gateway control command');
      await this.opts.onControlCommand(command, payload);
      await this.pushHeartbeat();
      return command;
    } catch (err) {
      this.opts.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Control command execution error'
      );
      return null;
    } finally {
      this.controlPolling = false;
    }
  }

  start(): void {
    if (!this.timer) {
      void this.pushHeartbeat();
      this.timer = setInterval(() => {
        void this.pushHeartbeat();
      }, this.intervalMs);
    }

    if (!this.controlTimer && this.opts.onControlCommand && this.controlPollIntervalMs > 0) {
      this.controlTimer = setInterval(() => {
        void this.pollControlCommand();
      }, this.controlPollIntervalMs);
    }

    if (!this.server && this.healthPort > 0) {
      this.server = http.createServer((req, res) => {
        if (req.url === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
          const { base } = this.buildPayload();
          const payload = this.lastPayload ?? base;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            req.method === 'HEAD'
              ? undefined
              : JSON.stringify({ ok: true, ...payload })
          );
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      });
      this.server.on('error', (err) => {
        this.opts.logger.warn(
          { err: err.message, port: this.healthPort },
          'Gateway /healthz server failed to bind'
        );
      });
      this.server.listen(this.healthPort, '0.0.0.0', () => {
        this.opts.logger.info(
          { port: this.healthPort },
          'Gateway /healthz server listening'
        );
      });
    }
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.controlTimer) {
      clearInterval(this.controlTimer);
      this.controlTimer = null;
    }
    await this.pushHeartbeat('offline').catch(() => undefined);
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
        setTimeout(() => resolve(), 2000);
      });
    }
  }
}
