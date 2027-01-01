import type { proto, WAMessage } from '@whiskeysockets/baileys';
import type { MessageType } from '@rasayani/shared/types';

export interface ExtractedWhatsAppEvent {
  waMessageId: string;
  chatJid: string;
  senderJid: string;
  senderPhone: string | null;
  isGroup: boolean;
  fromMe: boolean;
  messageType: MessageType;
  bodyText: string | null;
  quotedWaMessageId: string | null;
  quotedText: string | null;
  reactionEmoji: string | null;
  targetWaMessageId: string | null;
  mediaSeconds?: number | null;
  mediaMimeType?: string | null;
  mediaFileLength?: number | null;
  quotedRawMessage?: proto.IMessage | null;
  quotedParticipant?: string | null;
  waMessage?: WAMessage;
  rawPayload: Record<string, unknown>;
}

export interface LidResolver {
  getCachedPhoneJid(lid: string): string | undefined;
  resolveLidFromDb(
    lid: string
  ): Promise<{ phone_jid: string; phone_e164: string } | null>;
  persistLidMapping(
    lid: string,
    phoneJid: string,
    phoneE164: string
  ): Promise<void>;
}

export function extractPhoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  if (jid.endsWith('@lid') || jid.endsWith('@g.us') || jid.endsWith('@broadcast')) {
    return null;
  }
  const userPart = jid.split('@')[0]?.split(':')[0] ?? '';
  const digits = userPart.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/**
 * Recursively unwraps Baileys message wrappers (ephemeral, viewOnce, documentWithCaption, edited).
 */
export function unwrapMessageContent(
  message: proto.IMessage | null | undefined
): proto.IMessage | null {
  let current = message ?? null;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
      continue;
    }
    if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
      continue;
    }
    if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
      continue;
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    if (current.editedMessage?.message?.protocolMessage?.editedMessage) {
      current = current.editedMessage.message.protocolMessage.editedMessage;
      continue;
    }
    break;
  }
  return current;
}

function extractTextAndContext(content: proto.IMessage | null): {
  messageType: MessageType;
  bodyText: string | null;
  contextInfo: proto.IContextInfo | null;
  reactionEmoji: string | null;
  targetWaMessageId: string | null;
  mediaSeconds: number | null;
  mediaMimeType: string | null;
  mediaFileLength: number | null;
} {
  if (!content) {
    return {
      messageType: 'unknown',
      bodyText: null,
      contextInfo: null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: null,
      mediaMimeType: null,
      mediaFileLength: null,
    };
  }

  if (content.reactionMessage) {
    return {
      messageType: 'reaction',
      bodyText: null,
      contextInfo: null,
      reactionEmoji: content.reactionMessage.text ?? null,
      targetWaMessageId: content.reactionMessage.key?.id ?? null,
      mediaSeconds: null,
      mediaMimeType: null,
      mediaFileLength: null,
    };
  }

  if (typeof content.conversation === 'string') {
    return {
      messageType: 'text',
      bodyText: content.conversation,
      contextInfo: null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: null,
      mediaMimeType: null,
      mediaFileLength: null,
    };
  }

  if (content.extendedTextMessage) {
    return {
      messageType: 'text',
      bodyText: content.extendedTextMessage.text ?? null,
      contextInfo: content.extendedTextMessage.contextInfo ?? null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: null,
      mediaMimeType: null,
      mediaFileLength: null,
    };
  }

  if (content.imageMessage) {
    return {
      messageType: 'image',
      bodyText: content.imageMessage.caption ?? null,
      contextInfo: content.imageMessage.contextInfo ?? null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: null,
      mediaMimeType: content.imageMessage.mimetype ?? null,
      mediaFileLength: content.imageMessage.fileLength
        ? Number(content.imageMessage.fileLength)
        : null,
    };
  }

  if (content.videoMessage) {
    return {
      messageType: 'video',
      bodyText: content.videoMessage.caption ?? null,
      contextInfo: content.videoMessage.contextInfo ?? null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: content.videoMessage.seconds ?? null,
      mediaMimeType: content.videoMessage.mimetype ?? null,
      mediaFileLength: content.videoMessage.fileLength
        ? Number(content.videoMessage.fileLength)
        : null,
    };
  }

  if (content.documentMessage) {
    return {
      messageType: 'document',
      bodyText:
        content.documentMessage.caption ??
        content.documentMessage.fileName ??
        null,
      contextInfo: content.documentMessage.contextInfo ?? null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: null,
      mediaMimeType: content.documentMessage.mimetype ?? null,
      mediaFileLength: content.documentMessage.fileLength
        ? Number(content.documentMessage.fileLength)
        : null,
    };
  }

  if (content.audioMessage) {
    return {
      messageType: 'audio',
      bodyText: null,
      contextInfo: content.audioMessage.contextInfo ?? null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: content.audioMessage.seconds ?? null,
      mediaMimeType: content.audioMessage.mimetype ?? null,
      mediaFileLength: content.audioMessage.fileLength
        ? Number(content.audioMessage.fileLength)
        : null,
    };
  }

  if (content.buttonsResponseMessage) {
    return {
      messageType: 'text',
      bodyText:
        content.buttonsResponseMessage.selectedDisplayText ??
        content.buttonsResponseMessage.selectedButtonId ??
        null,
      contextInfo: content.buttonsResponseMessage.contextInfo ?? null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: null,
      mediaMimeType: null,
      mediaFileLength: null,
    };
  }

  if (content.listResponseMessage) {
    return {
      messageType: 'text',
      bodyText:
        content.listResponseMessage.title ??
        content.listResponseMessage.singleSelectReply?.selectedRowId ??
        null,
      contextInfo: content.listResponseMessage.contextInfo ?? null,
      reactionEmoji: null,
      targetWaMessageId: null,
      mediaSeconds: null,
      mediaMimeType: null,
      mediaFileLength: null,
    };
  }

  return {
    messageType: 'unknown',
    bodyText: null,
    contextInfo: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    mediaSeconds: null,
    mediaMimeType: null,
    mediaFileLength: null,
  };
}

export async function resolveSenderPhone(
  msgKey: proto.IMessageKey,
  senderJid: string,
  resolver?: LidResolver
): Promise<string | null> {
  const direct = extractPhoneFromJid(senderJid);
  if (direct) return direct;

  if (!senderJid.endsWith('@lid')) {
    return null;
  }

  const keyExtras = msgKey as Record<string, unknown>;
  const altJid =
    (typeof keyExtras.participantPn === 'string' && keyExtras.participantPn) ||
    (typeof keyExtras.senderPn === 'string' && keyExtras.senderPn) ||
    (typeof keyExtras.participantAlt === 'string' && keyExtras.participantAlt) ||
    (typeof keyExtras.remoteJidAlt === 'string' && keyExtras.remoteJidAlt) ||
    null;

  const altPhone = extractPhoneFromJid(altJid);
  if (altPhone && altJid) {
    if (resolver) {
      await resolver.persistLidMapping(senderJid, altJid, altPhone).catch(() => {});
    }
    return altPhone;
  }

  if (resolver) {
    const cached = resolver.getCachedPhoneJid(senderJid);
    const cachedPhone = extractPhoneFromJid(cached);
    if (cachedPhone) return cachedPhone;

    const dbMapped = await resolver.resolveLidFromDb(senderJid);
    if (dbMapped?.phone_e164) {
      return dbMapped.phone_e164;
    }
  }

  return null;
}

export async function extractWhatsAppEvent(
  msg: WAMessage,
  resolver?: LidResolver
): Promise<ExtractedWhatsAppEvent | null> {
  const chatJid = msg.key?.remoteJid;
  const waMessageId = msg.key?.id;
  if (!chatJid || !waMessageId) {
    return null;
  }

  if (chatJid === 'status@broadcast') {
    return null;
  }

  const isGroup = chatJid.endsWith('@g.us');
  const senderJid =
    (isGroup ? msg.key.participant : chatJid) || msg.key.participant || chatJid;

  const unwrapped = unwrapMessageContent(msg.message);
  const {
    messageType,
    bodyText,
    contextInfo,
    reactionEmoji,
    targetWaMessageId,
    mediaSeconds,
    mediaMimeType,
    mediaFileLength,
  } = extractTextAndContext(unwrapped);

  let quotedText: string | null = null;
  let quotedRawMessage: proto.IMessage | null = null;
  if (contextInfo?.quotedMessage) {
    const quotedUnwrapped = unwrapMessageContent(contextInfo.quotedMessage);
    quotedRawMessage = quotedUnwrapped;
    quotedText = extractTextAndContext(quotedUnwrapped).bodyText;
  }

  const senderPhone = await resolveSenderPhone(msg.key, senderJid, resolver);

  return {
    waMessageId,
    chatJid,
    senderJid,
    senderPhone,
    isGroup,
    fromMe: Boolean(msg.key.fromMe),
    messageType,
    bodyText,
    quotedWaMessageId: contextInfo?.stanzaId ?? null,
    quotedText,
    reactionEmoji,
    targetWaMessageId,
    mediaSeconds,
    mediaMimeType,
    mediaFileLength,
    quotedRawMessage,
    quotedParticipant: contextInfo?.participant ?? null,
    waMessage: msg,
    rawPayload: JSON.parse(JSON.stringify(msg)) as Record<string, unknown>,
  };
}
