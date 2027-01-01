import type { Logger } from 'pino';
import type { FailedEvent, FailedEventType } from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';

export const DLQ_BACKOFF_MS = [5_000, 15_000, 45_000] as const;

export function computeBackoffMs(retryCount: number): number {
  const index = Math.min(Math.max(0, retryCount), DLQ_BACKOFF_MS.length - 1);
  return DLQ_BACKOFF_MS[index];
}

export type DlqReplayHandler = (
  event: FailedEvent
) => Promise<void>;

export interface DlqWorkerOptions {
  repo: SupabaseRepo;
  logger: Logger;
  pollIntervalMs: number;
  handlers: Partial<Record<FailedEventType, DlqReplayHandler>>;
}

/**
 * Dead-Letter Queue worker:
 * - Persists failed events to `failed_events`
 * - Retries up to 3 times with exponential backoff: 5s -> 15s -> 45s
 * - Marks events `dead` after 3 failed retries
 */
export class DlqWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly options: DlqWorkerOptions) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.processDueEvents();
    }, this.options.pollIntervalMs);
    this.options.logger.info(
      { pollIntervalMs: this.options.pollIntervalMs },
      'DLQ worker started'
    );
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async enqueue(
    orgId: string,
    eventType: FailedEventType,
    payload: Record<string, unknown>,
    error: unknown
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    await this.options.repo.enqueueFailedEvent(
      orgId,
      eventType,
      payload,
      message,
      DLQ_BACKOFF_MS.length
    );
  }

  async processDueEvents(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let processedCount = 0;

    try {
      const dueEvents = await this.options.repo.fetchDueFailedEvents(10);
      for (const evt of dueEvents) {
        const claimed = await this.options.repo.markFailedEventProcessing(
          evt.id
        );
        if (!claimed) continue;

        processedCount += 1;
        const handler = this.options.handlers[evt.event_type];

        if (!handler) {
          await this.options.repo.markFailedEventDead(
            evt.id,
            evt.retry_count,
            `No DLQ replay handler registered for event_type=${evt.event_type}`
          );
          continue;
        }

        try {
          await handler(evt);
          await this.options.repo.markFailedEventResolved(evt.id);
          this.options.logger.info(
            { failedEventId: evt.id, eventType: evt.event_type },
            'DLQ event replayed and resolved'
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const nextRetryCount = evt.retry_count + 1;

          if (nextRetryCount >= evt.max_retries) {
            await this.options.repo.markFailedEventDead(
              evt.id,
              nextRetryCount,
              message
            );
            this.options.logger.error(
              {
                failedEventId: evt.id,
                eventType: evt.event_type,
                retryCount: nextRetryCount,
                err: message,
              },
              'DLQ event exhausted 3 retries and marked dead'
            );
          } else {
            const backoffMs = computeBackoffMs(nextRetryCount);
            const nextRetryAtIso = new Date(
              Date.now() + backoffMs
            ).toISOString();
            await this.options.repo.scheduleFailedEventRetry(
              evt.id,
              nextRetryCount,
              nextRetryAtIso,
              message
            );
            this.options.logger.warn(
              {
                failedEventId: evt.id,
                eventType: evt.event_type,
                nextRetryCount,
                backoffMs,
              },
              'DLQ event scheduled for retry'
            );
          }
        }
      }
    } catch (err) {
      this.options.logger.error({ err }, 'DLQ poll cycle failed');
    } finally {
      this.running = false;
    }

    return processedCount;
  }
}
