import type { HashtagRoute, HashtagTargetBucket } from './types.js';

export const VALID_TARGET_BUCKETS: readonly HashtagTargetBucket[] = [
  'income',
  'expense',
  'vendor_payment',
  'finance',
  'therapy',
  'notes',
  'reminders',
  'custom_log',
] as const;

export const FINANCIAL_BUCKETS: ReadonlySet<HashtagTargetBucket> = new Set([
  'income',
  'expense',
  'vendor_payment',
  'finance',
]);

export function isFinancialBucket(bucket: HashtagTargetBucket | string): boolean {
  return FINANCIAL_BUCKETS.has(bucket as HashtagTargetBucket);
}

/**
 * Normalizes a hashtag into lowercase `#tag` format.
 * Returns null if invalid (must match `^#[a-z0-9_]{2,32}$`).
 */
export function normalizeHashtag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/[^a-z0-9_]/g, '');
  if (!/^[a-z0-9_]{2,32}$/.test(cleaned)) return null;
  return `#${cleaned}`;
}

export function extractHashtagsFromText(text: string | null | undefined): {
  hashtags: string[];
  cleanText: string;
} {
  if (!text) return { hashtags: [], cleanText: '' };
  const found: string[] = [];
  const seen = new Set<string>();
  const matches = text.matchAll(/(?:^|\s)(#[a-zA-Z0-9_]{2,32})\b/g);
  for (const m of matches) {
    const norm = normalizeHashtag(m[1]);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      found.push(norm);
    }
  }
  const cleanText = text
    .replace(/(?:^|\s)#[a-zA-Z0-9_]{2,32}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { hashtags: found, cleanText };
}

export function matchHashtagRoute(
  hashtags: string[],
  routes: HashtagRoute[]
): HashtagRoute | null {
  if (hashtags.length === 0 || routes.length === 0) return null;
  const active = routes.filter((r) => r.is_active);
  for (const rawTag of hashtags) {
    const norm = normalizeHashtag(rawTag);
    if (!norm) continue;
    const direct = active.find((r) => normalizeHashtag(r.hashtag) === norm);
    if (direct) return direct;
    const aliased = active.find((r) =>
      (r.aliases ?? []).some((a) => normalizeHashtag(a) === norm)
    );
    if (aliased) return aliased;
  }
  return null;
}

export function extractAmountInrFromText(text: string): number | null {
  if (!text) return null;
  // Support 2.5k / 3k shorthand
  const kMatch = text.match(
    /(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)\s*k\b/i
  );
  if (kMatch) {
    const val = Number(kMatch[1]) * 1000;
    if (Number.isFinite(val) && val > 0) return Math.round(val * 100) / 100;
  }

  // Prefer explicit currency-prefixed amounts first
  const currMatch = text.match(
    /(?:₹|rs\.?|inr)\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/i
  );
  if (currMatch) {
    const val = Number(currMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) return val;
  }

  // Otherwise standalone numeric amount (>= 10, not part of a 10-digit phone number)
  const nums = text.matchAll(/\b(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d{2,7}(?:\.\d{1,2})?)\b/g);
  for (const n of nums) {
    const raw = n[1].replace(/,/g, '');
    if (raw.length >= 10) continue;
    const val = Number(raw);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return null;
}

function cleanPartyCandidate(text: string): string | null {
  const cleaned = text
    .replace(/(?:₹|rs\.?|inr)\s*[\d,]+(?:\.\d{1,2})?\s*k?/gi, ' ')
    .replace(/\b\d+(?:\.\d{1,2})?\s*k?\b/gi, ' ')
    .replace(
      /\b(?:paid|received|for|to|from|by|upi|cash|card|bank|gpay|phonepe|paytm|via|on|today|kal|yesterday|aaj|done|bill|payment|rupees?|rs|inr)\b/gi,
      ' '
    )
    .replace(/[.,;:|()\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 2) return null;
  const words = cleaned.split(' ').slice(0, 4).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface StructuredLogExtraction {
  amountInr: number | null;
  partyName: string | null;
  title: string;
  missingFields: Array<'amount' | 'party'>;
}

export function extractStructuredLogFields(
  cleanText: string,
  route: Pick<HashtagRoute, 'requires_amount' | 'requires_party' | 'display_label'>
): StructuredLogExtraction {
  const amountInr = extractAmountInrFromText(cleanText);
  const toMatch = cleanText.match(
    /\b(?:to|from|vendor|for|party)\s+([A-Za-z][A-Za-z0-9\s.&]{1,40}?)(?:\s+(?:₹|rs\.?|inr|\d|upi|cash|bank|card|bill|paid|done)\b|$)/i
  );
  const partyName = toMatch?.[1]?.trim()
    ? toMatch[1].trim()
    : cleanPartyCandidate(cleanText);

  const title = cleanText.trim() || `${route.display_label} entry`;
  const missingFields: Array<'amount' | 'party'> = [];
  if (route.requires_amount && (amountInr === null || amountInr <= 0)) {
    missingFields.push('amount');
  }
  if (route.requires_party && (!partyName || partyName.length < 2)) {
    missingFields.push('party');
  }

  return { amountInr, partyName, title, missingFields };
}

export type ParsedTagAdminCommand =
  | {
      action: 'add';
      hashtag: string;
      targetBucket: HashtagTargetBucket;
      displayLabel: string;
      requiresAmount: boolean;
      requiresParty: boolean;
      requiresApproval: boolean;
    }
  | { action: 'list' }
  | { action: 'remove'; hashtag: string }
  | { action: 'invalid'; usage: string };

const DEFAULT_BUCKET_LABELS: Record<HashtagTargetBucket, string> = {
  income: 'Income',
  expense: 'Expenses',
  vendor_payment: 'Vendor Payments',
  finance: 'Finance',
  therapy: 'Therapy Logs',
  notes: 'Clinic Notes',
  reminders: 'Reminders',
  custom_log: 'Custom Logs',
};

export function parseTagAdminCommand(text: string | null | undefined): ParsedTagAdminCommand | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!/^\/tag\b/i.test(trimmed)) return null;

  if (/^\/tag\s+list\s*$/i.test(trimmed)) {
    return { action: 'list' };
  }

  const removeMatch = trimmed.match(/^\/tag\s+(?:remove|delete|rm)\s+(\S+)\s*$/i);
  if (removeMatch) {
    const tag = normalizeHashtag(removeMatch[1]);
    if (!tag) {
      return { action: 'invalid', usage: 'Usage: /tag remove #mytag' };
    }
    return { action: 'remove', hashtag: tag };
  }

  // Support:
  //   /tag add #stock                       -> custom_log
  //   /tag add #stock Clinic stock alerts   -> custom_log + displayLabel
  //   /tag add #panchakarma therapy         -> explicit valid bucket
  //   /tag add #vendor expense requires_amount
  const addMatch = trimmed.match(/^\/tag\s+add\s+(\S+)(?:\s+([\s\S]+))?$/i);
  if (addMatch) {
    const tag = normalizeHashtag(addMatch[1]);
    if (!tag) {
      return {
        action: 'invalid',
        usage: `Usage: /tag add #stock [description or bucket]. Valid buckets: ${VALID_TARGET_BUCKETS.join(', ')}`,
      };
    }

    const restRaw = (addMatch[2] ?? '').trim();
    const restParts = restRaw ? restRaw.split(/\s+/) : [];
    const firstWord = (restParts[0] ?? '').toLowerCase() as HashtagTargetBucket;
    const hasExplicitBucket = VALID_TARGET_BUCKETS.includes(firstWord);

    // Reject single snake_case tokens like `unknown_bucket` that look like an invalid bucket name
    if (
      restParts.length === 1 &&
      !hasExplicitBucket &&
      /^[a-z]+_[a-z0-9_]+$/.test(firstWord) &&
      !/^(?:requires_amount|requires_party|auto_approve)$/.test(firstWord)
    ) {
      return {
        action: 'invalid',
        usage: `Unknown bucket "${restParts[0]}". Valid buckets: ${VALID_TARGET_BUCKETS.join(', ')}`,
      };
    }

    const inferredBucket: HashtagTargetBucket =
      tag === '#income' || tag === '#collection' || tag === '#fee'
        ? 'income'
        : tag === '#expense' || tag === '#spend'
          ? 'expense'
          : tag === '#vendor' || tag === '#supplier'
            ? 'vendor_payment'
            : tag === '#therapy' || tag === '#panchakarma'
              ? 'therapy'
              : tag === '#note' || tag === '#notes'
                ? 'notes'
                : tag === '#remind' || tag === '#reminder'
                  ? 'reminders'
                  : 'custom_log';

    const targetBucket: HashtagTargetBucket = hasExplicitBucket
      ? firstWord
      : inferredBucket;
    const trailingText = hasExplicitBucket
      ? restParts.slice(1).join(' ')
      : restRaw;
    const extras = trailingText.toLowerCase();

    const isFin = isFinancialBucket(targetBucket);
    const requiresAmount = /requires_amount|amount/.test(extras) || isFin;
    const requiresParty = /requires_party|party/.test(extras) || targetBucket === 'vendor_payment';
    const requiresApproval = isFin && !/auto_approve/.test(extras);
    const prettyTag = tag.slice(1).replace(/_/g, ' ');
    const customLabel = trailingText
      .replace(/\b(?:requires_amount|requires_party|auto_approve)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const displayLabel =
      customLabel ||
      prettyTag.charAt(0).toUpperCase() + prettyTag.slice(1) ||
      DEFAULT_BUCKET_LABELS[targetBucket];

    return {
      action: 'add',
      hashtag: tag,
      targetBucket,
      displayLabel,
      requiresAmount,
      requiresParty,
      requiresApproval,
    };
  }

  return {
    action: 'invalid',
    usage: 'Usage: /tag list | /tag add #name <bucket> [requires_amount] | /tag remove #name',
  };
}
