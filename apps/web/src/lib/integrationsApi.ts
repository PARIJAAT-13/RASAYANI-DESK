import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  buildMaskedIntegrationView,
  resolveIntegrationConfig,
  type IntegrationDbLike,
  type MaskedIntegrationField,
} from '@rasayani/shared/integrations';
import { isValidMetaPhoneNumberId } from '@rasayani/shared/uxHelpers';
import {
  createServerSupabaseClient,
  isSupabaseConfigured,
} from './supabase';

export function isAdminPinRequired(): boolean {
  return Boolean((process.env.DASHBOARD_ADMIN_PIN ?? '').trim());
}

/**
 * Optional admin PIN guard using timing-safe comparison.
 * When DASHBOARD_ADMIN_PIN is unset (local dev), allows requests cleanly.
 */
export function verifyAdminPin(request: Request): NextResponse | null {
  const expected = (process.env.DASHBOARD_ADMIN_PIN ?? '').trim();
  if (!expected) return null;

  const provided = (request.headers.get('x-admin-pin') ?? '').trim();
  if (!provided) {
    return NextResponse.json(
      { error: 'Admin PIN required. Enter DASHBOARD_ADMIN_PIN to unlock.' },
      { status: 401 }
    );
  }

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return NextResponse.json(
      { error: 'Invalid Admin PIN.' },
      { status: 401 }
    );
  }

  return null;
}

export async function checkMigrationStatus(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  orgId: string
): Promise<{
  supabaseConnected: boolean;
  migrations: {
    core_001_005: boolean;
    hardening_006: boolean;
    receptionist_007: boolean;
    bookings_008: boolean;
    vault_009: boolean;
  };
}> {
  const checkTable = async (table: string): Promise<boolean> => {
    const { error } = await supabase.from(table).select('*').limit(1);
    return !error;
  };

  const [orgRes, recContactOk, kbOk, convOk, msgOk, bookingOk, vaultOk] =
    await Promise.all([
      supabase
        .from('organizations')
        .select('id, modules')
        .eq('id', orgId)
        .maybeSingle(),
      checkTable('receptionist_contacts'),
      checkTable('clinic_knowledge_base'),
      checkTable('receptionist_conversations'),
      checkTable('receptionist_messages'),
      checkTable('booking_requests'),
      checkTable('integration_secrets'),
    ]);

  const supabaseConnected = !orgRes.error && Boolean(orgRes.data);
  const modules = (orgRes.data?.modules ?? {}) as Record<string, unknown>;

  // Heuristic for 006: either erp_bus has been toggled explicitly to false OR ai_receptionist exists (007 ran after 006)
  const hardeningApplied =
    supabaseConnected &&
    (modules.erp_bus === false || typeof modules.ai_receptionist === 'boolean');

  return {
    supabaseConnected,
    migrations: {
      core_001_005: supabaseConnected,
      hardening_006: hardeningApplied,
      receptionist_007: recContactOk && kbOk && convOk && msgOk,
      bookings_008: bookingOk,
      vault_009: vaultOk,
    },
  };
}

function summarizeProviderStatus(
  fields: MaskedIntegrationField[],
  resolvedValues?: Record<string, string>
): {
  status: 'connected' | 'error' | 'configured' | 'missing';
  lastTestMessage: string | null;
  lastTestedAt: string | null;
} {
  // Bug #3: Reject placeholder META_WA_PHONE_NUMBER_ID (e.g. PASTE_META_WA_PHONE_NUMBER_ID_HERE)
  const sanitizedFields = fields.map((f) => {
    if (f.key === 'META_WA_PHONE_NUMBER_ID') {
      const rawVal = resolvedValues?.[f.key] ?? f.displayValue ?? '';
      if (rawVal && !isValidMetaPhoneNumberId(rawVal)) {
        return { ...f, configured: false, lastTestStatus: 'untested' as const };
      }
      if (!rawVal && f.configured && !isValidMetaPhoneNumberId(resolvedValues?.[f.key] ?? '')) {
        return { ...f, configured: false, lastTestStatus: 'untested' as const };
      }
    }
    return f;
  });

  const required = sanitizedFields.filter((f) => f.defaultValue === null);
  const allRequiredConfigured =
    required.length > 0 && required.every((f) => f.configured);

  let latestTest: MaskedIntegrationField | null = null;
  for (const f of sanitizedFields) {
    if (f.lastTestedAt) {
      if (
        !latestTest?.lastTestedAt ||
        f.lastTestedAt > latestTest.lastTestedAt
      ) {
        latestTest = f;
      }
    }
  }

  if (latestTest?.lastTestStatus === 'connected' && allRequiredConfigured) {
    return {
      status: 'connected',
      lastTestMessage: latestTest.lastTestMessage,
      lastTestedAt: latestTest.lastTestedAt,
    };
  }
  if (latestTest?.lastTestStatus === 'error') {
    return {
      status: 'error',
      lastTestMessage: latestTest.lastTestMessage,
      lastTestedAt: latestTest.lastTestedAt,
    };
  }
  if (allRequiredConfigured) {
    return {
      status: 'configured',
      lastTestMessage: latestTest?.lastTestMessage ?? null,
      lastTestedAt: latestTest?.lastTestedAt ?? null,
    };
  }
  return {
    status: 'missing',
    lastTestMessage: null,
    lastTestedAt: null,
  };
}

export async function buildIntegrationsPayload(orgId: string) {
  const adminPinRequired = isAdminPinRequired();
  const envMasterKeySet = Boolean(
    (process.env.INTEGRATIONS_MASTER_KEY ?? '').trim() ||
      (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()
  );

  if (!isSupabaseConfigured()) {
    return {
      orgId,
      meta_whatsapp: {
        status: 'missing' as const,
        fields: [] as MaskedIntegrationField[],
        webhookPath: '/api/whatsapp/cloud',
        lastTestMessage: null,
        lastTestedAt: null,
      },
      gemini_ai: {
        status: 'missing' as const,
        fields: [] as MaskedIntegrationField[],
        lastTestMessage: null,
        lastTestedAt: null,
      },
      staff_groups: {
        status: 'missing' as const,
        ops_group_jids: [] as string[],
        owner_group_jid: null as string | null,
        admin_alert_jid: null as string | null,
        assistant_jid: null as string | null,
      },
      optional_services: {
        status: 'missing' as const,
        fields: [] as MaskedIntegrationField[],
        lastTestMessage: null,
        lastTestedAt: null,
      },
      systemHealth: {
        supabaseConnected: false,
        migrations: {
          core_001_005: false,
          hardening_006: false,
          receptionist_007: false,
          bookings_008: false,
          vault_009: false,
        },
        envMasterKeySet,
        adminPinRequired,
        connectedCount: 0,
        totalCount: 4,
      },
    };
  }

  const supabase = createServerSupabaseClient();
  const [resolved, health, orgRowRes] = await Promise.all([
    resolveIntegrationConfig(orgId, supabase as unknown as IntegrationDbLike, {
      forceRefresh: true,
    }),
    checkMigrationStatus(supabase, orgId),
    supabase
      .from('organizations')
      .select('ops_group_jids, owner_group_jid, admin_alert_jid, assistant_jid')
      .eq('id', orgId)
      .maybeSingle(),
  ]);

  const metaFieldsRaw = buildMaskedIntegrationView(resolved, 'meta_whatsapp');
  const metaFields = metaFieldsRaw.map((f) => {
    if (f.key === 'META_WA_PHONE_NUMBER_ID' && !isValidMetaPhoneNumberId(resolved.values[f.key])) {
      return {
        ...f,
        configured: false,
        lastTestStatus: 'untested' as const,
        lastTestMessage: 'Not connected yet — enter your numeric Meta Phone Number ID.',
      };
    }
    return f;
  });
  const geminiFields = buildMaskedIntegrationView(resolved, 'gemini_ai');
  const optionalFields = buildMaskedIntegrationView(resolved, 'optional_services');

  const metaSummary = summarizeProviderStatus(metaFields, resolved.values);
  const geminiSummary = summarizeProviderStatus(geminiFields, resolved.values);
  const optionalSummary = summarizeProviderStatus(optionalFields, resolved.values);

  const opsJids = Array.isArray(orgRowRes.data?.ops_group_jids)
    ? (orgRowRes.data!.ops_group_jids as string[]).filter(Boolean)
    : [];
  const ownerGroupJid =
    typeof orgRowRes.data?.owner_group_jid === 'string' &&
    orgRowRes.data.owner_group_jid.trim()
      ? orgRowRes.data.owner_group_jid.trim()
      : null;
  const adminAlertJid =
    typeof orgRowRes.data?.admin_alert_jid === 'string' &&
    orgRowRes.data.admin_alert_jid.trim()
      ? orgRowRes.data.admin_alert_jid.trim()
      : null;
  const assistantJid =
    typeof orgRowRes.data?.assistant_jid === 'string' &&
    orgRowRes.data.assistant_jid.trim()
      ? orgRowRes.data.assistant_jid.trim()
      : null;

  const staffGroupsConfigured = opsJids.length > 0 || Boolean(ownerGroupJid);
  const staffGroupsStatus = staffGroupsConfigured ? 'connected' : 'missing';

  let connectedCount = 0;
  if (health.supabaseConnected) connectedCount += 1;
  if (metaSummary.status === 'connected') connectedCount += 1;
  if (geminiSummary.status === 'connected' || geminiSummary.status === 'configured') {
    connectedCount += 1;
  }
  if (staffGroupsConfigured) connectedCount += 1;

  return {
    orgId,
    meta_whatsapp: {
      ...metaSummary,
      webhookPath: '/api/whatsapp/cloud',
      fields: metaFields,
    },
    gemini_ai: {
      ...geminiSummary,
      fields: geminiFields,
    },
    staff_groups: {
      status: staffGroupsStatus,
      ops_group_jids: opsJids,
      owner_group_jid: ownerGroupJid,
      admin_alert_jid: adminAlertJid,
      assistant_jid: assistantJid,
    },
    optional_services: {
      ...optionalSummary,
      fields: optionalFields,
    },
    systemHealth: {
      ...health,
      envMasterKeySet,
      adminPinRequired,
      connectedCount,
      totalCount: 4,
    },
  };
}
