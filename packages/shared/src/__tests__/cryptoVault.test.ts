import { describe, expect, it, vi } from 'vitest';
import {
  decryptSecret,
  deriveVaultKey,
  encryptSecret,
  maskSecret,
} from '../cryptoVault.js';
import {
  buildMaskedIntegrationView,
  invalidateIntegrationCache,
  resolveIntegrationConfig,
  type IntegrationDbLike,
  type IntegrationSecretRow,
} from '../integrations.js';

const MASTER_KEY = 'test-master-key-for-rasayani-vault-32b';

function makeMockDb(rows: IntegrationSecretRow[], error?: { code?: string; message: string }): IntegrationDbLike {
  return {
    from: () => ({
      select: () => ({
        eq: async () => ({
          data: error ? null : rows,
          error: error ?? null,
        }),
      }),
    }),
  };
}

describe('cryptoVault (AES-256-GCM)', () => {
  it('round-trips secrets cleanly and produces unique ciphertexts per encryption (random IV)', () => {
    const plaintext = 'EAAGm0PX4ZCps_super_secret_meta_token_9876';
    const env1 = encryptSecret(plaintext, MASTER_KEY);
    const env2 = encryptSecret(plaintext, MASTER_KEY);

    expect(env1.startsWith('v1:')).toBe(true);
    expect(env1).not.toBe(env2);
    expect(env1).not.toContain(plaintext);

    expect(decryptSecret(env1, MASTER_KEY)).toBe(plaintext);
    expect(decryptSecret(env2, MASTER_KEY)).toBe(plaintext);
  });

  it('rejects tampered ciphertext, invalid auth tags, malformed envelopes, and wrong keys', () => {
    const plaintext = 'AIzaSyFakeSecretValue123456';
    const envelope = encryptSecret(plaintext, MASTER_KEY);
    const parts = envelope.split(':');

    // Tampered ciphertext
    const ctBuf = Buffer.from(parts[3], 'base64');
    ctBuf[0] ^= 0xff;
    const tampered = [parts[0], parts[1], parts[2], ctBuf.toString('base64')].join(':');
    expect(() => decryptSecret(tampered, MASTER_KEY)).toThrow();

    // Tampered auth tag
    const tagBuf = Buffer.from(parts[2], 'base64');
    tagBuf[0] ^= 0xaa;
    const badTag = [parts[0], parts[1], tagBuf.toString('base64'), parts[3]].join(':');
    expect(() => decryptSecret(badTag, MASTER_KEY)).toThrow();

    // Wrong master key
    expect(() => decryptSecret(envelope, 'completely-different-key')).toThrow();

    // Invalid envelope format
    expect(() => decryptSecret('v0:abc:def:ghi', MASTER_KEY)).toThrow();
  });

  it('derives deterministic 32-byte keys and throws when no key is available', () => {
    const k1 = deriveVaultKey(MASTER_KEY);
    const k2 = deriveVaultKey(MASTER_KEY);
    expect(k1.length).toBe(32);
    expect(k1.equals(k2)).toBe(true);
    expect(() => deriveVaultKey('')).toThrow(/Missing vault encryption key/);
  });

  it('masks secrets safely without ever revealing full values', () => {
    expect(maskSecret('')).toBe('••••');
    expect(maskSecret('abc')).toBe('••••');
    expect(maskSecret('123456')).toBe('••••');
    expect(maskSecret('1234567')).toBe('••••4567');
    expect(maskSecret('sk_live_abcdefgh1234')).toBe('••••1234');
  });
});

describe('resolveIntegrationConfig & buildMaskedIntegrationView', () => {
  it('applies precedence: DB override > .env > default > missing', async () => {
    const dbGeminiKey = 'AIza_DB_OVERRIDE_KEY_9999';
    const dbRows: IntegrationSecretRow[] = [
      {
        org_id: 'org_test',
        provider: 'gemini_ai',
        secret_key: 'GEMINI_API_KEY',
        encrypted_value: encryptSecret(dbGeminiKey, MASTER_KEY),
        masked_preview: maskSecret(dbGeminiKey),
        is_secret: true,
        last_test_status: 'connected',
        last_test_message: 'Connected • gemini-2.5-flash • 200ms',
        last_tested_at: '2026-12-30T10:00:00.000Z',
      },
    ];

    const resolved = await resolveIntegrationConfig('org_test', makeMockDb(dbRows), {
      masterKeyInput: MASTER_KEY,
      envOverride: {
        GEMINI_API_KEY: 'AIza_ENV_KEY_0000',
        META_WA_PHONE_NUMBER_ID: '542100001234',
      },
    });

    expect(resolved.values.GEMINI_API_KEY).toBe(dbGeminiKey);
    expect(resolved.sources.GEMINI_API_KEY).toBe('dashboard');

    expect(resolved.values.META_WA_PHONE_NUMBER_ID).toBe('542100001234');
    expect(resolved.sources.META_WA_PHONE_NUMBER_ID).toBe('env');

    expect(resolved.values.META_GRAPH_API_VERSION).toBe('v21.0');
    expect(resolved.sources.META_GRAPH_API_VERSION).toBe('default');

    expect(resolved.values.RECEPTIONIST_BURST_BUFFER_MS).toBe('7000');
    expect(resolved.sources.RECEPTIONIST_BURST_BUFFER_MS).toBe('default');

    expect(resolved.values.META_WA_ACCESS_TOKEN).toBe('');
    expect(resolved.sources.META_WA_ACCESS_TOKEN).toBe('missing');
  });

  it('STRICT ZERO-LEAK: buildMaskedIntegrationView NEVER exposes raw secret strings', async () => {
    const rawMetaToken = 'EAAG_SUPER_PRIVATE_META_TOKEN_XY99';
    const rawGeminiKey = 'AIza_SUPER_PRIVATE_GEMINI_KEY_ZW88';
    const rawAppSecret = 'meta_app_secret_very_private_7766';

    const dbRows: IntegrationSecretRow[] = [
      {
        org_id: 'org_leak_test',
        provider: 'meta_whatsapp',
        secret_key: 'META_WA_ACCESS_TOKEN',
        encrypted_value: encryptSecret(rawMetaToken, MASTER_KEY),
        masked_preview: maskSecret(rawMetaToken),
        is_secret: true,
        last_test_status: 'untested',
        last_test_message: null,
        last_tested_at: null,
      },
      {
        org_id: 'org_leak_test',
        provider: 'meta_whatsapp',
        secret_key: 'META_APP_SECRET',
        encrypted_value: encryptSecret(rawAppSecret, MASTER_KEY),
        masked_preview: maskSecret(rawAppSecret),
        is_secret: true,
        last_test_status: 'untested',
        last_test_message: null,
        last_tested_at: null,
      },
      {
        org_id: 'org_leak_test',
        provider: 'gemini_ai',
        secret_key: 'GEMINI_API_KEY',
        encrypted_value: encryptSecret(rawGeminiKey, MASTER_KEY),
        masked_preview: maskSecret(rawGeminiKey),
        is_secret: true,
        last_test_status: 'connected',
        last_test_message: 'Connected',
        last_tested_at: '2026-12-30T10:00:00.000Z',
      },
    ];

    const resolved = await resolveIntegrationConfig(
      'org_leak_test',
      makeMockDb(dbRows),
      { masterKeyInput: MASTER_KEY, envOverride: {} }
    );

    const view = buildMaskedIntegrationView(resolved);
    const serialized = JSON.stringify(view);

    expect(serialized).not.toContain(rawMetaToken);
    expect(serialized).not.toContain(rawGeminiKey);
    expect(serialized).not.toContain(rawAppSecret);
    expect(serialized).toContain('••••XY99');
    expect(serialized).toContain('••••ZW88');
    expect(serialized).toContain('••••7766');
  });

  it('gracefully falls back to process.env when integration_secrets table is missing (42P01)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = makeMockDb([], {
      code: '42P01',
      message: 'relation "integration_secrets" does not exist',
    });

    const resolved = await resolveIntegrationConfig('org_no_vault', db, {
      envOverride: { GEMINI_API_KEY: 'ENV_FALLBACK_KEY_1234' },
    });

    expect(resolved.vaultTableAvailable).toBe(false);
    expect(resolved.values.GEMINI_API_KEY).toBe('ENV_FALLBACK_KEY_1234');
    expect(resolved.sources.GEMINI_API_KEY).toBe('env');
    warnSpy.mockRestore();
  });

  it('caches config for 30s and refreshes immediately after invalidateIntegrationCache', async () => {
    const prevMaster = process.env.INTEGRATIONS_MASTER_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;
    process.env.INTEGRATIONS_MASTER_KEY = MASTER_KEY;
    delete process.env.GEMINI_API_KEY;
    invalidateIntegrationCache('org_cache_test');

    try {
      let queryCount = 0;
      const db: IntegrationDbLike = {
        from: () => ({
          select: () => ({
            eq: async () => {
              queryCount += 1;
              return { data: [], error: null };
            },
          }),
        }),
      };

      await resolveIntegrationConfig('org_cache_test', db);
      await resolveIntegrationConfig('org_cache_test', db);
      expect(queryCount).toBe(1);

      invalidateIntegrationCache('org_cache_test');
      await resolveIntegrationConfig('org_cache_test', db);
      expect(queryCount).toBe(2);
    } finally {
      if (prevMaster === undefined) delete process.env.INTEGRATIONS_MASTER_KEY;
      else process.env.INTEGRATIONS_MASTER_KEY = prevMaster;
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      invalidateIntegrationCache('org_cache_test');
    }
  });
});
