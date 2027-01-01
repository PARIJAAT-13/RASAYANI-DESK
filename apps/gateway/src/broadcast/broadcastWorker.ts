import type { SupabaseClient } from '@supabase/supabase-js';
import type { Logger } from 'pino';
import { applyQuietHoursIst } from '@rasayani/shared/reminders';
import type {
  BroadcastCampaign,
  BroadcastRecipient,
} from '@rasayani/shared/types';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';

export interface BroadcastWorkerStore {
  getRunningCampaigns(orgId: string): Promise<BroadcastCampaign[]>;
  getQueuedRecipients(
    campaignId: string,
    limit: number
  ): Promise<BroadcastRecipient[]>;
  isContactOptedOut(orgId: string, phoneE164: string): Promise<boolean>;
  countSentToday(campaignId: string, dayStartIso: string): Promise<number>;
  markRecipientStatus(
    recipientId: string,
    status: BroadcastRecipient['status'],
    errorMessage?: string | null
  ): Promise<void>;
  updateCampaignCounters(
    campaignId: string,
    patch: Partial<BroadcastCampaign>
  ): Promise<void>;
  hasQueuedRecipients(campaignId: string): Promise<boolean>;
}

export class SupabaseBroadcastWorkerStore implements BroadcastWorkerStore {
  constructor(private readonly client: SupabaseClient) {}

  async getRunningCampaigns(orgId: string): Promise<BroadcastCampaign[]> {
    const { data, error } = await this.client
      .from('broadcast_campaigns')
      .select('*')
      .eq('org_id', orgId)
      .eq('status', 'running');

    if (error || !data) return [];
    return data as BroadcastCampaign[];
  }

  async getQueuedRecipients(
    campaignId: string,
    limit: number
  ): Promise<BroadcastRecipient[]> {
    const { data, error } = await this.client
      .from('broadcast_recipients')
      .select('*')
      .eq('campaign_id', campaignId)
      .eq('status', 'queued')
      .order('created_at', { ascending: true })
      .limit(limit);

    if (error || !data) return [];
    return data as BroadcastRecipient[];
  }

  async isContactOptedOut(orgId: string, phoneE164: string): Promise<boolean> {
    const digits = phoneE164.replace(/\D/g, '');
    const withPlus = digits ? `+${digits}` : phoneE164;
    const { data } = await this.client
      .from('receptionist_contacts')
      .select('opted_out_broadcast')
      .eq('org_id', orgId)
      .or(`phone_e164.eq.${withPlus},phone_e164.eq.${digits}`)
      .maybeSingle();

    return Boolean(data?.opted_out_broadcast);
  }

  async countSentToday(campaignId: string, dayStartIso: string): Promise<number> {
    const { count } = await this.client
      .from('broadcast_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .eq('status', 'sent')
      .gte('sent_at', dayStartIso);

    return count ?? 0;
  }

  async markRecipientStatus(
    recipientId: string,
    status: BroadcastRecipient['status'],
    errorMessage?: string | null
  ): Promise<void> {
    await this.client
      .from('broadcast_recipients')
      .update({
        status,
        error_message: errorMessage ?? null,
        sent_at: status === 'sent' ? new Date().toISOString() : null,
      })
      .eq('id', recipientId);
  }

  async updateCampaignCounters(
    campaignId: string,
    patch: Partial<BroadcastCampaign>
  ): Promise<void> {
    await this.client
      .from('broadcast_campaigns')
      .update(patch)
      .eq('id', campaignId);
  }

  async hasQueuedRecipients(campaignId: string): Promise<boolean> {
    const { data } = await this.client
      .from('broadcast_recipients')
      .select('id')
      .eq('campaign_id', campaignId)
      .eq('status', 'queued')
      .limit(1);

    return Array.isArray(data) && data.length > 0;
  }
}

export interface BroadcastWorkerDeps {
  store: BroadcastWorkerStore;
  outboundQueue: OutboundQueue;
  orgId: string;
  logger: Logger;
  pollIntervalMs?: number;
  nowFn?: () => Date;
  sendMetaFn?: (phoneE164: string, body: string) => Promise<{ ok: boolean; error?: string }>;
}

/**
 * Safe Anti-Ban Broadcast Worker:
 * - Respects quiet hours (22:00-07:30 IST).
 * - Enforces daily_cap.
 * - Double-checks STOP opt-out right before dispatch.
 * - Spaces sends safely via Baileys OutboundQueue or Meta Cloud sender.
 */
export class BroadcastWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly pollIntervalMs: number;

  constructor(private readonly deps: BroadcastWorkerDeps) {
    this.pollIntervalMs = deps.pollIntervalMs ?? 15_000;
  }

  private now(): Date {
    return this.deps.nowFn ? this.deps.nowFn() : new Date();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.deps.logger.info(
      { pollIntervalMs: this.pollIntervalMs },
      'Update 7 BroadcastWorker started'
    );
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<{
    sent: number;
    skippedOptOut: number;
    failed: number;
    deferredQuietHours: boolean;
  }> {
    const stats = {
      sent: 0,
      skippedOptOut: 0,
      failed: 0,
      deferredQuietHours: false,
    };

    if (this.running) return stats;
    this.running = true;

    try {
      const now = this.now();
      const campaigns = await this.deps.store.getRunningCampaigns(this.deps.orgId);

      for (const camp of campaigns) {
        if (camp.respect_quiet_hours) {
          const quiet = applyQuietHoursIst(now, 'normal', {
            quiet_hours_enabled: true,
            quiet_start_ist: '22:00',
            quiet_end_ist: '07:30',
          });
          if (quiet.deferredByQuietHours) {
            stats.deferredQuietHours = true;
            continue;
          }
        }

        const dayStart = new Date(now.getTime() - 24 * 3600_000).toISOString();
        const sentToday = await this.deps.store.countSentToday(camp.id, dayStart);
        const remainingCap = Math.max(0, camp.daily_cap - sentToday);

        if (remainingCap <= 0) {
          continue;
        }

        // Dispatch up to 5 recipients per tick within daily_cap
        const batch = await this.deps.store.getQueuedRecipients(
          camp.id,
          Math.min(5, remainingCap)
        );

        let sentDelta = 0;
        let optOutDelta = 0;
        let failedDelta = 0;

        for (const recipient of batch) {
          const optedOut = await this.deps.store.isContactOptedOut(
            this.deps.orgId,
            recipient.phone_e164
          );
          if (optedOut) {
            await this.deps.store.markRecipientStatus(
              recipient.id,
              'skipped_opt_out',
              'Contact opted out (STOP)'
            );
            optOutDelta += 1;
            stats.skippedOptOut += 1;
            continue;
          }

          if (camp.channel === 'meta_cloud' && this.deps.sendMetaFn) {
            const res = await this.deps.sendMetaFn(
              recipient.phone_e164,
              recipient.rendered_message
            );
            if (res.ok) {
              await this.deps.store.markRecipientStatus(recipient.id, 'sent');
              sentDelta += 1;
              stats.sent += 1;
            } else {
              await this.deps.store.markRecipientStatus(
                recipient.id,
                'failed',
                res.error ?? 'Meta send failed'
              );
              failedDelta += 1;
              stats.failed += 1;
            }
          } else {
            const digits = recipient.phone_e164.replace(/\D/g, '');
            this.deps.outboundQueue.enqueue({
              orgId: this.deps.orgId,
              chatJid: `${digits}@s.whatsapp.net`,
              text: recipient.rendered_message,
            });
            await this.deps.store.markRecipientStatus(recipient.id, 'sent');
            sentDelta += 1;
            stats.sent += 1;
          }
        }

        const stillQueued = await this.deps.store.hasQueuedRecipients(camp.id);
        await this.deps.store.updateCampaignCounters(camp.id, {
          sent_count: camp.sent_count + sentDelta,
          opted_out_skipped: camp.opted_out_skipped + optOutDelta,
          failed_count: camp.failed_count + failedDelta,
          ...(stillQueued
            ? {}
            : { status: 'completed', completed_at: now.toISOString() }),
        });
      }
    } catch (err) {
      this.deps.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'BroadcastWorker tick error'
      );
    } finally {
      this.running = false;
    }

    return stats;
  }
}
