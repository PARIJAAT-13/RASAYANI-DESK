import type { Logger } from 'pino';
import { getISTDateString, getISTDayBounds } from '@rasayani/shared/parser';
import type {
  DigestJobType,
  DigestRun,
  DigestTriggerSource,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DlqWorker } from '../reliability/dlqWorker.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import {
  computeOwnerDigestMetrics,
  formatDuesRecall,
  formatMorningRoster,
  formatOwnerDigest,
} from './formatters.js';

export interface DigestDispatchRequest {
  orgId: string;
  jobType: DigestJobType;
  triggeredBy: DigestTriggerSource;
  overrideTargetJid?: string;
  quotedWaMessageId?: string;
  now?: Date;
}

export interface DigestDispatchResult {
  status:
    | 'sent'
    | 'skipped_empty'
    | 'already_sent'
    | 'disabled'
    | 'skipped_no_target'
    | 'failed';
  itemsCount: number;
  summaryText: string | null;
  run?: DigestRun | null;
}

export interface DigestDispatcherDeps {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  dlqWorker: DlqWorker;
  logger: Logger;
}

export class DigestDispatcher {
  constructor(private readonly deps: DigestDispatcherDeps) {}

  async dispatch(req: DigestDispatchRequest): Promise<DigestDispatchResult> {
    const { repo, outboundQueue, dlqWorker, logger } = this.deps;
    const now = req.now ?? new Date();
    const runDateIst = getISTDateString(now);
    const { dateLabel } = getISTDayBounds(now);

    try {
      const org = await repo.getOrganization(req.orgId);

      if (!org.modules?.digests) {
        logger.debug(
          { orgId: req.orgId, jobType: req.jobType },
          'Digest skipped because org.modules.digests is false'
        );
        return { status: 'disabled', itemsCount: 0, summaryText: null };
      }

      const schedule = await repo.getDigestSchedule(req.orgId);
      if (req.triggeredBy === 'cron' && schedule) {
        if (schedule.enabled_jobs?.[req.jobType] === false) {
          logger.debug(
            { orgId: req.orgId, jobType: req.jobType },
            'Digest job disabled in digest_schedules.enabled_jobs'
          );
          return { status: 'disabled', itemsCount: 0, summaryText: null };
        }
      }

      if (req.triggeredBy === 'cron') {
        const alreadyDone = await repo.hasCronDigestRun(
          req.orgId,
          req.jobType,
          runDateIst
        );
        if (alreadyDone) {
          logger.debug(
            { orgId: req.orgId, jobType: req.jobType, runDateIst },
            'Cron digest already ran today; idempotency guard skipped send'
          );
          return { status: 'already_sent', itemsCount: 0, summaryText: null };
        }
      }

      const targetJid =
        req.overrideTargetJid ??
        (req.jobType === 'owner_digest'
          ? (schedule?.owner_group_jid ??
            org.owner_group_jid ??
            org.admin_alert_jid ??
            null)
          : (schedule?.ops_group_jid ?? org.ops_group_jids[0] ?? null));

      if (!targetJid && req.triggeredBy !== 'dashboard_preview') {
        logger.warn(
          { orgId: req.orgId, jobType: req.jobType },
          'No target group JID configured for digest; skipping cleanly'
        );
        return {
          status: 'skipped_no_target',
          itemsCount: 0,
          summaryText: null,
        };
      }

      const records = await repo.getDigestCandidateRecords(req.orgId);

      let summaryText = '';
      let itemsCount = 0;

      if (req.jobType === 'owner_digest') {
        const metrics = computeOwnerDigestMetrics(org.name, records, now);
        summaryText = formatOwnerDigest(dateLabel, metrics);
        itemsCount =
          metrics.transactionCount +
          metrics.patientPendingItems.length +
          metrics.vendorDueItems.length +
          metrics.missedOverdueCount;
      } else if (req.jobType === 'morning_roster') {
        const isGeneralOps =
          !targetJid ||
          org.ops_group_jids.includes(targetJid) ||
          targetJid === schedule?.ops_group_jid;
        const roster = formatMorningRoster(dateLabel, records, {
          isGeneralOpsGroup: isGeneralOps,
          now,
        });
        summaryText = roster.text;
        itemsCount = roster.itemsCount;
      } else {
        const recall = formatDuesRecall(dateLabel, records, now);
        summaryText = recall.text;
        itemsCount = recall.itemsCount;
      }

      // Skip empty morning_roster & dues_recall on cron runs (owner_digest ALWAYS sends)
      if (
        req.triggeredBy === 'cron' &&
        req.jobType !== 'owner_digest' &&
        itemsCount === 0
      ) {
        const skippedRun = await repo.recordDigestRun({
          org_id: req.orgId,
          job_type: req.jobType,
          run_date_ist: runDateIst,
          triggered_by: req.triggeredBy,
          status: 'skipped_empty',
          target_jid: targetJid,
          items_count: 0,
          summary_text: summaryText,
        });
        return {
          status: 'skipped_empty',
          itemsCount: 0,
          summaryText,
          run: skippedRun,
        };
      }

      const run = await repo.recordDigestRun({
        org_id: req.orgId,
        job_type: req.jobType,
        run_date_ist: runDateIst,
        triggered_by: req.triggeredBy,
        status: req.triggeredBy === 'dashboard_preview' ? 'preview' : 'sent',
        target_jid: targetJid,
        items_count: itemsCount,
        summary_text: summaryText,
      });

      if (!run) {
        // Unique index conflict on concurrent cron restart
        return { status: 'already_sent', itemsCount: 0, summaryText: null };
      }

      if (targetJid && req.triggeredBy !== 'dashboard_preview') {
        outboundQueue.enqueue({
          orgId: req.orgId,
          chatJid: targetJid,
          text: summaryText,
          quotedWaMessageId: req.quotedWaMessageId,
          onSent: async (sentMessageId) => {
            if (sentMessageId) {
              await repo
                .updateDigestRunSentMessageId(run.id, sentMessageId)
                .catch((err) => {
                  logger.warn(
                    { err, runId: run.id },
                    'Failed to persist sent_message_id on digest_runs'
                  );
                });
            }
          },
        });
      }

      return {
        status: 'sent',
        itemsCount,
        summaryText,
        run,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(
        { err, orgId: req.orgId, jobType: req.jobType },
        'Digest dispatch failed'
      );

      await repo
        .recordDigestRun({
          org_id: req.orgId,
          job_type: req.jobType,
          run_date_ist: runDateIst,
          triggered_by: req.triggeredBy,
          status: 'failed',
          target_jid: req.overrideTargetJid ?? null,
          items_count: 0,
          summary_text: '',
          error_message: message,
        })
        .catch(() => {});

      await dlqWorker
        .enqueue(
          req.orgId,
          'db_write',
          {
            kind: 'digest_dispatch',
            orgId: req.orgId,
            jobType: req.jobType,
            runDateIst,
          },
          err
        )
        .catch(() => {});

      return {
        status: 'failed',
        itemsCount: 0,
        summaryText: null,
      };
    }
  }
}
