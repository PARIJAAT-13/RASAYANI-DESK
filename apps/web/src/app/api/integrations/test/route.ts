import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  resolveIntegrationConfig,
  type IntegrationDbLike,
} from '@rasayani/shared/integrations';
import {
  checkMigrationStatus,
  verifyAdminPin,
} from '@/lib/integrationsApi';
import {
  createServerSupabaseClient,
  getOrgId,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const TestRequestSchema = z.object({
  orgId: z.string().trim().min(1).optional(),
  provider: z.enum([
    'meta_whatsapp',
    'gemini_ai',
    'staff_groups',
    'supabase',
    'voice_clone',
  ]),
});

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 8000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function persistTestResult(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  orgId: string,
  provider: 'meta_whatsapp' | 'gemini_ai',
  status: 'connected' | 'error',
  message: string,
  testedAt: string
) {
  await supabase
    .from('integration_secrets')
    .update({
      last_test_status: status,
      last_test_message: message.slice(0, 300),
      last_tested_at: testedAt,
    })
    .eq('org_id', orgId)
    .eq('provider', provider);
}

export async function POST(request: Request) {
  const pinErr = verifyAdminPin(request);
  if (pinErr) return pinErr;

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        status: 'error',
        message: 'Supabase is not configured in environment.',
        testedAt: new Date().toISOString(),
      },
      { status: 503 }
    );
  }

  try {
    const rawBody = await request.json();
    const parsed = TestRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? 'Invalid test request' },
        { status: 400 }
      );
    }

    const orgId = parsed.data.orgId?.trim() || getOrgId();
    const { provider } = parsed.data;
    const supabase = createServerSupabaseClient();
    const testedAt = new Date().toISOString();

    let ok = false;
    let message = '';
    let details: Record<string, unknown> | undefined;

    if (provider === 'meta_whatsapp') {
      const resolved = await resolveIntegrationConfig(
        orgId,
        supabase as unknown as IntegrationDbLike,
        { forceRefresh: true }
      );
      const phoneId = resolved.values.META_WA_PHONE_NUMBER_ID;
      const accessToken = resolved.values.META_WA_ACCESS_TOKEN;
      const version = resolved.values.META_GRAPH_API_VERSION || 'v21.0';
      const verifyToken = resolved.values.META_WA_VERIFY_TOKEN;
      const appSecret = resolved.values.META_APP_SECRET;

      if (!phoneId || !accessToken) {
        message = 'Missing Phone Number ID or Permanent Access Token.';
      } else {
        try {
          const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(phoneId)}?fields=display_phone_number,verified_name,quality_rating`;
          const res = await fetchWithTimeout(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const data = (await res.json().catch(() => ({}))) as {
            display_phone_number?: string;
            verified_name?: string;
            quality_rating?: string;
            error?: { message?: string };
          };

          if (!res.ok) {
            message =
              data.error?.message ??
              `Meta Graph API responded with HTTP ${res.status}.`;
          } else {
            const missingWebhookFields: string[] = [];
            if (!verifyToken) missingWebhookFields.push('META_WA_VERIFY_TOKEN');
            if (!appSecret) missingWebhookFields.push('META_APP_SECRET');

            ok = missingWebhookFields.length === 0;
            details = {
              display_phone_number: data.display_phone_number ?? null,
              verified_name: data.verified_name ?? null,
              quality_rating: data.quality_rating ?? null,
              missingWebhookFields,
            };

            const baseLabel = [
              data.verified_name,
              data.display_phone_number,
              data.quality_rating ? `Quality: ${data.quality_rating}` : null,
            ]
              .filter(Boolean)
              .join(' • ');

            message = ok
              ? `Connected • ${baseLabel || phoneId}`
              : `Meta token valid (${baseLabel || phoneId}), but still missing: ${missingWebhookFields.join(', ')}.`;
          }
        } catch (err) {
          message =
            err instanceof Error && err.name === 'AbortError'
              ? 'Meta Graph API request timed out (8s).'
              : `Network error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }

      await persistTestResult(
        supabase,
        orgId,
        'meta_whatsapp',
        ok ? 'connected' : 'error',
        message,
        testedAt
      );
    } else if (provider === 'gemini_ai') {
      const resolved = await resolveIntegrationConfig(
        orgId,
        supabase as unknown as IntegrationDbLike,
        { forceRefresh: true }
      );
      const apiKey = resolved.values.GEMINI_API_KEY;
      const model = resolved.values.GEMINI_MODEL || 'gemini-2.5-flash';

      if (!apiKey) {
        message = 'GEMINI_API_KEY is missing.';
      } else {
        const started = Date.now();
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
          const res = await fetchWithTimeout(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: 'Reply with OK' }] }],
              generationConfig: { maxOutputTokens: 8, temperature: 0 },
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            error?: { message?: string };
          };
          const latencyMs = Date.now() - started;

          if (!res.ok) {
            message =
              data.error?.message ?? `Gemini API responded with HTTP ${res.status}.`;
          } else {
            ok = true;
            details = { model, latencyMs };
            message = `Connected • ${model} • ${latencyMs}ms`;
          }
        } catch (err) {
          message =
            err instanceof Error && err.name === 'AbortError'
              ? 'Gemini API request timed out (8s).'
              : `Network error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }

      await persistTestResult(
        supabase,
        orgId,
        'gemini_ai',
        ok ? 'connected' : 'error',
        message,
        testedAt
      );
    } else if (provider === 'staff_groups') {
      const { data: orgRow, error } = await supabase
        .from('organizations')
        .select('ops_group_jids, owner_group_jid')
        .eq('id', orgId)
        .maybeSingle();

      if (error || !orgRow) {
        message = error?.message ?? 'Organization row not found.';
      } else {
        const opsJids = Array.isArray(orgRow.ops_group_jids)
          ? (orgRow.ops_group_jids as string[]).filter(Boolean)
          : [];
        const ownerJid =
          typeof orgRow.owner_group_jid === 'string' && orgRow.owner_group_jid.trim()
            ? orgRow.owner_group_jid.trim()
            : null;
        const primary = opsJids[0] ?? ownerJid;

        if (!primary) {
          message = 'No Ops Group JID or Owner Group JID configured yet.';
        } else if (!/@g\.us$/.test(primary)) {
          message = `Invalid group JID "${primary}" — expected format ending in @g.us.`;
        } else {
          const { error: queueErr } = await supabase
            .from('outbound_api_requests')
            .select('id')
            .limit(1);
          ok = !queueErr;
          message = ok
            ? `Verified • Primary group ${primary} & outbound queue reachable`
            : `Group JID valid, but outbound_api_requests check failed: ${queueErr?.message}`;
          details = { primaryGroupJid: primary, opsCount: opsJids.length };
        }
      }
    } else if (provider === 'supabase') {
      const health = await checkMigrationStatus(supabase, orgId);
      const pending = Object.entries(health.migrations)
        .filter(([, applied]) => !applied)
        .map(([k]) => k);
      ok = health.supabaseConnected && pending.length === 0;
      details = health;
      message = ok
        ? 'Connected • All migrations verified'
        : health.supabaseConnected
          ? `Connected • Pending migrations: ${pending.join(', ')}`
          : 'Unable to reach organizations table in Supabase.';
    } else if (provider === 'voice_clone') {
      const resolved = await resolveIntegrationConfig(
        orgId,
        supabase as unknown as IntegrationDbLike,
        { forceRefresh: true }
      );
      const synthUrl =
        resolved.values.VOICE_CLONE_API_URL ||
        'http://127.0.0.1:8020/synthesize';
      const healthUrl = synthUrl.replace(/\/synthesize\/?$/i, '/health');

      try {
        const res = await fetchWithTimeout(
          healthUrl,
          { method: 'GET' },
          5000
        );
        if (res.ok) {
          const info = (await res.json().catch(() => ({}))) as {
            device?: string;
            tts_installed?: boolean;
          };
          ok = true;
          details = { synthUrl, healthUrl, ...info };
          message = `Connected • Local Voice Cloner online (${info.device ?? 'ready'})`;
        } else {
          message = `Voice Clone endpoint responded HTTP ${res.status} (${healthUrl}). Exact Uploaded Clips & Edge Neural TTS still work at ₹0.`;
        }
      } catch {
        message = `Local Voice Cloner offline at ${healthUrl} — Exact Uploaded Clips & Edge Neural TTS fallback remain active at ₹0.`;
      }
    }

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: null,
      action: 'integration_tested',
      actor_type: 'web_user',
      actor_identifier: 'dashboard_operator',
      new_state: { provider, status: ok ? 'connected' : 'error' },
      reason: message.slice(0, 200),
    });

    return NextResponse.json(
      {
        ok,
        status: ok ? 'connected' : 'error',
        message,
        details,
        testedAt,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        status: 'error',
        message: err instanceof Error ? err.message : 'Unexpected server error',
        testedAt: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}
