import type { Logger } from 'pino';
import { sanitizeForStaffGroup } from '@rasayani/shared/privacy';
import { formatIstShort } from '@rasayani/shared/reminders';
import {
  buildSpokenReminderScript,
  computeNextEscalation,
  evaluateVoiceQuietHoursIst,
} from '@rasayani/shared/voiceReminder';
import type {
  ReminderPrefs,
  ReminderRecord,
  VoiceProfile,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { ReminderRepoInterface } from './reminderRepository.js';
import {
  resolveAndSynthesizeReminderVoice,
  type ResolveAndSynthesizeInput,
  type VoiceSynthesisResult,
} from './voiceSynth.js';

export interface ReminderSchedulerDeps {
  repo: Pick<SupabaseRepo, 'getOrganization'>;
  reminderRepo: ReminderRepoInterface;
  outboundQueue: OutboundQueue;
  orgId: string;
  logger: Logger;
  pollIntervalMs?: number;
  nowFn?: () => Date;
  voiceSynthFn?: (input: ResolveAndSynthesizeInput) => Promise<VoiceSynthesisResult>;
  resolveVaultConfigFn?: (orgId: string) => Promise<Record<string, string | undefined>>;
}

const PRIORITY_EMOJI: Record<ReminderRecord['priority'], string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'HIGH',
  urgent: '🚨 URGENT',
};

export class ReminderScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly pollIntervalMs: number;
  private readonly voiceSynthFn: (
    input: ResolveAndSynthesizeInput
  ) => Promise<VoiceSynthesisResult>;

  constructor(private readonly deps: ReminderSchedulerDeps) {
    this.pollIntervalMs = deps.pollIntervalMs ?? 15_000;
    this.voiceSynthFn = deps.voiceSynthFn ?? resolveAndSynthesizeReminderVoice;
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
      'Update 5+9 ReminderScheduler started (15s IST precision + PTT voice & escalation ladder)'
    );
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async resolveVoiceProfile(
    orgId: string,
    reminder: ReminderRecord,
    prefs: ReminderPrefs
  ): Promise<VoiceProfile | null> {
    const { reminderRepo } = this.deps;
    if (reminder.voice_profile_id && reminderRepo.getVoiceProfileById) {
      const explicit = await reminderRepo.getVoiceProfileById(
        orgId,
        reminder.voice_profile_id
      );
      if (explicit) return explicit;
    }
    if (prefs.default_voice_profile_id && reminderRepo.getVoiceProfileById) {
      const prefProfile = await reminderRepo.getVoiceProfileById(
        orgId,
        prefs.default_voice_profile_id
      );
      if (prefProfile) return prefProfile;
    }
    if (reminderRepo.getDefaultVoiceProfile) {
      return reminderRepo.getDefaultVoiceProfile(orgId);
    }
    return null;
  }

  private async recordSentId(
    orgId: string,
    reminderId: string,
    sentMessageId: string | null,
    isPrimaryCard = false
  ): Promise<void> {
    if (!sentMessageId) return;
    if (isPrimaryCard) {
      await this.deps.reminderRepo.saveAlertMessageId(
        orgId,
        reminderId,
        sentMessageId
      );
      return;
    }
    if (this.deps.reminderRepo.appendSentMessageId) {
      await this.deps.reminderRepo.appendSentMessageId(
        orgId,
        reminderId,
        sentMessageId
      );
    } else {
      await this.deps.reminderRepo.saveAlertMessageId(
        orgId,
        reminderId,
        sentMessageId
      );
    }
  }

  private async dispatchVoiceNoteIfEnabled(
    orgId: string,
    reminder: ReminderRecord,
    prefs: ReminderPrefs,
    step: number,
    vaultConfig: Record<string, string | undefined>
  ): Promise<{ sentVoice: boolean; fallbackReason: string | null }> {
    const mode = reminder.delivery_mode ?? 'text';
    if (mode !== 'voice' && mode !== 'urgent_voice') {
      return { sentVoice: false, fallbackReason: null };
    }

    const profile = await this.resolveVoiceProfile(orgId, reminder, prefs);
    const script = buildSpokenReminderScript({
      title: reminder.title,
      shortCode: reminder.short_code,
      partyName: reminder.party_name,
      deliveryMode: mode,
      step,
      locale: reminder.voice_locale ?? prefs.default_voice_locale ?? 'auto',
    });

    const synth = await this.voiceSynthFn({
      script,
      locale: reminder.voice_locale ?? prefs.default_voice_locale ?? 'auto',
      profile,
      vaultConfig,
    });

    if (synth.ok) {
      this.deps.outboundQueue.enqueue({
        orgId,
        chatJid: reminder.target_chat_jid,
        text: '',
        audioBuffer: synth.buffer,
        audioMimeType: synth.mimetype,
        ptt: true,
        onSent: async (sentId) => {
          await this.recordSentId(orgId, reminder.id, sentId, false);
        },
      });

      if (this.deps.reminderRepo.writeVoiceAudit) {
        await this.deps.reminderRepo.writeVoiceAudit(
          orgId,
          'reminder_voice_sent',
          'reminder_scheduler',
          {
            short_code: reminder.short_code,
            provider: synth.provider,
            step,
            fallback_reason: synth.fallbackReason,
          },
          `Dispatched PTT voice reminder ${reminder.short_code} via ${synth.provider}`
        );
      }

      return { sentVoice: true, fallbackReason: synth.fallbackReason };
    }

    this.deps.logger.warn(
      {
        shortCode: reminder.short_code,
        fallbackReason: synth.fallbackReason,
      },
      'Voice synthesis unavailable; falling back cleanly to WhatsApp text card'
    );
    return { sentVoice: false, fallbackReason: synth.fallbackReason };
  }

  async tick(): Promise<{
    preAlerts: number;
    fired: number;
    escalations: number;
  }> {
    if (this.running) return { preAlerts: 0, fired: 0, escalations: 0 };
    this.running = true;

    const counts = { preAlerts: 0, fired: 0, escalations: 0 };
    const { repo, reminderRepo, outboundQueue, orgId, logger } = this.deps;

    try {
      const org = await repo.getOrganization(orgId);
      if (!org.modules?.reminders) {
        return counts;
      }

      const now = this.now();
      const nowIso = now.toISOString();
      const prefs = await reminderRepo.getOrCreatePrefs(orgId);
      const vaultConfig = this.deps.resolveVaultConfigFn
        ? await this.deps.resolveVaultConfigFn(orgId).catch(() => ({}))
        : {};

      // 1. Pre-Alerts
      const preAlerts = await reminderRepo.getDuePreAlerts(orgId, nowIso);
      for (const r of preAlerts) {
        const quiet = evaluateVoiceQuietHoursIst(
          now,
          r.delivery_mode ?? 'text',
          r.priority,
          prefs
        );
        if (quiet.deferredByQuietHours) continue;

        const claimed = await reminderRepo.claimPreAlertAtomically(orgId, r.id);
        if (!claimed) continue;

        const minsLeft = Math.max(
          1,
          Math.round((new Date(r.due_at).getTime() - now.getTime()) / 60_000)
        );
        const text = sanitizeForStaffGroup(
          `[RD] ⏰ In ${minsLeft} mins [${r.short_code}]: ${r.title} (${formatIstShort(r.due_at, now)})`
        );
        outboundQueue.enqueue({
          orgId,
          chatJid: r.target_chat_jid,
          text,
        });
        counts.preAlerts += 1;
      }

      // 2. Step 0 (T+0m): Due-Now Alerts (PTT Voice Note + RM-xxxx Text Card)
      const dueRows = await reminderRepo.getDueReminders(orgId, nowIso);
      for (const r of dueRows) {
        const mode = r.delivery_mode ?? 'text';
        const quiet = evaluateVoiceQuietHoursIst(now, mode, r.priority, prefs);
        if (quiet.deferredByQuietHours) {
          await reminderRepo.rescheduleReminder(
            orgId,
            r.id,
            quiet.fireAt.toISOString(),
            'quiet_hours_guard'
          );
          continue;
        }

        const claimed = await reminderRepo.claimReminderAtomically(orgId, r.id);
        if (!claimed) continue;

        const voiceOutcome = await this.dispatchVoiceNoteIfEnabled(
          orgId,
          r,
          prefs,
          0,
          vaultConfig
        );

        const isEscalating = Boolean(r.escalation_enabled);
        const step0 = computeNextEscalation(
          0,
          now,
          isEscalating,
          r.escalation_max_steps ?? 3
        );

        if (
          reminderRepo.updateVoiceDeliveryState &&
          (isEscalating || voiceOutcome.fallbackReason)
        ) {
          await reminderRepo.updateVoiceDeliveryState(orgId, r.id, {
            escalation_step: isEscalating ? step0.nextStep : 0,
            next_escalation_at: step0.nextEscalationAt
              ? step0.nextEscalationAt.toISOString()
              : null,
            voice_fallback_reason: voiceOutcome.fallbackReason,
          });
        }

        const modeIcon =
          mode === 'urgent_voice' ? '🚨🎙️' : mode === 'voice' ? '🎙️' : '🔔';
        const lines = [
          `[RD] ${modeIcon} *Due Now [${r.short_code}]* (${PRIORITY_EMOJI[r.priority]})`,
          r.title,
        ];
        if (r.party_name) lines.push(`• Party: ${r.party_name}`);
        if (r.description) lines.push(`• ${r.description}`);
        if (isEscalating) {
          lines.push(
            '• 🚨 _Urgent escalation active (pings at +2m, +5m, +10m until acknowledged)_'
          );
        }
        lines.push(
          '',
          '_Reply: `done` · `stop` · `snooze 30m` · or react ✅ / 👍 / ⏰ / ❌_'
        );

        outboundQueue.enqueue({
          orgId,
          chatJid: r.target_chat_jid,
          text: sanitizeForStaffGroup(lines.join('\n')),
          onSent: async (sentMessageId) => {
            await this.recordSentId(orgId, r.id, sentMessageId, true);
          },
        });
        counts.fired += 1;
      }

      // 3A. Update 9 — 4-Stage Urgent Repeat-Ping Escalation Ladder (Steps 1 -> 2 -> 3)
      if (reminderRepo.getDueEscalationSteps && reminderRepo.claimEscalationStepAtomically) {
        const dueSteps = await reminderRepo.getDueEscalationSteps(orgId, nowIso);
        for (const r of dueSteps) {
          const mode = r.delivery_mode ?? 'urgent_voice';
          const quiet = evaluateVoiceQuietHoursIst(now, mode, r.priority, prefs);
          if (quiet.deferredByQuietHours) {
            if (reminderRepo.updateVoiceDeliveryState) {
              await reminderRepo.updateVoiceDeliveryState(orgId, r.id, {
                next_escalation_at: quiet.fireAt.toISOString(),
              });
            }
            continue;
          }

          const currentStep = Math.max(1, r.escalation_step ?? 1);
          const transition = computeNextEscalation(
            currentStep,
            now,
            true,
            r.escalation_max_steps ?? 3
          );
          if (transition.action === 'stopped') continue;

          const claimed = await reminderRepo.claimEscalationStepAtomically(
            orgId,
            r.id,
            currentStep,
            transition.nextStep,
            transition.nextEscalationAt
              ? transition.nextEscalationAt.toISOString()
              : null
          );
          if (!claimed) continue;

          if (transition.action === 'text_nudge') {
            // Step 1 (T+2m): Crisp Text Nudge
            const text = sanitizeForStaffGroup(
              `[RD] ⏰ *Escalation Ping 1/3 [${r.short_code}]*\n${r.title}\n_Next voice alert in 3m. React ✅ / 👍 or reply \`done\` / \`stop\` to halt._`
            );
            outboundQueue.enqueue({
              orgId,
              chatJid: r.target_chat_jid,
              text,
              quotedWaMessageId: r.alert_wa_message_id ?? undefined,
              onSent: async (sentId) => {
                await this.recordSentId(orgId, r.id, sentId, false);
              },
            });
          } else if (transition.action === 'urgent_voice_retry') {
            // Step 2 (T+5m): 2nd Urgent Spoken Voice Note (PTT) + short card
            const voiceOutcome = await this.dispatchVoiceNoteIfEnabled(
              orgId,
              { ...r, delivery_mode: 'urgent_voice' },
              prefs,
              2,
              vaultConfig
            );
            if (voiceOutcome.fallbackReason && reminderRepo.updateVoiceDeliveryState) {
              await reminderRepo.updateVoiceDeliveryState(orgId, r.id, {
                voice_fallback_reason: voiceOutcome.fallbackReason,
              });
            }
            const text = sanitizeForStaffGroup(
              `[RD] 🚨🎙️ *Escalation Ping 2/3 [${r.short_code}]* — 2nd Urgent Voice Alert\n${r.title}\n_Final alert in 5m. React ✅ / 👍 or reply \`done\` / \`stop\`._`
            );
            outboundQueue.enqueue({
              orgId,
              chatJid: r.target_chat_jid,
              text,
              quotedWaMessageId: r.alert_wa_message_id ?? undefined,
              onSent: async (sentId) => {
                await this.recordSentId(orgId, r.id, sentId, false);
              },
            });
          } else if (transition.action === 'final_high_priority_alert') {
            // Step 3 (T+10m): Final High-Priority Alert -> Ladder Stops
            const text = sanitizeForStaffGroup(
              `[RD] 🚨 *FINAL ESCALATION 3/3 [${r.short_code}]* — Unacknowledged for 10m\n${r.title}\n_Repeat pings stopped. Reply \`done\` when resolved._`
            );
            outboundQueue.enqueue({
              orgId,
              chatJid: r.target_chat_jid,
              text,
              quotedWaMessageId: r.alert_wa_message_id ?? undefined,
              onSent: async (sentId) => {
                await this.recordSentId(orgId, r.id, sentId, false);
              },
            });

            if (org.owner_group_jid && org.owner_group_jid !== r.target_chat_jid) {
              outboundQueue.enqueue({
                orgId,
                chatJid: org.owner_group_jid,
                text: sanitizeForStaffGroup(
                  `[RD] 🚨 *Owner Heads-Up:* Urgent reminder [${r.short_code}] (${r.title}) remained unacknowledged after 3 pings (10m).`
                ),
              });
            }
          }

          if (reminderRepo.writeVoiceAudit) {
            await reminderRepo.writeVoiceAudit(
              orgId,
              'reminder_escalated',
              'reminder_scheduler',
              {
                short_code: r.short_code,
                step: currentStep,
                action: transition.action,
              },
              `Escalation step ${currentStep} fired for ${r.short_code}`
            );
          }

          counts.escalations += 1;
        }
      }

      // 3B. Legacy Update 5 one-time high/urgent nudge (for non-ladder reminders)
      const nudgeCutoffIso = new Date(
        now.getTime() - prefs.high_priority_nudge_minutes * 60_000
      ).toISOString();
      const pendingEscalations = await reminderRepo.getPendingEscalations(
        orgId,
        nudgeCutoffIso
      );
      for (const r of pendingEscalations) {
        if (r.escalation_enabled) continue;
        const quiet = evaluateVoiceQuietHoursIst(
          now,
          r.delivery_mode ?? 'text',
          r.priority,
          prefs
        );
        if (quiet.deferredByQuietHours) continue;

        const claimed = await reminderRepo.claimEscalationAtomically(orgId, r.id);
        if (!claimed) continue;

        const text = sanitizeForStaffGroup(
          `[RD] ⚠️ *Unacknowledged ${PRIORITY_EMOJI[r.priority]} Reminder [${r.short_code}]*\n${r.title}\n_Please react ✅ when completed or ⏰ to snooze._`
        );
        outboundQueue.enqueue({
          orgId,
          chatJid: r.target_chat_jid,
          text,
          quotedWaMessageId: r.alert_wa_message_id ?? undefined,
        });
        counts.escalations += 1;
      }
    } catch (err) {
      logger.error({ err }, 'ReminderScheduler tick failed');
    } finally {
      this.running = false;
    }

    return counts;
  }
}
