import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { extractFirstName } from '@rasayani/shared/privacy';
import { z } from 'zod';
import type {
  BookingExtraction,
  ClinicKnowledgeBase,
  ReceptionistLanguage,
  ReceptionistMessage,
} from './types.js';

export const BookingExtractionSchema = z.object({
  isBookingIntent: z.boolean(),
  firstName: z.string().nullable(),
  serviceRequested: z.string().nullable(),
  preferredDate: z.string().nullable(),
  preferredTime: z.string().nullable(),
});

export interface BookingExtractionInput {
  messageText: string;
  history: Pick<ReceptionistMessage, 'direction' | 'body_text'>[];
  contactDisplayName?: string | null;
  knowledgeBase: ClinicKnowledgeBase;
}

export type BookingExtractorFn = (
  input: BookingExtractionInput
) => Promise<BookingExtraction>;

const BOOKING_INTENT_RE =
  /\b(book|booking|appointment|slot|schedule|reserve|visit|come\s+in|consult(?:ation)?\s+slot|fix\s+(?:a\s+)?(?:time|slot|appointment)|book\s+kar|appointment\s+chahiye|slot\s+chahiye)\b/i;

const SERVICE_KEYWORDS: Array<{ re: RegExp; canonical: string }> = [
  { re: /abhyanga/i, canonical: 'Abhyanga Therapy' },
  { re: /shirodhara/i, canonical: 'Shirodhara Therapy' },
  { re: /panchakarma/i, canonical: 'Panchakarma Consultation' },
  { re: /ayurvedic\s+consultation|consultation|consult|vaidya|doctor/i, canonical: 'Ayurvedic Consultation' },
  { re: /basti/i, canonical: 'Basti Therapy' },
  { re: /nasya/i, canonical: 'Nasya Therapy' },
];

const DATE_PATTERNS: RegExp[] = [
  /\b(\d{4}-\d{2}-\d{2})\b/,
  /\b(\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)\b/,
  /\b(\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/i,
  /\b(today|tomorrow|day\s+after\s+tomorrow|kal|aaj|parso|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/i,
  /आज|कल|परसों/,
  /ఈరోజు|రేపు/,
];

const TIME_PATTERNS: RegExp[] = [
  /\b(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i,
  /\b(\d{1,2}:\d{2})\b/,
  /\b(\d{1,2}\s*baje)\b/i,
  /\b(morning|afternoon|evening|subah|dopahar|shaam)\b/i,
];

const NAME_PATTERNS: RegExp[] = [
  /\b(?:my\s+name\s+is|i\s+am|this\s+is|name\s*[:=-]?|mera\s+naam)\s+([A-Za-z][A-Za-z'-]{1,24})/i,
];

function normalizeExtractedFirstName(
  candidate: string | null | undefined,
  fallbackDisplayName?: string | null
): string | null {
  const chosen = candidate?.trim() || fallbackDisplayName?.trim() || '';
  if (!chosen) return null;
  const first = extractFirstName(chosen);
  return first.length >= 2 && first !== 'Patient' ? first : first || null;
}

function matchFirst(text: string, patterns: RegExp[]): string | null {
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      return m[1].trim();
    }
  }
  return null;
}

/**
 * Deterministic regex/heuristic booking intent extractor (zero LLM cost fallback).
 */
export function extractBookingHeuristic(
  input: BookingExtractionInput
): BookingExtraction {
  const combinedPatientText = [
    ...input.history
      .filter((m) => m.direction === 'inbound')
      .slice(-4)
      .map((m) => m.body_text),
    input.messageText,
  ].join('\n');

  const isBookingIntent = BOOKING_INTENT_RE.test(combinedPatientText);

  let serviceRequested: string | null = null;
  // First check against org KB services verbatim
  for (const svc of input.knowledgeBase.services) {
    const escaped = svc.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(escaped, 'i').test(combinedPatientText)) {
      serviceRequested = svc.name;
      break;
    }
  }
  if (!serviceRequested) {
    for (const entry of SERVICE_KEYWORDS) {
      if (entry.re.test(combinedPatientText)) {
        serviceRequested = entry.canonical;
        break;
      }
    }
  }

  const preferredDate = matchFirst(combinedPatientText, DATE_PATTERNS);
  const preferredTime = matchFirst(combinedPatientText, TIME_PATTERNS);
  const matchedName = matchFirst(combinedPatientText, NAME_PATTERNS);
  const firstName = normalizeExtractedFirstName(
    matchedName,
    input.contactDisplayName
  );

  return BookingExtractionSchema.parse({
    isBookingIntent,
    firstName,
    serviceRequested,
    preferredDate,
    preferredTime,
  });
}

const GEMINI_BOOKING_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    isBookingIntent: { type: Type.BOOLEAN },
    firstName: { type: Type.STRING, nullable: true },
    serviceRequested: { type: Type.STRING, nullable: true },
    preferredDate: { type: Type.STRING, nullable: true },
    preferredTime: { type: Type.STRING, nullable: true },
  },
  required: [
    'isBookingIntent',
    'firstName',
    'serviceRequested',
    'preferredDate',
    'preferredTime',
  ],
};

function stripCodeFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

/**
 * Extracts structured booking intent using Gemini 2.5 Flash when configured,
 * falling back cleanly to the deterministic regex/heuristic extractor.
 */
export async function extractBookingIntent(
  input: BookingExtractionInput,
  options: {
    geminiApiKey?: string;
    geminiModel?: string;
    extractorFn?: BookingExtractorFn;
  } = {}
): Promise<BookingExtraction> {
  if (options.extractorFn) {
    const res = BookingExtractionSchema.parse(await options.extractorFn(input));
    return {
      ...res,
      firstName: normalizeExtractedFirstName(
        res.firstName,
        input.contactDisplayName
      ),
    };
  }

  const apiKey = (options.geminiApiKey ?? '').trim();
  if (!apiKey) {
    return extractBookingHeuristic(input);
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const historyLines = input.history
      .slice(-6)
      .map((m) =>
        m.direction === 'inbound'
          ? `Patient: ${m.body_text}`
          : `Clinic: ${m.body_text}`
      )
      .join('\n');

    const prompt = [
      'Extract appointment/booking intent and details from this clinic WhatsApp conversation.',
      `Known clinic services: ${input.knowledgeBase.services.map((s) => s.name).join(', ')}`,
      historyLines ? `Recent history:\n${historyLines}` : '',
      `Latest patient message: "${input.messageText}"`,
      `Profile display name hint: ${input.contactDisplayName ?? 'unknown'}`,
      'Return null for any field not explicitly provided by the patient.',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await ai.models.generateContent({
      model: options.geminiModel ?? 'gemini-2.5-flash',
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        responseMimeType: 'application/json',
        responseSchema: GEMINI_BOOKING_SCHEMA,
        temperature: 0,
      },
    });

    if (!response.text) {
      return extractBookingHeuristic(input);
    }

    const parsed = BookingExtractionSchema.parse(
      JSON.parse(stripCodeFences(response.text))
    );
    return {
      ...parsed,
      firstName: normalizeExtractedFirstName(
        parsed.firstName,
        input.contactDisplayName
      ),
    };
  } catch {
    return extractBookingHeuristic(input);
  }
}

export function getMissingBookingFields(extraction: BookingExtraction): string[] {
  const missing: string[] = [];
  if (!extraction.firstName) missing.push('firstName');
  if (!extraction.serviceRequested) missing.push('serviceRequested');
  if (!extraction.preferredDate) missing.push('preferredDate');
  if (!extraction.preferredTime) missing.push('preferredTime');
  return missing;
}

export function buildMissingBookingFieldsReply(
  missingFields: string[],
  language: ReceptionistLanguage
): string {
  const labelsEn: Record<string, string> = {
    firstName: 'your first name',
    serviceRequested: 'which therapy/consultation you need',
    preferredDate: 'your preferred day/date',
    preferredTime: 'your preferred time',
  };
  const labelsHi: Record<string, string> = {
    firstName: 'आपका नाम',
    serviceRequested: 'कौन सी सेवा/परामर्श चाहिए',
    preferredDate: 'पसंदीदा दिन/तारीख',
    preferredTime: 'पसंदीदा समय',
  };
  const labelsTe: Record<string, string> = {
    firstName: 'మీ పేరు',
    serviceRequested: 'ఏ సేవ/కన్సల్టేషన్ కావాలి',
    preferredDate: 'మీకు అనుకూలమైన తేదీ/రోజు',
    preferredTime: 'మీకు అనుకూలమైన సమయం',
  };
  const labelsHinglish: Record<string, string> = {
    firstName: 'aapka first name',
    serviceRequested: 'kaun si therapy/consultation chahiye',
    preferredDate: 'preferred day/date',
    preferredTime: 'preferred time',
  };

  if (language === 'Hindi') {
    const list = missingFields.map((f) => labelsHi[f] ?? f).join(', ');
    return `बुकिंग अनुरोध नोट करने के लिए कृपया यह जानकारी बता दें: ${list}।`;
  }
  if (language === 'Telugu') {
    const list = missingFields.map((f) => labelsTe[f] ?? f).join(', ');
    return `బుకింగ్ అభ్యర్థనను నమోదు చేయడానికి దయచేసి ఈ వివరాలు తెలపండి: ${list}.`;
  }
  if (language === 'Hinglish') {
    const list = missingFields.map((f) => labelsHinglish[f] ?? f).join(', ');
    return `Ji, booking slot note karne ke liye please bata dijiye: ${list}.`;
  }
  const list = missingFields.map((f) => labelsEn[f] ?? f).join(', ');
  return `I'd be happy to help with that! Could you please share ${list} so I can set up your booking?`;
}

export function buildBookingSlotRequestedReply(params: {
  firstName: string;
  serviceRequested: string;
  preferredDate: string;
  preferredTime: string;
  clinicName: string;
  language: ReceptionistLanguage;
}): string {
  const { firstName, serviceRequested, preferredDate, preferredTime, clinicName, language } = params;
  if (language === 'Hindi') {
    return `धन्यवाद ${firstName}! मैंने ${serviceRequested} (${preferredDate}, ${preferredTime}) के लिए आपका स्लॉट अनुरोध ${clinicName} डेस्क को भेज दिया है। हमारी टीम जल्द ही पुष्टि करेगी।`;
  }
  if (language === 'Telugu') {
    return `ధన్యవాదాలు ${firstName}! ${serviceRequested} (${preferredDate}, ${preferredTime}) కోసం మీ స్లాట్ అభ్యర్థనను ${clinicName} ఫ్రంట్ డెస్క్‌కు పంపించాను. మా బృందం త్వరలో నిర్ధారిస్తుంది.`;
  }
  if (language === 'Hinglish') {
    return `Thank you ${firstName}! Maine ${serviceRequested} (${preferredDate}, ${preferredTime}) ka slot request ${clinicName} desk ko bhej diya hai. Hamari team jald hi confirm karegi.`;
  }
  return `Thank you ${firstName}! Your slot request for ${serviceRequested} on ${preferredDate} at ${preferredTime} has been sent to the ${clinicName} desk. Our staff will confirm shortly.`;
}

export function buildAutoBookingConfirmedReply(params: {
  firstName: string;
  serviceRequested: string;
  preferredDate: string;
  preferredTime: string;
  clinicName: string;
  address: string;
  language: ReceptionistLanguage;
}): string {
  const { firstName, serviceRequested, preferredDate, preferredTime, clinicName, address, language } = params;
  if (language === 'Hindi') {
    return `बधाई हो ${firstName}! आपकी ${serviceRequested} अपॉइंटमेंट ${preferredDate} को ${preferredTime} बजे ${clinicName} (${address}) में कन्फर्म हो गई है।`;
  }
  if (language === 'Telugu') {
    return `అభినందనలు ${firstName}! మీ ${serviceRequested} అపాయింట్‌మెంట్ ${preferredDate}న ${preferredTime}కి ${clinicName} (${address})లో నిర్ధారించబడింది.`;
  }
  if (language === 'Hinglish') {
    return `Great ${firstName}! Aapki ${serviceRequested} appointment ${preferredDate} at ${preferredTime} ke liye ${clinicName} (${address}) mein confirm ho gayi hai.`;
  }
  return `You're booked, ${firstName}! Your ${serviceRequested} appointment is confirmed for ${preferredDate} at ${preferredTime} at ${clinicName} (${address}). We look forward to seeing you.`;
}
