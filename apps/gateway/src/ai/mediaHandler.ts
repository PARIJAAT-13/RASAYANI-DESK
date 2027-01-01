import {
  downloadMediaMessage,
  type WAMessage,
} from '@whiskeysockets/baileys';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';

export const MAX_VOICE_SECONDS = 90;
export const MAX_MEDIA_BYTES = 8 * 1024 * 1024; // 8MB

export type MediaDownloadFn = (msg: WAMessage) => Promise<Buffer>;

export type MediaFetchResult =
  | {
      ok: true;
      mediaKind: 'audio' | 'image' | 'pdf';
      buffer: Buffer;
      mimeType: string;
    }
  | {
      ok: false;
      reason: 'voice_too_long' | 'media_too_large' | 'unsupported_media' | 'missing_payload';
      replyMessage: string | null;
    };

export async function defaultDownloadMedia(msg: WAMessage): Promise<Buffer> {
  const result = await downloadMediaMessage(msg, 'buffer', {});
  return Buffer.isBuffer(result) ? result : Buffer.from(result);
}

function normalizeMimeType(
  rawMime: string | null | undefined,
  messageType: ExtractedWhatsAppEvent['messageType']
): string {
  const cleaned = rawMime?.split(';')[0]?.trim().toLowerCase();
  if (cleaned) return cleaned;
  if (messageType === 'audio') return 'audio/ogg';
  if (messageType === 'image') return 'image/jpeg';
  return 'application/octet-stream';
}

export function isSupportedVisionMime(mimeType: string): boolean {
  return (
    mimeType.startsWith('image/') ||
    mimeType === 'application/pdf'
  );
}

/**
 * Safely inspects & downloads WhatsApp audio, image, or PDF media buffers.
 * Enforces Rule V1 (>90s voice note rejection BEFORE download/Gemini) and 8MB size cap.
 */
export async function fetchMediaBuffer(
  event: ExtractedWhatsAppEvent,
  downloadFn: MediaDownloadFn = defaultDownloadMedia
): Promise<MediaFetchResult> {
  // Rule V1: 90s voice note cap checked BEFORE downloading or calling Gemini
  if (event.messageType === 'audio') {
    const seconds = event.mediaSeconds ?? 0;
    if (seconds > MAX_VOICE_SECONDS) {
      return {
        ok: false,
        reason: 'voice_too_long',
        replyMessage: `[RD] 🎙️ Voice note is over 90s (${seconds}s). Please send a shorter note (under 90s) or text summary.`,
      };
    }
  }

  const mimeType = normalizeMimeType(event.mediaMimeType, event.messageType);

  if (event.messageType === 'document' && !isSupportedVisionMime(mimeType)) {
    return {
      ok: false,
      reason: 'unsupported_media',
      replyMessage: null,
    };
  }

  if (
    event.messageType !== 'audio' &&
    event.messageType !== 'image' &&
    event.messageType !== 'document'
  ) {
    return {
      ok: false,
      reason: 'unsupported_media',
      replyMessage: null,
    };
  }

  if (
    typeof event.mediaFileLength === 'number' &&
    event.mediaFileLength > MAX_MEDIA_BYTES
  ) {
    return {
      ok: false,
      reason: 'media_too_large',
      replyMessage:
        '[RD] ⚠️ Media file exceeds 8MB limit. Please send a smaller screenshot/PDF or text summary.',
    };
  }

  if (!event.waMessage) {
    return {
      ok: false,
      reason: 'missing_payload',
      replyMessage: null,
    };
  }

  const buffer = await downloadFn(event.waMessage);
  if (buffer.byteLength > MAX_MEDIA_BYTES) {
    return {
      ok: false,
      reason: 'media_too_large',
      replyMessage:
        '[RD] ⚠️ Media file exceeds 8MB limit. Please send a smaller screenshot/PDF or text summary.',
    };
  }

  const mediaKind: 'audio' | 'image' | 'pdf' =
    event.messageType === 'audio'
      ? 'audio'
      : mimeType === 'application/pdf'
        ? 'pdf'
        : 'image';

  return {
    ok: true,
    mediaKind,
    buffer,
    mimeType,
  };
}
