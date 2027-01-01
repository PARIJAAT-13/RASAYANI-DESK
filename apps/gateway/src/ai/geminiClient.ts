import { GoogleGenAI, Type, type Schema } from '@google/genai';
import type { Logger } from 'pino';
import type { AIExtractionResult } from '@rasayani/shared/types';
import {
  buildSystemPrompt,
  validateAIExtractionResult,
} from './prompts.js';

export interface TextExtractionInput {
  text: string;
  quotedText?: string | null;
  nowIstIso: string;
}

export interface MediaExtractionInput {
  buffer: Buffer;
  mimeType: string;
  caption?: string | null;
  nowIstIso: string;
}

export interface GeminiExtractor {
  extractFromText(input: TextExtractionInput): Promise<AIExtractionResult>;
  extractFromAudio(input: MediaExtractionInput): Promise<AIExtractionResult>;
  extractFromImage(input: MediaExtractionInput): Promise<AIExtractionResult>;
}

const GEMINI_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    is_actionable: { type: Type.BOOLEAN },
    record_type: {
      type: Type.STRING,
      enum: ['payment', 'due', 'task', 'booking', 'stock', 'followup', 'none'],
    },
    status_hint: {
      type: Type.STRING,
      enum: ['paid', 'pending', 'open'],
    },
    entity_name: { type: Type.STRING, nullable: true },
    amount: { type: Type.NUMBER, nullable: true },
    payment_mode: {
      type: Type.STRING,
      enum: ['UPI', 'CASH', 'CARD', 'BANK'],
      nullable: true,
    },
    utr_or_ref: { type: Type.STRING, nullable: true },
    due_date_iso: { type: Type.STRING, nullable: true },
    assignee_name: { type: Type.STRING, nullable: true },
    notes: { type: Type.STRING, nullable: true },
    transcript: { type: Type.STRING, nullable: true },
    confidence: { type: Type.NUMBER },
    clarification_question: { type: Type.STRING, nullable: true },
    reason: { type: Type.STRING },
  },
  required: [
    'is_actionable',
    'record_type',
    'status_hint',
    'entity_name',
    'amount',
    'payment_mode',
    'utr_or_ref',
    'due_date_iso',
    'assignee_name',
    'notes',
    'transcript',
    'confidence',
    'clarification_question',
    'reason',
  ],
};

function stripCodeFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

export class GeminiClient implements GeminiExtractor {
  private readonly ai: GoogleGenAI;

  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly logger: Logger
  ) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async extractFromText(
    input: TextExtractionInput
  ): Promise<AIExtractionResult> {
    const userPrompt = input.quotedText
      ? `Quoted message context: "${input.quotedText}"\nStaff message: "${input.text}"`
      : `Staff message: "${input.text}"`;

    return this.callGeminiWithRetry(
      input.nowIstIso,
      [{ text: userPrompt }],
      'text'
    );
  }

  async extractFromAudio(
    input: MediaExtractionInput
  ): Promise<AIExtractionResult> {
    const promptText = input.caption
      ? `Transcribe this clinic WhatsApp voice note and extract structured operations/ledger data. Caption: "${input.caption}"`
      : 'Transcribe this clinic WhatsApp voice note (EN/HI/Hinglish) and extract structured operations/ledger data.';

    return this.callGeminiWithRetry(
      input.nowIstIso,
      [
        {
          inlineData: {
            data: input.buffer.toString('base64'),
            mimeType: input.mimeType,
          },
        },
        { text: promptText },
      ],
      'audio'
    );
  }

  async extractFromImage(
    input: MediaExtractionInput
  ): Promise<AIExtractionResult> {
    const promptText = input.caption
      ? `Extract payment/receipt/bill/appointment details from this clinic image or PDF. Accompanying caption: "${input.caption}"`
      : 'Extract payment/receipt/bill/UTR/amount/party details from this clinic image or PDF.';

    return this.callGeminiWithRetry(
      input.nowIstIso,
      [
        {
          inlineData: {
            data: input.buffer.toString('base64'),
            mimeType: input.mimeType,
          },
        },
        { text: promptText },
      ],
      'image'
    );
  }

  private async callGeminiWithRetry(
    nowIstIso: string,
    parts: Array<
      | { text: string }
      | { inlineData: { data: string; mimeType: string } }
    >,
    modality: 'text' | 'audio' | 'image'
  ): Promise<AIExtractionResult> {
    const maxAttempts = 2;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await this.ai.models.generateContent({
          model: this.model,
          contents: [{ role: 'user', parts }],
          config: {
            systemInstruction: buildSystemPrompt(nowIstIso),
            responseMimeType: 'application/json',
            responseSchema: GEMINI_RESPONSE_SCHEMA,
            temperature: 0.1,
          },
        });

        const rawText = response.text;
        if (!rawText) {
          throw new Error(`Empty response from Gemini (${modality})`);
        }

        const parsedJson = JSON.parse(stripCodeFences(rawText)) as unknown;
        return validateAIExtractionResult(parsedJson);
      } catch (err) {
        lastError = err;
        this.logger.warn(
          { err, modality, attempt, model: this.model },
          'Gemini extraction attempt failed'
        );
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 600 * attempt));
        }
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError));
  }
}
