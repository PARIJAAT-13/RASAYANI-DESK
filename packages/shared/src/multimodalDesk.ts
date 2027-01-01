import {
  extractHashtagsFromText,
  matchHashtagRoute,
  normalizeHashtag,
} from './hashtagRouter.js';
import type { HashtagRoute } from './types.js';

export const MULTIMODAL_CONFIDENCE_THRESHOLD = 0.72;
export const MAX_DESK_PREVIEW_BYTES = 1_500_000; // 1.5 MB preview cap

const SPOKEN_HASHTAG_RULES: Array<[RegExp, string]> = [
  [/\b(?:hashtag\s+vendor|tag\s+vendor|vendor\s+payment\s+mein\s+daalo|vendor\s+payment\s+log)\b/gi, '#vendor'],
  [/\b(?:hashtag\s+therapy|tag\s+therapy|therapy\s+log|panchakarma\s+note|therapy\s+mein\s+daalo)\b/gi, '#therapy'],
  [/\b(?:hashtag\s+expense|tag\s+expense|kharcha\s+likho|kharcha\s+note|expense\s+mein\s+daalo)\b/gi, '#expense'],
  [/\b(?:hashtag\s+income|tag\s+income|payment\s+aaya|collection\s+likho|income\s+mein\s+daalo)\b/gi, '#income'],
  [/\b(?:hashtag\s+finance|tag\s+finance|finance\s+mein\s+daalo)\b/gi, '#finance'],
  [/\b(?:hashtag\s+notes?|tag\s+notes?|note\s+save\s+karo|notes?\s+mein\s+daalo)\b/gi, '#notes'],
  [/\b(?:hashtag\s+remind(?:er)?|tag\s+remind(?:er)?|yaad\s+dilana|reminder\s+lagao)\b/gi, '#reminder'],
];

/**
 * Converts spoken EN/HI/Hinglish phrases and dynamic custom tags into `#hashtags`.
 */
export function normalizeSpokenHashtags(
  transcript: string,
  availableRoutes: HashtagRoute[]
): string {
  let out = transcript;

  for (const [rx, replacement] of SPOKEN_HASHTAG_RULES) {
    out = out.replace(rx, ` ${replacement} `);
  }

  // Dynamic match: "hashtag <custom>" or "tag <custom>"
  out = out.replace(/\b(?:hash\s*tag|tag)\s+([a-z0-9_]{2,32})\b/gi, (full, word: string) => {
    const candidate = normalizeHashtag(word);
    if (!candidate) return full;
    const matched = matchHashtagRoute([candidate], availableRoutes);
    return matched ? ` ${matched.hashtag} ` : ` ${candidate} `;
  });

  return out.replace(/\s+/g, ' ').trim();
}

export interface DeskOcrExtraction {
  ocr_text: string;
  suggested_hashtag: string | null;
  confidence: number;
  amount_inr: number | null;
  party_name: string | null;
  invoice_no: string | null;
  date_text: string | null;
  line_items: string[];
  summary: string;
  detected_language: string;
  missing_fields: string[];
}

export function buildOcrExtractionPrompt(availableRoutes: HashtagRoute[]): string {
  const activeTags = availableRoutes
    .filter((r) => r.is_active)
    .map(
      (r) =>
        `- ${r.hashtag} (${r.display_label} -> ${r.target_bucket}${
          r.aliases.length ? `, aliases: ${r.aliases.join(', ')}` : ''
        }${r.requires_amount ? ', requires amount' : ''}${
          r.requires_party ? ', requires party/vendor' : ''
        })`
    )
    .join('\n');

  return [
    'You are the OCR & structured data extractor for Rasayani Ayurveda clinic (Hyderabad, India).',
    'Read the attached receipt, handwritten slip, PDF bill, or invoice carefully.',
    'Return ONLY valid JSON matching this exact shape:',
    '{',
    '  "ocr_text": "exact readable text from document",',
    '  "suggested_hashtag": "#vendor or matching tag from list or null",',
    '  "confidence": 0.0 to 1.0,',
    '  "amount_inr": number or null,',
    '  "party_name": "vendor or patient name or null",',
    '  "invoice_no": "bill/invoice/UTR ref or null",',
    '  "date_text": "date shown or null",',
    '  "line_items": ["item 1", "item 2"],',
    '  "summary": "short 1-line summary",',
    '  "detected_language": "en | hi | te | hinglish",',
    '  "missing_fields": ["amount" | "party"]',
    '}',
    'If the image is blurry, cropped, or unreadable, set confidence < 0.65 and list missing_fields honestly.',
    'Active clinic hashtag routes:',
    activeTags || '- #expense\n- #vendor\n- #income\n- #therapy\n- #notes',
  ].join('\n');
}

export interface MultimodalRoutingDecision {
  decision: 'auto_file' | 'rough_draft';
  resolvedHashtag: string | null;
  resolvedRoute: HashtagRoute | null;
  missingFields: string[];
  reason: string;
}

export function evaluateMultimodalConfidence(input: {
  captionText?: string | null;
  extraction: Pick<
    DeskOcrExtraction,
    'suggested_hashtag' | 'confidence' | 'amount_inr' | 'party_name' | 'missing_fields'
  >;
  availableRoutes: HashtagRoute[];
}): MultimodalRoutingDecision {
  const { captionText, extraction, availableRoutes } = input;

  // Explicit caption #hashtag ALWAYS wins over AI guess
  const captionTags = extractHashtagsFromText(captionText ?? '').hashtags;
  let resolvedRoute = matchHashtagRoute(captionTags, availableRoutes);
  let resolvedHashtag: string | null = resolvedRoute?.hashtag ?? captionTags[0] ?? null;

  if (!resolvedRoute && extraction.suggested_hashtag) {
    const norm = normalizeHashtag(extraction.suggested_hashtag);
    if (norm) {
      resolvedRoute = matchHashtagRoute([norm], availableRoutes);
      if (resolvedRoute) resolvedHashtag = resolvedRoute.hashtag;
    }
  }

  if (!resolvedRoute) {
    return {
      decision: 'rough_draft',
      resolvedHashtag,
      resolvedRoute: null,
      missingFields: ['hashtag'],
      reason: 'no_matching_hashtag_route',
    };
  }

  const missing: string[] = [];
  if (
    resolvedRoute.requires_amount &&
    (extraction.amount_inr === null || extraction.amount_inr <= 0)
  ) {
    missing.push('amount');
  }
  if (
    resolvedRoute.requires_party &&
    (!extraction.party_name || extraction.party_name.trim().length < 2)
  ) {
    missing.push('party');
  }

  if (missing.length > 0) {
    return {
      decision: 'rough_draft',
      resolvedHashtag: resolvedRoute.hashtag,
      resolvedRoute,
      missingFields: missing,
      reason: 'missing_required_fields',
    };
  }

  if (extraction.confidence < MULTIMODAL_CONFIDENCE_THRESHOLD) {
    return {
      decision: 'rough_draft',
      resolvedHashtag: resolvedRoute.hashtag,
      resolvedRoute,
      missingFields: extraction.missing_fields ?? [],
      reason: 'low_confidence',
    };
  }

  return {
    decision: 'auto_file',
    resolvedHashtag: resolvedRoute.hashtag,
    resolvedRoute,
    missingFields: [],
    reason: 'confident_and_complete',
  };
}
