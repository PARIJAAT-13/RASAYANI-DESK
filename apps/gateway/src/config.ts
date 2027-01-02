import dotenv from 'dotenv';
import path from 'node:path';
import { parseCsvJids } from './whatsapp/privacyAllowlist.js';

// Load root .env if running from apps/gateway or monorepo root
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });

export interface GatewayConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  orgId: string;
  timezone: string;
  waAuthDir: string;
  logLevel: string;
  botReplyPrefix: string;
  disconnectAlertMs: number;
  dlqPollIntervalMs: number;
  queueMinJitterMs: number;
  queueMaxJitterMs: number;
  adminAlertWebhookUrl: string | null;
  geminiApiKey: string | null;
  geminiModel: string;
  allowedGroupJids?: string[];
  allowPersonalDms?: boolean;
}

function requireEnv(name: string, env: NodeJS.ProcessEnv): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function parsePositiveInt(
  name: string,
  fallback: number,
  env: NodeJS.ProcessEnv
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid numeric environment variable ${name}: ${raw}`);
  }
  return Math.floor(parsed);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const queueMinJitterMs = parsePositiveInt('QUEUE_MIN_JITTER_MS', 1500, env);
  const queueMaxJitterMs = parsePositiveInt('QUEUE_MAX_JITTER_MS', 3000, env);

  if (queueMaxJitterMs < queueMinJitterMs) {
    throw new Error(
      `QUEUE_MAX_JITTER_MS (${queueMaxJitterMs}) must be >= QUEUE_MIN_JITTER_MS (${queueMinJitterMs})`
    );
  }

  return {
    supabaseUrl: requireEnv('SUPABASE_URL', env),
    supabaseServiceRoleKey: requireEnv('SUPABASE_SERVICE_ROLE_KEY', env),
    orgId: env.ORG_ID?.trim() || 'org_rasayani_hyd',
    timezone: env.TZ?.trim() || 'Asia/Kolkata',
    waAuthDir: env.WA_AUTH_DIR?.trim() || './.baileys_auth',
    logLevel: env.LOG_LEVEL?.trim() || 'info',
    botReplyPrefix: env.BOT_REPLY_PREFIX?.trim() || '[Rasayani Desk]',
    disconnectAlertMs: parsePositiveInt('DISCONNECT_ALERT_MS', 60_000, env),
    dlqPollIntervalMs: parsePositiveInt('DLQ_POLL_INTERVAL_MS', 5_000, env),
    queueMinJitterMs,
    queueMaxJitterMs,
    adminAlertWebhookUrl: env.ADMIN_ALERT_WEBHOOK_URL?.trim() || null,
    geminiApiKey: env.GEMINI_API_KEY?.trim() || null,
    geminiModel: env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
    allowedGroupJids: parseCsvJids(env.WHATSAPP_ALLOWED_GROUP_JIDS),
    allowPersonalDms: ['true', '1', 'yes'].includes(
      (env.ALLOW_PERSONAL_DMS ?? '').trim().toLowerCase()
    ),
  };
}
