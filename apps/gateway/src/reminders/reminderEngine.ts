import type { WAMessage } from '@whiskeysockets/baileys';
import { z } from 'zod';
import { formatINR, getISTDayBounds } from '@rasayani/shared/parser';
import {
  extractFirstName,
  sanitizeForStaffGroup,
} from '@rasayani/shared/privacy';
import {
  formatIstShort,
  getIstTodayDefaultReminderTime,
  parseIstDateTimeInput,
  parseSnoozeDuration,
} from '@rasayani/shared/reminders';
import {
  evaluateVoiceQuietHoursIst,
  parseVoiceReminderModifiers,
  validateVoiceUpload,
} from '@rasayani/shared/voiceReminder';
import type {
  LedgerRecord,
  Organization,
  RecurrenceRule,
  ReminderDeliveryMode,
  ReminderPriority,
  ReminderRecord,
  ReminderType,
  StaffMember,
  VoiceProfileMode,
} from '@rasayani/shared/types';
import {
  defaultDownloadMedia,
  type MediaDownloadFn,
} from '../ai/mediaHandler.js';
import { evaluateAccess } from '../router/roleGuard.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { ReminderRepoInterface } from './reminderRepository.js';

export const ReminderIntentSchema = z.object({
  intent: z.enum([
    'create_reminder',
    'create_meeting',
    'create_followup',
    'search_recall',
    'list_schedule',
    'none',
  ]),
  title: z.string().nullable(),
  partyName: z.string().nullable(),
  dueExpression: z.string().nullable(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  recurrence: z.enum([
    'none',
    'daily',
    'weekdays',
    'weekly',
    'biweekly',
    'monthly',
    'custom_days',
  ]),
  searchQuery: z.string().nullable(),
});

export type ReminderIntent = z.infer<typeof ReminderIntentSchema>;

export interface ReminderEngineDeps {
  reminderRepo: ReminderRepoInterface;
  outboundQueue: OutboundQueue;
  botReplyPrefix: string;
  nowFn?: () => Date;
  downloadMediaFn?: MediaDownloadFn;
}

const RM_CODE_RE = /\b(RM-\d+)\b/i;

const PRIORITY_BADGES: Record<ReminderPriority, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  urgent: 'URGENT',
};

function detectPriority(text: string): ReminderPriority {
  if (/\b(?:urgent|emergency|asap|critical)\b|!{2,}/i.test(text)) return 'urgent';
  if (/\b(?:high\s+priority|important|imp)\b/i.test(text) || /!\s*$/.test(text.trim()))
    return 'high';
  if (/\b(?:low\s+priority|whenever)\b/i.test(text)) return 'low';
  return 'normal';
}

function guessPartyName(text: string): string | null {
  const match = text.match(
    /\b(?:call(?:\s+back)?|meet(?:ing)?(?:\s+with)?|follow\s*-?\s*up(?:\s+with)?|with|se\s+baat|ke\s+saath)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/
  );
  if (!match) return null;
  return extractFirstName(match[1]);
}

function stripPriorityTokens(text: string): string {
  return text
    .replace(/\b(?:urgent|asap|high\s+priority|low\s+priority|important)\b/gi, ' ')
    .replace(/!+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export class ReminderEngine {
  private readonly downloadMediaFn: MediaDownloadFn;

  constructor(private readonly deps: ReminderEngineDeps) {
    this.downloadMediaFn = deps.downloadMediaFn ?? defaultDownloadMedia;
  }

  private now(): Date {
    return this.deps.nowFn ? this.deps.nowFn() : new Date();
  }

  private safeSend(
    orgId: string,
    chatJid: string,
    rawText: string,
    quotedWaMessageId?: string
  ): void {
    this.deps.outboundQueue.enqueue({
      orgId,
      chatJid,
      text: sanitizeForStaffGroup(rawText),
      quotedWaMessageId,
    });
  }

  private async lookupReminderByMessageId(
    orgId: string,
    waMessageId: string
  ): Promise<ReminderRecord | null> {
    if (this.deps.reminderRepo.findByAnySentMessageId) {
      return this.deps.reminderRepo.findByAnySentMessageId(orgId, waMessageId);
    }
    return this.deps.reminderRepo.findByAlertMessageId(orgId, waMessageId);
  }

  /**
   * 1. Handles emoji reactions (✅ done, 👍 acknowledge/stop escalation, ⏰ snooze +30m, ❌ cancel)
   *    bound to `alert_wa_message_id` OR ANY message ID in `sent_wa_msg_ids`.
   */
  async tryHandleReminderReaction(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    if (!org.modules?.reminders) return false;
    if (!event.targetWaMessageId || !event.reactionEmoji) return false;

    const reminder = await this.lookupReminderByMessageId(
      org.id,
      event.targetWaMessageId
    );
    if (!reminder) return false;

    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'mark_done_or_paid',
    });
    if (!access.allowed || !staff) return false;

    const emoji = event.reactionEmoji.trim();
    if (emoji === '✅') {
      const { completed, nextOccurrence } = await this.deps.reminderRepo.markDone(
        org.id,
        reminder.id,
        staff.phone_e164
      );
      const nextLine = nextOccurrence
        ? `\n↻ Next scheduled: ${nextOccurrence.short_code} · ${formatIstShort(nextOccurrence.due_at, this.now())}`
        : '';
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ✅ Done [${completed.short_code}]: ${completed.title}${nextLine}`,
        event.targetWaMessageId
      );
      return true;
    }

    if (emoji === '👍' && this.deps.reminderRepo.acknowledgeReminder) {
      const acked = await this.deps.reminderRepo.acknowledgeReminder(
        org.id,
        reminder.id,
        staff.phone_e164
      );
      if (acked) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} 👍 Acknowledged [${acked.short_code}] — repeat escalation pings stopped.`,
          event.targetWaMessageId
        );
        return true;
      }
    }

    if (emoji === '⏰') {
      const newDue = new Date(this.now().getTime() + 30 * 60_000);
      const updated = await this.deps.reminderRepo.snoozeReminder(
        org.id,
        reminder.id,
        newDue.toISOString(),
        staff.phone_e164
      );
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⏰ Snoozed [${updated.short_code}] to ${formatIstShort(updated.due_at, this.now())}`,
        event.targetWaMessageId
      );
      return true;
    }

    if (emoji === '❌') {
      const updated = await this.deps.reminderRepo.cancelReminder(
        org.id,
        reminder.id,
        staff.phone_e164
      );
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ❌ Cancelled [${updated.short_code}]: ${updated.title}`,
        event.targetWaMessageId
      );
      return true;
    }

    return false;
  }

  /**
   * 2. Handles quoted replies directly bound to a reminder's `alert_wa_message_id` or `sent_wa_msg_ids`.
   */
  async tryHandleReminderQuotedReply(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    if (!org.modules?.reminders) return false;
    if (!event.quotedWaMessageId || !event.bodyText?.trim()) return false;

    const text = event.bodyText.trim();
    if (text.startsWith('/')) return false;

    const reminder = await this.lookupReminderByMessageId(
      org.id,
      event.quotedWaMessageId
    );
    if (!reminder) return false;

    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'mark_done_or_paid',
    });
    if (!access.allowed || !staff) return false;

    if (/^(?:ok\s+)?(?:done|ho\s*gaya|hogaya|completed|finish(?:ed)?)\b/i.test(text)) {
      const { completed, nextOccurrence } = await this.deps.reminderRepo.markDone(
        org.id,
        reminder.id,
        staff.phone_e164
      );
      const nextLine = nextOccurrence
        ? `\n↻ Next scheduled: ${nextOccurrence.short_code} · ${formatIstShort(nextOccurrence.due_at, this.now())}`
        : '';
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ✅ Done [${completed.short_code}]: ${completed.title}${nextLine}`,
        event.waMessageId
      );
      return true;
    }

    if (
      /^(?:stop|ack|acknowledge|acknowledged|got\s+it|okay|ok)\b/i.test(text) &&
      this.deps.reminderRepo.acknowledgeReminder
    ) {
      const acked = await this.deps.reminderRepo.acknowledgeReminder(
        org.id,
        reminder.id,
        staff.phone_e164
      );
      if (acked) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} 👍 Acknowledged [${acked.short_code}] — repeat escalation pings stopped.`,
          event.waMessageId
        );
        return true;
      }
    }

    const snoozeMatch = text.match(/^(?:snooze|later|remind\s+later)\s*(.*)$/i);
    if (snoozeMatch || /^(?:15m|30m|1h|2h|3h|kal|tomorrow|tonight)$/i.test(text)) {
      const arg = (snoozeMatch ? snoozeMatch[1] : text).trim() || '30m';
      const snoozeUntil = parseSnoozeDuration(arg, this.now());
      if (snoozeUntil) {
        const updated = await this.deps.reminderRepo.snoozeReminder(
          org.id,
          reminder.id,
          snoozeUntil.toISOString(),
          staff.phone_e164
        );
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⏰ Snoozed [${updated.short_code}] to ${formatIstShort(updated.due_at, this.now())}`,
          event.waMessageId
        );
        return true;
      }
    }

    const moveMatch = text.match(/^(?:move(?:\s+to)?|reschedule(?:\s+to)?|shift(?:\s+to)?)\s+(.+)$/i);
    if (moveMatch) {
      const parsed = parseIstDateTimeInput(moveMatch[1], this.now());
      if (!parsed.dueAt) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Couldn't understand "${moveMatch[1]}". Try: move tomorrow 11am`,
          event.waMessageId
        );
        return true;
      }
      const conflicts = await this.deps.reminderRepo.findActiveConflicts(
        org.id,
        parsed.dueAt,
        reminder.id
      );
      const updated = await this.deps.reminderRepo.rescheduleReminder(
        org.id,
        reminder.id,
        parsed.dueAt.toISOString(),
        staff.phone_e164
      );
      const conflictNote =
        conflicts.length > 0
          ? `\n⚠️ Conflict note: ${conflicts.map((c) => `${c.short_code} (${c.title})`).join(', ')}`
          : '';
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} 🗓️ Moved [${updated.short_code}] to ${formatIstShort(updated.due_at, this.now())}${conflictNote}`,
        event.waMessageId
      );
      return true;
    }

    if (/^(?:cancel|drop|delete|skip)\b/i.test(text)) {
      const updated = await this.deps.reminderRepo.cancelReminder(
        org.id,
        reminder.id,
        staff.phone_e164
      );
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ❌ Cancelled [${updated.short_code}]: ${updated.title}`,
        event.waMessageId
      );
      return true;
    }

    return false;
  }

  /**
   * 3. Handles deterministic reminder, voice profile, & receptionist slash commands (zero AI latency).
   */
  async tryHandleReminderSlashCommand(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    const rawText = event.bodyText?.trim() ?? '';
    if (!rawText.startsWith('/')) return false;

    const match = rawText.match(/^\/([a-z]+)(?:\s+([\s\S]*))?$/i);
    if (!match) return false;

    const cmd = match[1].toLowerCase();
    const args = (match[2] ?? '').trim();

    const supported = new Set([
      'remind',
      'meeting',
      'followup',
      'reminders',
      'schedule',
      'pending',
      'done',
      'ack',
      'snooze',
      'move',
      'reschedule',
      'cancel',
      'search',
      'morning',
      'brief',
      'voice',
      'voices',
    ]);
    if (!supported.has(cmd)) return false;

    if (!org.modules?.reminders) return false;

    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'create_record',
    });
    if (!access.allowed || !staff) {
      if (!access.suppressReply) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Permission denied (${access.reason ?? 'restricted'}).`,
          event.waMessageId
        );
      }
      return true;
    }

    if (cmd === 'voice' || cmd === 'voices') {
      await this.handleVoiceProfileCommand(org, staff, event, cmd, args);
      return true;
    }

    if (cmd === 'ack') {
      const code = args.match(RM_CODE_RE)?.[1]?.toUpperCase();
      if (!code) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Usage: /ack RM-1001`,
          event.waMessageId
        );
        return true;
      }
      const existing = await this.deps.reminderRepo.findByShortCode(org.id, code);
      if (!existing) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Reminder ${code} not found.`,
          event.waMessageId
        );
        return true;
      }
      if (this.deps.reminderRepo.acknowledgeReminder) {
        await this.deps.reminderRepo.acknowledgeReminder(
          org.id,
          existing.id,
          staff.phone_e164
        );
      }
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} 👍 Acknowledged [${existing.short_code}] — stopped repeat escalation alerts.`,
        event.waMessageId
      );
      return true;
    }

    if (cmd === 'remind' || cmd === 'meeting' || cmd === 'followup') {
      const reminderType: ReminderType =
        cmd === 'meeting' ? 'meeting' : cmd === 'followup' ? 'followup' : 'reminder';
      await this.createFromText(org, staff, event, args, reminderType, 'whatsapp_command');
      return true;
    }

    if (cmd === 'reminders' || cmd === 'schedule') {
      const { startIso } = getISTDayBounds(this.now());
      const endIso = new Date(this.now().getTime() + 7 * 24 * 60 * 60_000).toISOString();
      const items = await this.deps.reminderRepo.listByWindow(org.id, startIso, endIso);
      if (items.length === 0) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} 📅 No reminders or meetings scheduled for the next 7 days.`,
          event.waMessageId
        );
        return true;
      }
      const lines = [
        `${this.deps.botReplyPrefix} 📅 *Schedule (Next 7 Days)*`,
        ...items.slice(0, 15).map((r) => {
          const modeTag =
            r.delivery_mode === 'urgent_voice'
              ? ' 🚨🎙️'
              : r.delivery_mode === 'voice'
                ? ' 🎙️'
                : '';
          return `• [${r.short_code}]${modeTag} ${formatIstShort(r.due_at, this.now())} — ${r.title}${r.recurrence_rule !== 'none' ? ` ↻ ${r.recurrence_rule}` : ''}`;
        }),
      ];
      this.safeSend(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
      return true;
    }

    if (cmd === 'pending') {
      const overdue = await this.deps.reminderRepo.listOverdue(
        org.id,
        this.now().toISOString()
      );
      if (overdue.length === 0) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ✅ Zero overdue or pending reminders!`,
          event.waMessageId
        );
        return true;
      }
      const lines = [
        `${this.deps.botReplyPrefix} ⏰ *Pending & Overdue (${overdue.length})*`,
        ...overdue.slice(0, 15).map(
          (r) =>
            `• [${r.short_code}] ${formatIstShort(r.due_at, this.now())} — ${r.title}`
        ),
        '_Use `/done RM-xxxx`, `/ack RM-xxxx`, or `/snooze RM-xxxx 30m`_',
      ];
      this.safeSend(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
      return true;
    }

    if (cmd === 'done') {
      const code = args.match(RM_CODE_RE)?.[1]?.toUpperCase();
      let existing: ReminderRecord | null = null;

      if (code) {
        existing = await this.deps.reminderRepo.findByShortCode(org.id, code);
        if (!existing) {
          this.safeSend(
            org.id,
            event.chatJid,
            `${this.deps.botReplyPrefix} ⚠️ Reminder ${code} not found.`,
            event.waMessageId
          );
          return true;
        }
      } else {
        // Bug #9: Bare /done closes the most recently fired / overdue open reminder
        const now = this.now();
        const [overdue, today] = await Promise.all([
          this.deps.reminderRepo.listOverdue(org.id, now.toISOString()),
          this.deps.reminderRepo.listByWindow(
            org.id,
            new Date(now.getTime() - 24 * 60 * 60_000).toISOString(),
            new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString()
          ),
        ]);
        const firedOrOverdue = [...overdue, ...today]
          .filter((r) => r.status === 'fired' || r.status === 'scheduled' || r.status === 'snoozed')
          .filter((r, idx, arr) => arr.findIndex((x) => x.id === r.id) === idx);

        const firedOnly = firedOrOverdue
          .filter((r) => r.status === 'fired' || new Date(r.due_at).getTime() <= now.getTime())
          .sort(
            (a, b) =>
              new Date(b.fired_at ?? b.due_at).getTime() -
              new Date(a.fired_at ?? a.due_at).getTime()
          );

        if (firedOnly.length >= 1) {
          existing = firedOnly[0];
        } else if (firedOrOverdue.length === 1) {
          existing = firedOrOverdue[0];
        } else if (firedOrOverdue.length > 1) {
          const list = firedOrOverdue
            .slice(0, 5)
            .map((r) => `• *${r.short_code}* — ${r.title} (${formatIstShort(r.due_at, now)})`)
            .join('\n');
          this.safeSend(
            org.id,
            event.chatJid,
            `${this.deps.botReplyPrefix} Which reminder is done? Reply with \`/done RM-xxxx\`:\n${list}`,
            event.waMessageId
          );
          return true;
        } else {
          this.safeSend(
            org.id,
            event.chatJid,
            `${this.deps.botReplyPrefix} ✅ No open reminders right now.`,
            event.waMessageId
          );
          return true;
        }
      }

      const { completed, nextOccurrence } = await this.deps.reminderRepo.markDone(
        org.id,
        existing.id,
        staff.phone_e164
      );
      const nextLine = nextOccurrence
        ? `\n↻ Next scheduled: ${nextOccurrence.short_code} · ${formatIstShort(nextOccurrence.due_at, this.now())}`
        : '';
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ✅ Closed ${completed.short_code}: ${completed.title}${nextLine}`,
        event.waMessageId
      );
      return true;
    }

    if (cmd === 'snooze') {
      const codeMatch = args.match(RM_CODE_RE);
      const code = codeMatch?.[1]?.toUpperCase();
      const durText = args.replace(RM_CODE_RE, '').trim() || '30m';
      if (!code) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Usage: /snooze RM-1001 30m`,
          event.waMessageId
        );
        return true;
      }
      const existing = await this.deps.reminderRepo.findByShortCode(org.id, code);
      if (!existing) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Reminder ${code} not found.`,
          event.waMessageId
        );
        return true;
      }
      const newDue = parseSnoozeDuration(durText, this.now());
      if (!newDue) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Couldn't parse snooze duration "${durText}". Try: 15m, 30m, 1h, kal`,
          event.waMessageId
        );
        return true;
      }
      const updated = await this.deps.reminderRepo.snoozeReminder(
        org.id,
        existing.id,
        newDue.toISOString(),
        staff.phone_e164
      );
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⏰ Snoozed [${updated.short_code}] to ${formatIstShort(updated.due_at, this.now())}`,
        event.waMessageId
      );
      return true;
    }

    if (cmd === 'move' || cmd === 'reschedule') {
      const codeMatch = args.match(RM_CODE_RE);
      const code = codeMatch?.[1]?.toUpperCase();
      const timeText = args.replace(RM_CODE_RE, '').trim();
      if (!code || !timeText) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Usage: /move RM-1001 tomorrow 11am`,
          event.waMessageId
        );
        return true;
      }
      const existing = await this.deps.reminderRepo.findByShortCode(org.id, code);
      if (!existing) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Reminder ${code} not found.`,
          event.waMessageId
        );
        return true;
      }
      const parsed = parseIstDateTimeInput(timeText, this.now());
      if (!parsed.dueAt) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Couldn't parse time "${timeText}".`,
          event.waMessageId
        );
        return true;
      }
      const conflicts = await this.deps.reminderRepo.findActiveConflicts(
        org.id,
        parsed.dueAt,
        existing.id
      );
      const updated = await this.deps.reminderRepo.rescheduleReminder(
        org.id,
        existing.id,
        parsed.dueAt.toISOString(),
        staff.phone_e164
      );
      const conflictNote =
        conflicts.length > 0
          ? `\n⚠️ Conflict: ${conflicts.map((c) => `${c.short_code} (${c.title})`).join(', ')}`
          : '';
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} 🗓️ Rescheduled [${updated.short_code}] to ${formatIstShort(updated.due_at, this.now())}${conflictNote}`,
        event.waMessageId
      );
      return true;
    }

    if (cmd === 'cancel') {
      const code = args.match(RM_CODE_RE)?.[1]?.toUpperCase();
      if (!code) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Usage: /cancel RM-1001`,
          event.waMessageId
        );
        return true;
      }
      const existing = await this.deps.reminderRepo.findByShortCode(org.id, code);
      if (!existing) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Reminder ${code} not found.`,
          event.waMessageId
        );
        return true;
      }
      const updated = await this.deps.reminderRepo.cancelReminder(
        org.id,
        existing.id,
        staff.phone_e164
      );
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ❌ Cancelled [${updated.short_code}]: ${updated.title}`,
        event.waMessageId
      );
      return true;
    }

    if (cmd === 'search') {
      if (!args) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Usage: /search Ramesh`,
          event.waMessageId
        );
        return true;
      }
      await this.runRecallSearch(org, event, args);
      return true;
    }

    if (cmd === 'morning' || cmd === 'brief') {
      await this.sendExecutiveBrief(org, event);
      return true;
    }

    return false;
  }

  private async handleVoiceProfileCommand(
    org: Organization,
    staff: StaffMember,
    event: ExtractedWhatsAppEvent,
    cmd: string,
    args: string
  ): Promise<void> {
    const repo = this.deps.reminderRepo;

    if (cmd === 'voices' || /^list\b/i.test(args)) {
      const profiles = repo.listVoiceProfiles
        ? await repo.listVoiceProfiles(org.id)
        : [];
      if (profiles.length === 0) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} 🎙️ No voice profiles saved yet.\nReply to any WhatsApp voice note with \`/voice save My Voice\` to upload your voice!`,
          event.waMessageId
        );
        return;
      }
      const lines = [
        `${this.deps.botReplyPrefix} 🎙️ *Saved Voice Profiles (${profiles.length})*`,
        ...profiles.map(
          (p) =>
            `• *${p.name}* (\`voice:${p.slug}\`) · ${p.mode}${p.is_default ? ' ⭐ Default' : ''}`
        ),
        '_Switch default: `/voice default <slug>`_',
      ];
      this.safeSend(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
      return;
    }

    const defaultMatch = args.match(/^default\s+([a-z0-9][a-z0-9_-]*)$/i);
    if (defaultMatch) {
      if (!repo.setDefaultVoiceProfile) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Voice profile storage is not configured yet (run migration 013).`,
          event.waMessageId
        );
        return;
      }
      const updated = await repo.setDefaultVoiceProfile(org.id, defaultMatch[1]);
      if (!updated) {
        this.safeSend(
          org.id,
          event.chatJid,
          `${this.deps.botReplyPrefix} ⚠️ Voice profile "${defaultMatch[1]}" not found. Send \`/voices\` to see saved profiles.`,
          event.waMessageId
        );
        return;
      }
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⭐ Default voice switched to *${updated.name}* (\`voice:${updated.slug}\`, mode: ${updated.mode}).`,
        event.waMessageId
      );
      return;
    }

    const saveMatch = args.match(/^save\s+([\s\S]+)$/i);
    if (!saveMatch) {
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} 🎙️ *Voice Commands:*\n• Reply to a voice note: \`/voice save My Voice [clone|clip]\`\n• List profiles: \`/voices\`\n• Set default: \`/voice default my-voice\``,
        event.waMessageId
      );
      return;
    }

    if (!repo.saveVoiceProfile) {
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⚠️ Voice profile storage is not configured yet (run migration 013).`,
        event.waMessageId
      );
      return;
    }

    let rawName = saveMatch[1].trim();
    let mode: VoiceProfileMode = 'clone_local';
    const trailingMode = rawName.match(/^(.*?)\s+(clip|clone)$/i);
    if (trailingMode && trailingMode[1].trim()) {
      rawName = trailingMode[1].trim();
      mode = trailingMode[2].toLowerCase() === 'clip' ? 'uploaded_clip' : 'clone_local';
    }

    // Locate audio either on this message itself or on a quoted voice note / audio document
    let targetWaMsg: WAMessage | null = null;
    let rawMime: string | null = null;
    let durationSec: number | null = null;

    if (
      (event.messageType === 'audio' || event.messageType === 'document') &&
      event.waMessage
    ) {
      targetWaMsg = event.waMessage;
      rawMime = event.mediaMimeType ?? (event.messageType === 'audio' ? 'audio/ogg' : null);
      durationSec = event.mediaSeconds ?? null;
    } else if (event.quotedRawMessage?.audioMessage) {
      targetWaMsg = {
        key: {
          remoteJid: event.chatJid,
          id: event.quotedWaMessageId ?? 'quoted-audio',
          participant: event.quotedParticipant ?? undefined,
        },
        message: event.quotedRawMessage,
      } as WAMessage;
      rawMime = event.quotedRawMessage.audioMessage.mimetype ?? 'audio/ogg';
      durationSec = event.quotedRawMessage.audioMessage.seconds ?? null;
    } else if (event.quotedRawMessage?.documentMessage) {
      targetWaMsg = {
        key: {
          remoteJid: event.chatJid,
          id: event.quotedWaMessageId ?? 'quoted-doc',
          participant: event.quotedParticipant ?? undefined,
        },
        message: event.quotedRawMessage,
      } as WAMessage;
      rawMime = event.quotedRawMessage.documentMessage.mimetype ?? null;
    }

    if (!targetWaMsg) {
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⚠️ Please quote-reply to a WhatsApp Voice Note (or attach an audio file) with \`/voice save ${rawName}\`.`,
        event.waMessageId
      );
      return;
    }

    const buffer = await this.downloadMediaFn(targetWaMsg);
    const validation = validateVoiceUpload({
      mimeType: rawMime ?? 'audio/ogg',
      byteLength: buffer.byteLength,
      name: rawName,
    });

    if (!validation.ok) {
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⚠️ ${validation.error}`,
        event.waMessageId
      );
      return;
    }

    const saved = await repo.saveVoiceProfile({
      org_id: org.id,
      created_by_staff_id: staff.id,
      name: validation.safeName,
      slug: validation.slug,
      mode,
      language_code: 'en-IN',
      audio_mime_type: validation.normalizedMimeType,
      audio_size_bytes: buffer.byteLength,
      audio_duration_sec: durationSec,
      audio_base64: buffer.toString('base64'),
    });

    this.safeSend(
      org.id,
      event.chatJid,
      `${this.deps.botReplyPrefix} 🎙️ Voice profile "${saved.name}" saved (slug: \`${saved.slug}\`, mode: ${saved.mode}${saved.is_default ? ', ⭐ default' : ''}). Use \`/remind voice 7pm take medicine\` or \`/remind urgent 7pm call patient\` to test it!`,
      event.waMessageId
    );
  }

  /**
   * 4. Handles natural-language reminder & recall requests (EN/HI/TE/Hinglish text/voice).
   */
  async tryHandleNaturalLanguage(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
    textOverride?: string;
    via?: 'whatsapp_text' | 'whatsapp_voice';
  }): Promise<boolean> {
    const { org, staff, event } = ctx;
    if (!org.modules?.reminders) return false;

    const text = (ctx.textOverride ?? event.bodyText ?? '').trim();
    if (!text) return false;

    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'create_record',
    });
    if (!access.allowed || !staff) return false;

    // Recall intent ("Ramesh ka kya pending hai?", "what is pending for Suresh")
    const recallMatch =
      text.match(/^(?:what(?:'s|\s+is)\s+pending\s+for|pending\s+for|status\s+of)\s+([A-Za-z][A-Za-z\s]{1,30})\??$/i) ||
      text.match(/^([A-Za-z]+)\s+ka\s+(?:kya\s+)?(?:pending|hisab|status)\s*(?:hai)?\??$/i);
    if (recallMatch) {
      await this.runRecallSearch(org, event, recallMatch[1].trim());
      return true;
    }

    // Natural reminder / meeting / followup / callback patterns
    const isMeeting = /\b(?:meeting|appointment|meet)\b/i.test(text);
    const isFollowup = /\b(?:follow\s*-?\s*up|callback|call\s+back)\b/i.test(text);
    const isRemind =
      /\b(?:remind(?:\s+me)?|yaad\s+dila(?:na|do|dena)|reminder|guru\s*cheppu|gurthu\s*cheppu|note\s+kar\s*lo)\b/i.test(
        text
      ) ||
      (isMeeting && /\b(?:fix|schedule|book|kal|tomorrow|today|aaj|baje|am|pm)\b/i.test(text)) ||
      (isFollowup && /\b(?:kal|tomorrow|repoddu|repu|today|aaj|baje|am|pm|min|hr|hour)\b/i.test(text));

    if (!isRemind) return false;

    // Pre-parse voice modifiers BEFORE stripping "remind me" so phrases like "urgent remind me" or "bol kar yaad dilana" are preserved
    const voiceMods = parseVoiceReminderModifiers(text);

    const cleaned = voiceMods.cleanedText
      .replace(/\b(?:please\s+)?remind\s+me(?:\s+to)?\b/gi, ' ')
      .replace(/\byaad\s+dila(?:na|do|dena)\b/gi, ' ')
      .replace(/\bfix\s+karo\b/gi, ' ')
      .trim();

    const type: ReminderType = isMeeting
      ? 'meeting'
      : isFollowup
        ? 'followup'
        : 'reminder';

    return this.createFromText(
      org,
      staff,
      event,
      cleaned,
      type,
      ctx.via ?? 'whatsapp_text',
      voiceMods
    );
  }

  private async createFromText(
    org: Organization,
    staff: StaffMember,
    event: ExtractedWhatsAppEvent,
    rawInput: string,
    reminderType: ReminderType,
    createdVia: 'whatsapp_command' | 'whatsapp_text' | 'whatsapp_voice',
    preParsedVoiceMods?: ReturnType<typeof parseVoiceReminderModifiers>
  ): Promise<boolean> {
    if (!rawInput.trim()) {
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⚠️ Usage: /remind [voice|urgent] tomorrow 4pm call Ramesh`,
        event.waMessageId
      );
      return true;
    }

    const voiceMods = preParsedVoiceMods ?? parseVoiceReminderModifiers(rawInput);
    const workingInput = voiceMods.cleanedText;

    const detectedPrio = detectPriority(rawInput);
    const priority: ReminderPriority =
      voiceMods.deliveryMode === 'urgent_voice' ? 'urgent' : detectedPrio;

    const parsed = parseIstDateTimeInput(stripPriorityTokens(workingInput), this.now());
    if (!parsed.dueAt) {
      this.safeSend(
        org.id,
        event.chatJid,
        `${this.deps.botReplyPrefix} ⚠️ Please include a time, e.g. "tomorrow 4pm" or "in 30m".`,
        event.waMessageId
      );
      return true;
    }

    const prefs = await this.deps.reminderRepo.getOrCreatePrefs(org.id);
    const deliveryMode: ReminderDeliveryMode = voiceMods.hasExplicitVoiceModifier
      ? voiceMods.deliveryMode
      : prefs.default_delivery_mode ?? 'text';
    const escalationEnabled =
      voiceMods.escalationEnabled || deliveryMode === 'urgent_voice';
    const voiceLocale =
      voiceMods.voiceLocale !== 'auto'
        ? voiceMods.voiceLocale
        : prefs.default_voice_locale ?? 'auto';

    let voiceProfileId: string | null = null;
    let voiceProfileLabel: string | null = null;
    if (deliveryMode !== 'text') {
      if (voiceMods.voiceProfileSlug && this.deps.reminderRepo.getVoiceProfileBySlug) {
        const matched = await this.deps.reminderRepo.getVoiceProfileBySlug(
          org.id,
          voiceMods.voiceProfileSlug
        );
        if (matched) {
          voiceProfileId = matched.id;
          voiceProfileLabel = matched.name;
        }
      }
      if (!voiceProfileId && prefs.default_voice_profile_id && this.deps.reminderRepo.getVoiceProfileById) {
        const defById = await this.deps.reminderRepo.getVoiceProfileById(
          org.id,
          prefs.default_voice_profile_id
        );
        if (defById) {
          voiceProfileId = defById.id;
          voiceProfileLabel = defById.name;
        }
      }
      if (!voiceProfileId && this.deps.reminderRepo.getDefaultVoiceProfile) {
        const def = await this.deps.reminderRepo.getDefaultVoiceProfile(org.id);
        if (def) {
          voiceProfileId = def.id;
          voiceProfileLabel = def.name;
        }
      }
    }

    const quietRes = evaluateVoiceQuietHoursIst(
      parsed.dueAt,
      deliveryMode,
      priority,
      prefs
    );
    const title =
      parsed.remainderText.trim() ||
      (reminderType === 'meeting' ? 'Scheduled meeting' : 'Follow-up reminder');
    const partyName = guessPartyName(title);

    const conflicts = await this.deps.reminderRepo.findActiveConflicts(
      org.id,
      quietRes.fireAt
    );

    const created = await this.deps.reminderRepo.createReminder({
      org_id: org.id,
      reminder_type: reminderType,
      title,
      party_name: partyName,
      target_chat_jid: event.chatJid,
      due_at: quietRes.fireAt.toISOString(),
      recurrence_rule: parsed.recurrence as RecurrenceRule,
      recurrence_interval_days: parsed.recurrenceIntervalDays,
      priority,
      pre_alert_minutes: prefs.default_pre_alert_minutes,
      created_via: createdVia,
      created_by_staff_id: staff.id,
      delivery_mode: deliveryMode,
      voice_profile_id: voiceProfileId,
      voice_locale: voiceLocale,
      escalation_enabled: escalationEnabled,
    });

    const lines = [
      `${this.deps.botReplyPrefix} ✅ Scheduled *${created.short_code}* (${reminderType})`,
      `• ${created.title}`,
      `• When: ${formatIstShort(created.due_at, this.now())}`,
    ];
    if (deliveryMode === 'urgent_voice') {
      lines.push(
        `• Delivery: 🚨 Urgent Voice Note (PTT) + Escalation Ladder${
          voiceProfileLabel ? ` (${voiceProfileLabel})` : ' (Indian English Neural Voice)'
        }`
      );
    } else if (deliveryMode === 'voice') {
      lines.push(
        `• Delivery: 🎙️ Voice Note (PTT)${
          voiceProfileLabel ? ` (${voiceProfileLabel})` : ' (Indian English Neural Voice)'
        }`
      );
    }
    if (created.recurrence_rule !== 'none') {
      lines.push(`• Repeats: ${created.recurrence_rule}`);
    }
    if (priority !== 'normal') {
      lines.push(`• Priority: ${PRIORITY_BADGES[priority]}`);
    }
    if (quietRes.deferredByQuietHours) {
      lines.push(
        `• 🌙 Quiet hours active — deferred to ${prefs.quiet_end_ist} IST`
      );
    }
    if (conflicts.length > 0) {
      lines.push(
        `• ⚠️ Overlaps with: ${conflicts.map((c) => `${c.short_code} (${c.title})`).join(', ')}`
      );
    }

    this.safeSend(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
    return true;
  }

  private async runRecallSearch(
    org: Organization,
    event: ExtractedWhatsAppEvent,
    query: string
  ): Promise<void> {
    const safeQuery = extractFirstName(query);
    const res = await this.deps.reminderRepo.searchAcrossClinic(org.id, safeQuery);
    const lines: string[] = [
      `${this.deps.botReplyPrefix} 🔎 *Recall: "${safeQuery}"*`,
    ];

    if (res.reminders.length > 0) {
      lines.push('⏰ *Reminders:*');
      for (const r of res.reminders.slice(0, 5)) {
        lines.push(`• [${r.short_code}] ${r.title} (${formatIstShort(r.due_at, this.now())})`);
      }
    }

    if (res.ledgerRecords.length > 0) {
      lines.push('💰 *Ledger:*');
      for (const l of res.ledgerRecords.slice(0, 5)) {
        lines.push(
          `• [${l.short_code}] ${l.record_type} (${l.status}) ${l.amount_inr ? formatINR(l.amount_inr) : ''} — ${l.description}`
        );
      }
    }

    if (res.bookings.length > 0) {
      lines.push('🌿 *Bookings:*');
      for (const b of res.bookings.slice(0, 3)) {
        lines.push(
          `• [${b.lead_code}] ${extractFirstName(b.patient_first_name)} — ${b.service_requested} (${b.preferred_date} ${b.preferred_time}) [${b.status}]`
        );
      }
    }

    if (lines.length === 1) {
      lines.push(`No active reminders, ledger records, or bookings found for "${safeQuery}".`);
    }

    this.safeSend(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
  }

  private async sendExecutiveBrief(
    org: Organization,
    event: ExtractedWhatsAppEvent
  ): Promise<void> {
    const { startIso, endIso, dateLabel } = getISTDayBounds(this.now());
    const [overdue, today, dues, lowStockCount] = await Promise.all([
      this.deps.reminderRepo.listOverdue(org.id, this.now().toISOString()),
      this.deps.reminderRepo.listByWindow(org.id, startIso, endIso),
      this.deps.reminderRepo.getOpenDuesSummary(org.id),
      this.deps.reminderRepo.getLowStockCount(org.id),
    ]);

    const lines = [
      `${this.deps.botReplyPrefix} 🌅 *Executive Brief (${dateLabel})*`,
      `• Overdue reminders: ${overdue.length}`,
      `• Today's schedule: ${today.length}`,
      `• Open dues: ${dues.count} (${formatINR(dues.totalInr)})`,
      `• Low stock items: ${lowStockCount}`,
    ];

    if (today.length > 0) {
      lines.push('\n*Today:*');
      for (const r of today.slice(0, 8)) {
        lines.push(`• [${r.short_code}] ${formatIstShort(r.due_at, this.now())} — ${r.title}`);
      }
    }

    this.safeSend(org.id, event.chatJid, lines.join('\n'), event.waMessageId);
  }

  /**
   * 5. Auto-Follow-Up Chain: 3-day payment chase when a due is logged.
   */
  async createAutoDueFollowup(
    org: Organization,
    record: LedgerRecord,
    targetChatJid: string
  ): Promise<ReminderRecord | null> {
    if (!org.modules?.reminders) return null;
    const prefs = await this.deps.reminderRepo.getOrCreatePrefs(org.id);
    if (!prefs.auto_due_followup_enabled) return null;

    const dueDate = getIstTodayDefaultReminderTime(
      prefs.auto_due_followup_days,
      10,
      30,
      this.now()
    );
    const party = record.party_name ? extractFirstName(record.party_name) : null;
    const title = party
      ? `Follow up with ${party} for due ${record.short_code} (${formatINR(record.amount_inr)})`
      : `Chase pending due ${record.short_code} (${formatINR(record.amount_inr)})`;

    return this.deps.reminderRepo.createReminder({
      org_id: org.id,
      reminder_type: 'payment_chase',
      title,
      party_name: party,
      linked_ledger_id: record.id,
      target_chat_jid: targetChatJid,
      due_at: dueDate.toISOString(),
      priority: 'normal',
      pre_alert_minutes: prefs.default_pre_alert_minutes,
      created_via: 'auto_followup',
    });
  }

  /**
   * 6. Auto-Follow-Up Chain: 1h-before therapy prep alert + next-day 11 AM check-in.
   */
  async createAutoBookingReminders(
    org: Organization,
    record: LedgerRecord,
    targetChatJid: string
  ): Promise<ReminderRecord[]> {
    if (!org.modules?.reminders) return [];
    const prefs = await this.deps.reminderRepo.getOrCreatePrefs(org.id);
    const created: ReminderRecord[] = [];
    const firstName = extractFirstName(record.party_name);

    if (record.due_at && prefs.auto_booking_prep_minutes > 0) {
      const prepAt = new Date(
        new Date(record.due_at).getTime() - prefs.auto_booking_prep_minutes * 60_000
      );
      if (prepAt.getTime() > this.now().getTime()) {
        created.push(
          await this.deps.reminderRepo.createReminder({
            org_id: org.id,
            reminder_type: 'reminder',
            title: `Prep room for ${firstName} — ${record.description}`,
            party_name: firstName,
            linked_ledger_id: record.id,
            target_chat_jid: targetChatJid,
            due_at: prepAt.toISOString(),
            priority: 'normal',
            pre_alert_minutes: 0,
            created_via: 'auto_followup',
          })
        );
      }
    }

    if (prefs.auto_booking_checkin_enabled) {
      const checkinAt = getIstTodayDefaultReminderTime(1, 11, 0, this.now());
      created.push(
        await this.deps.reminderRepo.createReminder({
          org_id: org.id,
          reminder_type: 'followup',
          title: `Follow up with ${firstName} after session (${record.short_code})`,
          party_name: firstName,
          linked_ledger_id: record.id,
          target_chat_jid: targetChatJid,
          due_at: checkinAt.toISOString(),
          priority: 'normal',
          pre_alert_minutes: prefs.default_pre_alert_minutes,
          created_via: 'auto_followup',
        })
      );
    }

    return created;
  }
}
