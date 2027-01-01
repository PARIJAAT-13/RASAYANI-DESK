export interface LoopGuardInput {
  fromMe?: boolean | null;
  senderJid?: string | null;
  assistantJid?: string | null;
  text?: string | null;
  botReplyPrefix: string;
}

export interface LoopGuardResult {
  shouldIgnore: boolean;
  reason: string | null;
}

const KNOWN_BOT_PREFIXES = [
  '[Rasayani Desk]',
  '[RD]',
  '✅ Logged',
  '🧾 Recorded',
  '⏰ Follow-up',
  '📊 Today',
  '🚨 Escalated',
  '❌ Voided',
  '↩️ Undone',
  '✏️ Updated',
  '⚠️',
];

function stripDeviceSuffix(jid: string): string {
  return jid.replace(/:\d+@/, '@').toLowerCase().trim();
}

/**
 * Prevents infinite bot-to-bot or self-reply loops by ignoring:
 * 1. Messages sent by our own session (`fromMe === true`)
 * 2. Messages originating from the configured `assistant_jid`
 * 3. Messages starting with bot reply prefixes
 */
export function evaluateLoopGuard(input: LoopGuardInput): LoopGuardResult {
  if (input.fromMe === true) {
    return { shouldIgnore: true, reason: 'from_me' };
  }

  if (input.senderJid && input.assistantJid) {
    if (
      stripDeviceSuffix(input.senderJid) ===
      stripDeviceSuffix(input.assistantJid)
    ) {
      return { shouldIgnore: true, reason: 'assistant_jid_match' };
    }
  }

  const trimmed = input.text?.trim();
  if (trimmed) {
    const prefixes = input.botReplyPrefix
      ? [input.botReplyPrefix, ...KNOWN_BOT_PREFIXES]
      : KNOWN_BOT_PREFIXES;

    for (const prefix of prefixes) {
      if (prefix && trimmed.startsWith(prefix)) {
        return { shouldIgnore: true, reason: `bot_prefix:${prefix}` };
      }
    }
  }

  return { shouldIgnore: false, reason: null };
}
