import crypto from 'node:crypto';
import { applyQuietHoursIst } from './reminders.js';
import type {
  ReminderDeliveryMode,
  ReminderPrefs,
  ReminderPriority,
  VoiceLocale,
} from './types.js';

export const MAX_VOICE_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/ogg',
  'audio/opus',
  'audio/webm',
]);

/**
 * Escalation offsets from the PREVIOUS step:
 * - Step 0 (T+0m): Initial Voice Note (PTT) + RM-xxxx card -> next ping in +2m (T+2m)
 * - Step 1 (T+2m): Crisp Text Nudge                        -> next ping in +3m (T+5m)
 * - Step 2 (T+5m): 2nd Urgent Voice Note (PTT)             -> next ping in +5m (T+10m)
 * - Step 3 (T+10m): Final High-Priority Alert              -> stop (nextEscalationAt = null)
 */
export const ESCALATION_OFFSETS_MS: readonly [number, number, number] = [
  2 * 60_000, // Step 0 -> Step 1 (+2m)
  3 * 60_000, // Step 1 -> Step 2 (+3m, total T+5m)
  5 * 60_000, // Step 2 -> Step 3 (+5m, total T+10m)
] as const;

export interface ParsedVoiceModifiers {
  deliveryMode: ReminderDeliveryMode;
  escalationEnabled: boolean;
  voiceProfileSlug: string | null;
  voiceLocale: VoiceLocale;
  cleanedText: string;
  hasExplicitVoiceModifier: boolean;
}

/**
 * Sanitizes an arbitrary display name into a safe URL/command slug (`[a-z0-9-]+`).
 * Guarantees zero path traversal characters (`..`, `/`, `\`).
 */
export function slugifyVoiceName(rawName: string): string {
  const cleaned = rawName
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');

  return cleaned.slice(0, 48) || 'voice-profile';
}

export interface VoiceUploadValidationInput {
  mimeType: string;
  byteLength: number;
  name: string;
}

export type VoiceUploadValidationResult =
  | {
      ok: true;
      normalizedMimeType: string;
      safeName: string;
      slug: string;
      storageKey: string;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Validates uploaded voice samples / clips for MIME safety, <= 10 MB size cap,
 * and path-traversal-proof naming.
 */
export function validateVoiceUpload(
  input: VoiceUploadValidationInput
): VoiceUploadValidationResult {
  const rawName = (input.name ?? '').trim();
  if (!rawName) {
    return { ok: false, error: 'Voice profile name is required.' };
  }
  if (rawName.includes('..') || rawName.includes('/') || rawName.includes('\\')) {
    return {
      ok: false,
      error: 'Invalid voice profile name (path characters are not allowed).',
    };
  }

  if (!Number.isFinite(input.byteLength) || input.byteLength <= 0) {
    return { ok: false, error: 'Uploaded audio file is empty.' };
  }
  if (input.byteLength > MAX_VOICE_UPLOAD_BYTES) {
    return {
      ok: false,
      error: `Audio file exceeds 10 MB maximum limit (${Math.round(
        input.byteLength / (1024 * 1024)
      )} MB).`,
    };
  }

  const baseMime = (input.mimeType ?? '')
    .split(';')[0]
    ?.trim()
    .toLowerCase();

  if (!baseMime || !ALLOWED_AUDIO_MIMES.has(baseMime)) {
    return {
      ok: false,
      error: `Unsupported audio MIME type "${input.mimeType || 'unknown'}". Allowed: WAV, MP3, M4A/MP4, OGG, WEBM.`,
    };
  }

  const canonicalMime =
    baseMime === 'audio/x-wav' || baseMime === 'audio/wave'
      ? 'audio/wav'
      : baseMime === 'audio/mp3'
        ? 'audio/mpeg'
        : baseMime === 'audio/m4a' || baseMime === 'audio/x-m4a'
          ? 'audio/mp4'
          : baseMime === 'audio/opus'
            ? 'audio/ogg'
            : baseMime;

  const safeName = rawName.replace(/[\r\n\t]+/g, ' ').slice(0, 80);
  const slug = slugifyVoiceName(safeName);
  const storageKey = `${crypto.randomUUID()}`;

  return {
    ok: true,
    normalizedMimeType: canonicalMime,
    safeName,
    slug,
    storageKey,
  };
}

/**
 * Parses voice & urgent escalation modifiers out of `/remind ...` or natural text
 * before handing the remaining expression to Update 5's IST date/time parser.
 */
export function parseVoiceReminderModifiers(
  rawText: string
): ParsedVoiceModifiers {
  let working = rawText.trim();
  let deliveryMode: ReminderDeliveryMode = 'text';
  let escalationEnabled = false;
  let voiceProfileSlug: string | null = null;
  let voiceLocale: VoiceLocale = 'auto';
  let hasExplicitVoiceModifier = false;

  // Strip optional leading `/remind` if caller passed the full command string
  const hadLeadingRemind = /^\/remind\b/i.test(working);
  if (hadLeadingRemind) {
    working = working.replace(/^\/remind\b\s*/i, '');
  }

  // 1. Extract explicit voice profile selector: `voice:<slug>` or `using <slug> voice`
  const colonVoice = working.match(/\bvoice:([a-z0-9][a-z0-9_-]{0,47})\b/i);
  if (colonVoice) {
    voiceProfileSlug = slugifyVoiceName(colonVoice[1]);
    hasExplicitVoiceModifier = true;
    working = working.replace(colonVoice[0], ' ');
  } else {
    const usingVoice = working.match(
      /\busing\s+([a-z0-9][a-z0-9_-]{0,47})\s+voice\b/i
    );
    if (usingVoice) {
      voiceProfileSlug = slugifyVoiceName(usingVoice[1]);
      hasExplicitVoiceModifier = true;
      working = working.replace(usingVoice[0], ' ');
    }
  }

  // 2. Extract locale hints (`in hindi`, `in telugu`, `in english`)
  const localeMatch = working.match(/\bin\s+(hindi|telugu|english)\b/i);
  if (localeMatch) {
    const lang = localeMatch[1].toLowerCase();
    if (lang === 'hindi') voiceLocale = 'hi-IN';
    else if (lang === 'telugu') voiceLocale = 'te-IN';
    else voiceLocale = 'en-IN';
    working = working.replace(localeMatch[0], ' ');
  }

  // 3. Detect urgent_voice vs voice modifiers (most specific phrase patterns first!)
  const urgentPatterns: RegExp[] = [
    /\burgent\s+(?:(?:voice|audio)\s+)?remind(?:\s+me)?(?:\s+to)?\b/i,
    /\bcall\s+me\s+to\s+remind(?:\s+me)?(?:\s+to)?\b/i,
    /^urgent(?:\s+(?:voice|audio|call))?\b/i,
    /^call(?:\s+me(?:\s+to\s+remind)?)?\b/i,
  ];

  const voicePatterns: RegExp[] = [
    /\b(?:voice|audio)\s+remind(?:\s+me)?(?:\s+to)?\b/i,
    /\bbol\s*kar\s+yaad\s+dila(?:na|do|dena)?\b/i,
    /\bawaaz\s+mein\s+yaad\s+dila(?:na|do|dena)?\b/i,
    /^(?:voice|audio)\b/i,
  ];

  for (const pat of urgentPatterns) {
    if (pat.test(working)) {
      deliveryMode = 'urgent_voice';
      escalationEnabled = true;
      hasExplicitVoiceModifier = true;
      working = working.replace(pat, ' ');
      break;
    }
  }

  if (deliveryMode === 'text') {
    for (const pat of voicePatterns) {
      if (pat.test(working)) {
        deliveryMode = 'voice';
        hasExplicitVoiceModifier = true;
        working = working.replace(pat, ' ');
        break;
      }
    }
  }

  // If `voice:<slug>` was specified without explicit `urgent`, default deliveryMode to `voice`
  if (deliveryMode === 'text' && voiceProfileSlug) {
    deliveryMode = 'voice';
  }

  // Strip leftover leading "voice"/"audio" token if user wrote `/remind urgent voice 7pm ...`
  working = working.replace(/^(?:voice|audio)\b\s*/i, '');

  const cleanedText = working.replace(/\s{2,}/g, ' ').trim();

  return {
    deliveryMode,
    escalationEnabled,
    voiceProfileSlug,
    voiceLocale,
    cleanedText,
    hasExplicitVoiceModifier,
  };
}

const HINGLISH_MARKERS =
  /\b(?:yaad|dila(?:na|do|dena)?|karo|karna|lena|dena|dawai|baje|subah|shaam|raat|dopahar|baat|se\s+milna|zaroori|abhi|jaldi)\b/i;
const TELUGU_ROMAN_MARKERS =
  /\b(?:gurthu|cheppu|chesuko|repu|repoddu|ivala|ellundi|mandulu)\b/i;

/**
 * Auto-detects target TTS / Voice Clone locale (`en-IN`, `hi-IN`, or `te-IN`).
 * Defaults to Indian English (`en-IN`) when text is English or mixed clinic terminology.
 */
export function detectVoiceLocale(
  text: string,
  preferredLocale: VoiceLocale = 'auto'
): Exclude<VoiceLocale, 'auto'> {
  if (preferredLocale && preferredLocale !== 'auto') {
    return preferredLocale;
  }

  // Telugu script range: U+0C00–U+0C7F
  if (/[\u0C00-\u0C7F]/.test(text) || TELUGU_ROMAN_MARKERS.test(text)) {
    return 'te-IN';
  }

  // Devanagari script range: U+0900–U+097F
  if (/[\u0900-\u097F]/.test(text) || HINGLISH_MARKERS.test(text)) {
    return 'hi-IN';
  }

  return 'en-IN';
}

/**
 * Strips markdown, URLs, backticks, excess punctuation, and emojis for crisp TTS pronunciation.
 */
export function sanitizeTextForSpeech(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[`*_~#>[\]]+/g, ' ')
    // Strip surrogate-pair emojis & misc dingbats/symbols while keeping Latin, Devanagari, Telugu
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface SpokenScriptInput {
  title: string;
  shortCode?: string | null;
  partyName?: string | null;
  deliveryMode?: ReminderDeliveryMode;
  step?: number; // 0 = initial, 2 = T+5m urgent voice follow-up
  locale?: VoiceLocale;
}

/**
 * Builds a natural spoken reminder script.
 * For `en-IN`, speaks in warm, crisp Indian English slang ("Arrey boss...", "do the needful yaar...")
 * tailored for Hyderabad / Indian SMB clinic ops.
 */
export function buildSpokenReminderScript(input: SpokenScriptInput): string {
  const cleanTitle = sanitizeTextForSpeech(input.title) || 'check your scheduled task';
  const cleanParty = input.partyName ? sanitizeTextForSpeech(input.partyName) : '';
  const resolvedLocale = detectVoiceLocale(
    `${cleanTitle} ${cleanParty}`,
    input.locale ?? 'auto'
  );
  const step = input.step ?? 0;
  const isUrgent = input.deliveryMode === 'urgent_voice' || step >= 2;

  if (resolvedLocale === 'hi-IN') {
    const partyClause = cleanParty ? ` (${cleanParty} ke liye)` : '';
    if (step >= 2) {
      return `Arrey boss, doosra urgent reminder hai! ${cleanTitle}${partyClause} abhi tak pending hai. Jaldi check karke WhatsApp par done mark kar dijiye.`;
    }
    if (isUrgent) {
      return `Suniye ji, Rasayani Desk se zaroori reminder: ${cleanTitle}${partyClause}. Abhi turant dekh lijiye aur done reply kar dijiye.`;
    }
    return `Namaste boss, Rasayani Desk reminder: ${cleanTitle}${partyClause}. Time milte hi निपटा lijiye.`;
  }

  if (resolvedLocale === 'te-IN') {
    const partyClause = cleanParty ? ` (${cleanParty} kosam)` : '';
    if (step >= 2) {
      return `Boss, idi rendava urgent reminder: ${cleanTitle}${partyClause}. Dayachesi ventane chusi WhatsApp lo done pettandi.`;
    }
    return `Namaskaram, Rasayani Desk nundi reminder: ${cleanTitle}${partyClause}. Dayachesi gamaninchandi.`;
  }

  // Indian English slang (`en-IN` default)
  const partyClause =
    cleanParty && !cleanTitle.toLowerCase().includes(cleanParty.toLowerCase())
      ? ` regarding ${cleanParty}`
      : '';

  if (step >= 2) {
    return `Arrey boss, second urgent ping yaar! Still waiting on ${cleanTitle}${partyClause}. Kindly do the needful right away and hit done on WhatsApp na!`;
  }

  if (isUrgent) {
    return `Arrey listen yaar, urgent reminder from Rasayani Desk: ${cleanTitle}${partyClause}. Please do the needful immediately boss, and ping done once sorted!`;
  }

  return `Arrey boss, quick heads-up from Rasayani Desk: ${cleanTitle}${partyClause}. Kindly wrap this up na, no tension!`;
}

export type EscalationStageAction =
  | 'voice_and_card' // Step 0 (T+0m)
  | 'text_nudge' // Step 1 (T+2m)
  | 'urgent_voice_retry' // Step 2 (T+5m)
  | 'final_high_priority_alert' // Step 3 (T+10m)
  | 'stopped';

export interface NextEscalationComputation {
  currentStep: number;
  action: EscalationStageAction;
  nextStep: number;
  nextEscalationAt: Date | null;
}

/**
 * Pure state-machine transition for the 4-stage Urgent Repeat-Ping Escalation Ladder:
 * - Step 0 (T+0m): Voice PTT + Card -> schedules Step 1 at T+2m
 * - Step 1 (T+2m): Crisp Text Nudge -> schedules Step 2 at T+5m (+3m)
 * - Step 2 (T+5m): 2nd Urgent Voice -> schedules Step 3 at T+10m (+5m)
 * - Step 3 (T+10m): Final Alert     -> nextEscalationAt = null (ladder complete)
 */
export function computeNextEscalation(
  currentStep: number,
  now: Date = new Date(),
  escalationEnabled = true,
  maxSteps = 3
): NextEscalationComputation {
  if (!escalationEnabled) {
    return {
      currentStep: 0,
      action: 'voice_and_card',
      nextStep: 0,
      nextEscalationAt: null,
    };
  }

  const effectiveMax = Math.min(3, Math.max(1, maxSteps));

  if (currentStep <= 0) {
    return {
      currentStep: 0,
      action: 'voice_and_card',
      nextStep: 1,
      nextEscalationAt:
        effectiveMax >= 1
          ? new Date(now.getTime() + ESCALATION_OFFSETS_MS[0])
          : null,
    };
  }

  if (currentStep === 1) {
    return {
      currentStep: 1,
      action: 'text_nudge',
      nextStep: 2,
      nextEscalationAt:
        effectiveMax >= 2
          ? new Date(now.getTime() + ESCALATION_OFFSETS_MS[1])
          : null,
    };
  }

  if (currentStep === 2) {
    return {
      currentStep: 2,
      action: 'urgent_voice_retry',
      nextStep: 3,
      nextEscalationAt:
        effectiveMax >= 3
          ? new Date(now.getTime() + ESCALATION_OFFSETS_MS[2])
          : null,
    };
  }

  if (currentStep === 3) {
    return {
      currentStep: 3,
      action: 'final_high_priority_alert',
      nextStep: 4,
      nextEscalationAt: null,
    };
  }

  return {
    currentStep,
    action: 'stopped',
    nextStep: currentStep,
    nextEscalationAt: null,
  };
}

/**
 * Quiet-hours gate for voice & urgent_voice reminders:
 * - For `delivery_mode === 'urgent_voice'`: respects quiet hours (22:00–07:30 IST)
 *   UNLESS `prefs.urgent_override_quiet_hours === true`.
 * - For `delivery_mode === 'voice'`: always respects quiet hours when enabled.
 * - For `delivery_mode === 'text'`: delegates to Update 5's `applyQuietHoursIst`.
 */
export function evaluateVoiceQuietHoursIst(
  dueAt: Date,
  deliveryMode: ReminderDeliveryMode,
  priority: ReminderPriority,
  prefs: Pick<
    ReminderPrefs,
    | 'quiet_hours_enabled'
    | 'quiet_start_ist'
    | 'quiet_end_ist'
    | 'urgent_override_quiet_hours'
  >
): { fireAt: Date; deferredByQuietHours: boolean } {
  if (!prefs.quiet_hours_enabled) {
    return { fireAt: dueAt, deferredByQuietHours: false };
  }

  if (deliveryMode === 'urgent_voice') {
    if (prefs.urgent_override_quiet_hours === true) {
      return { fireAt: dueAt, deferredByQuietHours: false };
    }
    // Enforce quiet hours by evaluating with non-bypassing priority ('normal')
    return applyQuietHoursIst(dueAt, 'normal', prefs);
  }

  if (deliveryMode === 'voice') {
    return applyQuietHoursIst(dueAt, 'normal', prefs);
  }

  return applyQuietHoursIst(dueAt, priority, prefs);
}

