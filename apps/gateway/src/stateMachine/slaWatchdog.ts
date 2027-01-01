import type { Logger } from 'pino';
import { sanitizeForStaffGroup } from '@rasayani/shared/privacy';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DlqWorker } from '../reliability/dlqWorker.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { DomainEventBus } from './eventBus.js';

export interface SlaWatchdogOptions {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  dlqWorker: DlqWorker;
  eventBus?: DomainEventBus;
  logger: Logger;
  pollIntervalMs?: number;
  nowFn?: () => Date;
}

/**
 * Periodically checks open tasks/bookings/follow-ups exceeding SLA minutes (default 30m)
 * and dispatches idempotent one-time SLA escalations via `sla_escalations`.
 */
export class SlaWatchdog {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly pollIntervalMs: number;
  private readonly nowFn: () => Date;

  constructor(private readonly options: SlaWatchdogOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 60_000;
    this.nowFn = options.nowFn ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.options.logger.info(
      { pollIntervalMs: this.pollIntervalMs },
      'Module 3 SLA Watchdog started'
    );
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(explicitNow?: Date): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let escalatedCount = 0;

    const { repo, outboundQueue, dlqWorker, eventBus, logger } = this.options;

    try {
      const now = explicitNow ?? this.nowFn();
      const rules = await repo.listActiveSlaRules();

      for (const rule of rules) {
        try {
          const org = await repo.getOrganization(rule.org_id);
          if (!org.modules?.cross_group) {
            continue;
          }

          const rawSla = Number(rule.config?.sla_minutes ?? 30);
          const slaMinutes =
            Number.isFinite(rawSla) && rawSla > 0 ? rawSla : 30;

          const cutoffIso = new Date(
            now.getTime() - slaMinutes * 60_000
          ).toISOString();

          const breachedRecords = await repo.findBreachedSlaRecords(
            org.id,
            cutoffIso
          );

          const targetJid =
            rule.target_group_jid ??
            org.owner_group_jid ??
            org.admin_alert_jid ??
            null;

          for (const rec of breachedRecords) {
            const ageMinutes = Math.max(
              slaMinutes,
              Math.floor((now.getTime() - new Date(rec.created_at).getTime()) / 60_000)
            );

            const escalation = await repo.createSlaEscalation({
              org_id: org.id,
              record_id: rec.id,
              short_code: rec.short_code,
              age_minutes: ageMinutes,
              target_jid: targetJid,
            });

            // Idempotency lock: if already escalated, createSlaEscalation returns null
            if (!escalation) continue;

            escalatedCount += 1;

            if (targetJid) {
              const alertText = sanitizeForStaffGroup(
                `[RD] ⏱️ SLA Alert (${rec.short_code}): Open for ${ageMinutes} mins • ${rec.description} (Msg Ref: ${rec.source_wa_message_id ?? 'N/A'})`
              );
              outboundQueue.enqueue({
                orgId: org.id,
                chatJid: targetJid,
                text: alertText,
                onSent: async (sentMessageId) => {
                  if (sentMessageId) {
                    await repo
                      .updateSlaEscalationSentMessageId(
                        escalation.id,
                        sentMessageId
                      )
                      .catch(() => {});
                  }
                },
              });
            }

            await repo.logStateMachineEvent({
              org_id: org.id,
              event_type: 'task.sla_breached',
              source_group_jid: rec.source_chat_jid,
              target_group_jid: targetJid,
              record_id: rec.id,
              short_code: rec.short_code,
              status: targetJid ? 'dispatched' : 'skipped_no_target',
              details: { age_minutes: ageMinutes, sla_minutes: slaMinutes },
            });

            await repo.writeAuditLog({
              org_id: org.id,
              record_id: rec.id,
              action: 'escalate',
              actor_type: 'system_dlq',
              actor_identifier: 'sla_watchdog',
              actor_role: 'system',
              previous_state: { status: rec.status },
              new_state: { escalated_at: escalation.escalated_at, age_minutes: ageMinutes },
              reason: `SLA breached (${ageMinutes}m > ${slaMinutes}m)`,
            });

            if (eventBus) {
              await eventBus.emit({
                type: 'task.sla_breached',
                orgId: org.id,
                record: rec,
                sourceGroupJid: rec.source_chat_jid,
                ageMinutes,
              });
            }
          }
        } catch (orgErr) {
          logger.error(
            { err: orgErr, orgId: rule.org_id },
            'SLA Watchdog org check failed'
          );
          await dlqWorker
            .enqueue(
              rule.org_id,
              'db_write',
              { kind: 'sla_watchdog', orgId: rule.org_id },
              orgErr
            )
            .catch(() => {});
        }
      }
    } catch (err) {
      logger.error({ err }, 'SLA Watchdog tick failed');
    } finally {
      this.running = false;
    }

    return escalatedCount;
  }
}
