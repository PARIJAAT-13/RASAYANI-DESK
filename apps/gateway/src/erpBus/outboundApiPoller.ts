import type { Logger } from 'pino';
import {
  resolveIntegrationConfig,
  type IntegrationDbLike,
} from '@rasayani/shared/integrations';
import { buildSpokenReminderScript } from '@rasayani/shared/voiceReminder';
import type { SupabaseRepo } from '../db/supabase.js';
import type { ReminderRepoInterface } from '../reminders/reminderRepository.js';
import { resolveAndSynthesizeReminderVoice } from '../reminders/voiceSynth.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';

export interface OutboundApiPollerOptions {
  repo: SupabaseRepo;
  reminderRepo?: ReminderRepoInterface;
  outboundQueue: OutboundQueue;
  logger: Logger;
  pollIntervalMs?: number;
}

const VOICE_TEST_PREFIX = 'voice_test://';

/**
 * Polls `outbound_api_requests` every 3 seconds and dispatches queued API messages
 * (and Update 9 1-shot `voice_test://<profileId>` PTT voice previews) through
 * Module 0's strict FIFO `OutboundQueue` (1500-3000ms anti-ban jitter).
 */
export class OutboundApiPoller {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private readonly inFlightIds = new Set<string>();
  private readonly activeIntervalMs: number;
  private readonly idleIntervalMs: number;
  private readonly enabled: boolean;

  constructor(private readonly options: OutboundApiPollerOptions) {
    const envMs = Number(process.env.OUTBOUND_POLL_INTERVAL_MS ?? '');
    this.activeIntervalMs =
      options.pollIntervalMs ??
      (Number.isFinite(envMs) && envMs >= 250 ? Math.floor(envMs) : 1_000);
    this.idleIntervalMs = Math.max(this.activeIntervalMs, 10_000);
    // Polling Fix #5: Gate behind ENABLE_EXTERNAL_OUTBOUND_POLLER=true (default false unless explicit pollIntervalMs passed)
    this.enabled =
      options.pollIntervalMs !== undefined ||
      ['true', '1', 'yes'].includes(
        (process.env.ENABLE_EXTERNAL_OUTBOUND_POLLER ?? '').trim().toLowerCase()
      );
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.tick().then((count) => {
        this.scheduleNext(count > 0 ? this.activeIntervalMs : this.idleIntervalMs);
      });
    }, delayMs);
  }

  start(): void {
    if (!this.enabled) {
      this.options.logger.info(
        'OutboundApiPoller disabled (set ENABLE_EXTERNAL_OUTBOUND_POLLER=true to enable)'
      );
      return;
    }
    this.stopped = false;
    if (this.timer) return;
    this.scheduleNext(this.activeIntervalMs);
    this.options.logger.info(
      { activeIntervalMs: this.activeIntervalMs, idleIntervalMs: this.idleIntervalMs },
      'Module 4+9 OutboundApiPoller started (adaptive backoff)'
    );
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let enqueuedCount = 0;

    const { repo, reminderRepo, outboundQueue, logger } = this.options;

    try {
      const queuedRows = await repo.fetchQueuedOutboundApiRequests(10);
      for (const row of queuedRows) {
        if (this.inFlightIds.has(row.id)) continue;

        const isVoiceTest = Boolean(row.media_url?.startsWith(VOICE_TEST_PREFIX));
        const org = await repo.getOrganization(row.org_id);

        if (isVoiceTest) {
          if (!org.modules?.reminders) {
            await repo.markOutboundApiRequestFailed(
              row.id,
              'org.modules.reminders is disabled'
            );
            continue;
          }
        } else if (!org.modules?.erp_bus && !org.modules?.ai_receptionist) {
          await repo.markOutboundApiRequestFailed(
            row.id,
            'Both org.modules.erp_bus and org.modules.ai_receptionist are disabled'
          );
          continue;
        }

        this.inFlightIds.add(row.id);
        enqueuedCount += 1;

        if (isVoiceTest && row.media_url) {
          const profileId = row.media_url.slice(VOICE_TEST_PREFIX.length).trim();
          try {
            const profile =
              profileId &&
              profileId !== 'default' &&
              reminderRepo?.getVoiceProfileById
                ? await reminderRepo.getVoiceProfileById(row.org_id, profileId)
                : reminderRepo?.getDefaultVoiceProfile
                  ? await reminderRepo.getDefaultVoiceProfile(row.org_id)
                  : null;

            const vault = await resolveIntegrationConfig(
              row.org_id,
              repo.client as unknown as IntegrationDbLike
            ).catch(() => ({ values: {} as Record<string, string> }));

            const script = buildSpokenReminderScript({
              title: row.message_text || 'Voice check from Rasayani Desk',
              deliveryMode: 'voice',
              step: 0,
              locale: profile?.language_code ?? 'en-IN',
            });

            const synth = await resolveAndSynthesizeReminderVoice({
              script,
              locale: profile?.language_code ?? 'en-IN',
              profile,
              vaultConfig: vault.values,
            });

            if (synth.ok) {
              outboundQueue.enqueue({
                orgId: row.org_id,
                chatJid: row.target_group_jid,
                text: '',
                audioBuffer: synth.buffer,
                audioMimeType: synth.mimetype,
                ptt: true,
                onSent: async (sentMessageId) => {
                  try {
                    await repo.markOutboundApiRequestSent(row.id, sentMessageId);
                  } finally {
                    this.inFlightIds.delete(row.id);
                  }
                },
                onSendError: async (error) => {
                  try {
                    await repo.markOutboundApiRequestFailed(row.id, error.message);
                  } finally {
                    this.inFlightIds.delete(row.id);
                  }
                },
              });
              outboundQueue.enqueue({
                orgId: row.org_id,
                chatJid: row.target_group_jid,
                text: `[RD] 🎙️ *Test Voice Note Sent* (${profile?.name ?? 'Edge Neural TTS'} · via \`${synth.provider}\`${synth.fallbackReason ? ` · fallback: ${synth.fallbackReason}` : ''})`,
              });
            } else {
              outboundQueue.enqueue({
                orgId: row.org_id,
                chatJid: row.target_group_jid,
                text: `[RD] ⚠️ *Voice Test Fallback (Text):* ${row.message_text}\n_Reason: ${synth.fallbackReason}_`,
                onSent: async (sentMessageId) => {
                  try {
                    await repo.markOutboundApiRequestSent(row.id, sentMessageId);
                  } finally {
                    this.inFlightIds.delete(row.id);
                  }
                },
                onSendError: async (error) => {
                  try {
                    await repo.markOutboundApiRequestFailed(row.id, error.message);
                  } finally {
                    this.inFlightIds.delete(row.id);
                  }
                },
              });
            }
          } catch (err) {
            this.inFlightIds.delete(row.id);
            await repo.markOutboundApiRequestFailed(
              row.id,
              err instanceof Error ? err.message : 'Voice test failed'
            );
          }
          continue;
        }

        const messageText = row.media_url
          ? `${row.message_text}\n${row.media_url}`
          : row.message_text;

        outboundQueue.enqueue({
          orgId: row.org_id,
          chatJid: row.target_group_jid,
          text: messageText,
          onSent: async (sentMessageId) => {
            try {
              await repo.markOutboundApiRequestSent(row.id, sentMessageId);
            } finally {
              this.inFlightIds.delete(row.id);
            }
          },
          onSendError: async (error) => {
            try {
              await repo.markOutboundApiRequestFailed(row.id, error.message);
            } finally {
              this.inFlightIds.delete(row.id);
            }
          },
        });
      }
    } catch (err) {
      logger.error({ err }, 'OutboundApiPoller tick failed');
    } finally {
      this.running = false;
    }

    return enqueuedCount;
  }
}
