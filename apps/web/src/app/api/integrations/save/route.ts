import { NextResponse } from 'next/server';
import { encryptSecret, maskSecret } from '@rasayani/shared/cryptoVault';
import {
  INTEGRATION_KEY_MAP,
  SaveGeminiValuesSchema,
  SaveIntegrationRequestSchema,
  SaveMetaValuesSchema,
  SaveOptionalValuesSchema,
  SaveStaffGroupsSchema,
  invalidateIntegrationCache,
} from '@rasayani/shared/integrations';
import {
  buildIntegrationsPayload,
  verifyAdminPin,
} from '@/lib/integrationsApi';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const pinErr = verifyAdminPin(request);
  if (pinErr) return pinErr;

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured.' },
      { status: 503 }
    );
  }

  try {
    const rawBody = await request.json();
    const reqParsed = SaveIntegrationRequestSchema.safeParse(rawBody);
    if (!reqParsed.success) {
      return NextResponse.json(
        { error: reqParsed.error.issues[0]?.message ?? 'Invalid request payload' },
        { status: 400 }
      );
    }

    const orgId = reqParsed.data.orgId?.trim() || getOrgId();
    const { provider, values, updatedBy } = reqParsed.data;
    const supabase = createServerSupabaseClient();
    const nowIso = new Date().toISOString();
    const updatedKeys: string[] = [];

    if (provider === 'staff_groups') {
      const parsed = SaveStaffGroupsSchema.safeParse(values);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? 'Invalid WhatsApp JID format' },
          { status: 400 }
        );
      }

      const updatePatch: Record<string, unknown> = { updated_at: nowIso };
      if (parsed.data.ops_group_jids !== undefined) {
        updatePatch.ops_group_jids = parsed.data.ops_group_jids.filter(Boolean);
        updatedKeys.push('ops_group_jids');
      }
      if (parsed.data.owner_group_jid !== undefined) {
        updatePatch.owner_group_jid = parsed.data.owner_group_jid || null;
        updatedKeys.push('owner_group_jid');
      }
      if (parsed.data.admin_alert_jid !== undefined) {
        updatePatch.admin_alert_jid = parsed.data.admin_alert_jid || null;
        updatedKeys.push('admin_alert_jid');
      }
      if (parsed.data.assistant_jid !== undefined) {
        updatePatch.assistant_jid = parsed.data.assistant_jid || null;
        updatedKeys.push('assistant_jid');
      }

      const { error } = await supabase
        .from('organizations')
        .update(updatePatch)
        .eq('id', orgId);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
    } else {
      // Secret providers: validate strictly against provider schema
      const schema =
        provider === 'meta_whatsapp'
          ? SaveMetaValuesSchema
          : provider === 'gemini_ai'
            ? SaveGeminiValuesSchema
            : SaveOptionalValuesSchema;

      const parsed = schema.safeParse(values);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? 'Invalid configuration values' },
          { status: 400 }
        );
      }

      const rowsToUpsert: Array<Record<string, unknown>> = [];
      for (const [key, rawVal] of Object.entries(parsed.data)) {
        if (typeof rawVal !== 'string') continue;
        const trimmed = rawVal.trim();
        // NEVER wipe an existing secret when an empty string is submitted
        if (!trimmed) continue;

        const def = INTEGRATION_KEY_MAP.get(key);
        if (!def || def.provider !== provider) continue;

        rowsToUpsert.push({
          org_id: orgId,
          provider,
          secret_key: key,
          encrypted_value: encryptSecret(trimmed),
          masked_preview: def.isSecret ? maskSecret(trimmed) : trimmed,
          is_secret: def.isSecret,
          last_test_status: 'untested',
          last_test_message: null,
          last_tested_at: null,
          updated_by: updatedBy?.trim() || 'dashboard_operator',
          updated_at: nowIso,
        });
        updatedKeys.push(key);
      }

      if (rowsToUpsert.length > 0) {
        const { error } = await supabase
          .from('integration_secrets')
          .upsert(rowsToUpsert, { onConflict: 'org_id,secret_key' });

        if (error) {
          const isMissing =
            error.code === '42P01' ||
            error.code === 'PGRST205' ||
            /integration_secrets/i.test(error.message);
          return NextResponse.json(
            {
              error: isMissing
                ? 'Table integration_secrets is missing. Run migration 009_update4_integration_vault.sql in Supabase first.'
                : error.message,
            },
            { status: isMissing ? 503 : 500 }
          );
        }
      }
    }

    invalidateIntegrationCache(orgId);

    // Audit log — strictly key names only, ZERO secret values
    if (updatedKeys.length > 0) {
      await supabase.from('audit_logs').insert({
        org_id: orgId,
        record_id: null,
        action: 'integration_updated',
        actor_type: 'web_user',
        actor_identifier: updatedBy?.trim() || 'dashboard_operator',
        new_state: { provider, updated_keys: updatedKeys },
        reason: `Updated ${provider} configuration (${updatedKeys.join(', ')})`,
      });
    }

    const payload = await buildIntegrationsPayload(orgId);
    return NextResponse.json({ ok: true, updatedKeys, ...payload }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
