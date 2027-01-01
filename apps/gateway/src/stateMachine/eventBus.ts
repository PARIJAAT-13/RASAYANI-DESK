import type { Logger } from 'pino';
import type { DomainEvent, DomainEventType } from '@rasayani/shared/types';

export type { DomainEvent, DomainEventType };

export type DomainEventListener = (event: DomainEvent) => Promise<void> | void;

/**
 * In-process typed DomainEventBus for Module 3 cross-group workflows
 * and clean Module 4 webhook bus subscription.
 */
export class DomainEventBus {
  private readonly listeners = new Set<DomainEventListener>();

  constructor(private readonly logger?: Logger) {}

  subscribe(listener: DomainEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async emit(event: DomainEvent): Promise<void> {
    for (const listener of this.listeners) {
      try {
        await listener(event);
      } catch (err) {
        this.logger?.error(
          { err, eventType: event.type, orgId: event.orgId },
          'DomainEventBus subscriber error'
        );
      }
    }
  }
}

/**
 * Clean single seam for future Module 4 (Outbound Webhooks / External Event Bus).
 */
export function onDomainEventForWebhooks(
  bus: DomainEventBus,
  handler: DomainEventListener
): () => void {
  return bus.subscribe(handler);
}
