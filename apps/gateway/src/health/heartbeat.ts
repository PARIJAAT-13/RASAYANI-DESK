import http from 'node:http';
import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  formatGatewayHeartbeatPayload,
  type GatewayHeartbeatRecord,
} from '@rasayani/shared/prodSecurity';

export interface GatewayHeartbeatOptions {
  orgId: string;
  supabase: SupabaseClient;
  logger: Logger;
  healthPort?: number;
  intervalMs?: number;
  activeWorkers: string[];
  getWaState: () => {
    connected: boolean;
    connecting: boolean;
    botPhone: string | null;
    lastError: string | null;
  };
}

export class GatewayHeartbeatService {
  private timer: NodeJS.Timeout | null = null;
  private server: http.Server | null = null;
  private readonly startedAt = Date.now();
  private lastPayload: GatewayHeartbeatRecord | null = null;
  private readonly healthPort: number;
  private readonly intervalMs: number;

  constructor(private readonly opts: GatewayHeartbeatOptions) {
    this.healthPort = opts.healthPort ?? Number(process.env.GATEWAY_HEALTH_PORT ?? 8080);
    this.intervalMs = opts.intervalMs ?? 30_000;
  }

  private buildPayload(overrideStatus?: GatewayHeartbeatRecord['status']): GatewayHeartbeatRecord {
    const wa = this.opts.getWaState();
    const status: GatewayHeartbeatRecord['status'] =
      overrideStatus ??
      (wa.connected ? 'online' : wa.connecting ? 'connecting' : 'degraded');

    return formatGatewayHeartbeatPayload({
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
  }

  async pushHeartbeat(overrideStatus?: GatewayHeartbeatRecord['status']): Promise<void> {
    const payload = this.buildPayload(overrideStatus);
    this.lastPayload = payload;
    try {
      const { error } = await this.opts.supabase
        .from('gateway_heartbeats')
        .upsert(payload, { onConflict: 'org_id' });
      if (error && error.code !== '42P01') {
        this.opts.logger.warn({ err: error.message }, 'Heartbeat upsert failed');
      }
    } catch (err) {
      this.opts.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Heartbeat upsert error'
      );
    }
  }

  start(): void {
    if (!this.timer) {
      void this.pushHeartbeat();
      this.timer = setInterval(() => {
        void this.pushHeartbeat();
      }, this.intervalMs);
    }

    if (!this.server && this.healthPort > 0) {
      this.server = http.createServer((req, res) => {
        if (req.url === '/healthz' && (req.method === 'GET' || req.method === 'HEAD')) {
          const payload = this.lastPayload ?? this.buildPayload();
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
