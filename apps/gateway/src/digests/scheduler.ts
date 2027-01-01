import type { Logger } from 'pino';
import { getISTDateString, getISTHHMM } from '@rasayani/shared/parser';
import type { DigestJobType } from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DigestDispatcher } from './digestDispatcher.js';

export interface DigestSchedulerOptions {
  repo: SupabaseRepo;
  dispatcher: DigestDispatcher;
  logger: Logger;
  tickIntervalMs?: number;
  nowFn?: () => Date;
}

/**
 * Lightweight IST minute-tick scheduler for morning_roster, dues_recall, and owner_digest.
 */
export class DigestScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly firedMinutes = new Set<string>();
  private readonly tickIntervalMs: number;
  private readonly nowFn: () => Date;

  constructor(private readonly options: DigestSchedulerOptions) {
    this.tickIntervalMs = options.tickIntervalMs ?? 60_000;
    this.nowFn = options.nowFn ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickIntervalMs);
    this.options.logger.info(
      { tickIntervalMs: this.tickIntervalMs },
      'Module 2 IST DigestScheduler started'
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
    let triggeredCount = 0;

    try {
      const now = explicitNow ?? this.nowFn();
      const currentHHMM = getISTHHMM(now);
      const currentDateIst = getISTDateString(now);

      // Prune stale in-memory keys from previous days
      for (const key of this.firedMinutes) {
        if (!key.includes(`:${currentDateIst}:`)) {
          this.firedMinutes.delete(key);
        }
      }

      const schedules = await this.options.repo.listAllDigestSchedules();
      for (const schedule of schedules) {
        const jobs: Array<{ jobType: DigestJobType; timeHHMM: string }> = [
          { jobType: 'morning_roster', timeHHMM: schedule.morning_roster_time },
          { jobType: 'dues_recall', timeHHMM: schedule.recall_time },
          { jobType: 'owner_digest', timeHHMM: schedule.owner_digest_time },
        ];

        for (const job of jobs) {
          if (job.timeHHMM !== currentHHMM) continue;
          if (schedule.enabled_jobs?.[job.jobType] === false) continue;

          const dedupKey = `${schedule.org_id}:${job.jobType}:${currentDateIst}:${currentHHMM}`;
          if (this.firedMinutes.has(dedupKey)) continue;
          this.firedMinutes.add(dedupKey);

          const res = await this.options.dispatcher.dispatch({
            orgId: schedule.org_id,
            jobType: job.jobType,
            triggeredBy: 'cron',
            now,
          });
          if (res.status === 'sent' || res.status === 'skipped_empty') {
            triggeredCount += 1;
          }
        }
      }
    } catch (err) {
      this.options.logger.error({ err }, 'DigestScheduler tick failed');
    } finally {
      this.running = false;
    }

    return triggeredCount;
  }
}
