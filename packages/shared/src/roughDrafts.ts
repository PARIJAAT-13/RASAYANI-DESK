import { formatINR } from './parser.js';
import {
  extractAmountInrFromText,
  extractHashtagsFromText,
  extractStructuredLogFields,
  matchHashtagRoute,
  normalizeHashtag,
} from './hashtagRouter.js';
import type {
  DeskRoughCategory,
  DeskRoughDraft,
  HashtagRoute,
} from './types.js';

const CASUAL_PATTERNS: RegExp[] = [
  /^(?:ok+|okay+|k+|okk+|done|got it|noted|thanks?|thank\s*you|ty|tq|thx|welcome|sure|yes|yeah|yep|no|nope|hmm+|accha|acha|theek\s*hai|thik\s*hai|ji|hanji|haan|nahi|hello|hi+|hey+|good\s*(?:morning|afternoon|evening|night)|gm|gn|morning|bye|see\s*you|coming|on\s*my\s*way|reached|left|haha+|hehe+|lol)[\s!.?🙏👍✅😊]*$/i,
];

const CLINIC_LOG_KEYWORDS =
  /\b(?:paid|pay|payment|received|recv|collected|fee|fees|bill|invoice|receipt|expense|spend|spent|kharcha|vendor|supplier|herbs?|oil|tailam|churna|kashayam|abhyangam?|shirodhara|panchakarma|basti|nasya|therapy|session|treatment|consultation|medicine|refill|bought|purchased|rent|salary|electricity|reminder|remind|followup|follow-up|note|memo)\b/i;

export function isCasualChatter(text: string | null | undefined): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  // Slash commands, hashtags, or digits are never casual chatter
  if (trimmed.startsWith('/') || /#[a-z0-9_]{2,}/i.test(trimmed) || /\d/.test(trimmed)) {
    return false;
  }
  // Pure emojis / punctuation
  const withoutEmoji = trimmed.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}\s.,!?'"()\-]+/gu, '');
  if (!withoutEmoji) return true;
  if (withoutEmoji.length < 3) return true;
  return CASUAL_PATTERNS.some((rx) => rx.test(trimmed));
}

export function guessRoughCategory(text: string): DeskRoughCategory {
  const lower = text.toLowerCase();
  if (/\b(?:vendor|supplier|herbs?|tailam|oil\s+bill|wholesaler)\b/.test(lower)) {
    return 'vendor_payment';
  }
  if (/\b(?:received|recv|collected|fee|fees|income|consultation\s+paid|aaya)\b/.test(lower)) {
    return 'income';
  }
  if (/\b(?:paid|expense|spent|spend|kharcha|bought|purchased|bill|petrol|electricity|rent)\b/.test(lower)) {
    return 'expense';
  }
  if (/\b(?:abhyangam?|shirodhara|panchakarma|basti|nasya|therapy|session|treatment)\b/.test(lower)) {
    return 'therapy';
  }
  if (/\b(?:remind|reminder|yaad|kal\s+\d|tomorrow\s+\d|followup|follow-up)\b/.test(lower)) {
    return 'reminders';
  }
  if (/\b(?:note|memo|remember)\b/.test(lower)) {
    return 'notes';
  }
  return 'uncategorized';
}

export interface LogCompletenessResult {
  status: 'complete' | 'needs_clarification' | 'ignore_casual';
  roughCategory: DeskRoughCategory;
  suggestedHashtag: string | null;
  missingFields: string[];
  followupQuestion: string | null;
  amountInr: number | null;
  partyName: string | null;
}

export function classifyLogCompleteness(input: {
  rawText: string;
  matchedRoute: HashtagRoute | null;
  unknownHashtags?: string[];
  extractedFields?: {
    amountInr?: number | null;
    partyName?: string | null;
    missingFields?: string[];
  };
  aiConfidence?: number;
}): LogCompletenessResult {
  const { rawText, matchedRoute } = input;
  const trimmed = rawText.trim();
  const confidence = input.aiConfidence ?? (matchedRoute ? 0.9 : 0.45);

  if (!matchedRoute && (input.unknownHashtags ?? []).length === 0 && isCasualChatter(trimmed)) {
    return {
      status: 'ignore_casual',
      roughCategory: 'uncategorized',
      suggestedHashtag: null,
      missingFields: [],
      followupQuestion: null,
      amountInr: null,
      partyName: null,
    };
  }

  const amountInr =
    input.extractedFields?.amountInr ?? extractAmountInrFromText(trimmed);
  const partyName = input.extractedFields?.partyName ?? null;

  // Case 1: Known hashtag route matched
  if (matchedRoute) {
    const struct = input.extractedFields?.missingFields
      ? {
          amountInr,
          partyName,
          missingFields: input.extractedFields.missingFields,
        }
      : extractStructuredLogFields(
          extractHashtagsFromText(trimmed).cleanText,
          matchedRoute
        );

    const missing = [...struct.missingFields];
    if (missing.length === 0 && confidence >= 0.72) {
      return {
        status: 'complete',
        roughCategory:
          matchedRoute.target_bucket === 'custom_log'
            ? 'uncategorized'
            : (matchedRoute.target_bucket as DeskRoughCategory),
        suggestedHashtag: matchedRoute.hashtag,
        missingFields: [],
        followupQuestion: null,
        amountInr: struct.amountInr,
        partyName: struct.partyName,
      };
    }

    const amtLabel = struct.amountInr ? formatINR(struct.amountInr) : null;
    let question = `Quick check for ${matchedRoute.display_label}: `;
    if (missing.includes('amount') && missing.includes('party')) {
      question += 'please share the ₹ amount and name/vendor.';
    } else if (missing.includes('amount')) {
      question += `what was the ₹ amount${struct.partyName ? ` for ${struct.partyName}` : ''}?`;
    } else if (missing.includes('party')) {
      question +=
        matchedRoute.target_bucket === 'vendor_payment'
          ? `which vendor was ${amtLabel ?? 'this'} paid to?`
          : `who is ${amtLabel ?? 'this entry'} for?`;
    } else {
      question = 'Could you confirm the category or details in 1 short line?';
    }

    return {
      status: 'needs_clarification',
      roughCategory:
        matchedRoute.target_bucket === 'custom_log'
          ? 'uncategorized'
          : (matchedRoute.target_bucket as DeskRoughCategory),
      suggestedHashtag: matchedRoute.hashtag,
      missingFields: missing,
      followupQuestion: question,
      amountInr: struct.amountInr,
      partyName: struct.partyName,
    };
  }

  // Case 2: Unknown hashtag used (e.g., #petrol 500)
  if ((input.unknownHashtags ?? []).length > 0) {
    const unknownTag = input.unknownHashtags![0];
    const rough = guessRoughCategory(trimmed);
    const amtText = amountInr ? `${formatINR(amountInr)} ` : '';
    return {
      status: 'needs_clarification',
      roughCategory: rough,
      suggestedHashtag: rough !== 'uncategorized' ? `#${rough === 'vendor_payment' ? 'vendor' : rough}` : null,
      missingFields: ['hashtag'],
      followupQuestion: `I don't have a rule for ${unknownTag} yet. Should I file ${amtText}under #expense, #vendor, or #notes?`,
      amountInr,
      partyName,
    };
  }

  // Case 3: Plausible untagged clinic log (has amount or clinic keywords)
  const hasSignal = amountInr !== null || CLINIC_LOG_KEYWORDS.test(trimmed);
  if (!hasSignal) {
    return {
      status: 'ignore_casual',
      roughCategory: 'uncategorized',
      suggestedHashtag: null,
      missingFields: [],
      followupQuestion: null,
      amountInr: null,
      partyName: null,
    };
  }

  const rough = guessRoughCategory(trimmed);
  const amtText = amountInr ? `Got ${formatINR(amountInr)} — ` : '';
  const question =
    amountInr !== null
      ? `${amtText}was this an Expense, Vendor Payment, or Patient Income, and for what?`
      : 'Quick check: should I save this under #therapy, #notes, #expense, or #vendor?';

  return {
    status: 'needs_clarification',
    roughCategory: rough,
    suggestedHashtag:
      rough !== 'uncategorized'
        ? `#${rough === 'vendor_payment' ? 'vendor' : rough === 'reminders' ? 'reminder' : rough}`
        : null,
    missingFields: [
      ...(amountInr === null && ['expense', 'income', 'vendor_payment'].includes(rough)
        ? ['amount']
        : []),
      'category',
    ],
    followupQuestion: question,
    amountInr,
    partyName,
  };
}

const WORD_TO_TAG: Array<[RegExp, string]> = [
  [/\b(?:vendor|supplier|herb\s*vendor)\b/i, '#vendor'],
  [/\b(?:expense|exp|kharcha|spend)\b/i, '#expense'],
  [/\b(?:income|collection|fee|fees|patient\s*paid)\b/i, '#income'],
  [/\b(?:finance|fin)\b/i, '#finance'],
  [/\b(?:therapy|panchakarma|abhyanga|shirodhara|session)\b/i, '#therapy'],
  [/\b(?:notes?|memo)\b/i, '#notes'],
  [/\b(?:remind|reminder|followup)\b/i, '#reminder'],
];

export interface MergedFollowupResult {
  readyToFile: boolean;
  resolvedRoute: HashtagRoute | null;
  mergedFields: {
    amount_inr: number | null;
    party_name: string | null;
    title: string;
    chosen_hashtag: string | null;
  };
  missingFields: string[];
}

export function mergeFollowupAnswer(input: {
  draft: Pick<
    DeskRoughDraft,
    'raw_text' | 'rough_category' | 'suggested_hashtag' | 'extracted_json'
  >;
  replyText: string;
  availableRoutes: HashtagRoute[];
}): MergedFollowupResult {
  const { draft, replyText, availableRoutes } = input;
  const { hashtags, cleanText } = extractHashtagsFromText(replyText);

  // 1. Determine chosen hashtag from reply (explicit > keyword > draft's suggested)
  let resolvedRoute = matchHashtagRoute(hashtags, availableRoutes);
  if (!resolvedRoute) {
    for (const [rx, fallbackTag] of WORD_TO_TAG) {
      if (rx.test(replyText)) {
        resolvedRoute = matchHashtagRoute([fallbackTag], availableRoutes);
        if (resolvedRoute) break;
      }
    }
  }
  if (!resolvedRoute && draft.suggested_hashtag) {
    const norm = normalizeHashtag(draft.suggested_hashtag);
    if (norm) resolvedRoute = matchHashtagRoute([norm], availableRoutes);
  }
  if (!resolvedRoute && draft.rough_category && draft.rough_category !== 'uncategorized') {
    const fallback =
      draft.rough_category === 'vendor_payment'
        ? '#vendor'
        : draft.rough_category === 'reminders'
          ? '#reminder'
          : `#${draft.rough_category}`;
    resolvedRoute = matchHashtagRoute([fallback], availableRoutes);
  }

  // 2. Merge amount & party
  const replyAmount = extractAmountInrFromText(cleanText);
  const prevAmount =
    typeof draft.extracted_json?.amount_inr === 'number'
      ? draft.extracted_json.amount_inr
      : extractAmountInrFromText(draft.raw_text);
  const amountInr = replyAmount ?? prevAmount ?? null;

  const replyCleanNoCat = cleanText
    .replace(/\b(?:vendor|supplier|expense|exp|income|finance|therapy|notes?|memo|reminder|remind|paid|to|from|for|it|was|this|is|under|file)\b/gi, ' ')
    .replace(/(?:₹|rs\.?|inr)\s*[\d,]+(?:\.\d{1,2})?\s*k?/gi, ' ')
    .replace(/\b\d+(?:\.\d{1,2})?\s*k?\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const prevParty =
    typeof draft.extracted_json?.party_name === 'string' &&
    draft.extracted_json.party_name.trim()
      ? draft.extracted_json.party_name.trim()
      : null;
  const partyName =
    replyCleanNoCat.length >= 2 ? replyCleanNoCat : prevParty;

  const baseTitle =
    (typeof draft.extracted_json?.title === 'string' && draft.extracted_json.title.trim()) ||
    extractHashtagsFromText(draft.raw_text).cleanText ||
    draft.raw_text.trim();
  const title = partyName && !baseTitle.toLowerCase().includes(partyName.toLowerCase())
    ? `${partyName} — ${baseTitle}`.slice(0, 180)
    : baseTitle.slice(0, 180);

  const missingFields: string[] = [];
  if (!resolvedRoute) {
    missingFields.push('hashtag');
  } else {
    if (resolvedRoute.requires_amount && (amountInr === null || amountInr <= 0)) {
      missingFields.push('amount');
    }
    if (resolvedRoute.requires_party && (!partyName || partyName.length < 2)) {
      missingFields.push('party');
    }
  }

  return {
    readyToFile: Boolean(resolvedRoute) && missingFields.length === 0,
    resolvedRoute,
    mergedFields: {
      amount_inr: amountInr,
      party_name: partyName,
      title,
      chosen_hashtag: resolvedRoute?.hashtag ?? null,
    },
    missingFields,
  };
}
