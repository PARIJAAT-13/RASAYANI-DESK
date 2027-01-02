import pino from 'pino';
import {
  resolveIntegrationConfig,
  type IntegrationDbLike,
} from '@rasayani/shared/integrations';
import { SupabaseAssistantRepository } from './assistant/assistantRepository.js';
import { AssistantScheduler } from './assistant/assistantScheduler.js';
import { SuperAssistantEngine } from './assistant/superAssistantEngine.js';
import {
  BroadcastWorker,
  SupabaseBroadcastWorkerStore,
} from './broadcast/broadcastWorker.js';
import {
  ClinicSuiteWorker,
  SupabaseClinicSuiteStore,
} from './clinic/clinicSuiteWorker.js';
import {
  DeskLogDispatcher,
  SupabaseDeskLogStore,
} from './logging/deskLogDispatcher.js';
import {
  MultimodalDeskPipeline,
  SupabaseDeskMediaLogStore,
} from './logging/multimodalDeskPipeline.js';
import {
  RoughDraftService,
  SupabaseRoughDraftStore,
} from './logging/roughDraftService.js';
import {
  SupabaseTouchMenuStore,
  TouchMenuService,
} from './touch/touchMenuService.js';
import { fetchMediaBuffer } from './ai/mediaHandler.js';
import { BrainOrchestrator } from './ai/brainOrchestrator.js';
import { InboxSync, SupabaseInboxSyncStore } from './inbox/inboxSync.js';
import { GeminiClient } from './ai/geminiClient.js';
import { loadConfig } from './config.js';
import { SupabaseRepo } from './db/supabase.js';
import { GatewayHeartbeatService } from './health/heartbeat.js';
import { DigestDispatcher } from './digests/digestDispatcher.js';
import { DigestScheduler } from './digests/scheduler.js';
import { OutboundApiPoller } from './erpBus/outboundApiPoller.js';
import { WebhookDispatcher } from './erpBus/webhookDispatcher.js';
import { registerModule1Hook } from './hooks/onUnmatchedMessage.js';
import { DlqWorker } from './reliability/dlqWorker.js';
import { ReminderEngine } from './reminders/reminderEngine.js';
import { SupabaseReminderRepository } from './reminders/reminderRepository.js';
import { ReminderScheduler } from './reminders/reminderScheduler.js';
import { IngressRouter } from './router/index.js';
import { DomainEventBus } from './stateMachine/eventBus.js';
import { RoutingEngine } from './stateMachine/routingEngine.js';
import { SlaWatchdog } from './stateMachine/slaWatchdog.js';
import { WhatsAppClient } from './whatsapp/client.js';
import {
  extractPhoneFromJid,
  type ExtractedWhatsAppEvent,
} from './whatsapp/extractor.js';
import {
  evaluatePrivacyAllowlist,
  resolveAllowedClinicGroupJids,
} from './whatsapp/privacyAllowlist.js';
import { OutboundQueue, type OutboundSendTask } from './whatsapp/outboundQueue.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = pino({
    level: config.logLevel,
    base: { service: 'rasayani-gateway', orgId: config.orgId },
    redact:
      process.env.NODE_ENV === 'production'
        ? {
            paths: ['senderPhone', 'phone', 'token', 'accessToken', 'apiKey', 'req.headers.authorization'],
            censor: '[REDACTED]',
          }
        : undefined,
  });

  const repo = new SupabaseRepo(
    config.supabaseUrl,
    config.supabaseServiceRoleKey
  );

  // Verify organization exists at startup
  const org = await repo.getOrganization(config.orgId);
  logger.info({ orgName: org.name, timezone: org.timezone }, 'Organization loaded');

  let waClient: WhatsAppClient;

  const dlqWorker = new DlqWorker({
    repo,
    logger: logger.child({ module: 'dlqWorker' }),
    pollIntervalMs: config.dlqPollIntervalMs,
    handlers: {
      outbound_reply: async (failedEvent) => {
        const task = failedEvent.payload as unknown as OutboundSendTask;
        return waClient.sendText(
          task.chatJid,
          task.text,
          task.quotedWaMessageId
        ).then(() => undefined);
      },
      ingress_message: async (failedEvent) => {
        const { event } = failedEvent.payload as {
          event: ExtractedWhatsAppEvent;
        };
        await router.routeExtractedEvent(event);
      },
      emoji_reaction: async (failedEvent) => {
        const { event } = failedEvent.payload as {
          event: ExtractedWhatsAppEvent;
        };
        await router.routeExtractedEvent(event);
      },
    },
  });

  const outboundQueue = new OutboundQueue({
    minJitterMs: config.queueMinJitterMs,
    maxJitterMs: config.queueMaxJitterMs,
    logger: logger.child({ module: 'outboundQueue' }),
    sendFn: async (task) => {
      if (task.audioBuffer) {
        const sentVoiceId = await waClient.sendVoiceNote(
          task.chatJid,
          task.audioBuffer,
          task.audioMimeType ?? 'audio/ogg; codecs=opus',
          task.quotedWaMessageId
        );
        // Bug #10: Record outbound bot voice note reply in chat history
        if (task.chatJid) {
          void repo.insertRawMessage({
            org_id: task.orgId,
            wa_message_id: sentVoiceId ?? `bot_voice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            chat_jid: task.chatJid,
            sender_jid: 'bot@rasayani.local',
            sender_phone: null,
            message_type: 'audio',
            body_text: task.text || '[Voice Note]',
            quoted_wa_message_id: task.quotedWaMessageId ?? null,
            quoted_text: null,
            reaction_emoji: null,
            target_wa_message_id: null,
            raw_payload: { fromMe: true, direction: 'outbound_ai', sender_name: 'Rasayani Bot' },
            is_group: task.chatJid.endsWith('@g.us'),
          }).catch(() => undefined);
        }
        return sentVoiceId;
      }
      const sentId = await waClient.sendText(task.chatJid, task.text, task.quotedWaMessageId);
      // Bug #10: Record outbound bot reply so Messages pane shows BOTH sides
      if (task.chatJid && task.text) {
        void repo.insertRawMessage({
          org_id: task.orgId,
          wa_message_id: sentId ?? `bot_txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          chat_jid: task.chatJid,
          sender_jid: 'bot@rasayani.local',
          sender_phone: null,
          message_type: 'text',
          body_text: task.text,
          quoted_wa_message_id: task.quotedWaMessageId ?? null,
          quoted_text: null,
          reaction_emoji: null,
          target_wa_message_id: null,
          raw_payload: { fromMe: true, direction: 'outbound_ai', sender_name: 'Rasayani Bot' },
          is_group: task.chatJid.endsWith('@g.us'),
        }).catch(() => undefined);
      }
      return sentId;
    },
    onSendFailure: async (task, error) => {
      if (task.audioBuffer && !task.text) {
        logger.warn(
          { err: error, chatJid: task.chatJid },
          'Outbound PTT audio send failed; skipping binary DLQ persistence'
        );
        return;
      }
      await dlqWorker.enqueue(
        task.orgId,
        'outbound_reply',
        {
          chatJid: task.chatJid,
          text: task.text,
          quotedWaMessageId: task.quotedWaMessageId,
          orgId: task.orgId,
        },
        error
      );
    },
  });

  // Register Module 1 AI Brain hook (gracefully disabled if GEMINI_API_KEY is missing)
  let geminiClient: GeminiClient | null = null;
  if (config.geminiApiKey) {
    geminiClient = new GeminiClient(
      config.geminiApiKey,
      config.geminiModel,
      logger.child({ module: 'geminiClient' })
    );
    logger.info({ model: config.geminiModel }, 'Module 1 AI Brain enabled');
  } else {
    logger.warn(
      'GEMINI_API_KEY is not set — Module 1 AI Brain disabled (running cleanly in Module 0 Zero-AI mode)'
    );
  }

  const reminderRepo = new SupabaseReminderRepository(repo.client);
  const reminderEngine = new ReminderEngine({
    reminderRepo,
    outboundQueue,
    botReplyPrefix: config.botReplyPrefix,
  });
  const reminderScheduler = new ReminderScheduler({
    repo,
    reminderRepo,
    outboundQueue,
    orgId: config.orgId,
    logger: logger.child({ module: 'reminderScheduler' }),
    resolveVaultConfigFn: async (targetOrgId) => {
      const resolved = await resolveIntegrationConfig(
        targetOrgId,
        repo.client as unknown as IntegrationDbLike
      );
      return resolved.values;
    },
  });

  const assistantRepo = new SupabaseAssistantRepository(repo.client);
  const superAssistant = new SuperAssistantEngine({
    assistantRepo,
    reminderRepo,
    reminderEngine,
    outboundQueue,
    botReplyPrefix: config.botReplyPrefix,
  });
  const assistantScheduler = new AssistantScheduler({
    repo,
    assistantRepo,
    outboundQueue,
    orgId: config.orgId,
    logger: logger.child({ module: 'assistantScheduler' }),
  });

  const isRegisteredPatient = async (
    orgId: string,
    phone: string | null,
    _jid: string
  ): Promise<boolean> => {
    const digits = (phone ?? '').replace(/\D/g, '');
    if (!digits) return false;
    const withPlus = `+${digits}`;
    const { data, error } = await repo.client
      .from('receptionist_contacts')
      .select('id, tag')
      .eq('org_id', orgId)
      .in('phone_e164', [withPlus, digits])
      .in('tag', ['existing_patient', 'active_lead'])
      .limit(1)
      .maybeSingle();
    if (error || !data) return false;
    return true;
  };

  const checkChatAllowedByPrivacy = async (
    chatJid: string,
    senderJid: string,
    senderPhone: string | null
  ): Promise<boolean> => {
    const latestOrg = await repo.getOrganization(config.orgId);
    const allowedGroupJids = resolveAllowedClinicGroupJids(
      config.allowedGroupJids,
      latestOrg
    );
    const isGroup = chatJid.endsWith('@g.us');
    if (isGroup) {
      return evaluatePrivacyAllowlist({
        chatJid,
        isGroup: true,
        allowedGroupJids,
        allowPersonalDms: Boolean(config.allowPersonalDms),
      }).allowed;
    }
    if (config.allowPersonalDms) return true;
    const staff = await repo.getStaffMember(
      latestOrg.id,
      senderPhone,
      senderJid
    );
    if (staff) return true;
    return isRegisteredPatient(latestOrg.id, senderPhone, senderJid).catch(
      () => false
    );
  };

  const inboxSync = new InboxSync(
    new SupabaseInboxSyncStore(repo.client),
    logger.child({ module: 'inboxSync' }),
    () => new Date(),
    (event) =>
      checkChatAllowedByPrivacy(event.chatJid, event.senderJid, event.senderPhone)
  );

  const broadcastWorker = new BroadcastWorker({
    store: new SupabaseBroadcastWorkerStore(repo.client),
    outboundQueue,
    orgId: config.orgId,
    logger: logger.child({ module: 'broadcastWorker' }),
  });

  const deskLogDispatcher = new DeskLogDispatcher({
    store: new SupabaseDeskLogStore(repo.client),
    outboundQueue,
    botReplyPrefix: config.botReplyPrefix,
    reminderEngine,
    logger: logger.child({ module: 'deskLogDispatcher' }),
  });

  let router: IngressRouter;
  let heartbeatServiceRef: GatewayHeartbeatService | null = null;
  let touchMenuServiceRef: TouchMenuService | null = null;

  const roughDraftService = new RoughDraftService({
    store: new SupabaseRoughDraftStore(repo.client),
    dispatcher: deskLogDispatcher,
    outboundQueue,
    botReplyPrefix: config.botReplyPrefix,
    logger: logger.child({ module: 'roughDraftService' }),
    onDraftCaptured: async (chatJid, draftRef, rawText, suggestedTag) => {
      await touchMenuServiceRef
        ?.sendDraftHashtagButtons(
          chatJid,
          draftRef,
          rawText,
          suggestedTag ? [suggestedTag] : undefined
        )
        .catch(() => undefined);
    },
    onDraftPromptSent: async (waMsgId, chatJid, draftRef) => {
      await touchMenuServiceRef?.recordActionTarget(waMsgId, chatJid, 'rough_draft', draftRef);
    },
  });

  const multimodalDesk = new MultimodalDeskPipeline({
    store: new SupabaseDeskMediaLogStore(repo.client),
    dispatcher: deskLogDispatcher,
    roughDrafts: roughDraftService,
    outboundQueue,
    botReplyPrefix: config.botReplyPrefix,
    logger: logger.child({ module: 'multimodalDesk' }),
    adapters: {
      downloadMediaFn: async (evt) => {
        const fetched = await fetchMediaBuffer(evt);
        if (!fetched.ok) return null;
        return { buffer: fetched.buffer, mimeType: fetched.mimeType };
      },
      extractOcrFn: async ({ buffer, mimeType, captionText }) => {
        if (!geminiClient) {
          return {
            ocr_text: captionText ?? '',
            suggested_hashtag: null,
            confidence: 0.2,
            amount_inr: null,
            party_name: null,
            invoice_no: null,
            date_text: null,
            line_items: [],
            summary: captionText ?? 'Media saved (AI key not set)',
            detected_language: 'en',
            missing_fields: ['hashtag', 'amount'],
          };
        }
        const ai = await geminiClient.extractFromImage({
          buffer,
          mimeType,
          caption: captionText,
          nowIstIso: new Date().toISOString(),
        });
        const guessedTag =
          ai.record_type === 'payment'
            ? '#income'
            : ai.record_type === 'due'
              ? '#expense'
              : ai.record_type === 'followup'
                ? '#reminder'
                : ai.record_type === 'none'
                  ? null
                  : `#${ai.record_type}`;
        return {
          ocr_text: ai.transcript || ai.notes || captionText || '',
          suggested_hashtag: guessedTag,
          confidence: ai.confidence,
          amount_inr: ai.amount,
          party_name: ai.entity_name,
          invoice_no: ai.utr_or_ref,
          date_text: ai.due_date_iso,
          line_items: [],
          summary: ai.notes || ai.transcript || captionText || 'Scanned receipt',
          detected_language: 'en',
          missing_fields: ai.amount === null ? ['amount'] : [],
        };
      },
      transcribeAudioFn: async ({ buffer, mimeType }) => {
        if (!geminiClient) {
          return {
            transcript: 'Voice note saved (AI key not set)',
            detectedLanguage: 'en',
            confidence: 0.2,
          };
        }
        const ai = await geminiClient.extractFromAudio({
          buffer,
          mimeType,
          nowIstIso: new Date().toISOString(),
        });
        return {
          transcript: ai.transcript || ai.notes || '',
          detectedLanguage: 'hinglish',
          confidence: ai.confidence,
        };
      },
    },
  });

  const clinicSuiteWorker = new ClinicSuiteWorker({
    store: new SupabaseClinicSuiteStore(repo.client),
    outboundQueue,
    getOrg: () => repo.getOrganization(config.orgId),
    orgId: config.orgId,
    botReplyPrefix: config.botReplyPrefix,
    logger: logger.child({ module: 'clinicSuiteWorker' }),
  });

  const eventBus = new DomainEventBus(logger.child({ module: 'eventBus' }));
  const routingEngine = new RoutingEngine({
    repo,
    outboundQueue,
    dlqWorker,
    reminderEngine,
    eventBus,
    logger: logger.child({ module: 'routingEngine' }),
    botReplyPrefix: config.botReplyPrefix,
  });
  eventBus.subscribe((evt) => routingEngine.handleEvent(evt));

  const webhookDispatcher = new WebhookDispatcher({
    repo,
    dlqWorker,
    logger: logger.child({ module: 'webhookDispatcher' }),
  });
  webhookDispatcher.subscribeToBus(eventBus);

  const outboundApiPoller = new OutboundApiPoller({
    repo,
    reminderRepo,
    outboundQueue,
    logger: logger.child({ module: 'outboundApiPoller' }),
  });

  const brainOrchestrator = new BrainOrchestrator({
    repo,
    outboundQueue,
    dlqWorker,
    geminiClient,
    reminderEngine,
    eventBus,
    logger: logger.child({ module: 'brainOrchestrator' }),
  });

  registerModule1Hook((ctx) => brainOrchestrator.handleUnmatched(ctx));

  const digestDispatcher = new DigestDispatcher({
    repo,
    outboundQueue,
    dlqWorker,
    logger: logger.child({ module: 'digestDispatcher' }),
  });

  const digestScheduler = new DigestScheduler({
    repo,
    dispatcher: digestDispatcher,
    logger: logger.child({ module: 'digestScheduler' }),
  });

  const slaWatchdog = new SlaWatchdog({
    repo,
    outboundQueue,
    dlqWorker,
    eventBus,
    logger: logger.child({ module: 'slaWatchdog' }),
  });

  waClient = new WhatsAppClient({
    config,
    repo,
    outboundQueue,
    logger: logger.child({ module: 'waClient' }),
    onMessage: async (msg) => {
      const chatJid = msg.key?.remoteJid ?? '';
      if (!chatJid) return;
      const isGroup = chatJid.endsWith('@g.us');
      const senderJid =
        (isGroup ? msg.key?.participant : chatJid) ||
        msg.key?.participant ||
        chatJid;
      const keyExtras = msg.key as Record<string, unknown> | undefined;
      const altJid =
        (typeof keyExtras?.participantPn === 'string' && keyExtras.participantPn) ||
        (typeof keyExtras?.senderPn === 'string' && keyExtras.senderPn) ||
        null;
      const senderPhone =
        extractPhoneFromJid(senderJid) ?? extractPhoneFromJid(altJid);
      const allowed = await checkChatAllowedByPrivacy(
        chatJid,
        senderJid,
        senderPhone
      );
      if (!allowed) {
        logger.debug(
          { chatJid, isGroup },
          'Dropped non-clinic message at gateway ingress'
        );
        return;
      }
      await router.handleBaileysMessage(msg);
    },
    onReaction: async (reaction) => {
      const allowed = await checkChatAllowedByPrivacy(
        reaction.chatJid,
        reaction.senderJid,
        reaction.senderPhone
      );
      if (!allowed) return;
      await touchMenuServiceRef?.handleEmojiActionReaction(reaction);
    },
    getAdminAlertJid: async () => {
      const latestOrg = await repo.getOrganization(config.orgId);
      return latestOrg.admin_alert_jid;
    },
    onStateChange: () => {
      void heartbeatServiceRef?.pushHeartbeat();
    },
  });

  const touchMenuService = new TouchMenuService({
    orgId: config.orgId,
    store: new SupabaseTouchMenuStore(repo.client),
    botReplyPrefix: config.botReplyPrefix,
    logger: logger.child({ module: 'touchMenuService' }),
    sendButtonsFn: (chatJid, payload) =>
      waClient.sendInteractiveButtons(chatJid, payload),
    onInstantCommand: async ({ chatJid, senderJid, senderPhone, actionKey }) => {
      const mappedText =
        actionKey === 'btn:act:next' || actionKey === 'cmd:/next'
          ? '/next'
          : actionKey === 'btn:act:tag_list' || actionKey === 'cmd:/tag_list'
            ? '/tag list'
            : actionKey === 'btn:act:summary' || actionKey === 'cmd:/summary'
              ? '/today'
              : actionKey.startsWith('cmd:')
                ? actionKey.slice(4)
                : actionKey;
      const syntheticId = `touch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await router.routeExtractedEvent({
        waMessageId: syntheticId,
        chatJid,
        senderJid,
        senderPhone,
        isGroup: chatJid.endsWith('@g.us'),
        fromMe: false,
        messageType: 'text',
        bodyText: mappedText,
        quotedWaMessageId: null,
        quotedText: null,
        reactionEmoji: null,
        targetWaMessageId: null,
        rawPayload: { source: 'touch_menu_button', actionKey },
      });
    },
    onHashtagPicked: async ({ chatJid, senderJid, senderPhone, draftRef, hashtag, dismiss }) => {
      const latestOrg = await repo.getOrganization(config.orgId);
      const staff = await repo.getStaffMember(latestOrg.id, senderPhone, senderJid);
      await roughDraftService.fileOrDismissDraftByRef({
        org: latestOrg,
        staff,
        chatJid,
        draftRef,
        hashtag,
        dismiss,
      });
    },
    onEmojiAction: async ({ chatJid, senderJid, senderPhone, entityType, entityId, action }) => {
      const latestOrg = await repo.getOrganization(config.orgId);
      const staff = await repo.getStaffMember(latestOrg.id, senderPhone, senderJid);
      if (!staff) return false;

      if (entityType === 'rough_draft') {
        return roughDraftService.fileOrDismissDraftByRef({
          org: latestOrg,
          staff,
          chatJid,
          draftRef: entityId,
          hashtag: null,
          dismiss: action === 'dismiss_rough_draft',
        });
      }
      if (entityType === 'token') {
        const nextStatus =
          action === 'call_in_token'
            ? 'with_doctor'
            : action === 'complete_token'
              ? 'done'
              : 'skipped';
        await repo.client
          .from('clinic_queue_tokens')
          .update({ status: nextStatus, updated_at: new Date().toISOString() })
          .eq('org_id', latestOrg.id)
          .eq('id', entityId);
        outboundQueue.enqueue({
          orgId: latestOrg.id,
          chatJid,
          text: `${config.botReplyPrefix} Token updated → *${nextStatus.replace('_', ' ')}*.`,
        });
        return true;
      }
      if (entityType === 'reminder') {
        const actor = staff.display_name || senderPhone || senderJid;
        if (action === 'complete_reminder') {
          await reminderRepo.markDone(latestOrg.id, entityId, actor);
          outboundQueue.enqueue({
            orgId: latestOrg.id,
            chatJid,
            text: `${config.botReplyPrefix} ✅ Reminder marked done.`,
          });
          return true;
        }
        if (action === 'snooze_reminder_15m') {
          await reminderRepo.snoozeReminder(
            latestOrg.id,
            entityId,
            new Date(Date.now() + 15 * 60_000).toISOString(),
            actor
          );
          outboundQueue.enqueue({
            orgId: latestOrg.id,
            chatJid,
            text: `${config.botReplyPrefix} ⏰ Reminder snoozed for 15 minutes.`,
          });
          return true;
        }
        if (action === 'cancel_reminder') {
          await reminderRepo.cancelReminder(latestOrg.id, entityId, actor);
          outboundQueue.enqueue({
            orgId: latestOrg.id,
            chatJid,
            text: `${config.botReplyPrefix} ❌ Reminder cancelled.`,
          });
          return true;
        }
      }
      if (entityType === 'expense_draft') {
        const nextStatus = action === 'approve_expense_draft' ? 'paid' : 'void';
        await repo.client
          .from('ledger_records')
          .update({ status: nextStatus, updated_at: new Date().toISOString() })
          .eq('org_id', latestOrg.id)
          .eq('id', entityId);
        outboundQueue.enqueue({
          orgId: latestOrg.id,
          chatJid,
          text: `${config.botReplyPrefix} ${nextStatus === 'paid' ? '✅ Draft approved.' : '❌ Draft voided.'}`,
        });
        return true;
      }
      return false;
    },
  });
  touchMenuServiceRef = touchMenuService;

  router = new IngressRouter({
    config,
    repo,
    outboundQueue,
    dlqWorker,
    digestDispatcher,
    reminderEngine,
    superAssistant,
    clinicSuite: clinicSuiteWorker,
    deskLogDispatcher,
    roughDraftService,
    multimodalDesk,
    touchMenuService,
    inboxSync,
    eventBus,
    lidResolver: waClient,
    isRegisteredPatient,
    logger: logger.child({ module: 'ingressRouter' }),
  });

const TRANSIENT_BAILEYS_PATTERNS: RegExp[] = [
  /bad-request/i,
  /timed\s*out/i,
  /no\s+matching\s+sessions?/i,
  /sendRetryRequest/i,
  /sendPeerDataOperationMessage/i,
  /connection\s+closed/i,
  /stream\s+errored/i,
  /bad\s+mac/i,
  /rate-overlimit/i,
];

function isTransientBaileysError(err: unknown): boolean {
  if (!err) return false;
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message ?? '')
        : String(err);
  const stack = err instanceof Error ? err.stack ?? '' : '';
  const combined = `${message}\n${stack}`;
  if (TRANSIENT_BAILEYS_PATTERNS.some((re) => re.test(combined))) {
    return true;
  }
  const fromBaileys = /@whiskeysockets[\\/]+baileys/i.test(stack);
  const isBoom =
    typeof err === 'object' &&
    err !== null &&
    (err as { isBoom?: boolean }).isBoom === true;
  return fromBaileys && isBoom;
}

  // Guard against transient Baileys/Boom socket & retry errors crashing Node.js v24
  process.on('unhandledRejection', (reason) => {
    if (isTransientBaileysError(reason)) {
      logger.warn(
        {
          err: reason instanceof Error ? reason.message : String(reason),
          stack: reason instanceof Error ? reason.stack?.split('\n').slice(0, 4).join(' | ') : undefined,
        },
        'Ignoring transient Baileys unhandledRejection'
      );
      return;
    }
    logger.error({ err: reason }, 'Fatal unhandledRejection in gateway');
    process.exit(1);
  });

  process.on('uncaughtException', (err) => {
    if (isTransientBaileysError(err)) {
      logger.warn(
        {
          err: err.message,
          stack: err.stack?.split('\n').slice(0, 4).join(' | '),
        },
        'Ignoring transient Baileys uncaughtException'
      );
      return;
    }
    logger.fatal({ err }, 'Fatal uncaughtException in gateway');
    process.exit(1);
  });

  const heartbeatService = new GatewayHeartbeatService({
    orgId: config.orgId,
    supabase: repo.client,
    logger: logger.child({ module: 'heartbeat' }),
    activeWorkers: [
      'dlqWorker',
      'digestScheduler',
      'slaWatchdog',
      'reminderScheduler',
      'assistantScheduler',
      'broadcastWorker',
      'clinicSuiteWorker',
      'outboundApiPoller',
    ],
    getWaState: () => waClient.getConnectionState(),
    onControlCommand: async (cmd, payload) => {
      if (cmd === 'send_touch_menu') {
        const latestOrg = await repo.getOrganization(config.orgId);
        const targetJid =
          (typeof payload?.chat_jid === 'string' && payload.chat_jid.trim()) ||
          latestOrg.ops_group_jids[0] ||
          latestOrg.owner_group_jid ||
          latestOrg.admin_alert_jid;
        if (!targetJid) {
          logger.warn('send_touch_menu requested but no target WhatsApp group JID configured');
          return;
        }
        await touchMenuService.sendMainButtonMenu(targetJid);
        return;
      }
      await waClient.executeControlCommand(cmd);
    },
  });
  heartbeatServiceRef = heartbeatService;

  dlqWorker.start();
  digestScheduler.start();
  slaWatchdog.start();
  reminderScheduler.start();
  assistantScheduler.start();
  broadcastWorker.start();
  clinicSuiteWorker.start();
  outboundApiPoller.start();
  heartbeatService.start();
  await waClient.start();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');
    outboundApiPoller.stop();
    clinicSuiteWorker.stop();
    broadcastWorker.stop();
    assistantScheduler.stop();
    reminderScheduler.stop();
    slaWatchdog.stop();
    digestScheduler.stop();
    dlqWorker.stop();
    await outboundQueue.drain(5_000);
    await heartbeatService.stop();
    await waClient.stop();
    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal gateway startup error:', err);
  process.exit(1);
});
