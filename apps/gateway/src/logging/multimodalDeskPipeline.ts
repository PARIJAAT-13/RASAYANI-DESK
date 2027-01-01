import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import { formatINR } from '@rasayani/shared/parser';
import {
  extractHashtagsFromText,
  extractStructuredLogFields,
} from '@rasayani/shared/hashtagRouter';
import {
  evaluateMultimodalConfidence,
  MAX_DESK_PREVIEW_BYTES,
  normalizeSpokenHashtags,
  type DeskOcrExtraction,
} from '@rasayani/shared/multimodalDesk';
import { classifyLogCompleteness } from '@rasayani/shared/roughDrafts';
import type {
  DeskMediaLog,
  DeskMediaModality,
  HashtagRoute,
  Organization,
  StaffMember,
} from '@rasayani/shared/types';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import type { DeskLogDispatcher } from './deskLogDispatcher.js';
import type { RoughDraftService } from './roughDraftService.js';

export interface DeskMediaLogStore {
  insertMediaLog(input: {
    org_id: string;
    sender_staff_id: string | null;
    sender_name: string | null;
    group_jid: string;
    source_wa_msg_id: string | null;
    modality: DeskMediaModality;
    mime_type: string;
    preview_base64: string | null;
    caption_text: string | null;
    ocr_or_transcript: string;
    detected_language: string;
    detected_hashtag: string | null;
    confidence: number;
    extracted_fields: Record<string, unknown>;
    routing_outcome: DeskMediaLog['routing_outcome'];
    linked_draft_id: string | null;
    linked_target_bucket: string | null;
    linked_record_ref: string | null;
  }): Promise<DeskMediaLog>;
}

export class SupabaseDeskMediaLogStore implements DeskMediaLogStore {
  constructor(private readonly client: SupabaseClient) {}

  async insertMediaLog(input: {
    org_id: string;
    sender_staff_id: string | null;
    sender_name: string | null;
    group_jid: string;
    source_wa_msg_id: string | null;
    modality: DeskMediaModality;
    mime_type: string;
    preview_base64: string | null;
    caption_text: string | null;
    ocr_or_transcript: string;
    detected_language: string;
    detected_hashtag: string | null;
    confidence: number;
    extracted_fields: Record<string, unknown>;
    routing_outcome: DeskMediaLog['routing_outcome'];
    linked_draft_id: string | null;
    linked_target_bucket: string | null;
    linked_record_ref: string | null;
  }): Promise<DeskMediaLog> {
    const { data, error } = await this.client
      .from('desk_media_logs')
      .insert(input)
      .select('*')
      .single();
    if (error || !data) {
      throw new Error(`Failed to save desk media log: ${error?.message ?? 'unknown'}`);
    }
    return data as DeskMediaLog;
  }
}

export interface MultimodalAdapters {
  downloadMediaFn: (event: ExtractedWhatsAppEvent) => Promise<{
    buffer: Buffer;
    mimeType: string;
  } | null>;
  extractOcrFn: (input: {
    buffer: Buffer;
    mimeType: string;
    captionText: string | null;
    availableRoutes: HashtagRoute[];
  }) => Promise<DeskOcrExtraction>;
  transcribeAudioFn: (input: {
    buffer: Buffer;
    mimeType: string;
    availableRoutes: HashtagRoute[];
  }) => Promise<{
    transcript: string;
    detectedLanguage: string;
    confidence: number;
  }>;
}

function safePreviewBase64(buffer: Buffer): string | null {
  if (buffer.byteLength > MAX_DESK_PREVIEW_BYTES) return null;
  return buffer.toString('base64');
}

export class MultimodalDeskPipeline {
  constructor(
    private readonly deps: {
      store: DeskMediaLogStore;
      dispatcher: DeskLogDispatcher;
      roughDrafts: RoughDraftService;
      adapters: MultimodalAdapters;
      outboundQueue: OutboundQueue;
      botReplyPrefix: string;
      logger: Logger;
    }
  ) {}

  async handleDeskPhotoOrPdf(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<DeskMediaLog | null> {
    const { org, staff, event } = ctx;
    const downloaded = await this.deps.adapters.downloadMediaFn(event);
    if (!downloaded) return null;

    const modality: DeskMediaModality =
      downloaded.mimeType === 'application/pdf' || event.messageType === 'document'
        ? 'pdf_ocr'
        : 'photo_ocr';

    const routes = await this.deps.dispatcher.getActiveRoutes(org.id);
    const extraction = await this.deps.adapters.extractOcrFn({
      buffer: downloaded.buffer,
      mimeType: downloaded.mimeType,
      captionText: event.bodyText,
      availableRoutes: routes,
    });

    const decision = evaluateMultimodalConfidence({
      captionText: event.bodyText,
      extraction,
      availableRoutes: routes,
    });

    const previewBase64 = safePreviewBase64(downloaded.buffer);
    const extractedFields = {
      amount_inr: extraction.amount_inr,
      party_name: extraction.party_name,
      date_text: extraction.date_text,
      invoice_no: extraction.invoice_no,
      line_items: extraction.line_items,
      summary: extraction.summary,
      missing_fields: decision.missingFields,
    };

    if (decision.decision === 'auto_file' && decision.resolvedRoute) {
      const filed = await this.deps.dispatcher.dispatchEntry({
        org,
        staff,
        route: decision.resolvedRoute,
        rawMessage: `${event.bodyText ?? ''}\n[OCR]: ${extraction.ocr_text}`.trim(),
        title: extraction.summary || extraction.ocr_text.slice(0, 120),
        partyName: extraction.party_name,
        amountInr: extraction.amount_inr,
        chatJid: event.chatJid,
        waMessageId: event.waMessageId,
        metadata: { modality, invoice_no: extraction.invoice_no },
        silent: true,
      });

      const log = await this.deps.store.insertMediaLog({
        org_id: org.id,
        sender_staff_id: staff?.id ?? null,
        sender_name: staff?.display_name ?? null,
        group_jid: event.chatJid,
        source_wa_msg_id: event.waMessageId,
        modality,
        mime_type: downloaded.mimeType,
        preview_base64: previewBase64,
        caption_text: event.bodyText,
        ocr_or_transcript: extraction.ocr_text,
        detected_language: extraction.detected_language || 'en',
        detected_hashtag: decision.resolvedHashtag,
        confidence: extraction.confidence,
        extracted_fields: extractedFields,
        routing_outcome: filed.pendingApproval ? 'pending_approval' : 'auto_filed',
        linked_draft_id: null,
        linked_target_bucket: filed.targetBucket,
        linked_record_ref: filed.refCode,
      });

      const amt = extraction.amount_inr ? ` · ${formatINR(extraction.amount_inr)}` : '';
      const party = extraction.party_name ? ` · ${extraction.party_name}` : '';
      const appr = filed.pendingApproval ? ' (Pending Owner OK)' : '';
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${this.deps.botReplyPrefix} 📷 OCR Logged (${log.media_ref} → ${filed.refCode}) · ${decision.resolvedRoute.hashtag}${party}${amt}${appr}`,
        quotedWaMessageId: event.waMessageId,
      });
      return log;
    }

    // Blurry / low confidence / missing fields -> save to Rough Drafts (Update 12B)
    const completeness = classifyLogCompleteness({
      rawText: `${event.bodyText ?? ''} ${extraction.ocr_text}`.trim(),
      matchedRoute: decision.resolvedRoute,
      extractedFields: {
        amountInr: extraction.amount_inr,
        partyName: extraction.party_name,
        missingFields: decision.missingFields,
      },
      aiConfidence: extraction.confidence,
    });

    const draft = await this.deps.roughDrafts.captureRoughDraftAndAsk({
      org,
      staff,
      event,
      rawText: extraction.summary || extraction.ocr_text || event.bodyText || 'Photo/PDF upload',
      modality,
      completeness: {
        ...completeness,
        status: 'needs_clarification',
        followupQuestion:
          decision.reason === 'low_confidence'
            ? 'The photo looked slightly blurry — please confirm the ₹ amount, party, and #hashtag.'
            : completeness.followupQuestion ||
              'Please reply with the missing amount, vendor, or #hashtag.',
      },
      extraExtracted: extractedFields,
    });

    return this.deps.store.insertMediaLog({
      org_id: org.id,
      sender_staff_id: staff?.id ?? null,
      sender_name: staff?.display_name ?? null,
      group_jid: event.chatJid,
      source_wa_msg_id: event.waMessageId,
      modality,
      mime_type: downloaded.mimeType,
      preview_base64: previewBase64,
      caption_text: event.bodyText,
      ocr_or_transcript: extraction.ocr_text,
      detected_language: extraction.detected_language || 'en',
      detected_hashtag: decision.resolvedHashtag,
      confidence: extraction.confidence,
      extracted_fields: extractedFields,
      routing_outcome: 'rough_draft',
      linked_draft_id: draft.id,
      linked_target_bucket: null,
      linked_record_ref: draft.draft_ref,
    });
  }

  async handleDeskVoiceNote(ctx: {
    org: Organization;
    staff: StaffMember | null;
    event: ExtractedWhatsAppEvent;
  }): Promise<DeskMediaLog | null> {
    const { org, staff, event } = ctx;
    const downloaded = await this.deps.adapters.downloadMediaFn(event);
    if (!downloaded) return null;

    const routes = await this.deps.dispatcher.getActiveRoutes(org.id);
    const stt = await this.deps.adapters.transcribeAudioFn({
      buffer: downloaded.buffer,
      mimeType: downloaded.mimeType,
      availableRoutes: routes,
    });

    const normalizedText = normalizeSpokenHashtags(stt.transcript, routes);
    const { hashtags, cleanText } = extractHashtagsFromText(normalizedText);
    const decision = evaluateMultimodalConfidence({
      captionText: normalizedText,
      extraction: {
        suggested_hashtag: hashtags[0] ?? null,
        confidence: stt.confidence,
        amount_inr: null,
        party_name: null,
        missing_fields: [],
      },
      availableRoutes: routes,
    });

    const struct = decision.resolvedRoute
      ? extractStructuredLogFields(cleanText, decision.resolvedRoute)
      : { amountInr: null, partyName: null, title: cleanText || stt.transcript, missingFields: [] };

    const finalDecision = evaluateMultimodalConfidence({
      captionText: normalizedText,
      extraction: {
        suggested_hashtag: decision.resolvedHashtag,
        confidence: stt.confidence,
        amount_inr: struct.amountInr,
        party_name: struct.partyName,
        missing_fields: struct.missingFields,
      },
      availableRoutes: routes,
    });

    const previewBase64 = safePreviewBase64(downloaded.buffer);
    const extractedFields = {
      amount_inr: struct.amountInr,
      party_name: struct.partyName,
      summary: struct.title,
      missing_fields: finalDecision.missingFields,
    };

    if (finalDecision.decision === 'auto_file' && finalDecision.resolvedRoute) {
      const filed = await this.deps.dispatcher.dispatchEntry({
        org,
        staff,
        route: finalDecision.resolvedRoute,
        rawMessage: stt.transcript,
        title: struct.title,
        partyName: struct.partyName,
        amountInr: struct.amountInr,
        chatJid: event.chatJid,
        waMessageId: event.waMessageId,
        metadata: { modality: 'voice_note', detected_language: stt.detectedLanguage },
        silent: true,
      });

      const log = await this.deps.store.insertMediaLog({
        org_id: org.id,
        sender_staff_id: staff?.id ?? null,
        sender_name: staff?.display_name ?? null,
        group_jid: event.chatJid,
        source_wa_msg_id: event.waMessageId,
        modality: 'voice_note',
        mime_type: downloaded.mimeType,
        preview_base64: previewBase64,
        caption_text: event.bodyText,
        ocr_or_transcript: stt.transcript,
        detected_language: stt.detectedLanguage,
        detected_hashtag: finalDecision.resolvedHashtag,
        confidence: stt.confidence,
        extracted_fields: extractedFields,
        routing_outcome: filed.pendingApproval ? 'pending_approval' : 'auto_filed',
        linked_draft_id: null,
        linked_target_bucket: filed.targetBucket,
        linked_record_ref: filed.refCode,
      });

      const shortSnippet = stt.transcript.slice(0, 60);
      this.deps.outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: `${this.deps.botReplyPrefix} 🎙️ Voice Logged (${log.media_ref}) · ${finalDecision.resolvedRoute.hashtag} · "${shortSnippet}"`,
        quotedWaMessageId: event.waMessageId,
      });
      return log;
    }

    const completeness = classifyLogCompleteness({
      rawText: normalizedText,
      matchedRoute: finalDecision.resolvedRoute,
      extractedFields: {
        amountInr: struct.amountInr,
        partyName: struct.partyName,
        missingFields: finalDecision.missingFields,
      },
      aiConfidence: stt.confidence,
    });

    const draft = await this.deps.roughDrafts.captureRoughDraftAndAsk({
      org,
      staff,
      event,
      rawText: stt.transcript,
      modality: 'voice_note',
      completeness: { ...completeness, status: 'needs_clarification' },
      extraExtracted: extractedFields,
    });

    return this.deps.store.insertMediaLog({
      org_id: org.id,
      sender_staff_id: staff?.id ?? null,
      sender_name: staff?.display_name ?? null,
      group_jid: event.chatJid,
      source_wa_msg_id: event.waMessageId,
      modality: 'voice_note',
      mime_type: downloaded.mimeType,
      preview_base64: previewBase64,
      caption_text: event.bodyText,
      ocr_or_transcript: stt.transcript,
      detected_language: stt.detectedLanguage,
      detected_hashtag: finalDecision.resolvedHashtag,
      confidence: stt.confidence,
      extracted_fields: extractedFields,
      routing_outcome: 'rough_draft',
      linked_draft_id: draft.id,
      linked_target_bucket: null,
      linked_record_ref: draft.draft_ref,
    });
  }
}
