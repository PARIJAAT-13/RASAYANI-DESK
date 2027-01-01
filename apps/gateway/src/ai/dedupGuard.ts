import type { AIExtractionResult, LedgerRecord } from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';

export type DedupCheckResult =
  | { status: 'ok' }
  | {
      status: 'hard_duplicate';
      existingRecord: LedgerRecord;
      replyMessage: string;
    }
  | {
      status: 'soft_duplicate';
      existingRecord: LedgerRecord;
      questionText: string;
    };

export function normalizeUtr(utr: string | null | undefined): string | null {
  const cleaned = utr?.trim().toUpperCase().replace(/\s+/g, '') ?? '';
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Rule V3 (UPI / Bill Duplicate Protection):
 * - Hard check: matching non-void `utr_or_ref` in `ledger_records` -> block insert immediately.
 * - Soft check: missing UTR + same `amount_inr` & `entity_name` within last 10 mins -> trigger clarification.
 */
export async function checkDuplicateEntry(
  repo: Pick<SupabaseRepo, 'findRecordByUtr' | 'findRecentSimilarRecord'>,
  params: {
    orgId: string;
    extraction: AIExtractionResult;
    sourceMediaType: 'text' | 'audio' | 'image' | 'pdf';
  }
): Promise<DedupCheckResult> {
  const { orgId, extraction, sourceMediaType } = params;
  const utr = normalizeUtr(extraction.utr_or_ref);

  if (utr) {
    const existing = await repo.findRecordByUtr(orgId, utr);
    if (existing) {
      return {
        status: 'hard_duplicate',
        existingRecord: existing,
        replyMessage: `[RD] ⚠️ Duplicate UPI skipped — UTR ${utr} was already logged as ${existing.short_code}.`,
      };
    }
    return { status: 'ok' };
  }

  const shouldSoftCheck =
    extraction.amount !== null &&
    extraction.amount > 0 &&
    (sourceMediaType === 'image' ||
      sourceMediaType === 'pdf' ||
      extraction.record_type === 'payment');

  if (shouldSoftCheck && extraction.amount !== null) {
    const similar = await repo.findRecentSimilarRecord(
      orgId,
      extraction.amount,
      extraction.entity_name,
      10
    );
    if (similar) {
      return {
        status: 'soft_duplicate',
        existingRecord: similar,
        questionText: `[RD] ⚠️ Looks similar to ${similar.short_code} (₹${extraction.amount}). Reply "confirm" to log again or "skip" to ignore.`,
      };
    }
  }

  return { status: 'ok' };
}
