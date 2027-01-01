import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { WebhookEndpoint } from '@rasayani/shared/types';
import { authenticateV1Request } from '@/app/api/v1/auth';

function maskSecret(secret: string): string {
  if (!secret || secret.length <= 8) return 'whsec_****';
  return `whsec_****${secret.slice(-4)}`;
}

function isValidTargetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateV1Request(request, 'webhooks:write');
    if (!auth.ok) return auth.response;

    const { supabase, org } = auth;
    const { data, error } = await supabase
      .from('webhook_endpoints')
      .select('*')
      .eq('org_id', org.id)
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const webhooks = ((data ?? []) as WebhookEndpoint[]).map((w) => ({
      ...w,
      signing_secret: maskSecret(w.signing_secret),
    }));

    return NextResponse.json({ webhooks }, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateV1Request(request, 'webhooks:write');
    if (!auth.ok) return auth.response;

    const body = (await request.json()) as {
      name?: string;
      target_url?: string;
      event_filters?: string[];
    };

    const name = body.name?.trim();
    const targetUrl = body.target_url?.trim();
    if (!name || !targetUrl) {
      return NextResponse.json(
        { error: 'name and target_url are required.' },
        { status: 400 }
      );
    }

    if (!isValidTargetUrl(targetUrl)) {
      return NextResponse.json(
        {
          error:
            'target_url must use https:// (or http://localhost / http://127.0.0.1 for local testing).',
        },
        { status: 400 }
      );
    }

    const eventFilters =
      Array.isArray(body.event_filters) && body.event_filters.length > 0
        ? body.event_filters.map((f) => f.trim()).filter(Boolean)
        : ['payment.*', 'booking.*', 'task.*', 'stock.*'];

    const signingSecret = `whsec_${randomBytes(16).toString('hex')}`;
    const { supabase, org } = auth;

    const { data, error } = await supabase
      .from('webhook_endpoints')
      .insert({
        org_id: org.id,
        name,
        target_url: targetUrl,
        signing_secret: signingSecret,
        event_filters: eventFilters,
        is_active: true,
      })
      .select('*')
      .single();

    if (error || !data) {
      return NextResponse.json(
        { error: error?.message ?? 'Failed to register webhook.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { webhook: data as WebhookEndpoint },
      { status: 201 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
