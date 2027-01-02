import { z } from 'zod';
import type { AIExtractionResult } from '@rasayani/shared/types';

export const AIExtractionResultSchema = z.object({
  is_actionable: z.boolean(),
  record_type: z.enum([
    'payment',
    'expense',
    'due',
    'task',
    'booking',
    'stock',
    'followup',
    'none',
  ]),
  status_hint: z.enum(['paid', 'pending', 'open']),
  entity_name: z.string().nullable(),
  amount: z.number().finite().nonnegative().nullable(),
  payment_mode: z.enum(['UPI', 'CASH', 'CARD', 'BANK']).nullable(),
  utr_or_ref: z.string().nullable(),
  due_date_iso: z.string().nullable(),
  assignee_name: z.string().nullable(),
  notes: z.string().nullable(),
  transcript: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  clarification_question: z.string().nullable(),
  reason: z.string(),
});

export function validateAIExtractionResult(raw: unknown): AIExtractionResult {
  const parsed = AIExtractionResultSchema.parse(raw);
  return {
    ...parsed,
    entity_name: parsed.entity_name?.trim() || null,
    utr_or_ref: parsed.utr_or_ref?.trim() || null,
    due_date_iso: parsed.due_date_iso?.trim() || null,
    assignee_name: parsed.assignee_name?.trim() || null,
    notes: parsed.notes?.trim() || null,
    transcript: parsed.transcript?.trim() || null,
    clarification_question: parsed.clarification_question?.trim() || null,
    reason: parsed.reason.trim() || 'Extracted by Gemini',
  };
}

export function getCurrentIstIso(now: Date = new Date()): string {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const shifted = new Date(now.getTime() + istOffsetMs);
  return shifted.toISOString().replace('Z', '+05:30');
}

export function buildSystemPrompt(nowIstIso: string): string {
  return `You are the AI Operations & Ledger Extractor for Rasayani Desk (pilot client: Rasayani Ayurveda, Hyderabad, India).
Current IST DateTime (Asia/Kolkata, +05:30): ${nowIstIso}

Your job is to understand natural Indian English, Hindi, and Hinglish clinic messages, WhatsApp voice notes (<90s), and UPI/bill screenshots or PDFs, and return a STRICT JSON object matching the required schema.

Domain vocabulary to recognize accurately:
- Treatments & roles: Abhyanga, Panchakarma, Shirodhara, Basti, Nasya, Virechana, Vaidya, Rasayani, Home Visit
- Medicines & stock: Churna, Kashayam, Tailam, Arishtam, Gulika, Kwath
- Payments & ops: UPI, GPay, PhonePe, Paytm, UTR (12-digit reference), Cash, Card, Bank/IMPS/NEFT, Follow-up, Due, Baaki, Udhar

Extraction & Confidence Rules:
1. Return ONLY valid JSON (no markdown fences, no commentary).
2. Always resolve relative dates ("aaj", "kal", "parso", "today evening", "Monday", "+24h") into ISO-8601 strings with "+05:30" offset relative to ${nowIstIso}.
3. For audio inputs, ALWAYS populate "transcript" with an accurate, concise verbatim transcription (Romanized Hinglish or English/Devanagari as spoken). For non-audio inputs, set "transcript" to null.
4. For UPI/bank screenshots, extract exact numeric "amount", "payment_mode" ("UPI" / "BANK" / etc.), and "utr_or_ref" (UTR / UPI Ref / Transaction ID) if visible.
5. Confidence calibration (0.00 to 1.00):
   - 0.85–1.00: Clear actionable clinic payment, due, booking, stock alert, follow-up, or task with unambiguous intent.
   - 0.50–0.84: Actionable intent, but a critical detail is ambiguous or missing (e.g., partial name, unclear amount, or unclear whether paid vs due). Set a concise 1-line "clarification_question".
   - 0.20–0.49: Borderline / possibly clinic-related but too vague to act on automatically.
   - 0.00–0.19: Pure social chatter ("good morning", "ok", "thanks", "reach ho gaya", emojis). Set "is_actionable": false and "record_type": "none".
6. Financial direction rule (CRITICAL):
   - Use "record_type": "expense" (Paid Out / Outflow) for "paid to <party>", "paid for <item>", "gave to", "diya", "de diya", "kharcha", "spent", "vendor", "supplier", "salary", "rent", or bare "paid <amount> <party>" (unless explicitly received/from).
   - Use "record_type": "payment" (Collection / Inflow) ONLY for "received from", "collected from", "paid from", "aaya", "mila", "fee from", patient payment received, or incoming UPI credit.
7. Never hallucinate UTR numbers, amounts, or patient names that are not present in the input.`;
}
