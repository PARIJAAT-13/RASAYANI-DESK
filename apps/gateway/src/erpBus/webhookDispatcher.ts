import type { Logger } from 'pino';
import type {
  DomainEvent,
  WebhookDelivery,
  WebhookEndpoint,
} from '@rasayani/shared/types';
import {
  buildWebhookEnvelope,
  matchesEventFilter,
  signWebhookPayload,
} from '@rasayani/shared/webhooks';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DlqWorker } from '../reliability/dlqWorker.js';
import {
  onDomainEventForWebhooks,
  type DomainEventBus,
} from '../stateMachine/eventBus.js';

export type FetchLike = (
  url: string,
  init: RequestInit
) => Promise<{ status: number; ok: boolean; text: () => Promise<string> }>;

export interface WebhookDispatcherOptions {
  repo: SupabaseRepo;
  dlqWorker: DlqWorker;
  logger: Logger;
  fetchFn?: FetchLike;
  sleepFn?: (ms: number) => Promise<void>;
  retryDelaysMs?: number[];
  timeoutMs?: number;
}

const DEFAULT_RETRY_DELAYS_MS = [500, 1500, 4500];

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WebhookDispatcher {
  private readonly fetchFn: FetchLike;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly retryDelaysMs: number[];
  private readonly timeoutMs: number;

  constructor(private readonly options: WebhookDispatcherOptions) {
    this.fetchFn = options.fetchFn ?? (fetch as unknown as FetchLike);
    this.sleepFn = options.sleepFn ?? defaultSleep;
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  subscribeToBus(bus: DomainEventBus): () => void {
    return onDomainEventForWebhooks(bus, async (event) => {
      await this.handleDomainEvent(event);
    });
  }

  async handleDomainEvent(event: DomainEvent): Promise<WebhookDelivery[]> {
    const { repo, logger } = this.options;
    const deliveries: WebhookDelivery[] = [];

    const org = await repo.getOrganization(event.orgId);
    if (!org.modules?.erp_bus) {
      logger.debug(
        { orgId: org.id, eventType: event.type },
        'WebhookDispatcher skipped (org.modules.erp_bus is false)'
      );
      return deliveries;
    }

    const endpoints = await repo.getActiveWebhookEndpoints(org.id);
    const matching = endpoints.filter((ep) =>
      matchesEventFilter(event.type, ep.event_filters)
    );

    if (matching.length === 0) {
      return deliveries;
    }

    let extraData: Record<string, unknown> | undefined;
    if (event.type === 'stock.low') {
      extraData = {
        sku: event.inventoryItem.sku,
        item_name: event.inventoryItem.name,
        unit: event.inventoryItem.unit,
        previous_stock: event.previousStock,
        new_stock: event.newStock,
        low_stock_threshold: event.inventoryItem.low_stock_threshold,
      };
    } else if (event.type === 'task.sla_breached') {
      extraData = { age_minutes: event.ageMinutes };
    }

    const envelope = buildWebhookEnvelope({
      eventType: event.type,
      orgId: org.id,
      groupId: event.sourceGroupJid,
      record: event.record,
      extraData,
    });

    const rawBody = JSON.stringify(envelope);

    for (const endpoint of matching) {
      const delivery = await this.deliverWithRetry(
        org.id,
        endpoint,
        envelope.event_id,
        envelope.event_type,
        envelope as unknown as Record<string, unknown>,
        rawBody
      );
      if (delivery) {
        deliveries.push(delivery);
      }
    }

    return deliveries;
  }

  private async deliverWithRetry(
    orgId: string,
    endpoint: WebhookEndpoint,
    eventId: string,
    eventType: string,
    payload: Record<string, unknown>,
    rawBody: string
  ): Promise<WebhookDelivery | null> {
    const { repo, dlqWorker, logger } = this.options;
    const signature = signWebhookPayload(rawBody, endpoint.signing_secret);
    const maxAttempts = this.retryDelaysMs.length;

    let lastHttpStatus: number | null = null;
    let lastSnippet = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(endpoint.target_url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Rasayani-Signature': signature,
            'X-Rasayani-Event': eventType,
            'X-Rasayani-Event-Id': eventId,
          },
          body: rawBody,
          signal: controller.signal,
        });
        clearTimeout(timer);

        lastHttpStatus = res.status;
        const bodyText = await res.text().catch(() => '');
        lastSnippet = bodyText.slice(0, 300);

        if (res.ok) {
          return await repo.recordWebhookDelivery({
            org_id: orgId,
            webhook_endpoint_id: endpoint.id,
            event_id: eventId,
            event_type: eventType,
            payload,
            signature,
            http_status: res.status,
            response_snippet: lastSnippet || 'OK',
            attempt_count: attempt,
            status: 'delivered',
          });
        }
      } catch (err) {
        clearTimeout(timer);
        lastHttpStatus = null;
        lastSnippet = (err instanceof Error ? err.message : String(err)).slice(
          0,
          300
        );
      }

      const isLast = attempt === maxAttempts;
      if (!isLast) {
        await repo
          .recordWebhookDelivery({
            org_id: orgId,
            webhook_endpoint_id: endpoint.id,
            event_id: eventId,
            event_type: eventType,
            payload,
            signature,
            http_status: lastHttpStatus,
            response_snippet: lastSnippet,
            attempt_count: attempt,
            status: 'retrying',
          })
          .catch(() => {});

        const delayMs = this.retryDelaysMs[attempt - 1] ?? 1000;
        await this.sleepFn(delayMs);
      }
    }

    logger.error(
      {
        orgId,
        endpointId: endpoint.id,
        eventId,
        eventType,
        httpStatus: lastHttpStatus,
      },
      'Webhook delivery failed after 3 attempts'
    );

    const failedDelivery = await repo.recordWebhookDelivery({
      org_id: orgId,
      webhook_endpoint_id: endpoint.id,
      event_id: eventId,
      event_type: eventType,
      payload,
      signature,
      http_status: lastHttpStatus,
      response_snippet: lastSnippet || 'Max retries exhausted',
      attempt_count: maxAttempts,
      status: 'failed',
    });

    await dlqWorker
      .enqueue(
        orgId,
        'db_write',
        {
          kind: 'webhook_delivery_failed',
          endpointId: endpoint.id,
          eventId,
          eventType,
        },
        new Error(`Webhook ${endpoint.target_url} failed (${lastHttpStatus ?? lastSnippet})`)
      )
      .catch(() => {});

    return failedDelivery;
  }
}
