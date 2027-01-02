/**
 * Update 16 — Zero-Typing Tap-to-Automate WhatsApp Menu Catalog & Pure Helpers.
 * Uses 100% native WhatsApp Polls (never deprecated Baileys buttons/listMessage),
 * stateful 5-minute tap sessions, and native emoji quick-actions.
 */

export type TouchMenuType = 'main_menu' | 'hashtag_picker' | 'token_actions';

export type WaActionEntityType =
  | 'token'
  | 'reminder'
  | 'rough_draft'
  | 'expense_draft';

export interface TouchMenuOption {
  label: string;
  actionKey: string;
  requiresInput: boolean;
  promptHint?: string;
  payload?: Record<string, unknown>;
}

export interface WaTapSession {
  org_id: string;
  chat_jid: string;
  sender_jid: string;
  action_key: string;
  display_label: string;
  prompt_hint: string;
  expires_at: string;
}

export const MAIN_TOUCH_MENU_TITLE =
  '🌿 Rasayani Desk — Tap any action (No typing needed)';

export const MAIN_TOUCH_MENU_OPTIONS: readonly TouchMenuOption[] = [
  {
    label: '🎫 New Walk-In Token',
    actionKey: 'cmd:/token',
    requiresInput: true,
    promptHint:
      '🎫 *Walk-In Token selected!* Send patient name + reason (e.g. "Ramesh consultation") or a voice note. Reply *cancel* to stop.',
  },
  {
    label: '📢 Call Next Patient',
    actionKey: 'cmd:/next',
    requiresInput: false,
  },
  {
    label: '💸 Log Expense',
    actionKey: 'hashtag:#expense',
    requiresInput: true,
    promptHint:
      '💸 *#expense selected!* Send amount + item, a bill photo, or a voice note now (no #hashtag needed). Reply *cancel* to stop.',
  },
  {
    label: '💰 Log Income',
    actionKey: 'hashtag:#income',
    requiresInput: true,
    promptHint:
      '💰 *#income selected!* Send amount + patient name, a UPI screenshot, or a voice note now (no #hashtag needed). Reply *cancel* to stop.',
  },
  {
    label: '🌿 Log Therapy',
    actionKey: 'hashtag:#therapy',
    requiresInput: true,
    promptHint:
      '🌿 *#therapy selected!* Send patient first name + therapy (e.g. "Suresh Abhyanga done") or a voice note. Reply *cancel* to stop.',
  },
  {
    label: '⏰ Set Reminder',
    actionKey: 'hashtag:#reminder',
    requiresInput: true,
    promptHint:
      '⏰ *Reminder selected!* Send time + task (e.g. "in 10 min call Dr. Hegde") or a voice note. Reply *cancel* to stop.',
  },
  {
    label: '📞 Log Missed Call',
    actionKey: 'cmd:/missed',
    requiresInput: true,
    promptHint:
      '📞 *Missed Call selected!* Send the patient\'s phone number (and optional name). Reply *cancel* to stop.',
  },
  {
    label: '📝 Quick Note',
    actionKey: 'hashtag:#notes',
    requiresInput: true,
    promptHint:
      '📝 *#notes selected!* Send your note, photo, or voice note now. Reply *cancel* to stop.',
  },
  {
    label: '🏷️ View All Hashtags',
    actionKey: 'cmd:/tag_list',
    requiresInput: false,
  },
  {
    label: '📊 Today Summary',
    actionKey: 'cmd:/summary',
    requiresInput: false,
  },
] as const;

export const EMOJI_QUICK_ACTIONS: readonly {
  emoji: string;
  label: string;
  detail: string;
}[] = [
  { emoji: '✅', label: 'Done / Approve', detail: 'Complete token, reminder, or approve draft' },
  { emoji: '📢', label: 'Call In', detail: 'Call waiting token patient inside' },
  { emoji: '⏰', label: 'Snooze 15m', detail: 'Snooze a fired reminder for 15 min' },
  { emoji: '❌', label: 'Cancel / Dismiss', detail: 'Cancel token, reminder, or rough draft' },
] as const;

const TOUCH_MENU_TRIGGERS = new Set([
  'menu',
  '/menu',
  'tap',
  '/tap',
  '?',
  'commands',
  'start',
]);

export function isTouchMenuTrigger(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalized = text.trim().toLowerCase();
  return TOUCH_MENU_TRIGGERS.has(normalized);
}

export function isTapSessionCancelText(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalized = text.trim().toLowerCase();
  return normalized === 'cancel' || normalized === '❌' || normalized === 'stop';
}

export function applyTapSessionToInput(
  session: Pick<WaTapSession, 'action_key'>,
  rawText: string | null | undefined,
  hasMedia: boolean
): { rewrittenText: string; clearSession: boolean; cancelled: boolean } {
  const trimmed = (rawText ?? '').trim();

  if (isTapSessionCancelText(trimmed)) {
    return { rewrittenText: '', clearSession: true, cancelled: true };
  }

  // If the user explicitly typed another /command or #hashtag, honor it directly
  if (trimmed.startsWith('/') || /^#[a-z0-9_]+/i.test(trimmed)) {
    return { rewrittenText: trimmed, clearSession: true, cancelled: false };
  }

  const key = session.action_key;
  if (key.startsWith('hashtag:')) {
    const tag = key.slice('hashtag:'.length).trim();
    const prefix = tag.startsWith('#') ? tag : `#${tag}`;
    if (!trimmed && hasMedia) {
      return { rewrittenText: prefix, clearSession: true, cancelled: false };
    }
    return {
      rewrittenText: trimmed ? `${prefix} ${trimmed}` : prefix,
      clearSession: true,
      cancelled: false,
    };
  }

  if (key.startsWith('cmd:')) {
    const cmd = key.slice('cmd:'.length).trim();
    const normalizedCmd = cmd.startsWith('/') ? cmd : `/${cmd}`;
    if (!trimmed && hasMedia) {
      return { rewrittenText: normalizedCmd, clearSession: true, cancelled: false };
    }
    return {
      rewrittenText: trimmed ? `${normalizedCmd} ${trimmed}` : normalizedCmd,
      clearSession: true,
      cancelled: false,
    };
  }

  return { rewrittenText: trimmed, clearSession: true, cancelled: false };
}

export const DISMISS_DRAFT_ACTION_KEY = 'draft:dismiss';
export const DISMISS_DRAFT_LABEL = '❌ Dismiss Draft';

const TAG_ICON_BY_BUCKET: Record<string, string> = {
  income: '💰',
  expense: '💸',
  vendor_payment: '🚚',
  finance: '💳',
  therapy: '🌿',
  notes: '📝',
  reminders: '⏰',
};

export function buildHashtagPickerOptions(
  routes: Array<{ tag: string; label?: string; bucket?: string }>
): TouchMenuOption[] {
  const maxRouteOptions = 11; // Leave room for '❌ Dismiss Draft' (WhatsApp poll max = 12)
  const seen = new Set<string>();
  const options: TouchMenuOption[] = [];

  for (const r of routes) {
    const normalizedTag = r.tag.trim().toLowerCase().startsWith('#')
      ? r.tag.trim().toLowerCase()
      : `#${r.tag.trim().toLowerCase()}`;
    if (!normalizedTag || normalizedTag === '#' || seen.has(normalizedTag)) continue;
    seen.add(normalizedTag);

    const icon = r.bucket ? TAG_ICON_BY_BUCKET[r.bucket] ?? '🏷️' : '🏷️';
    const friendly = r.label?.trim() ? ` (${r.label.trim()})` : '';
    const label = `${icon} ${normalizedTag}${friendly}`.slice(0, 95);

    options.push({
      label,
      actionKey: `hashtag:${normalizedTag}`,
      requiresInput: false,
      payload: { hashtag: normalizedTag },
    });

    if (options.length >= maxRouteOptions) break;
  }

  options.push({
    label: DISMISS_DRAFT_LABEL,
    actionKey: DISMISS_DRAFT_ACTION_KEY,
    requiresInput: false,
  });

  return options;
}

export type MappedEmojiAction =
  | 'complete_token'
  | 'call_in_token'
  | 'cancel_token'
  | 'complete_reminder'
  | 'snooze_reminder_15m'
  | 'cancel_reminder'
  | 'approve_expense_draft'
  | 'reject_expense_draft'
  | 'file_rough_draft'
  | 'dismiss_rough_draft';

export function mapEmojiReactionToAction(
  emoji: string | null | undefined,
  entityType: WaActionEntityType
): MappedEmojiAction | null {
  if (!emoji) return null;
  const clean = emoji.trim();

  if (clean === '✅' || clean === '👍') {
    switch (entityType) {
      case 'token':
        return 'complete_token';
      case 'reminder':
        return 'complete_reminder';
      case 'expense_draft':
        return 'approve_expense_draft';
      case 'rough_draft':
        return 'file_rough_draft';
    }
  }

  if (clean === '📢' || clean === '🔔') {
    if (entityType === 'token') return 'call_in_token';
  }

  if (clean === '⏰' || clean === '💤') {
    if (entityType === 'reminder') return 'snooze_reminder_15m';
  }

  if (clean === '❌' || clean === '🗑️') {
    switch (entityType) {
      case 'token':
        return 'cancel_token';
      case 'reminder':
        return 'cancel_reminder';
      case 'expense_draft':
        return 'reject_expense_draft';
      case 'rough_draft':
        return 'dismiss_rough_draft';
    }
  }

  return null;
}
