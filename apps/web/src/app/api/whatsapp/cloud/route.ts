import { NextResponse } from 'next/server';
import {
  parseMetaWebhookPayload,
  verifyMetaSignature,
} from '@rasayani/receptionist';
import {
  getReceptionistOrchestratorAsync,
  getResolvedMetaAndGeminiConfig,
} from '@/lib/receptionist';
import { getOrgId, isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/**
 * Meta WhatsApp Business Cloud API webhook verification handshake.
 * Resolves META_WA_VERIFY_TOKEN live from the encrypted vault (or process.env fallback).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge');

  const orgId = getOrgId();
  const { values } = await getResolvedMetaAndGeminiConfig(orgId);
  const expectedToken = (values.META_WA_VERIFY_TOKEN ?? '').trim();

  if (!expectedToken) {
    return NextResponse.json(
      { error: 'META_WA_VERIFY_TOKEN is not configured' },
      { status: 503 }
    );
  }

  if (mode === 'subscribe' && token === expectedToken && challenge !== null) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
  }

  return NextResponse.json({ error: 'Verification failed' }, { status: 403 });
}

/**
 * Official Meta WhatsApp Business Cloud API inbound webhook receiver.
 * Verifies X-Hub-Signature-256 with META_APP_SECRET resolved live from the vault.
 */
export async function POST(request: Request) {
  const orgId = getOrgId();
  const { values } = await getResolvedMetaAndGeminiConfig(orgId);
  const appSecret = (
    values.META_APP_SECRET ??
    process.env.META_WA_APP_SECRET ??
    ''
  ).trim();

  if (!appSecret) {
    return NextResponse.json(
      { error: 'META_APP_SECRET is not configured' },
      { status: 503 }
    );
  }

  const rawBody = await request.text();
  const signature = request.headers.get('x-hub-signature-256');

  if (!verifyMetaSignature(rawBody, appSecret, signature)) {
    return NextResponse.json(
      { error: 'Invalid Meta webhook signature' },
      { status: 401 }
    );
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { ok: true, skipped: 'supabase_not_configured' },
      { status: 200 }
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  try {
    const { inboundMessages, echoMessages } = parseMetaWebhookPayload(payload);
    const orchestrator = await getReceptionistOrchestratorAsync(orgId);

    for (const echo of echoMessages) {
      await orchestrator.handleHumanEcho(orgId, echo);
    }

    const results = [];
    for (const msg of inboundMessages) {
      const res = await orchestrator.handleInboundMessage(orgId, msg);
      results.push({ wa_message_id: msg.wa_message_id, ...res });
    }

    return NextResponse.json(
      {
        ok: true,
        echoes_processed: echoMessages.length,
        messages_processed: inboundMessages.length,
        results,
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected webhook error';
    console.error('[whatsapp/cloud] error:', message);
    return NextResponse.json(
      {
        ok: true,
        error:
          process.env.NODE_ENV === 'production'
            ? 'Webhook event recorded with an internal warning.'
            : message,
      },
      { status: 200 }
    );
  }
}
