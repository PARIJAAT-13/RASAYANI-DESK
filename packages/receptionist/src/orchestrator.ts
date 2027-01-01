import {
  buildAutoBookingConfirmedReply,
  buildBookingSlotRequestedReply,
  buildMissingBookingFieldsReply,
  extractBookingIntent,
  getMissingBookingFields,
  type BookingExtractorFn,
} from './bookingCapture.js';
import { BurstMessageBuffer, type FlushedBurst } from './burstBuffer.js';
import { evaluateContact } from './gatekeeper.js';
import type { ReceptionistLLM } from './groundedQA.js';
import type { MetaCloudSender } from './metaCloudClient.js';
import {
  buildSafeHandoffReply,
  buildTwoTurnHandoffReply,
  checkSafetyAndDiscount,
  detectLanguageHeuristic,
} from './safetyGuard.js';
import type { ReceptionistRepository } from './supabaseRepository.js';
import type {
  ClinicKnowledgeBase,
  MetaAdReferral,
  MetaEchoMessage,
  MetaInboundMessage,
  ReceptionistContact,
  ReceptionistConversation,
  ReceptionistEscalationOrBookingHook,
  ReceptionistHookReason,
  ReceptionistLanguage,
  ReceptionistMessage,
} from './types.js';

export const PAUSE_DURATION_MS = 24 * 60 * 60 * 1000;

export interface ReceptionistOrchestratorDeps {
  repository: ReceptionistRepository;
  metaClient: MetaCloudSender;
  llm: ReceptionistLLM | null;
  burstBufferMs?: number;
  burstMaxWaitMs?: number;
  nowFn?: () => number;
  geminiApiKey?: string;
  geminiModel?: string;
  bookingExtractorFn?: BookingExtractorFn;
  /** Wired to `enqueuePrivacySafeStaffAlert` in Update 3. */
  onReceptionistEscalationOrBooking?: ReceptionistEscalationOrBookingHook;
}

export interface InboundHandlingResult {
  action:
    | 'module_disabled'
    | 'paused_human_override'
    | 'silent_ignore'
    | 'buffered'
    | 'flushed_replied'
    | 'flushed_handoff'
    | 'flushed_booking_followup'
    | 'flushed_booking_requested'
    | 'flushed_booking_auto_confirmed'
    | 'flushed_no_kb'
    | 'flushed_no_llm'
    | 'flushed_paused_during_buffer';
  reason?: string;
  conversationId?: string;
  leadCode?: string;
  bookingRequestId?: string;
}

interface BufferedMeta {
  displayName: string | null;
  referral: MetaAdReferral | null;
  skipIntro: boolean;
  contactId: string;
}

export class ReceptionistOrchestrator {
  private readonly repository: ReceptionistRepository;
  private readonly metaClient: MetaCloudSender;
  private readonly llm: ReceptionistLLM | null;
  private readonly buffer: BurstMessageBuffer<BufferedMeta>;
  private readonly nowFn: () => number;
  private readonly geminiApiKey?: string;
  private readonly geminiModel?: string;
  private readonly bookingExtractorFn?: BookingExtractorFn;
  private readonly onHook?: ReceptionistEscalationOrBookingHook;

  constructor(deps: ReceptionistOrchestratorDeps) {
    this.repository = deps.repository;
    this.metaClient = deps.metaClient;
    this.llm = deps.llm;
    this.nowFn = deps.nowFn ?? (() => Date.now());
    this.geminiApiKey = deps.geminiApiKey;
    this.geminiModel = deps.geminiModel;
    this.bookingExtractorFn = deps.bookingExtractorFn;
    this.onHook = deps.onReceptionistEscalationOrBooking;

    const windowMs = deps.burstBufferMs ?? 7000;
    this.buffer = new BurstMessageBuffer<BufferedMeta>({
      windowMs,
      maxWaitMs: deps.burstMaxWaitMs ?? Math.max(windowMs, 12000),
    });
  }

  private pauseUntilIso(): string {
    return new Date(this.nowFn() + PAUSE_DURATION_MS).toISOString();
  }

  private isPaused(conversation: ReceptionistConversation): boolean {
    if (!conversation.ai_paused_until) return false;
    return new Date(conversation.ai_paused_until).getTime() > this.nowFn();
  }

  async handleInboundMessage(
    orgId: string,
    message: MetaInboundMessage,
    options: { flushImmediately?: boolean } = {}
  ): Promise<InboundHandlingResult> {
    const enabled = await this.repository.isModuleEnabled(orgId);
    if (!enabled) {
      return { action: 'module_disabled', reason: 'ai_receptionist_off' };
    }

    let contact = await this.repository.getOrCreateContact(
      orgId,
      message.from_phone_e164,
      message.display_name,
      message.referral
    );

    if (message.display_name && !contact.display_name) {
      contact = await this.repository.updateContact(orgId, contact.id, {
        display_name: message.display_name,
      });
    }

    // Check existing conversation for active 24h human override FIRST
    const existingConv = await this.repository.getLatestConversationByPhone(
      orgId,
      message.from_phone_e164
    );
    if (existingConv && this.isPaused(existingConv)) {
      await this.repository.saveMessage({
        org_id: orgId,
        conversation_id: existingConv.id,
        wa_message_id: message.wa_message_id,
        direction: 'inbound',
        body_text: message.body_text,
      });
      return {
        action: 'paused_human_override',
        conversationId: existingConv.id,
        leadCode: existingConv.lead_code,
      };
    }

    // Smart Contact Gatekeeper
    const decision = evaluateContact(
      contact,
      message.body_text,
      Boolean(message.referral)
    );

    if (decision.action === 'silent_ignore') {
      if (decision.suggestedTag && decision.suggestedTag !== contact.tag) {
        await this.repository.updateContact(orgId, contact.id, {
          tag: decision.suggestedTag,
        });
      }
      return { action: 'silent_ignore', reason: decision.reason };
    }

    if (decision.isAdLead || (decision.suggestedTag && decision.suggestedTag !== contact.tag)) {
      contact = await this.repository.updateContact(orgId, contact.id, {
        tag: decision.suggestedTag ?? contact.tag,
        ...(decision.isAdLead
          ? {
              ad_source: decision.adSource ?? 'meta_ctwa',
              ad_id: message.referral?.source_id ?? contact.ad_id,
              ad_headline: message.referral?.headline ?? contact.ad_headline,
            }
          : {}),
      });
    }

    const conversation = await this.repository.getOrCreateConversation(
      orgId,
      contact,
      message.referral
    );

    if (message.referral && !conversation.ad_referral) {
      await this.repository.updateConversation(orgId, conversation.id, {
        ad_referral: message.referral,
      });
    }

    let flushResult: InboundHandlingResult | null = null;
    this.buffer.enqueue(
      orgId,
      message.from_phone_e164,
      {
        text: message.body_text,
        waMessageId: message.wa_message_id,
        meta: {
          displayName: contact.display_name,
          referral: message.referral,
          skipIntro: decision.skipIntro,
          contactId: contact.id,
        },
      },
      async (burst) => {
        flushResult = await this.processFlushedBurst(burst, contact);
      }
    );

    if (options.flushImmediately) {
      await this.buffer.flushKey(`${orgId}:${message.from_phone_e164}`);
      return (
        flushResult ?? {
          action: 'flushed_replied',
          conversationId: conversation.id,
          leadCode: conversation.lead_code,
        }
      );
    }

    return {
      action: 'buffered',
      conversationId: conversation.id,
      leadCode: conversation.lead_code,
    };
  }

  async flushAll(): Promise<void> {
    await this.buffer.flushAll();
  }

  pendingBufferCount(): number {
    return this.buffer.pendingCount();
  }

  async handleHumanEcho(
    orgId: string,
    echo: MetaEchoMessage
  ): Promise<ReceptionistConversation | null> {
    const conv = await this.repository.getLatestConversationByPhone(
      orgId,
      echo.to_phone_e164
    );
    if (!conv) return null;

    await this.repository.saveMessage({
      org_id: orgId,
      conversation_id: conv.id,
      wa_message_id: echo.wa_message_id,
      direction: 'outbound_human',
      body_text: echo.body_text,
    });

    return this.repository.updateConversation(orgId, conv.id, {
      ai_paused_until: this.pauseUntilIso(),
      handoff_reason: conv.handoff_reason ?? 'human_override',
    });
  }

  async recordHumanStaffReply(
    orgId: string,
    conversationId: string,
    text: string
  ): Promise<{
    conversation: ReceptionistConversation;
    message: ReceptionistMessage;
    sent: boolean;
    sendError?: string;
  }> {
    const conv = await this.repository.getConversationById(orgId, conversationId);
    if (!conv) {
      throw new Error(`Conversation ${conversationId} not found for org ${orgId}`);
    }

    const sendRes = await this.metaClient.sendTextMessage(conv.phone_e164, text);
    const savedMsg = await this.repository.saveMessage({
      org_id: orgId,
      conversation_id: conv.id,
      wa_message_id: sendRes.waMessageId,
      direction: 'outbound_human',
      body_text: text,
    });

    const updatedConv = await this.repository.updateConversation(orgId, conv.id, {
      ai_paused_until: this.pauseUntilIso(),
      handoff_reason: conv.handoff_reason ?? 'human_override',
    });

    return {
      conversation: updatedConv,
      message: savedMsg,
      sent: sendRes.ok,
      sendError: sendRes.error,
    };
  }

  private async processFlushedBurst(
    burst: FlushedBurst<BufferedMeta>,
    contact: ReceptionistContact
  ): Promise<InboundHandlingResult> {
    const referral =
      burst.items.find((i) => i.meta.referral !== null)?.meta.referral ?? null;
    const conversation = await this.repository.getOrCreateConversation(
      burst.orgId,
      contact,
      referral
    );

    if (this.isPaused(conversation)) {
      await this.repository.saveMessage({
        org_id: burst.orgId,
        conversation_id: conversation.id,
        wa_message_id: burst.waMessageIds[burst.waMessageIds.length - 1] ?? null,
        direction: 'inbound',
        body_text: burst.mergedText,
      });
      return {
        action: 'flushed_paused_during_buffer',
        conversationId: conversation.id,
        leadCode: conversation.lead_code,
      };
    }

    const kb = await this.repository.getKnowledgeBase(burst.orgId);
    const clinicName = kb?.clinic_name ?? 'Rasayani Ayurveda, Hyderabad';

    await this.repository.saveMessage({
      org_id: burst.orgId,
      conversation_id: conversation.id,
      wa_message_id: burst.waMessageIds[burst.waMessageIds.length - 1] ?? null,
      direction: 'inbound',
      body_text: burst.mergedText,
    });

    // Deterministic multilingual Medical Red-Flag & Discount Guard BEFORE LLM
    const safety = checkSafetyAndDiscount(burst.mergedText, clinicName);
    if (safety.triggered && safety.flag !== 'none' && safety.safeReply) {
      return this.executeHandoff({
        orgId: burst.orgId,
        conversation,
        contact,
        language: safety.language,
        reason: safety.flag,
        replyText: safety.safeReply,
        latestMessageText: burst.mergedText,
        adReferral: referral ?? conversation.ad_referral,
      });
    }

    if (!kb) {
      return {
        action: 'flushed_no_kb',
        conversationId: conversation.id,
        leadCode: conversation.lead_code,
      };
    }

    const history = await this.repository.getRecentMessages(
      burst.orgId,
      conversation.id,
      8
    );
    const priorHistory = history.slice(0, -1);

    // Explicit booking capture check (if extractorFn injected, runs directly; otherwise runs when booking intent detected or LLM signals wants_booking)
    if (this.bookingExtractorFn) {
      const bookingResult = await this.tryHandleBookingCapture({
        orgId: burst.orgId,
        conversation,
        contact,
        kb,
        messageText: burst.mergedText,
        history: priorHistory,
        language: detectLanguageHeuristic(burst.mergedText),
        referral: referral ?? conversation.ad_referral,
      });
      if (bookingResult) {
        return bookingResult;
      }
    }

    if (!this.llm) {
      return {
        action: 'flushed_no_llm',
        conversationId: conversation.id,
        leadCode: conversation.lead_code,
      };
    }

    const llmResult = await this.llm.answer({
      messageText: burst.mergedText,
      knowledgeBase: kb,
      history: priorHistory,
      skipIntro: burst.latestMeta.skipIntro,
    });

    if (llmResult.detected_safety_flag !== 'none') {
      const safeReply = buildSafeHandoffReply(
        llmResult.detected_safety_flag,
        llmResult.language_detected,
        clinicName
      );
      return this.executeHandoff({
        orgId: burst.orgId,
        conversation,
        contact,
        language: llmResult.language_detected,
        reason: llmResult.detected_safety_flag,
        replyText: safeReply,
        latestMessageText: burst.mergedText,
        adReferral: referral ?? conversation.ad_referral,
      });
    }

    // Update 3: If LLM detected booking intent, run structured booking capture
    if (llmResult.wants_booking) {
      const bookingResult = await this.tryHandleBookingCapture({
        orgId: burst.orgId,
        conversation,
        contact,
        kb,
        messageText: burst.mergedText,
        history: priorHistory,
        language: llmResult.language_detected,
        referral: referral ?? conversation.ad_referral,
        forceIntent: true,
      });
      if (bookingResult) {
        return bookingResult;
      }
    }

    // 2-Turn Human Handoff when KB cannot answer
    if (!llmResult.answered_from_kb) {
      const nextUnresolved = conversation.unresolved_turns + 1;
      if (nextUnresolved >= 2) {
        const handoffReply = buildTwoTurnHandoffReply(
          llmResult.language_detected ?? detectLanguageHeuristic(burst.mergedText),
          clinicName
        );
        return this.executeHandoff({
          orgId: burst.orgId,
          conversation,
          contact,
          language: llmResult.language_detected,
          reason: 'unresolved_2_turns',
          replyText: handoffReply,
          latestMessageText: burst.mergedText,
          adReferral: referral ?? conversation.ad_referral,
          unresolvedTurns: nextUnresolved,
        });
      }

      await this.repository.updateConversation(burst.orgId, conversation.id, {
        unresolved_turns: nextUnresolved,
        language_detected: llmResult.language_detected,
      });
    } else {
      await this.repository.updateConversation(burst.orgId, conversation.id, {
        unresolved_turns: 0,
        language_detected: llmResult.language_detected,
      });
    }

    const sendRes = await this.metaClient.sendTextMessage(
      conversation.phone_e164,
      llmResult.reply_text
    );

    await this.repository.saveMessage({
      org_id: burst.orgId,
      conversation_id: conversation.id,
      wa_message_id: sendRes.waMessageId,
      direction: 'outbound_ai',
      body_text: llmResult.reply_text,
    });

    if (llmResult.wants_booking && this.onHook) {
      await this.onHook({
        orgId: burst.orgId,
        leadCode: conversation.lead_code,
        conversationId: conversation.id,
        contactId: contact.id,
        phoneE164: conversation.phone_e164,
        displayName: contact.display_name,
        languageDetected: llmResult.language_detected,
        reason: 'booking_intent',
        eventType: 'booking_requested',
        latestMessageText: burst.mergedText,
        aiReplyText: llmResult.reply_text,
        adReferral: referral ?? conversation.ad_referral,
        occurredAtIso: new Date(this.nowFn()).toISOString(),
      });
    }

    return {
      action: 'flushed_replied',
      conversationId: conversation.id,
      leadCode: conversation.lead_code,
    };
  }

  private async tryHandleBookingCapture(params: {
    orgId: string;
    conversation: ReceptionistConversation;
    contact: ReceptionistContact;
    kb: ClinicKnowledgeBase;
    messageText: string;
    history: Pick<ReceptionistMessage, 'direction' | 'body_text'>[];
    language: ReceptionistLanguage;
    referral: MetaAdReferral | null;
    forceIntent?: boolean;
  }): Promise<InboundHandlingResult | null> {
    const extraction = await extractBookingIntent(
      {
        messageText: params.messageText,
        history: params.history,
        contactDisplayName: params.contact.display_name,
        knowledgeBase: params.kb,
      },
      {
        geminiApiKey: this.geminiApiKey,
        geminiModel: this.geminiModel,
        extractorFn: this.bookingExtractorFn,
      }
    );

    if (!extraction.isBookingIntent && !params.forceIntent) {
      return null;
    }

    const missing = getMissingBookingFields(extraction);
    if (missing.length > 0) {
      const followupReply = buildMissingBookingFieldsReply(missing, params.language);
      const sendRes = await this.metaClient.sendTextMessage(
        params.conversation.phone_e164,
        followupReply
      );
      await this.repository.saveMessage({
        org_id: params.orgId,
        conversation_id: params.conversation.id,
        wa_message_id: sendRes.waMessageId,
        direction: 'outbound_ai',
        body_text: followupReply,
      });
      await this.repository.updateConversation(params.orgId, params.conversation.id, {
        language_detected: params.language,
      });
      return {
        action: 'flushed_booking_followup',
        conversationId: params.conversation.id,
        leadCode: params.conversation.lead_code,
      };
    }

    const firstName = extraction.firstName!;
    const serviceRequested = extraction.serviceRequested!;
    const preferredDate = extraction.preferredDate!;
    const preferredTime = extraction.preferredTime!;

    if (params.kb.booking_mode === 'auto_book') {
      const ledgerRec = await this.repository.createLedgerBookingRecord({
        org_id: params.orgId,
        party_name: firstName,
        description: `${serviceRequested} · ${preferredDate} at ${preferredTime} (${params.conversation.lead_code})`,
        lead_code: params.conversation.lead_code,
      });

      const booking = await this.repository.createBookingRequest({
        org_id: params.orgId,
        conversation_id: params.conversation.id,
        contact_id: params.contact.id,
        lead_code: params.conversation.lead_code,
        patient_first_name: firstName,
        service_requested: serviceRequested,
        preferred_date: preferredDate,
        preferred_time: preferredTime,
        booking_mode: 'auto_book',
        status: 'auto_confirmed',
        ledger_record_id: ledgerRec.id,
        confirmed_by: 'ai_auto_book',
        confirmed_at: new Date(this.nowFn()).toISOString(),
      });

      await this.repository.updateConversation(params.orgId, params.conversation.id, {
        status: 'booked',
        language_detected: params.language,
      });

      const replyText = buildAutoBookingConfirmedReply({
        firstName,
        serviceRequested,
        preferredDate,
        preferredTime,
        clinicName: params.kb.clinic_name,
        address: params.kb.address,
        language: params.language,
      });

      const sendRes = await this.metaClient.sendTextMessage(
        params.conversation.phone_e164,
        replyText
      );
      await this.repository.saveMessage({
        org_id: params.orgId,
        conversation_id: params.conversation.id,
        wa_message_id: sendRes.waMessageId,
        direction: 'outbound_ai',
        body_text: replyText,
      });

      if (this.onHook) {
        await this.onHook({
          orgId: params.orgId,
          leadCode: params.conversation.lead_code,
          conversationId: params.conversation.id,
          contactId: params.contact.id,
          phoneE164: params.conversation.phone_e164,
          displayName: params.contact.display_name,
          firstName,
          languageDetected: params.language,
          reason: 'booking_auto_confirmed',
          eventType: 'booking_auto_confirmed',
          serviceRequested,
          preferredDate,
          preferredTime,
          bookingMode: 'auto_book',
          latestMessageText: params.messageText,
          aiReplyText: replyText,
          adReferral: params.referral,
          occurredAtIso: new Date(this.nowFn()).toISOString(),
        });
      }

      return {
        action: 'flushed_booking_auto_confirmed',
        conversationId: params.conversation.id,
        leadCode: params.conversation.lead_code,
        bookingRequestId: booking.id,
      };
    }

    // Default Mode A: request_slot
    const booking = await this.repository.createBookingRequest({
      org_id: params.orgId,
      conversation_id: params.conversation.id,
      contact_id: params.contact.id,
      lead_code: params.conversation.lead_code,
      patient_first_name: firstName,
      service_requested: serviceRequested,
      preferred_date: preferredDate,
      preferred_time: preferredTime,
      booking_mode: 'request_slot',
      status: 'pending_staff_confirm',
    });

    await this.repository.updateConversation(params.orgId, params.conversation.id, {
      status: 'handed_off',
      handoff_reason: 'booking_request',
      language_detected: params.language,
    });

    const replyText = buildBookingSlotRequestedReply({
      firstName,
      serviceRequested,
      preferredDate,
      preferredTime,
      clinicName: params.kb.clinic_name,
      language: params.language,
    });

    const sendRes = await this.metaClient.sendTextMessage(
      params.conversation.phone_e164,
      replyText
    );
    await this.repository.saveMessage({
      org_id: params.orgId,
      conversation_id: params.conversation.id,
      wa_message_id: sendRes.waMessageId,
      direction: 'outbound_ai',
      body_text: replyText,
    });

    if (this.onHook) {
      await this.onHook({
        orgId: params.orgId,
        leadCode: params.conversation.lead_code,
        conversationId: params.conversation.id,
        contactId: params.contact.id,
        phoneE164: params.conversation.phone_e164,
        displayName: params.contact.display_name,
        firstName,
        languageDetected: params.language,
        reason: 'booking_requested',
        eventType: 'booking_requested',
        serviceRequested,
        preferredDate,
        preferredTime,
        bookingMode: 'request_slot',
        latestMessageText: params.messageText,
        aiReplyText: replyText,
        adReferral: params.referral,
        occurredAtIso: new Date(this.nowFn()).toISOString(),
      });
    }

    return {
      action: 'flushed_booking_requested',
      conversationId: params.conversation.id,
      leadCode: params.conversation.lead_code,
      bookingRequestId: booking.id,
    };
  }

  private async executeHandoff(params: {
    orgId: string;
    conversation: ReceptionistConversation;
    contact: ReceptionistContact;
    language: string;
    reason: Exclude<
      ReceptionistHookReason,
      'booking_intent' | 'booking_requested' | 'booking_auto_confirmed'
    >;
    replyText: string;
    latestMessageText: string;
    adReferral: MetaAdReferral | null;
    unresolvedTurns?: number;
  }): Promise<InboundHandlingResult> {
    const sendRes = await this.metaClient.sendTextMessage(
      params.conversation.phone_e164,
      params.replyText
    );

    await this.repository.saveMessage({
      org_id: params.orgId,
      conversation_id: params.conversation.id,
      wa_message_id: sendRes.waMessageId,
      direction: 'outbound_ai',
      body_text: params.replyText,
      safety_flag: params.reason,
    });

    await this.repository.updateConversation(params.orgId, params.conversation.id, {
      status: 'handed_off',
      handoff_reason: params.reason,
      language_detected: params.language,
      ai_paused_until: this.pauseUntilIso(),
      ...(params.unresolvedTurns !== undefined
        ? { unresolved_turns: params.unresolvedTurns }
        : {}),
    });

    if (this.onHook) {
      await this.onHook({
        orgId: params.orgId,
        leadCode: params.conversation.lead_code,
        conversationId: params.conversation.id,
        contactId: params.contact.id,
        phoneE164: params.conversation.phone_e164,
        displayName: params.contact.display_name,
        languageDetected: params.language,
        reason: params.reason,
        eventType: 'handoff',
        latestMessageText: params.latestMessageText,
        aiReplyText: params.replyText,
        adReferral: params.adReferral,
        occurredAtIso: new Date(this.nowFn()).toISOString(),
      });
    }

    return {
      action: 'flushed_handoff',
      reason: params.reason,
      conversationId: params.conversation.id,
      leadCode: params.conversation.lead_code,
    };
  }
}
