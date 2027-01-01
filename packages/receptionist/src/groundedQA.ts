import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { z } from 'zod';
import type {
  ClinicKnowledgeBase,
  GroundedQAResponse,
  ReceptionistMessage,
} from './types.js';

export const GroundedQAResponseSchema = z.object({
  reply_text: z.string().min(1),
  language_detected: z.enum(['English', 'Hindi', 'Telugu', 'Hinglish']),
  answered_from_kb: z.boolean(),
  wants_booking: z.boolean(),
  detected_safety_flag: z.enum(['none', 'medical_red_flag', 'discount_request']),
  confidence: z.number().min(0).max(1),
});

export interface GroundedQAInput {
  messageText: string;
  knowledgeBase: ClinicKnowledgeBase;
  history: Pick<ReceptionistMessage, 'direction' | 'body_text'>[];
  skipIntro: boolean;
}

export interface ReceptionistLLM {
  answer(input: GroundedQAInput): Promise<GroundedQAResponse>;
}

const GEMINI_RECEPTIONIST_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    reply_text: { type: Type.STRING },
    language_detected: {
      type: Type.STRING,
      enum: ['English', 'Hindi', 'Telugu', 'Hinglish'],
    },
    answered_from_kb: { type: Type.BOOLEAN },
    wants_booking: { type: Type.BOOLEAN },
    detected_safety_flag: {
      type: Type.STRING,
      enum: ['none', 'medical_red_flag', 'discount_request'],
    },
    confidence: { type: Type.NUMBER },
  },
  required: [
    'reply_text',
    'language_detected',
    'answered_from_kb',
    'wants_booking',
    'detected_safety_flag',
    'confidence',
  ],
};

function stripCodeFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export function buildReceptionistSystemPrompt(
  kb: ClinicKnowledgeBase,
  skipIntro: boolean
): string {
  const introInstruction = skipIntro
    ? 'This user is an existing patient or returning active lead. Do NOT send a generic welcome/intro pitch; answer their message directly and warmly.'
    : 'This may be a new enquiry. Keep your greeting brief (max 1 line) and directly answer their question.';

  return [
    `You are the official WhatsApp AI Receptionist for ${kb.clinic_name}.`,
    introInstruction,
    '',
    'STRICT GROUNDING RULES (NON-NEGOTIABLE):',
    '1. Answer ONLY using facts explicitly listed in the VERIFIED CLINIC KNOWLEDGE BASE JSON below.',
    '2. NEVER invent prices, discounts, promo codes, treatments, doctor names, timings, or medical claims not present in the knowledge base.',
    '3. If the patient asks something NOT covered in the knowledge base, set answered_from_kb=false and give a brief polite acknowledgement that you are checking with the front desk.',
    '4. Always respond in the exact language the patient used: English, Hindi (Devanagari), Telugu (Telugu script), or Hinglish (Roman Hindi). Set language_detected accordingly.',
    '5. If the patient mentions pregnancy, emergencies, chest pain, severe bleeding, breathing issues, post-surgery recovery, insulin/BP medication interactions, or severe side effects, set detected_safety_flag="medical_red_flag" and give NO medical advice.',
    '6. If the patient asks for a discount, offer, coupon, bargain, or lower price, set detected_safety_flag="discount_request" and do NOT promise any discount.',
    '7. If the patient expresses intent to book an appointment or therapy slot, set wants_booking=true.',
    '8. Keep WhatsApp replies crisp, warm, and mobile-friendly (2–4 short lines max).',
    `9. Booking mode is "${kb.booking_mode}". For "request_slot", offer to note their preferred day/time so the front desk confirms the slot.`,
    '',
    'VERIFIED CLINIC KNOWLEDGE BASE (JSON):',
    JSON.stringify(
      {
        clinic_name: kb.clinic_name,
        address: kb.address,
        timings: kb.timings,
        languages: kb.languages,
        services: kb.services,
        faqs: kb.faqs,
        policies: kb.policies,
        booking_mode: kb.booking_mode,
      },
      null,
      2
    ),
  ].join('\n');
}

export class GeminiReceptionistClient implements ReceptionistLLM {
  private readonly ai: GoogleGenAI;

  constructor(
    apiKey: string,
    private readonly model = 'gemini-2.5-flash'
  ) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async answer(input: GroundedQAInput): Promise<GroundedQAResponse> {
    const historyLines = input.history
      .slice(-6)
      .map((m) =>
        m.direction === 'inbound'
          ? `Patient: ${m.body_text}`
          : `Clinic: ${m.body_text}`
      )
      .join('\n');

    const prompt = historyLines
      ? `Recent conversation:\n${historyLines}\n\nLatest patient message:\n"${input.messageText}"`
      : `Latest patient message:\n"${input.messageText}"`;

    const response = await this.ai.models.generateContent({
      model: this.model,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        systemInstruction: buildReceptionistSystemPrompt(
          input.knowledgeBase,
          input.skipIntro
        ),
        responseMimeType: 'application/json',
        responseSchema: GEMINI_RECEPTIONIST_SCHEMA,
        temperature: 0.2,
      },
    });

    const rawText = response.text;
    if (!rawText) {
      throw new Error('Empty response from GeminiReceptionistClient');
    }

    const parsedJson = JSON.parse(stripCodeFences(rawText)) as unknown;
    return GroundedQAResponseSchema.parse(parsedJson);
  }
}
