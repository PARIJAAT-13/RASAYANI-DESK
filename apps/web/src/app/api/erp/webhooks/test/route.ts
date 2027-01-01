import { NextResponse } from 'next/server';
import type {
  LedgerRecord,
  WebhookDelivery,
  WebhookEndpoint,
} from '@rasayani/shared/types';
import {
  buildWebhookEnvelope,
  signWebhookPayload,
} from '@rasayani/shared/webhooks';
import { createServerSupabaseClient, getOrgId } from '@/lib/supabase';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { endpointId?: string };
    const endpointId = body.endpointId?.trim();
    if (!endpointId) {
      return NextResponse.json(
        { error: 'endpointId is required.' },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();
    const orgId = getOrgId();

    const { data: epRow, error: epError } = await supabase
      .from('webhook_endpoints')
      .select('*')
      .eq('id', endpointId)
      .eq('org_id', orgId)
      .maybeSingle();

    if (epError) {
      return NextResponse.json({ error: epError.message }, { status: 500 });
    }
    if (!epRow) {
      return NextResponse.json(
        { error: `Webhook endpoint ${endpointId} not found.` },
        { status: 404 }
      );
    }

    const endpoint = epRow as WebhookEndpoint;
    const pingRecord: LedgerRecord = {
      id: '00000000-0000-0000-0000-000000000000',
      short_code: 'RD-PING',
      org_id: orgId,
      record_type: 'payment',
      status: 'paid',
      amount_inr: 1,
      currency: 'INR',
      party_name: 'Rasayani Webhook Test',
      party_phone: null,
      description: 'Test ping from Developer & ERP Bus',
      category: null,
      due_at: null,
      source_channel: 'web_dashboard',
      source_chat_jid: null,
      source_wa_message_id: null,
      created_by_phone: null,
      created_by_role: null,
      utr_or_ref: null,
      ai_confidence: 1.0,
      transcript: null,
      source_media_type: null,
      payment_mode: 'UPI',
      metadata: {},
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const envelope = buildWebhookEnvelope({
      eventType: 'test.ping',
      orgId,
      groupId: null,
      record: pingRecord,
      triggerMode: 'dashboard_test_ping',
      confidence: 1.0,
    });

    const rawBody = JSON.stringify(envelope);
    const signature = signWebhookPayload(rawBody, endpoint.signing_secret);

    let httpStatus: number | null = null;
    let snippet = '';
    let delivered = false;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);

    try {
      const res = await fetch(endpoint.target_url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Rasayani-Signature': signature,
          'X-Rasayani-Event': envelope.event_type,
          'X-Rasayani-Event-Id': envelope.event_id,
        },
        body: rawBody,
        signal: controller.signal,
      });
      clearTimeout(timer);
      httpStatus = res.status;
      snippet = (await res.text().catch(() => '')).slice(0, 300);
      delivered = res.ok;
    } catch (err) {
      clearTimeout(timer);
      snippet = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    }

    const { data: deliveryRow, error: delErr } = await supabase
      .from('webhook_deliveries')
      .insert({
        org_id: orgId,
        webhook_endpoint_id: endpoint.id,
        event_id: envelope.event_id,
        event_type: envelope.event_type,
        payload: envelope as unknown as Record<string, unknown>,
        signature,
        http_status: httpStatus,
        response_snippet: snippet || (delivered ? 'OK' : 'Request failed'),
        attempt_count: 1,
        status: delivered ? 'delivered' : 'failed',
      })
      .select('*')
      .single();

    if (delErr || !deliveryRow) {
      return NextResponse.json(
        { error: delErr?.message ?? 'Failed to record webhook delivery.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { delivery: deliveryRow as WebhookDelivery },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
