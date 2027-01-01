import type { Logger } from 'pino';
import { formatINR, getISTDateString } from '@rasayani/shared/parser';
import { sanitizeForStaffGroup } from '@rasayani/shared/privacy';
import type { SupabaseRepo } from '../db/supabase.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { AssistantRepoInterface } from './assistantRepository.js';

export interface AssistantSchedulerDeps {
  repo: Pick<SupabaseRepo, 'getOrganization'>;
  assistantRepo: AssistantRepoInterface;
  outboundQueue: OutboundQueue;
  orgId: string;
  logger: Logger;
  pollIntervalMs?: number;
  nowFn?: () => Date;
}

export class AssistantScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly pollIntervalMs: number;

  constructor(private readonly deps: AssistantSchedulerDeps) {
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
      'Update 6 AssistantScheduler started (focus timers & recurring bills)'
    );
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<{ focusCompleted: number; billAlerts: number }> {
    if (this.running) return { focusCompleted: 0, billAlerts: 0 };
    this.running = true;
    const counts = { focusCompleted: 0, billAlerts: 0 };

    const { repo, assistantRepo, outboundQueue, orgId, logger } = this.deps;

    try {
      const org = await repo.getOrganization(orgId);
      if (!org.modules?.super_assistant) return counts;

      const now = this.now();
      const nowIso = now.toISOString();

      // 1. Expired Focus Sprint Completion Pings
      const expired = await assistantRepo.getExpiredFocusSessions(orgId, nowIso);
      for (const s of expired) {
        const claimed = await assistantRepo.claimFocusCompletion(orgId, s.id);
        if (!claimed) continue;

        outboundQueue.enqueue({
          orgId,
          chatJid: s.target_chat_jid,
          text: sanitizeForStaffGroup(
            `[RD] 🎯 *Focus Sprint Complete (${s.duration_minutes}m)*\nTask: ${s.task_label}\nGreat work! Take a quick 5-minute break.`
          ),
        });
        counts.focusCompleted += 1;
      }

      // 2. Recurring Monthly Bills due within 3 days (alerted once per month)
      const targetChat = org.owner_group_jid ?? org.ops_group_jids[0];
      if (targetChat) {
        const todayIst = getISTDateString(now); // YYYY-MM-DD
        const monthKey = todayIst.slice(0, 7); // YYYY-MM
        const dayOfMonth = Number(todayIst.slice(8, 10));
        const bills = await assistantRepo.listRecurringBills(orgId);

        for (const bill of bills) {
          if (bill.last_paid_month === monthKey) continue;
          if (bill.last_reminded_month === monthKey) continue;

          const daysUntil = bill.due_day_of_month - dayOfMonth;
          if (daysUntil >= 0 && daysUntil <= 3) {
            const claimed = await assistantRepo.claimBillReminder(orgId, bill.id, monthKey);
            if (!claimed) continue;

            outboundQueue.enqueue({
              orgId,
              chatJid: targetChat,
              text: sanitizeForStaffGroup(
                `[RD] 🧾 *Upcoming Monthly Bill*\n• ${bill.bill_name}: ${formatINR(bill.amount_inr)}\n• Due: ${daysUntil === 0 ? 'TODAY' : `in ${daysUntil} day(s)`} (Day ${bill.due_day_of_month})\n_Reply \`/bill paid ${bill.bill_name}\` once settled._`
              ),
            });
            counts.billAlerts += 1;
          }
        }
      }
    } catch (err) {
      logger.error({ err }, 'AssistantScheduler tick failed');
    } finally {
      this.running = false;
    }

    return counts;
  }
}
