import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import type { WebhookDelivery, WebhookEndpoint } from '@rasayani/shared/types';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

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

export async function GET() {
  try {
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const [{ data: endpoints, error: epErr }, { data: deliveries, error: delErr }] =
      await Promise.all([
        supabase
          .from('webhook_endpoints')
          .select('*')
          .eq('org_id', orgId)
          .order('created_at', { ascending: false }),
        supabase
          .from('webhook_deliveries')
          .select('*')
          .eq('org_id', orgId)
          .order('created_at', { ascending: false })
          .limit(25),
      ]);

    if (epErr || delErr) {
      return NextResponse.json(
        { error: epErr?.message ?? delErr?.message ?? 'Query failed' },
        { status: 500 }
      );
    }

    const maskedEndpoints = ((endpoints ?? []) as WebhookEndpoint[]).map((w) => ({
      ...w,
      signing_secret: maskSecret(w.signing_secret),
    }));

    return NextResponse.json(
      {
        webhooks: maskedEndpoints,
        deliveries: (deliveries ?? []) as WebhookDelivery[],
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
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
    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data, error } = await supabase
      .from('webhook_endpoints')
      .insert({
        org_id: orgId,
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
        { error: error?.message ?? 'Failed to create webhook endpoint.' },
        { status: 500 }
      );
    }

    const created = data as WebhookEndpoint;
    return NextResponse.json(
      {
        webhook: {
          ...created,
          signing_secret: maskSecret(created.signing_secret),
        },
        signingSecret: created.signing_secret,
      },
      { status: 201 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const url = new URL(request.url);
    let id = url.searchParams.get('id')?.trim() || '';
    if (!id) {
      try {
        const body = (await request.json()) as { id?: string };
        id = body.id?.trim() || '';
      } catch {
        // Ignore empty body
      }
    }

    if (!id) {
      return NextResponse.json(
        { error: 'Webhook endpoint id is required.' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { error } = await supabase
      .from('webhook_endpoints')
      .delete()
      .eq('id', id)
      .eq('org_id', orgId);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ deleted: true, id }, { status: 200 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
