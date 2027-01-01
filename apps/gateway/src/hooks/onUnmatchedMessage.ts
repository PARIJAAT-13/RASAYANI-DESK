import type { Logger } from 'pino';
import type { Organization, RawMessage, StaffMember } from '@rasayani/shared/types';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';

export interface UnmatchedHookResult {
  handled: boolean;
  reason: string;
}

export type Module1HookHandler = (ctx: {
  org: Organization;
  staff: StaffMember | null;
  rawMessage: RawMessage;
  event: ExtractedWhatsAppEvent;
}) => Promise<UnmatchedHookResult>;

let registeredModule1Handler: Module1HookHandler | null = null;

/**
 * Extension registration point for future Module 1 (AI Brain).
 * Not called or wired to any LLM in Module 0.
 */
export function registerModule1Hook(handler: Module1HookHandler | null): void {
  registeredModule1Handler = handler;
}

/**
 * Clean Module 0 no-op hook invoked when a message matches neither emoji, slash, nor hashtag rules.
 * Checks `org.modules.ai_brain` flag before delegating to Module 1.
 */
export async function onUnmatchedMessage(
  ctx: {
    org: Organization;
    staff: StaffMember | null;
    rawMessage: RawMessage;
    event: ExtractedWhatsAppEvent;
  },
  logger: Logger
): Promise<UnmatchedHookResult> {
  const aiBrainEnabled = Boolean(ctx.org.modules?.ai_brain);

  if (!aiBrainEnabled) {
    logger.debug(
      {
        orgId: ctx.org.id,
        waMessageId: ctx.event.waMessageId,
        aiBrainEnabled: false,
      },
      'Unmatched message bypassed AI Brain (Module 0 zero-AI mode)'
    );
    return { handled: false, reason: 'module_1_ai_brain_disabled' };
  }

  if (!registeredModule1Handler) {
    logger.warn(
      { orgId: ctx.org.id, waMessageId: ctx.event.waMessageId },
      'org.modules.ai_brain is enabled, but no Module 1 handler is registered'
    );
    return { handled: false, reason: 'module_1_handler_not_registered' };
  }

  return registeredModule1Handler(ctx);
}
