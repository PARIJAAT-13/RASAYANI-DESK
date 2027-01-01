import { z } from 'zod';
import { decryptSecret, maskSecret } from './cryptoVault.js';

export type IntegrationProvider =
  | 'meta_whatsapp'
  | 'gemini_ai'
  | 'optional_services';

export type IntegrationValueSource =
  | 'dashboard'
  | 'env'
  | 'default'
  | 'missing';

export type IntegrationTestStatus = 'untested' | 'connected' | 'error';

export interface IntegrationKeyDefinition {
  key: string;
  label: string;
  provider: IntegrationProvider;
  isSecret: boolean;
  defaultValue?: string;
  placeholder?: string;
  helperText?: string;
}

export const INTEGRATION_KEYS: readonly IntegrationKeyDefinition[] = [
  // Meta WhatsApp Business Cloud API
  {
    key: 'META_WA_PHONE_NUMBER_ID',
    label: 'Phone Number ID',
    provider: 'meta_whatsapp',
    isSecret: false,
    placeholder: 'e.g. 542198765432109',
  },
  {
    key: 'META_WA_ACCESS_TOKEN',
    label: 'Permanent Access Token',
    provider: 'meta_whatsapp',
    isSecret: true,
    placeholder: 'EAAGm0PX4ZCps...',
  },
  {
    key: 'META_WA_VERIFY_TOKEN',
    label: 'Webhook Verify Token',
    provider: 'meta_whatsapp',
    isSecret: true,
    placeholder: 'Generate or paste custom token',
  },
  {
    key: 'META_APP_SECRET',
    label: 'Meta App Secret',
    provider: 'meta_whatsapp',
    isSecret: true,
    placeholder: 'Used to verify X-Hub-Signature-256',
  },
  {
    key: 'META_GRAPH_API_VERSION',
    label: 'Graph API Version',
    provider: 'meta_whatsapp',
    isSecret: false,
    defaultValue: 'v21.0',
    placeholder: 'v21.0',
  },
  {
    key: 'RECEPTIONIST_BURST_BUFFER_MS',
    label: 'Burst Buffer Window (ms)',
    provider: 'meta_whatsapp',
    isSecret: false,
    defaultValue: '7000',
    placeholder: '7000',
  },
  // Google Gemini AI
  {
    key: 'GEMINI_API_KEY',
    label: 'Gemini API Key',
    provider: 'gemini_ai',
    isSecret: true,
    placeholder: 'AIza... or AQ...',
  },
  {
    key: 'GEMINI_MODEL',
    label: 'Gemini Model',
    provider: 'gemini_ai',
    isSecret: false,
    defaultValue: 'gemini-2.5-flash',
    placeholder: 'gemini-2.5-flash',
  },
  // Optional Services & Voice Clone Engine
  {
    key: 'GROQ_API_KEY',
    label: 'Groq API Key (Optional Whisper fallback)',
    provider: 'optional_services',
    isSecret: true,
    placeholder: 'gsk_...',
  },
  {
    key: 'VOICE_CLONE_API_URL',
    label: 'Voice Clone API URL (Local XTTS / Cloud)',
    provider: 'optional_services',
    isSecret: false,
    defaultValue: 'http://127.0.0.1:8020/synthesize',
    placeholder: 'http://127.0.0.1:8020/synthesize',
  },
  {
    key: 'VOICE_CLONE_API_KEY',
    label: 'Voice Clone API Key (Optional Cloud TTS)',
    provider: 'optional_services',
    isSecret: true,
    placeholder: 'xi-... or sk_... (leave blank for local ₹0 XTTS)',
  },
  {
    key: 'VOICE_CLONE_VOICE_ID',
    label: 'Default Cloud Voice ID (Optional)',
    provider: 'optional_services',
    isSecret: false,
    placeholder: 'Optional default external voice ID',
  },
] as const;

export const INTEGRATION_KEY_MAP = new Map<string, IntegrationKeyDefinition>(
  INTEGRATION_KEYS.map((d) => [d.key, d])
);

export interface IntegrationSecretRow {
  org_id: string;
  provider: IntegrationProvider;
  secret_key: string;
  encrypted_value: string;
  masked_preview: string;
  is_secret: boolean;
  last_test_status: IntegrationTestStatus;
  last_test_message: string | null;
  last_tested_at: string | null;
  updated_at?: string;
}

export interface MaskedIntegrationField {
  key: string;
  label: string;
  provider: IntegrationProvider;
  isSecret: boolean;
  configured: boolean;
  source: IntegrationValueSource;
  /** Plaintext ONLY when isSecret === false; otherwise masked preview only (NEVER raw secret). */
  displayValue: string | null;
  defaultValue: string | null;
  placeholder: string | null;
  lastTestStatus: IntegrationTestStatus;
  lastTestMessage: string | null;
  lastTestedAt: string | null;
  canRevert: boolean;
}

/**
 * Minimal structural subset of SupabaseClient so @rasayani/shared avoids hard
 * coupling to @supabase/supabase-js runtime versions.
 */
export interface IntegrationDbLike {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): PromiseLike<{
        data: unknown[] | null;
        error: { code?: string; message: string } | null;
      }>;
    };
  };
}

export interface ResolvedIntegrationConfig {
  values: Record<string, string>;
  sources: Record<string, IntegrationValueSource>;
  dbRows: IntegrationSecretRow[];
  vaultTableAvailable: boolean;
}

const CACHE_TTL_MS = 30_000;
const configCache = new Map<
  string,
  { expiresAt: number; result: ResolvedIntegrationConfig }
>();
let missingTableWarned = false;

export function invalidateIntegrationCache(orgId?: string): void {
  if (orgId) {
    configCache.delete(orgId);
  } else {
    configCache.clear();
  }
}

function isMissingVaultTableError(err: { code?: string; message: string }): boolean {
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    /integration_secrets/i.test(err.message) &&
      /(does not exist|schema cache|not found)/i.test(err.message)
  );
}

/**
 * Resolves integration config for an org with a 30-second in-memory TTL cache.
 * Precedence: Decrypted `integration_secrets` DB row > `process.env[key]` > registry default.
 * Gracefully falls back to `process.env` if migration 009 has not been applied yet.
 */
export async function resolveIntegrationConfig(
  orgId: string,
  supabase: IntegrationDbLike,
  options: {
    forceRefresh?: boolean;
    masterKeyInput?: string;
    envOverride?: Record<string, string | undefined>;
    nowMs?: number;
  } = {}
): Promise<ResolvedIntegrationConfig> {
  const now = options.nowMs ?? Date.now();
  const useCache = !options.forceRefresh && !options.envOverride && options.nowMs === undefined;

  if (useCache) {
    const cached = configCache.get(orgId);
    if (cached && cached.expiresAt > now) {
      return cached.result;
    }
  }

  let dbRows: IntegrationSecretRow[] = [];
  let vaultTableAvailable = true;

  try {
    const { data, error } = await supabase
      .from('integration_secrets')
      .select(
        'org_id, provider, secret_key, encrypted_value, masked_preview, is_secret, last_test_status, last_test_message, last_tested_at, updated_at'
      )
      .eq('org_id', orgId);

    if (error) {
      if (isMissingVaultTableError(error)) {
        vaultTableAvailable = false;
        if (!missingTableWarned) {
          missingTableWarned = true;
          console.warn(
            '[integrationVault] integration_secrets table missing (apply migration 009); falling back to process.env.'
          );
        }
      } else {
        console.warn('[integrationVault] failed to read vault rows:', error.message);
      }
    } else if (Array.isArray(data)) {
      dbRows = data as IntegrationSecretRow[];
    }
  } catch (err) {
    vaultTableAvailable = false;
    console.warn(
      '[integrationVault] read error; falling back to process.env:',
      err instanceof Error ? err.message : String(err)
    );
  }

  const rowMap = new Map<string, IntegrationSecretRow>();
  for (const row of dbRows) {
    rowMap.set(row.secret_key, row);
  }

  const envSource = options.envOverride ?? process.env;
  const values: Record<string, string> = {};
  const sources: Record<string, IntegrationValueSource> = {};

  for (const def of INTEGRATION_KEYS) {
    const row = rowMap.get(def.key);
    let dbVal: string | null = null;
    if (row?.encrypted_value) {
      try {
        const decrypted = decryptSecret(row.encrypted_value, options.masterKeyInput).trim();
        if (decrypted.length > 0) {
          dbVal = decrypted;
        }
      } catch (err) {
        console.warn(
          `[integrationVault] failed to decrypt ${def.key}:`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    if (dbVal !== null) {
      values[def.key] = dbVal;
      sources[def.key] = 'dashboard';
      continue;
    }

    const envVal = (envSource[def.key] ?? '').trim();
    if (envVal.length > 0 && !envVal.includes('your-project-ref')) {
      values[def.key] = envVal;
      sources[def.key] = 'env';
      continue;
    }

    if (def.defaultValue !== undefined) {
      values[def.key] = def.defaultValue;
      sources[def.key] = 'default';
      continue;
    }

    values[def.key] = '';
    sources[def.key] = 'missing';
  }

  const result: ResolvedIntegrationConfig = {
    values,
    sources,
    dbRows,
    vaultTableAvailable,
  };

  if (useCache) {
    configCache.set(orgId, { expiresAt: now + CACHE_TTL_MS, result });
  }

  return result;
}

/**
 * Returns strictly sanitized descriptors safe to send to browser clients.
 * INVARIANT: Raw plaintext for `isSecret === true` keys NEVER appears in the output.
 */
export function buildMaskedIntegrationView(
  resolved: ResolvedIntegrationConfig,
  provider?: IntegrationProvider
): MaskedIntegrationField[] {
  const rowMap = new Map<string, IntegrationSecretRow>();
  for (const row of resolved.dbRows) {
    rowMap.set(row.secret_key, row);
  }

  return INTEGRATION_KEYS.filter((d) => !provider || d.provider === provider).map(
    (def) => {
      const row = rowMap.get(def.key);
      const source = resolved.sources[def.key] ?? 'missing';
      const val = resolved.values[def.key] ?? '';
      const configured = source !== 'missing' && val.length > 0;

      let displayValue: string | null = null;
      if (configured) {
        if (def.isSecret) {
          displayValue =
            source === 'dashboard' && row?.masked_preview
              ? row.masked_preview
              : maskSecret(val);
        } else {
          displayValue = val;
        }
      }

      return {
        key: def.key,
        label: def.label,
        provider: def.provider,
        isSecret: def.isSecret,
        configured,
        source,
        displayValue,
        defaultValue: def.defaultValue ?? null,
        placeholder: def.placeholder ?? null,
        lastTestStatus: row?.last_test_status ?? 'untested',
        lastTestMessage: row?.last_test_message ?? null,
        lastTestedAt: row?.last_tested_at ?? null,
        canRevert: source === 'dashboard',
      };
    }
  );
}

// --- Zod Validation Schemas ---
const GROUP_JID_RE = /^[\w.+-]+@g\.us$/;
const WHATSAPP_JID_RE = /^[\w.+-]+@(?:g\.us|s\.whatsapp\.net)$/;

export const SaveMetaValuesSchema = z.object({
  META_WA_PHONE_NUMBER_ID: z.string().trim().max(80).optional(),
  META_WA_ACCESS_TOKEN: z.string().trim().max(2048).optional(),
  META_WA_VERIFY_TOKEN: z.string().trim().max(512).optional(),
  META_APP_SECRET: z.string().trim().max(512).optional(),
  META_GRAPH_API_VERSION: z
    .string()
    .trim()
    .regex(/^v\d+\.\d+$/, 'Graph API version must look like v21.0')
    .or(z.literal(''))
    .optional(),
  RECEPTIONIST_BURST_BUFFER_MS: z
    .string()
    .trim()
    .regex(/^\d{3,5}$/, 'Burst buffer ms must be between 100 and 99999')
    .or(z.literal(''))
    .optional(),
});

export const SaveGeminiValuesSchema = z.object({
  GEMINI_API_KEY: z.string().trim().max(512).optional(),
  GEMINI_MODEL: z.string().trim().max(100).optional(),
});

export const SaveOptionalValuesSchema = z.object({
  GROQ_API_KEY: z.string().trim().max(512).optional(),
  VOICE_CLONE_API_URL: z.string().trim().max(512).optional(),
  VOICE_CLONE_API_KEY: z.string().trim().max(512).optional(),
  VOICE_CLONE_VOICE_ID: z.string().trim().max(256).optional(),
});

export const SaveStaffGroupsSchema = z.object({
  ops_group_jids: z
    .array(
      z
        .string()
        .trim()
        .regex(GROUP_JID_RE, 'Group JID must end with @g.us (e.g. 120363...@g.us)')
    )
    .optional(),
  owner_group_jid: z
    .string()
    .trim()
    .regex(GROUP_JID_RE, 'Owner Group JID must end with @g.us')
    .or(z.literal(''))
    .nullable()
    .optional(),
  admin_alert_jid: z
    .string()
    .trim()
    .regex(WHATSAPP_JID_RE, 'Admin Alert JID must end with @s.whatsapp.net or @g.us')
    .or(z.literal(''))
    .nullable()
    .optional(),
  assistant_jid: z
    .string()
    .trim()
    .regex(WHATSAPP_JID_RE, 'Assistant JID must end with @s.whatsapp.net or @g.us')
    .or(z.literal(''))
    .nullable()
    .optional(),
});

export const SaveIntegrationRequestSchema = z.object({
  orgId: z.string().trim().min(1).optional(),
  provider: z.enum([
    'meta_whatsapp',
    'gemini_ai',
    'staff_groups',
    'optional_services',
  ]),
  values: z.record(z.union([z.string(), z.array(z.string()), z.null(), z.undefined()])),
  updatedBy: z.string().trim().max(120).optional(),
});
