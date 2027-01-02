import type { WAMessage } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import { parseDeterministicMessage } from '@rasayani/shared/parser';
import { classifyLogCompleteness } from '@rasayani/shared/roughDrafts';
import {
  applyTapSessionToInput,
  isTouchMenuTrigger,
} from '@rasayani/shared/touchMenu';
import type { GatewayConfig } from '../config.js';
import type { SupabaseRepo } from '../db/supabase.js';
import type { SuperAssistantEngine } from '../assistant/superAssistantEngine.js';
import type { ClinicSuiteWorker } from '../clinic/clinicSuiteWorker.js';
import type { DigestDispatcher } from '../digests/digestDispatcher.js';
import type { InboxSync } from '../inbox/inboxSync.js';
import type { DeskLogDispatcher } from '../logging/deskLogDispatcher.js';
import type { MultimodalDeskPipeline } from '../logging/multimodalDeskPipeline.js';
import type { RoughDraftService } from '../logging/roughDraftService.js';
import type { TouchMenuService } from '../touch/touchMenuService.js';
import { onUnmatchedMessage } from '../hooks/onUnmatchedMessage.js';
import type { DlqWorker } from '../reliability/dlqWorker.js';
import type { ReminderEngine } from '../reminders/reminderEngine.js';
import type { DomainEventBus } from '../stateMachine/eventBus.js';
import {
  extractWhatsAppEvent,
  type ExtractedWhatsAppEvent,
  type LidResolver,
} from '../whatsapp/extractor.js';
import { evaluateLoopGuard } from '../whatsapp/loopGuard.js';
import {
  evaluatePrivacyAllowlist,
  resolveAllowedClinicGroupJids,
} from '../whatsapp/privacyAllowlist.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import { handleSlashCommand } from './commandHandler.js';
import { handleEmojiReaction } from './emojiHandler.js';
import { handleHashtagMessage } from './hashtagHandler.js';

export interface IngressRouterDeps {
  config: GatewayConfig;
  repo: SupabaseRepo;
  outboundQueue: OutboundQueue;
  dlqWorker: DlqWorker;
  digestDispatcher?: DigestDispatcher;
  reminderEngine?: ReminderEngine;
  superAssistant?: SuperAssistantEngine;
  clinicSuite?: ClinicSuiteWorker;
  deskLogDispatcher?: DeskLogDispatcher;
  roughDraftService?: RoughDraftService;
  multimodalDesk?: MultimodalDeskPipeline;
  touchMenuService?: TouchMenuService;
  inboxSync?: InboxSync;
  eventBus?: DomainEventBus;
  lidResolver?: LidResolver;
  isRegisteredPatient?: (orgId: string, phone: string | null, jid: string) => Promise<boolean>;
  logger: Logger;
}

export class IngressRouter {
  constructor(private readonly deps: IngressRouterDeps) {}

  async handleBaileysMessage(msg: WAMessage): Promise<void> {
    const event = await extractWhatsAppEvent(msg, this.deps.lidResolver);
    if (!event) return;
    await this.routeExtractedEvent(event);
  }

  async routeExtractedEvent(event: ExtractedWhatsAppEvent): Promise<void> {
    const { config, repo, outboundQueue, dlqWorker, logger } = this.deps;

    const org = await repo.getOrganization(config.orgId);

    const textPreview = (event.bodyText ?? event.reactionEmoji ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);

    const loopDecision = evaluateLoopGuard({
      fromMe: event.fromMe,
      senderJid: event.senderJid,
      assistantJid: org.assistant_jid,
      text: event.bodyText,
      botReplyPrefix: config.botReplyPrefix,
    });

    if (loopDecision.shouldIgnore) {
      logger.info(
        {
          chatJid: event.chatJid,
          senderJid: event.senderJid,
          isGroup: event.isGroup,
          textPreview,
          ignoredReason: loopDecision.reason,
        },
        'Inbound message skipped by loopGuard'
      );
      return;
    }

    // Strict Clinic-Only Privacy Allowlist (BEFORE raw_messages, inboxSync, RoughDraftService, or Gemini)
    const allowedGroupJids = resolveAllowedClinicGroupJids(
      config.allowedGroupJids,
      org
    );
    const allowPersonalDms = Boolean(config.allowPersonalDms);

    if (event.isGroup) {
      const groupDecision = evaluatePrivacyAllowlist({
        chatJid: event.chatJid,
        isGroup: true,
        allowedGroupJids,
        allowPersonalDms,
      });
      if (!groupDecision.allowed) {
        logger.debug(
          {
            chatJid: event.chatJid,
            ignoredReason: groupDecision.reason,
          },
          'Inbound group message dropped by clinic privacy allowlist'
        );
        return;
      }
    }

    const staff = await repo.getStaffMember(
      org.id,
      event.senderPhone,
      event.senderJid
    );

    if (!event.isGroup && !allowPersonalDms) {
      const isPatient =
        !staff && this.deps.isRegisteredPatient
          ? await this.deps.isRegisteredPatient(
              org.id,
              event.senderPhone,
              event.senderJid
            ).catch(() => false)
          : false;
      const dmDecision = evaluatePrivacyAllowlist({
        chatJid: event.chatJid,
        isGroup: false,
        allowedGroupJids,
        allowPersonalDms,
        isAuthorizedStaff: Boolean(staff),
        isRegisteredPatient: isPatient,
      });
      if (!dmDecision.allowed) {
        logger.debug(
          {
            chatJid: event.chatJid,
            ignoredReason: dmDecision.reason,
          },
          'Inbound DM dropped by clinic privacy allowlist'
        );
        return;
      }
    }

    const { row: rawMessage, duplicate } = await repo.insertRawMessage({
      org_id: org.id,
      wa_message_id: event.waMessageId,
      chat_jid: event.chatJid,
      sender_jid: event.senderJid,
      sender_phone: event.senderPhone,
      message_type: event.messageType,
      body_text: event.bodyText,
      quoted_wa_message_id: event.quotedWaMessageId,
      quoted_text: event.quotedText,
      reaction_emoji: event.reactionEmoji,
      target_wa_message_id: event.targetWaMessageId,
      raw_payload: event.rawPayload,
      is_group: event.isGroup,
    });

    if (duplicate && rawMessage.processing_status !== 'received') {
      logger.info(
        {
          chatJid: event.chatJid,
          senderJid: event.senderJid,
          isGroup: event.isGroup,
          textPreview,
          ignoredReason: 'duplicate_raw_message',
        },
        'Inbound message skipped'
      );
      return;
    }

    try {
      // Update 7: Sync inbound thread to unified team inbox & check STOP opt-out
      if (this.deps.inboxSync) {
        await this.deps.inboxSync
          .syncInboundMessage(org.id, event)
          .catch(() => undefined);
      }

      // Update 17: Cascading Interactive Buttons, Numeric 1-4 Fallback, Emoji Quick-Actions & 5-Min Tap Sessions
      if (this.deps.touchMenuService) {
        if (
          event.messageType === 'reaction' &&
          event.targetWaMessageId &&
          (await this.deps.touchMenuService.handleEmojiActionReaction({
            chatJid: event.chatJid,
            targetWaMessageId: event.targetWaMessageId,
            reactionEmoji: event.reactionEmoji,
            senderJid: event.senderJid,
            senderPhone: event.senderPhone,
          }))
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }

        if (event.buttonId && staff) {
          const handled = await this.deps.touchMenuService.handleButtonTap({
            chatJid: event.chatJid,
            senderJid: event.senderJid,
            senderPhone: event.senderPhone,
            buttonIdOrChoice: event.buttonId,
            waMessageId: event.waMessageId,
          });
          if (handled) {
            await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
            return;
          }
        }

        if (
          event.messageType === 'text' &&
          staff &&
          isTouchMenuTrigger(event.bodyText)
        ) {
          await this.deps.touchMenuService.sendMainButtonMenu(event.chatJid);
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }

        if (
          staff &&
          (event.messageType === 'text' ||
            event.messageType === 'image' ||
            event.messageType === 'document' ||
            event.messageType === 'audio')
        ) {
          const activeSession = await this.deps.touchMenuService.getActiveTapSession(
            event.chatJid,
            event.senderJid
          );
          if (activeSession) {
            const hasMedia = event.messageType !== 'text';
            const applied = applyTapSessionToInput(
              activeSession,
              event.bodyText,
              hasMedia
            );
            if (applied.clearSession) {
              await this.deps.touchMenuService.consumeTapSession(
                event.chatJid,
                event.senderJid
              );
            }
            if (applied.cancelled) {
              await this.deps.touchMenuService.sendPostActionMenu(
                event.chatJid,
                'btn:act:cancel',
                `${config.botReplyPrefix} Cancelled. Tap below or send *menu* anytime.`
              );
              await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
              return;
            }
            event.bodyText = applied.rewrittenText.replace(/^\/tag_add(\s+|$)/i, '/tag add$1');
            logger.info(
              {
                chatJid: event.chatJid,
                actionKey: activeSession.action_key,
                hasMedia,
              },
              'Applied active WhatsApp tap session prefix'
            );
          } else if (
            event.messageType === 'text' &&
            /^[1-4]$/.test((event.bodyText ?? '').trim())
          ) {
            const recentMenu = await this.deps.touchMenuService.getLatestMenuForChat(
              event.chatJid
            );
            if (recentMenu) {
              const handled = await this.deps.touchMenuService.handleButtonTap({
                chatJid: event.chatJid,
                senderJid: event.senderJid,
                senderPhone: event.senderPhone,
                buttonIdOrChoice: (event.bodyText ?? '').trim(),
                waMessageId: event.waMessageId,
              });
              if (handled) {
                await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
                return;
              }
            }
          }
        }
      }

      // Update 10: Auto-stop active lead drips on inbound reply + 1/2 appt confirmation + /token /next /lead /missed
      if (this.deps.clinicSuite) {
        if (await this.deps.clinicSuite.handleInboundPatientSignal(org, event)) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          await this.deps.clinicSuite.tryHandleStaffCommand({
            org,
            staff,
            event,
          })
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
      }

      logger.info(
        {
          chatJid: event.chatJid,
          senderJid: event.senderJid,
          senderPhone: event.senderPhone,
          isGroup: event.isGroup,
          messageType: event.messageType,
          textPreview,
          staffRole: staff?.role ?? null,
        },
        'Inbound WhatsApp message received'
      );

      // Update 12B: Follow-up reply to an active Rough Draft & /drafts command
      if (this.deps.roughDraftService) {
        if (
          await this.deps.roughDraftService.tryHandleDraftsCommand({
            org,
            staff,
            event,
          })
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          event.isGroup &&
          staff &&
          (await this.deps.roughDraftService.tryResolvePendingFollowup({
            org,
            staff,
            event,
          }))
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
      }

      // Update 12A: /tag add|list|remove admin command
      if (
        this.deps.deskLogDispatcher &&
        (await this.deps.deskLogDispatcher.tryHandleTagAdminCommand({
          org,
          staff,
          event,
        }))
      ) {
        await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
        return;
      }

      // Update 6: Super-Assistant leave reaction approvals, media #note OCR & 25-task commands
      if (this.deps.superAssistant) {
        if (
          event.messageType === 'reaction' &&
          (await this.deps.superAssistant.tryHandleLeaveReaction({
            org,
            staff,
            event,
          }))
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          (event.messageType === 'image' || event.messageType === 'document') &&
          (await this.deps.superAssistant.tryHandleMediaNote({
            org,
            staff,
            event,
          }))
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          await this.deps.superAssistant.tryHandleCommand({
            org,
            staff,
            event,
          })
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
      }

      // Update 5: Check reminder emoji reactions, quoted replies, and slash commands BEFORE generic AI Brain
      if (this.deps.reminderEngine) {
        if (
          event.messageType === 'reaction' &&
          (await this.deps.reminderEngine.tryHandleReminderReaction({
            org,
            staff,
            event,
          }))
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          event.quotedWaMessageId &&
          (await this.deps.reminderEngine.tryHandleReminderQuotedReply({
            org,
            staff,
            event,
          }))
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          await this.deps.reminderEngine.tryHandleReminderSlashCommand({
            org,
            staff,
            event,
          })
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
      }

      const isAuthorizedDeskGroup =
        event.isGroup &&
        Boolean(staff) &&
        !org.patient_group_jids.includes(event.chatJid) &&
        (org.ops_group_jids.length === 0 || org.ops_group_jids.includes(event.chatJid));

      // Update 12C: Multimodal internal desk logging (Photo/PDF OCR & Voice Notes)
      if (isAuthorizedDeskGroup && this.deps.multimodalDesk) {
        if (event.messageType === 'image' || event.messageType === 'document') {
          const mediaLog = await this.deps.multimodalDesk.handleDeskPhotoOrPdf({
            org,
            staff,
            event,
          });
          if (mediaLog) {
            await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
            return;
          }
        } else if (event.messageType === 'audio') {
          const voiceLog = await this.deps.multimodalDesk.handleDeskVoiceNote({
            org,
            staff,
            event,
          });
          if (voiceLog) {
            await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
            return;
          }
        }
      }

      // Update 12A + 12B: Dynamic database-backed Hashtag Routing (before legacy static parser)
      if (
        isAuthorizedDeskGroup &&
        event.messageType === 'text' &&
        this.deps.deskLogDispatcher
      ) {
        const dyn = await this.deps.deskLogDispatcher.inspectAndMaybeDispatch({
          org,
          staff,
          event,
        });
        if (dyn.status === 'dispatched') {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          (dyn.status === 'incomplete' || dyn.status === 'unknown_hashtag') &&
          this.deps.roughDraftService
        ) {
          const isLegacyIgnore =
            dyn.status === 'unknown_hashtag' && dyn.hashtags.includes('#ignore');
          if (!isLegacyIgnore) {
            const completeness = classifyLogCompleteness({
              rawText: event.bodyText ?? '',
              matchedRoute: dyn.status === 'incomplete' ? dyn.route : null,
              unknownHashtags: dyn.status === 'unknown_hashtag' ? dyn.hashtags : [],
              extractedFields:
                dyn.status === 'incomplete'
                  ? {
                      amountInr: dyn.amountInr,
                      partyName: dyn.partyName,
                      missingFields: dyn.missingFields,
                    }
                  : undefined,
            });
            if (completeness.status === 'needs_clarification') {
              await this.deps.roughDraftService.captureRoughDraftAndAsk({
                org,
                staff,
                event,
                rawText: event.bodyText ?? '',
                completeness,
              });
              await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
              return;
            }
          }
        }
      }

      const parsed = parseDeterministicMessage({
        text: event.bodyText,
        reactionEmoji: event.reactionEmoji,
      });

      if (!parsed) {
        if (
          this.deps.reminderEngine &&
          (await this.deps.reminderEngine.tryHandleNaturalLanguage({
            org,
            staff,
            event,
          }))
        ) {
          await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
          return;
        }
        if (
          isAuthorizedDeskGroup &&
          event.messageType === 'text' &&
          this.deps.roughDraftService
        ) {
          const completeness = classifyLogCompleteness({
            rawText: event.bodyText ?? '',
            matchedRoute: null,
          });
          if (completeness.status === 'needs_clarification') {
            await this.deps.roughDraftService.captureRoughDraftAndAsk({
              org,
              staff,
              event,
              rawText: event.bodyText ?? '',
              completeness,
            });
            await repo.updateRawMessageStatus(rawMessage.id, 'matched_core');
            return;
          }
        }
        if (this.deps.superAssistant?.isAiPaused(org.id)) {
          logger.info(
            { chatJid: event.chatJid, ignoredReason: 'ai_paused_by_command' },
            'AI auto-routing paused by /pause-ai'
          );
          await repo.updateRawMessageStatus(rawMessage.id, 'ignored');
          return;
        }
        await repo.updateRawMessageStatus(rawMessage.id, 'unmatched_hook');
        const hookRes = await onUnmatchedMessage(
          { org, staff, rawMessage, event },
          logger
        );
        if (!hookRes?.handled) {
          logger.info(
            {
              chatJid: event.chatJid,
              senderJid: event.senderJid,
              isGroup: event.isGroup,
              textPreview,
              ignoredReason: hookRes?.reason ?? 'unmatched_no_handler',
            },
            'Inbound message not matched'
          );
        }
        return;
      }

      let handled = false;
      if (parsed.kind === 'emoji_reaction') {
        handled = await handleEmojiReaction(
          {
            repo,
            outboundQueue,
            botReplyPrefix: config.botReplyPrefix,
            eventBus: this.deps.eventBus,
          },
          { org, staff, event, parsed }
        );
      } else if (parsed.kind === 'slash_command') {
        handled = await handleSlashCommand(
          {
            repo,
            outboundQueue,
            botReplyPrefix: config.botReplyPrefix,
            digestDispatcher: this.deps.digestDispatcher,
            reminderEngine: this.deps.reminderEngine,
            eventBus: this.deps.eventBus,
          },
          { org, staff, event, parsed }
        );
      } else if (parsed.kind === 'hashtag') {
        handled = await handleHashtagMessage(
          {
            repo,
            outboundQueue,
            botReplyPrefix: config.botReplyPrefix,
            eventBus: this.deps.eventBus,
          },
          { org, staff, event, parsed, rawMessageId: rawMessage.id }
        );
      }

      if (handled && parsed.kind === 'hashtag' && parsed.tag === 'ignore') {
        return;
      }

      if (!handled) {
        const ignoredReason = !staff
          ? 'unregistered_sender'
          : event.isGroup &&
              org.ops_group_jids.length > 0 &&
              !org.ops_group_jids.includes(event.chatJid)
            ? 'non_ops_group_guard'
            : org.patient_group_jids.includes(event.chatJid)
              ? 'patient_group_privacy_guard'
              : 'handler_ignored';
        logger.info(
          {
            chatJid: event.chatJid,
            senderJid: event.senderJid,
            isGroup: event.isGroup,
            textPreview,
            ignoredReason,
          },
          'Inbound deterministic message ignored'
        );
      }

      await repo.updateRawMessageStatus(
        rawMessage.id,
        handled ? 'matched_core' : 'ignored'
      );
    } catch (err) {
      logger.error(
        { err, waMessageId: event.waMessageId },
        'Ingress routing error; sending to DLQ'
      );
      await repo.updateRawMessageStatus(rawMessage.id, 'failed').catch(() => {});
      await dlqWorker.enqueue(
        org.id,
        event.messageType === 'reaction' ? 'emoji_reaction' : 'ingress_message',
        { event },
        err
      );
    }
  }
}
