import type { Logger } from 'pino';
import { sanitizeForStaffGroup } from '@rasayani/shared/privacy';
import type {
  AIExtractionResult,
  Organization,
  RawMessage,
  StaffMember,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import type { DlqWorker } from '../reliability/dlqWorker.js';
import type { ReminderEngine } from '../reminders/reminderEngine.js';
import { evaluateAccess } from '../router/roleGuard.js';
import type { DomainEventBus } from '../stateMachine/eventBus.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import {
  buildLedgerDescription,
  formatLedgerConfirmation,
  mapExtractionToRecordType,
  mapExtractionToStatus,
  tryResolvePendingClarification,
} from './clarificationHandler.js';
import { checkDuplicateEntry, normalizeUtr } from './dedupGuard.js';
import { disambiguateEntityName } from './disambiguator.js';
import {
  resolveIntegrationConfig,
  type IntegrationDbLike,
} from '@rasayani/shared/integrations';
import { GeminiClient, type GeminiExtractor } from './geminiClient.js';
import {
  fetchMediaBuffer,
  type MediaDownloadFn,
} from './mediaHandler.js';
import { getCurrentIstIso } from './prompts.js';

export interface BrainOrchestratorDeps {
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  dlqWorker: DlqWorker;
  geminiClient: GeminiExtractor | null;
  reminderEngine?: ReminderEngine;
  eventBus?: DomainEventBus;
  downloadMediaFn?: MediaDownloadFn;
  logger: Logger;
  nowFn?: () => Date;
}

export interface BrainHandleResult {
  handled: boolean;
  reason: string;
}

export class BrainOrchestrator {
  private dynamicGeminiClient: GeminiExtractor | null = null;
  private dynamicGeminiFingerprint: string | null = null;

  constructor(private readonly deps: BrainOrchestratorDeps) {}

  private async resolveActiveGeminiClient(orgId: string): Promise<GeminiExtractor | null> {
    // Only dynamically swap from vault when repo exposes a live Supabase client (keeps offline unit mocks untouched)
    if (!this.deps.repo.client) {
      return this.deps.geminiClient;
    }

    try {
      const resolved = await resolveIntegrationConfig(
        orgId,
        this.deps.repo.client as unknown as IntegrationDbLike
      );
      const apiKey = (resolved.values.GEMINI_API_KEY ?? '').trim();
      const model = (resolved.values.GEMINI_MODEL ?? 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';

      if (!apiKey) {
        return this.deps.geminiClient;
      }

      // If no vault override exists and we already have a startup client, keep it
      if (resolved.sources.GEMINI_API_KEY !== 'dashboard' && resolved.sources.GEMINI_MODEL !== 'dashboard' && this.deps.geminiClient) {
        return this.deps.geminiClient;
      }

      const fingerprint = `${apiKey}::${model}`;
      if (this.dynamicGeminiClient && this.dynamicGeminiFingerprint === fingerprint) {
        return this.dynamicGeminiClient;
      }

      this.dynamicGeminiClient = new GeminiClient(apiKey, model, this.deps.logger.child({ module: 'geminiVault' }));
      this.dynamicGeminiFingerprint = fingerprint;
      return this.dynamicGeminiClient;
    } catch {
      return this.deps.geminiClient;
    }
  }

  async handleUnmatched(ctx: {
    org: Organization;
    staff: StaffMember | null;
    rawMessage: RawMessage;
    event: ExtractedWhatsAppEvent;
  }): Promise<BrainHandleResult> {
    const {
      repo,
      outboundQueue,
      dlqWorker,
      downloadMediaFn,
      logger,
      nowFn,
    } = this.deps;
    const { org, staff, event } = ctx;

    if (!org.modules?.ai_brain) {
      return { handled: false, reason: 'module_1_ai_brain_disabled' };
    }

    const geminiClient = await this.resolveActiveGeminiClient(org.id);
    if (!geminiClient) {
      logger.warn(
        { orgId: org.id, waMessageId: event.waMessageId },
        'org.modules.ai_brain is true, but GEMINI_API_KEY is not configured; skipping AI Brain'
      );
      return { handled: false, reason: 'gemini_api_key_missing' };
    }

    // Enforce identical Module 0 Ops vs Patient privacy & staff registration rules
    const access = evaluateAccess({
      org,
      chatJid: event.chatJid,
      isGroup: event.isGroup,
      staff,
      action: 'create_record',
    });

    if (!access.allowed || !staff) {
      return {
        handled: false,
        reason: access.reason ?? 'unregistered_sender',
      };
    }

    try {
      // 1. Check pending 5-minute clarifications BEFORE calling Gemini on a fresh message
      const resolvedPending = await tryResolvePendingClarification(
        { repo, outboundQueue, eventBus: this.deps.eventBus },
        { org, staff, event }
      );
      if (resolvedPending) {
        await repo.updateRawMessageStatus(ctx.rawMessage.id, 'matched_core');
        return { handled: true, reason: 'clarification_resolved' };
      }

      // 2. Route by modality (audio / image / pdf / text)
      const nowIstIso = getCurrentIstIso(nowFn ? nowFn() : new Date());
      let extraction: AIExtractionResult;
      let sourceMediaType: 'text' | 'audio' | 'image' | 'pdf' = 'text';

      if (
        event.messageType === 'audio' ||
        event.messageType === 'image' ||
        event.messageType === 'document'
      ) {
        const mediaRes = await fetchMediaBuffer(event, downloadMediaFn);
        if (!mediaRes.ok) {
          if (mediaRes.replyMessage) {
            outboundQueue.enqueue({
              orgId: org.id,
              chatJid: event.chatJid,
              text: mediaRes.replyMessage,
              quotedWaMessageId: event.waMessageId,
            });
          }
          return { handled: Boolean(mediaRes.replyMessage), reason: mediaRes.reason };
        }

        sourceMediaType = mediaRes.mediaKind;
        if (mediaRes.mediaKind === 'audio') {
          extraction = await geminiClient.extractFromAudio({
            buffer: mediaRes.buffer,
            mimeType: mediaRes.mimeType,
            caption: event.bodyText,
            nowIstIso,
          });
          if (
            this.deps.reminderEngine &&
            extraction.transcript &&
            (await this.deps.reminderEngine.tryHandleNaturalLanguage({
              org,
              staff,
              event,
              textOverride: extraction.transcript,
              via: 'whatsapp_voice',
            }))
          ) {
            await repo.updateRawMessageStatus(ctx.rawMessage.id, 'matched_core');
            return { handled: true, reason: 'voice_reminder_created' };
          }
        } else {
          extraction = await geminiClient.extractFromImage({
            buffer: mediaRes.buffer,
            mimeType: mediaRes.mimeType,
            caption: event.bodyText,
            nowIstIso,
          });
        }
      } else {
        const text = event.bodyText?.trim() ?? '';
        if (!text) {
          return { handled: false, reason: 'empty_text_ignored' };
        }
        extraction = await geminiClient.extractFromText({
          text,
          quotedText: event.quotedText,
          nowIstIso,
        });
      }

      // 3. Low-confidence / non-actionable handling (< 0.50 or !is_actionable)
      if (
        !extraction.is_actionable ||
        extraction.record_type === 'none' ||
        extraction.confidence < 0.5
      ) {
        if (extraction.confidence >= 0.2) {
          await repo.enqueueAIReviewItem({
            org_id: org.id,
            group_jid: event.chatJid,
            source_message_id: event.waMessageId,
            sender_phone: staff.phone_e164,
            raw_text: event.bodyText,
            transcript: extraction.transcript,
            media_type: sourceMediaType,
            suggested_payload: extraction as unknown as Record<string, unknown>,
            confidence: Number(extraction.confidence.toFixed(2)),
            reason: extraction.reason,
          });
          return { handled: true, reason: 'queued_for_ai_review' };
        }
        // Pure social chatter (< 0.20): zero reply, zero queue spam
        return { handled: false, reason: 'social_chatter_ignored' };
      }

      // 4. Rule V3: UPI / Bill Duplicate Protection
      const dedup = await checkDuplicateEntry(repo, {
        orgId: org.id,
        extraction,
        sourceMediaType,
      });

      if (dedup.status === 'hard_duplicate') {
        outboundQueue.enqueue({
          orgId: org.id,
          chatJid: event.chatJid,
          text: dedup.replyMessage,
          quotedWaMessageId: event.waMessageId,
        });
        return { handled: true, reason: 'hard_duplicate_utr' };
      }

      if (dedup.status === 'soft_duplicate') {
        await this.createClarificationAndPrompt({
          org,
          staff,
          event,
          questionText: dedup.questionText,
          draftPayload: {
            ...extraction,
            _soft_duplicate: true,
            _similar_record_id: dedup.existingRecord.id,
            _source_media_type: sourceMediaType,
          },
        });
        return { handled: true, reason: 'soft_duplicate_clarification' };
      }

      // 5. Entity Name Disambiguation
      const disambig = await disambiguateEntityName(repo, {
        orgId: org.id,
        entityName: extraction.entity_name,
        currentConfidence: extraction.confidence,
      });

      const effectiveConfidence = disambig.ambiguous
        ? disambig.cappedConfidence
        : extraction.confidence;

      const clarificationQuestion =
        disambig.questionText ?? extraction.clarification_question;

      // 6. Confidence Tiers:
      //    >= 0.85 -> auto-commit to ledger_records + audit_logs
      //    0.50 - 0.84 -> save in pending_clarifications (5-min TTL) + 1-line reply
      if (effectiveConfidence < 0.85) {
        const questionText =
          clarificationQuestion ??
          `[RD] Could you confirm the details for "${buildLedgerDescription(extraction, event.bodyText)}" (e.g. amount / mode / full name)?`;
        const formattedQuestion = questionText.startsWith('[RD]')
          ? questionText
          : `[RD] ${questionText}`;

        await this.createClarificationAndPrompt({
          org,
          staff,
          event,
          questionText: formattedQuestion,
          draftPayload: {
            ...extraction,
            confidence: effectiveConfidence,
            _source_media_type: sourceMediaType,
            ...(disambig.ambiguous
              ? { _disambiguation_candidates: disambig.candidates }
              : {}),
          },
        });
        return { handled: true, reason: 'pending_clarification' };
      }

      // High confidence (>= 0.85): Commit directly
      const record = await repo.createLedgerRecord(
        {
          org_id: org.id,
          record_type: mapExtractionToRecordType(extraction.record_type),
          status: mapExtractionToStatus(
            extraction.record_type,
            extraction.status_hint
          ),
          amount_inr: extraction.amount,
          party_name: extraction.entity_name,
          description: buildLedgerDescription(extraction, event.bodyText),
          due_at: extraction.due_date_iso,
          source_channel: 'ai_brain',
          source_chat_jid: event.chatJid,
          source_wa_message_id: event.waMessageId,
          created_by_phone: staff.phone_e164,
          created_by_role: staff.role,
          utr_or_ref: normalizeUtr(extraction.utr_or_ref),
          ai_confidence: Number(effectiveConfidence.toFixed(2)),
          transcript: extraction.transcript,
          source_media_type: sourceMediaType,
          metadata: {
            payment_mode: extraction.payment_mode,
            assignee_name: extraction.assignee_name,
            reason: extraction.reason,
          },
        },
        {
          actorType: 'whatsapp_user',
          actorIdentifier: staff.phone_e164,
          actorRole: staff.role,
          reason: `AI Brain ${mapExtractionToStatus(extraction.record_type) === 'draft_pending_approval' ? 'financial draft' : 'auto-log'} (${sourceMediaType}, confidence=${effectiveConfidence.toFixed(2)})`,
        }
      );

      await repo.updateRawMessageStatus(ctx.rawMessage.id, 'matched_core');

      outboundQueue.enqueue({
        orgId: org.id,
        chatJid: event.chatJid,
        text: formatLedgerConfirmation({
          record,
          extraction,
          sourceMediaType,
        }),
        quotedWaMessageId: event.waMessageId,
      });

      if (this.deps.eventBus) {
        // Financial AI drafts are never announced as payment.logged until approved
        if (record.record_type === 'booking') {
          await this.deps.eventBus.emit({
            type: 'booking.confirmed',
            orgId: org.id,
            record,
            sourceGroupJid: event.chatJid,
            senderJid: event.senderJid,
            rawText: event.bodyText,
          });
        } else if (record.record_type === 'payment' && record.status === 'paid') {
          await this.deps.eventBus.emit({
            type: 'payment.logged',
            orgId: org.id,
            record,
            sourceGroupJid: event.chatJid,
            senderJid: event.senderJid,
            rawText: event.bodyText,
          });
        }
      }

      return { handled: true, reason: 'ai_auto_logged' };
    } catch (err) {
      logger.error(
        { err, waMessageId: event.waMessageId },
        'AI Brain failed; forwarding to DLQ'
      );
      await dlqWorker.enqueue(
        org.id,
        'ingress_message',
        { event },
        err
      );
      return { handled: false, reason: 'ai_brain_error_dlq' };
    }
  }

  private async createClarificationAndPrompt(params: {
    org: Organization;
    staff: StaffMember;
    event: ExtractedWhatsAppEvent;
    questionText: string;
    draftPayload: Record<string, unknown>;
  }): Promise<void> {
    const { repo, outboundQueue, logger } = this.deps;
    const { org, staff, event, questionText, draftPayload } = params;

    // Group prompts: mask phones and require a direct swipe-reply (strict quoted lock)
    const finalQuestionText = event.isGroup
      ? `${sanitizeForStaffGroup(questionText)} (Reply directly to this message)`
      : questionText;

    const clarification = await repo.createPendingClarification({
      org_id: org.id,
      group_jid: event.chatJid,
      sender_phone: staff.phone_e164,
      source_message_id: event.waMessageId,
      draft_payload: draftPayload,
      question_text: finalQuestionText,
    });

    outboundQueue.enqueue({
      orgId: org.id,
      chatJid: event.chatJid,
      text: finalQuestionText,
      quotedWaMessageId: event.waMessageId,
      onSent: async (sentMessageId) => {
        if (sentMessageId) {
          await repo
            .setClarificationBotMessageId(clarification.id, sentMessageId)
            .catch((err) => {
              logger.warn(
                { err, clarificationId: clarification.id },
                'Failed to persist bot_prompt_message_id'
              );
            });
        }
      },
    });
  }
}
