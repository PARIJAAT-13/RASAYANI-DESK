import type { Logger } from 'pino';
import { formatIST } from '@rasayani/shared/parser';
import {
  extractFirstName,
  sanitizeForStaffGroup,
} from '@rasayani/shared/privacy';
import type { DomainEvent, LedgerRecord, Organization } from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DlqWorker } from '../reliability/dlqWorker.js';
import type { ReminderEngine } from '../reminders/reminderEngine.js';
import { evaluateLoopGuard } from '../whatsapp/loopGuard.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { DomainEventBus } from './eventBus.js';

export interface RoutingEngineDeps {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  dlqWorker: DlqWorker;
  reminderEngine?: ReminderEngine;
  eventBus?: DomainEventBus;
  logger: Logger;
  botReplyPrefix?: string;
}

const KNOWN_THERAPIES = [
  'Abhyanga',
  'Shirodhara',
  'Panchakarma',
  'Basti',
  'Nasya',
  'Virechana',
  'Consultation',
];

export function extractPatientFirstName(partyName: string | null): string {
  return extractFirstName(partyName);
}

function extractTherapyLabel(record: LedgerRecord): string {
  const haystack = `${record.description} ${String(record.metadata?.notes ?? '')}`;
  for (const t of KNOWN_THERAPIES) {
    if (new RegExp(`\\b${t}\\b`, 'i').test(haystack)) {
      return t;
    }
  }
  return record.description;
}

function extractSlotOrRoom(record: LedgerRecord): string {
  const parts: string[] = [];
  if (record.due_at) {
    parts.push(formatIST(record.due_at));
  }
  const roomMatch = record.description.match(/\b(?:room|rm)\s*#?\s*([A-Za-z0-9-]+)\b/i);
  if (roomMatch) {
    parts.push(`Room ${roomMatch[1]}`);
  }
  return parts.length > 0 ? parts.join(' • ') : 'Schedule TBD';
}

export class RoutingEngine {
  private readonly botReplyPrefix: string;

  constructor(private readonly deps: RoutingEngineDeps) {
    this.botReplyPrefix = deps.botReplyPrefix ?? '[Rasayani Desk]';
  }

  async handleEvent(event: DomainEvent): Promise<void> {
    const { repo, dlqWorker, logger } = this.deps;

    // slaWatchdog handles outbound dispatch for task.sla_breached directly;
    // stock.low is emitted by RoutingEngine itself for webhook subscribers.
    if (event.type === 'task.sla_breached' || event.type === 'stock.low') {
      return;
    }

    if (event.isBotGenerated) {
      logger.debug({ eventType: event.type }, 'RoutingEngine ignored bot-generated event');
      return;
    }

    try {
      const org = await repo.getOrganization(event.orgId);

      // Loop prevention guard for [RD] or assistant_jid origin
      const loopCheck = evaluateLoopGuard({
        fromMe: false,
        senderJid: event.senderJid ?? null,
        assistantJid: org.assistant_jid,
        text: event.rawText ?? null,
        botReplyPrefix: this.botReplyPrefix,
      });

      if (loopCheck.shouldIgnore) {
        logger.debug(
          { eventType: event.type, reason: loopCheck.reason },
          'RoutingEngine loop guard blocked event'
        );
        return;
      }

      if (!org.modules?.cross_group) {
        logger.debug(
          { orgId: org.id, eventType: event.type },
          'Cross-group routing skipped (org.modules.cross_group is false)'
        );
        return;
      }

      // Update 5: Auto-create 1h therapy prep + next-day check-in reminders on booking.confirmed
      if (event.type === 'booking.confirmed' && this.deps.reminderEngine) {
        const targetJid = event.sourceGroupJid ?? org.ops_group_jids[0] ?? org.owner_group_jid;
        if (targetJid) {
          await this.deps.reminderEngine
            .createAutoBookingReminders(org, event.record, targetJid)
            .catch(() => undefined);
        }
      }

      const rules = await repo.getActiveRoutingRules(org.id, event.type);
      for (const rule of rules) {
        if (rule.action_type === 'post_therapy_checklist' && event.type === 'booking.confirmed') {
          await this.runPostTherapyChecklist(org, rule.target_group_jid, event);
        } else if (
          rule.action_type === 'deduct_pharmacy_stock' &&
          event.type === 'session.completed'
        ) {
          await this.runDeductPharmacyStock(org, rule.target_group_jid, event);
        } else if (
          rule.action_type === 'batch_for_owner_digest' &&
          event.type === 'payment.logged'
        ) {
          await repo.logStateMachineEvent({
            org_id: org.id,
            event_type: event.type,
            source_group_jid: event.sourceGroupJid,
            target_group_jid: null,
            record_id: event.record.id,
            short_code: event.record.short_code,
            status: 'batched_for_digest',
            details: {
              amount_inr: event.record.amount_inr,
              reason: 'Batched silently for 9 PM Owner Digest',
            },
          });
        }
      }
    } catch (err) {
      logger.error({ err, eventType: event.type, orgId: event.orgId }, 'RoutingEngine failed');
      await repo
        .logStateMachineEvent({
          org_id: event.orgId,
          event_type: event.type,
          source_group_jid: event.sourceGroupJid,
          target_group_jid: null,
          record_id: event.record.id,
          short_code: event.record.short_code,
          status: 'failed',
          details: { error: err instanceof Error ? err.message : String(err) },
        })
        .catch(() => {});

      await dlqWorker
        .enqueue(
          event.orgId,
          'db_write',
          { kind: 'cross_group_routing', event },
          err
        )
        .catch(() => {});
    }
  }

  private async runPostTherapyChecklist(
    org: Organization,
    targetGroupJid: string | null,
    event: Extract<DomainEvent, { type: 'booking.confirmed' }>
  ): Promise<void> {
    const { repo, outboundQueue } = this.deps;
    const { record } = event;

    if (!targetGroupJid) {
      await repo.logStateMachineEvent({
        org_id: org.id,
        event_type: event.type,
        source_group_jid: event.sourceGroupJid,
        target_group_jid: null,
        record_id: record.id,
        short_code: record.short_code,
        status: 'skipped_no_target',
        details: { action_type: 'post_therapy_checklist' },
      });
      return;
    }

    const firstName = extractPatientFirstName(record.party_name);
    const therapyLabel = extractTherapyLabel(record);
    const slotOrRoom = extractSlotOrRoom(record);

    const text = sanitizeForStaffGroup(
      [
        `[RD] 🌿 New Therapy Checklist (${record.short_code})`,
        `• Patient: ${firstName}`,
        `• Therapy: ${therapyLabel}`,
        `• Slot / Room: ${slotOrRoom}`,
        'Reply ✅ when session is completed.',
      ].join('\n')
    );

    outboundQueue.enqueue({
      orgId: org.id,
      chatJid: targetGroupJid,
      text,
    });

    await repo.logStateMachineEvent({
      org_id: org.id,
      event_type: event.type,
      source_group_jid: event.sourceGroupJid,
      target_group_jid: targetGroupJid,
      record_id: record.id,
      short_code: record.short_code,
      status: 'dispatched',
      details: { action_type: 'post_therapy_checklist', first_name: firstName },
    });
  }

  private async runDeductPharmacyStock(
    org: Organization,
    targetGroupJid: string | null,
    event: Extract<DomainEvent, { type: 'session.completed' }>
  ): Promise<void> {
    const { repo, outboundQueue } = this.deps;
    const { record } = event;

    const consumables = await repo.getTherapyConsumablesWithItems(org.id);
    const haystack = [
      record.description,
      record.party_name,
      typeof record.metadata?.notes === 'string' ? record.metadata.notes : null,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    const matched = consumables.filter((c) =>
      haystack.includes(c.therapy_keyword.trim().toLowerCase())
    );

    if (matched.length === 0) {
      return;
    }

    const alertTarget =
      targetGroupJid ?? org.owner_group_jid ?? org.admin_alert_jid ?? null;

    for (const mapping of matched) {
      const item = mapping.inventory_item;
      if (!item) continue;

      const prevStock = Number(item.current_stock);
      const nextStock = Math.max(
        0,
        Math.round((prevStock - Number(mapping.qty_per_session)) * 100) / 100
      );

      await repo.updateInventoryStock(item.id, org.id, nextStock, {
        actorType: 'system_dlq',
        actorIdentifier: 'cross_group_state_machine',
        actorRole: 'system',
        recordId: record.id,
        reason: `Auto-deducted ${mapping.qty_per_session} ${item.unit} for ${record.short_code} (${mapping.therapy_keyword})`,
      });
      item.current_stock = nextStock;

      const isLowStock = nextStock <= Number(item.low_stock_threshold);

      if (isLowStock && alertTarget) {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: alertTarget,
          text: sanitizeForStaffGroup(
            `[RD] 📦 Low Stock Alert: ${item.name} is at ${nextStock} ${item.unit} (Threshold: ${item.low_stock_threshold} ${item.unit}) — triggered by ${record.short_code}`
          ),
        });
      }

      if (isLowStock && this.deps.eventBus) {
        await this.deps.eventBus.emit({
          type: 'stock.low',
          orgId: org.id,
          record,
          sourceGroupJid: event.sourceGroupJid,
          inventoryItem: { ...item },
          previousStock: prevStock,
          newStock: nextStock,
        });
      }

      await repo.logStateMachineEvent({
        org_id: org.id,
        event_type: event.type,
        source_group_jid: event.sourceGroupJid,
        target_group_jid: isLowStock ? alertTarget : null,
        record_id: record.id,
        short_code: record.short_code,
        status: isLowStock && !alertTarget ? 'skipped_no_target' : 'dispatched',
        details: {
          action_type: 'deduct_pharmacy_stock',
          sku: item.sku,
          deducted_qty: mapping.qty_per_session,
          previous_stock: prevStock,
          new_stock: nextStock,
          low_stock_alert: isLowStock,
        },
      });
    }
  }
}
