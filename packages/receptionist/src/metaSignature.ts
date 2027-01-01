import crypto from 'node:crypto';
import type {
  MetaAdReferral,
  MetaEchoMessage,
  MetaInboundMessage,
  ParsedMetaWebhookResult,
} from './types.js';

export function normalizeToE164(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return trimmed;
  return `+${digits}`;
}

/**
 * Verifies Meta's `X-Hub-Signature-256: sha256=<hex>` header using timing-safe HMAC-SHA256.
 */
export function verifyMetaSignature(
  rawBody: string,
  appSecret: string,
  signatureHeader: string | null | undefined
): boolean {
  if (!appSecret || !signatureHeader) {
    return false;
  }

  const trimmedHeader = signatureHeader.trim();
  if (!trimmedHeader.toLowerCase().startsWith('sha256=')) {
    return false;
  }

  const providedHex = trimmedHeader.slice(7).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }

  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody, 'utf8')
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

interface RawMetaReferral {
  source_type?: unknown;
  source_id?: unknown;
  headline?: unknown;
  source_url?: unknown;
  body?: unknown;
}

interface RawMetaMessage {
  id?: unknown;
  from?: unknown;
  to?: unknown;
  from_me?: unknown;
  timestamp?: unknown;
  type?: unknown;
  text?: { body?: unknown };
  referral?: RawMetaReferral;
}

interface RawMetaContact {
  wa_id?: unknown;
  profile?: { name?: unknown };
}

interface RawMetaChangeValue {
  messaging_product?: unknown;
  metadata?: {
    display_phone_number?: unknown;
    phone_number_id?: unknown;
  };
  contacts?: RawMetaContact[];
  messages?: RawMetaMessage[];
  message_echoes?: RawMetaMessage[];
}

interface RawMetaWebhook {
  object?: unknown;
  entry?: Array<{
    id?: unknown;
    changes?: Array<{
      field?: unknown;
      value?: RawMetaChangeValue;
    }>;
  }>;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

function parseReferral(raw: RawMetaReferral | undefined): MetaAdReferral | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const sourceType = asNonEmptyString(raw.source_type);
  const sourceId = asNonEmptyString(raw.source_id);
  const headline = asNonEmptyString(raw.headline);
  const sourceUrl = asNonEmptyString(raw.source_url);
  const body = asNonEmptyString(raw.body);

  if (!sourceType && !sourceId && !headline && !sourceUrl && !body) {
    return null;
  }

  return {
    source_type: sourceType,
    source_id: sourceId,
    headline,
    source_url: sourceUrl,
    body,
  };
}

function parseTimestampIso(raw: unknown): string {
  if (typeof raw === 'string' || typeof raw === 'number') {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs > 0) {
      return new Date(secs > 1e12 ? secs : secs * 1000).toISOString();
    }
  }
  return new Date().toISOString();
}

/**
 * Parses a Meta WhatsApp Business Cloud API webhook payload into inbound text messages
 * (with CTWA ad referral info when present) and outbound human echo messages.
 */
export function parseMetaWebhookPayload(
  payload: unknown
): ParsedMetaWebhookResult {
  const inboundMessages: MetaInboundMessage[] = [];
  const echoMessages: MetaEchoMessage[] = [];

  if (!payload || typeof payload !== 'object') {
    return { inboundMessages, echoMessages };
  }

  const root = payload as RawMetaWebhook;
  const entries = Array.isArray(root.entry) ? root.entry : [];

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];

    for (const change of changes) {
      const value = change?.value;
      if (!value || typeof value !== 'object') continue;

      const phoneNumberId = asNonEmptyString(value.metadata?.phone_number_id);
      const displayDigits = (asNonEmptyString(value.metadata?.display_phone_number) ?? '').replace(/\D/g, '');

      const contactNames = new Map<string, string>();
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      for (const c of contacts) {
        const waId = asNonEmptyString(c?.wa_id)?.replace(/\D/g, '');
        const name = asNonEmptyString(c?.profile?.name);
        if (waId && name) {
          contactNames.set(waId, name);
        }
      }

      // Dedicated human-app echo events (e.g., smb_message_echoes)
      const echoes = Array.isArray(value.message_echoes)
        ? value.message_echoes
        : [];
      for (const echo of echoes) {
        const msgId = asNonEmptyString(echo?.id);
        const toRaw = asNonEmptyString(echo?.to);
        const bodyText =
          echo?.type === 'text' ? asNonEmptyString(echo.text?.body) : null;
        if (!msgId || !toRaw || !bodyText) continue;

        echoMessages.push({
          wa_message_id: msgId,
          phone_number_id: phoneNumberId,
          to_phone_e164: normalizeToE164(toRaw),
          body_text: bodyText,
          timestamp: parseTimestampIso(echo.timestamp),
        });
      }

      // Standard inbound messages (also catches inline echoes via from_me / matching business number)
      const messages = Array.isArray(value.messages) ? value.messages : [];
      for (const msg of messages) {
        const msgId = asNonEmptyString(msg?.id);
        const fromRaw = asNonEmptyString(msg?.from);
        const bodyText =
          msg?.type === 'text' ? asNonEmptyString(msg.text?.body) : null;

        if (!msgId || !fromRaw || !bodyText) continue;

        const fromDigits = fromRaw.replace(/\D/g, '');
        const isEcho =
          msg.from_me === true ||
          change?.field === 'smb_message_echoes' ||
          (displayDigits.length >= 8 && fromDigits === displayDigits);

        if (isEcho) {
          const toRaw = asNonEmptyString(msg.to);
          if (toRaw) {
            echoMessages.push({
              wa_message_id: msgId,
              phone_number_id: phoneNumberId,
              to_phone_e164: normalizeToE164(toRaw),
              body_text: bodyText,
              timestamp: parseTimestampIso(msg.timestamp),
            });
          }
          continue;
        }

        inboundMessages.push({
          wa_message_id: msgId,
          phone_number_id: phoneNumberId,
          from_phone_e164: normalizeToE164(fromRaw),
          display_name: contactNames.get(fromDigits) ?? null,
          body_text: bodyText,
          timestamp: parseTimestampIso(msg.timestamp),
          referral: parseReferral(msg.referral),
        });
      }
    }
  }

  return { inboundMessages, echoMessages };
}
