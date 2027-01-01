import { NextResponse } from 'next/server';
import {
  INTEGRATION_KEY_MAP,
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

export async function DELETE(
  request: Request,
  context: { params: Promise<{ key: string }> }
) {
  const pinErr = verifyAdminPin(request);
  if (pinErr) return pinErr;

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase is not configured.' },
      { status: 503 }
    );
  }

  try {
    const { key } = await context.params;
    const def = INTEGRATION_KEY_MAP.get(key);
    if (!def) {
      return NextResponse.json(
        { error: `Unknown integration key: ${key}` },
        { status: 400 }
      );
    }

    const url = new URL(request.url);
    const orgId = url.searchParams.get('orgId')?.trim() || getOrgId();
    const supabase = createServerSupabaseClient();

    const { error } = await supabase
      .from('integration_secrets')
      .delete()
      .eq('org_id', orgId)
      .eq('secret_key', key);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    invalidateIntegrationCache(orgId);

    await supabase.from('audit_logs').insert({
      org_id: orgId,
      record_id: null,
      action: 'integration_deleted',
      actor_type: 'web_user',
      actor_identifier: 'dashboard_operator',
      new_state: { provider: def.provider, reverted_key: key },
      reason: `Reverted ${key} dashboard override back to .env/default`,
    });

    const payload = await buildIntegrationsPayload(orgId);
    return NextResponse.json({ ok: true, revertedKey: key, ...payload }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unexpected server error' },
      { status: 500 }
    );
  }
}
