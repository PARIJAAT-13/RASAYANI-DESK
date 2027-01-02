/**
 * Update 17 — Cascading Contextual WhatsApp Interactive Buttons Engine.
 * 3-level contextual button tree, stateful 5-minute tap sessions,
 * dynamic hashtag picker pagination, numbered text fallback, and emoji quick-actions.
 * Zero polls, zero deprecated list messages.
 */

export type TouchMenuType =
  | 'main_menu'
  | 'sub_menu'
  | 'hashtag_picker'
  | 'input_prompt'
  | 'post_action'
  | 'token_actions';

export type WaActionEntityType =
  | 'token'
  | 'reminder'
  | 'rough_draft'
  | 'expense_draft';

export interface TouchButton {
  id: string;
  label: string;
}

export interface TouchMenuOption {
  label: string;
  actionKey: string;
  requiresInput: boolean;
  promptHint?: string;
  parentCategory?: string;
  payload?: Record<string, unknown>;
}

export interface MenuStep {
  nodeId: string;
  title?: string;
  body: string;
  footer?: string;
  buttons: TouchButton[];
  options: TouchMenuOption[];
  menuType: TouchMenuType;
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

export interface DynamicTagEntry {
  tag: string;
  label?: string;
  bucket?: string;
}

export const MAIN_TOUCH_MENU_TITLE =
  '🌿 Rasayani Desk — Tap a button (No typing needed)';

export const CASCADING_LEVEL1_BUTTONS: readonly TouchButton[] = [
  { id: 'btn:cat:queue', label: '🎫 Clinic Queue' },
  { id: 'btn:cat:money', label: '💰 Money & Bills' },
  { id: 'btn:cat:notes', label: '📋 Notes & Reminders' },
  { id: 'btn:cat:calls', label: '📞 Calls & Summary' },
] as const;

export const CASCADING_LEVEL2_MAP: Readonly<
  Record<string, readonly TouchButton[]>
> = {
  'btn:cat:queue': [
    { id: 'btn:act:token', label: '➕ New Walk-In Token' },
    { id: 'btn:act:next', label: '📢 Call Next Patient' },
    { id: 'btn:nav:home', label: '⬅️ Main Menu' },
  ],
  'btn:cat:money': [
    { id: 'btn:act:expense', label: '💸 Log Expense' },
    { id: 'btn:act:income', label: '💰 Log Income' },
    { id: 'btn:act:therapy', label: '🌿 Log Therapy' },
    { id: 'btn:nav:home', label: '⬅️ Main Menu' },
  ],
  'btn:cat:notes': [
    { id: 'btn:act:reminder', label: '⏰ Set Reminder' },
    { id: 'btn:act:notes', label: '📝 Quick Note' },
    { id: 'btn:cat:tags', label: '🏷️ My Hashtags' },
    { id: 'btn:nav:home', label: '⬅️ Main Menu' },
  ],
  'btn:cat:calls': [
    { id: 'btn:act:missed', label: '📞 Log Missed Call' },
    { id: 'btn:act:summary', label: '📊 Today Summary' },
    { id: 'btn:nav:home', label: '⬅️ Main Menu' },
  ],
  'btn:cat:tags': [
    { id: 'btn:act:tag_add', label: '➕ Add New Tag' },
    { id: 'btn:nav:home', label: '⬅️ Main Menu' },
  ],
} as const;

interface ActionCatalogEntry {
  buttonId: string;
  label: string;
  actionKey: string;
  requiresInput: boolean;
  parentCategory: string;
  promptHint?: string;
}

const ACTION_CATALOG: readonly ActionCatalogEntry[] = [
  {
    buttonId: 'btn:act:token',
    label: '🎫 New Walk-In Token',
    actionKey: 'cmd:/token',
    requiresInput: true,
    parentCategory: 'queue',
    promptHint:
      '🎫 *Walk-In Token selected!* Send patient name + reason (e.g. "Ramesh consultation") or a voice note. Reply *cancel* to stop.',
  },
  {
    buttonId: 'btn:act:next',
    label: '📢 Call Next Patient',
    actionKey: 'cmd:/next',
    requiresInput: false,
    parentCategory: 'queue',
  },
  {
    buttonId: 'btn:act:expense',
    label: '💸 Log Expense',
    actionKey: 'hashtag:#expense',
    requiresInput: true,
    parentCategory: 'money',
    promptHint:
      '💸 *#expense selected!* Send amount + item, a bill photo, or a voice note now (no #hashtag needed). Reply *cancel* to stop.',
  },
  {
    buttonId: 'btn:act:income',
    label: '💰 Log Income',
    actionKey: 'hashtag:#income',
    requiresInput: true,
    parentCategory: 'money',
    promptHint:
      '💰 *#income selected!* Send amount + patient name, a UPI screenshot, or a voice note now (no #hashtag needed). Reply *cancel* to stop.',
  },
  {
    buttonId: 'btn:act:therapy',
    label: '🌿 Log Therapy',
    actionKey: 'hashtag:#therapy',
    requiresInput: true,
    parentCategory: 'money',
    promptHint:
      '🌿 *#therapy selected!* Send patient first name + therapy (e.g. "Suresh Abhyanga done") or a voice note. Reply *cancel* to stop.',
  },
  {
    buttonId: 'btn:act:reminder',
    label: '⏰ Set Reminder',
    actionKey: 'hashtag:#reminder',
    requiresInput: true,
    parentCategory: 'notes',
    promptHint:
      '⏰ *Reminder selected!* Send time + task (e.g. "in 10 min call Dr. Hegde") or a voice note. Reply *cancel* to stop.',
  },
  {
    buttonId: 'btn:act:missed',
    label: '📞 Log Missed Call',
    actionKey: 'cmd:/missed',
    requiresInput: true,
    parentCategory: 'calls',
    promptHint:
      "📞 *Missed Call selected!* Send the patient's phone number (and optional name). Reply *cancel* to stop.",
  },
  {
    buttonId: 'btn:act:notes',
    label: '📝 Quick Note',
    actionKey: 'hashtag:#notes',
    requiresInput: true,
    parentCategory: 'notes',
    promptHint:
      '📝 *#notes selected!* Send your note, photo, or voice note now. Reply *cancel* to stop.',
  },
  {
    buttonId: 'btn:cat:tags',
    label: '🏷️ View All Hashtags',
    actionKey: 'cmd:/tag_list',
    requiresInput: false,
    parentCategory: 'notes',
  },
  {
    buttonId: 'btn:act:summary',
    label: '📊 Today Summary',
    actionKey: 'cmd:/summary',
    requiresInput: false,
    parentCategory: 'calls',
  },
];

const ACTION_BY_BUTTON_ID = new Map<string, ActionCatalogEntry>(
  ACTION_CATALOG.map((entry) => [entry.buttonId, entry])
);

const ACTION_BY_KEY = new Map<string, ActionCatalogEntry>(
  ACTION_CATALOG.map((entry) => [entry.actionKey, entry])
);

const TAG_ADD_ENTRY: ActionCatalogEntry = {
  buttonId: 'btn:act:tag_add',
  label: '➕ Add New Tag',
  actionKey: 'cmd:/tag_add',
  requiresInput: true,
  parentCategory: 'tags',
  promptHint:
    '🏷️ *New Hashtag selected!* Send the hashtag name (e.g. "lab_bills" or "#courier"). Reply *cancel* to stop.',
};

ACTION_BY_BUTTON_ID.set(TAG_ADD_ENTRY.buttonId, TAG_ADD_ENTRY);
ACTION_BY_KEY.set(TAG_ADD_ENTRY.actionKey, TAG_ADD_ENTRY);

export const MAIN_TOUCH_MENU_OPTIONS: readonly TouchMenuOption[] =
  ACTION_CATALOG.map((entry) => ({
    label: entry.label,
    actionKey: entry.actionKey,
    requiresInput: entry.requiresInput,
    parentCategory: entry.parentCategory,
    ...(entry.promptHint ? { promptHint: entry.promptHint } : {}),
    payload: { buttonId: entry.buttonId },
  }));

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

function normalizeTagList(
  routes: readonly DynamicTagEntry[]
): Array<{ tagWithoutHash: string; hashtag: string; icon: string; label?: string }> {
  const seen = new Set<string>();
  const out: Array<{
    tagWithoutHash: string;
    hashtag: string;
    icon: string;
    label?: string;
  }> = [];

  for (const r of routes) {
    const raw = (r.tag ?? '').trim().toLowerCase();
    const tagWithoutHash = raw.startsWith('#') ? raw.slice(1).trim() : raw;
    if (!tagWithoutHash || seen.has(tagWithoutHash)) continue;
    seen.add(tagWithoutHash);

    const icon = r.bucket ? TAG_ICON_BY_BUCKET[r.bucket] ?? '🏷️' : '🏷️';
    out.push({
      tagWithoutHash,
      hashtag: `#${tagWithoutHash}`,
      icon,
      label: r.label?.trim() || undefined,
    });
  }

  return out;
}

function buildOptionForButton(
  btn: TouchButton,
  parentCategory?: string
): TouchMenuOption {
  if (btn.id === 'btn:nav:home') {
    return {
      label: btn.label,
      actionKey: 'btn:nav:home',
      requiresInput: false,
      ...(parentCategory ? { parentCategory } : {}),
      payload: { buttonId: btn.id },
    };
  }

  if (btn.id.startsWith('btn:cat:')) {
    return {
      label: btn.label,
      actionKey: btn.id,
      requiresInput: false,
      ...(parentCategory ? { parentCategory } : {}),
      payload: { buttonId: btn.id },
    };
  }

  const entry = ACTION_BY_BUTTON_ID.get(btn.id);
  if (entry) {
    return {
      label: btn.label,
      actionKey: entry.actionKey,
      requiresInput: entry.requiresInput,
      parentCategory: parentCategory ?? entry.parentCategory,
      ...(entry.promptHint ? { promptHint: entry.promptHint } : {}),
      payload: { buttonId: btn.id },
    };
  }

  return {
    label: btn.label,
    actionKey: btn.id,
    requiresInput: false,
    ...(parentCategory ? { parentCategory } : {}),
    payload: { buttonId: btn.id },
  };
}

const SUB_MENU_META: Readonly<
  Record<string, { title: string; body: string; parentCategory: string }>
> = {
  'btn:cat:queue': {
    title: '🎫 Clinic Queue',
    body: 'Choose a queue action:',
    parentCategory: 'queue',
  },
  'btn:cat:money': {
    title: '💰 Money & Bills',
    body: 'Choose an expense, income, or therapy action:',
    parentCategory: 'money',
  },
  'btn:cat:notes': {
    title: '📋 Notes & Reminders',
    body: 'Choose a reminder, quick note, or hashtag action:',
    parentCategory: 'notes',
  },
  'btn:cat:calls': {
    title: '📞 Calls & Summary',
    body: 'Choose a call log or summary action:',
    parentCategory: 'calls',
  },
};

export function getMenuStep(
  nodeId: string,
  dynamicTags?: DynamicTagEntry[]
): MenuStep {
  const normalizedNode = (nodeId ?? '').trim() || 'btn:nav:home';

  if (normalizedNode === 'btn:cat:tags' || normalizedNode.startsWith('btn:cat:tags:')) {
    const rawPage = normalizedNode.startsWith('btn:cat:tags:')
      ? Number.parseInt(normalizedNode.slice('btn:cat:tags:'.length), 10)
      : 0;
    const requestedPage = Number.isFinite(rawPage) && rawPage >= 0 ? rawPage : 0;

    const cleanTags = normalizeTagList(dynamicTags ?? []);
    const pageSize = cleanTags.length > 3 ? 3 : 4;
    const totalPages = Math.max(1, Math.ceil(cleanTags.length / pageSize));
    const safePage = Math.min(requestedPage, totalPages - 1);
    const start = safePage * pageSize;
    const pageItems = cleanTags.slice(start, start + pageSize);
    const hasMore = start + pageSize < cleanTags.length;

    const buttons: TouchButton[] = pageItems.map((item) => ({
      id: `btn:act:tag:${item.tagWithoutHash}`,
      label: `${item.icon} ${item.hashtag}`,
    }));

    const options: TouchMenuOption[] = pageItems.map((item) => {
      const btnId = `btn:act:tag:${item.tagWithoutHash}`;
      return {
        label: `${item.icon} ${item.hashtag}`,
        actionKey: `hashtag:${item.hashtag}`,
        requiresInput: true,
        parentCategory: 'tags',
        promptHint: `🏷️ *${item.hashtag} selected!* Send text, a photo, or a voice note now. Reply *cancel* to stop.`,
        payload: { buttonId: btnId, hashtag: item.hashtag },
      };
    });

    if (hasMore) {
      const nextId = `btn:cat:tags:${safePage + 1}`;
      buttons.push({ id: nextId, label: 'Next ➡️' });
      options.push({
        label: 'Next ➡️',
        actionKey: nextId,
        requiresInput: false,
        parentCategory: 'notes',
        payload: { buttonId: nextId, page: safePage + 1 },
      });
    }

    const addTagBtn: TouchButton = { id: 'btn:act:tag_add', label: '➕ Add New Tag' };
    const homeBtn: TouchButton = { id: 'btn:nav:home', label: '⬅️ Main Menu' };
    buttons.push(addTagBtn, homeBtn);
    options.push(
      buildOptionForButton(addTagBtn, 'tags'),
      buildOptionForButton(homeBtn, 'notes')
    );

    const stepNodeId = safePage === 0 ? 'btn:cat:tags' : `btn:cat:tags:${safePage}`;
    return {
      nodeId: stepNodeId,
      title:
        totalPages > 1
          ? `🏷️ My Hashtags (${safePage + 1}/${totalPages})`
          : '🏷️ My Hashtags',
      body:
        cleanTags.length > 0
          ? 'Tap a hashtag to log into it directly:'
          : 'No custom hashtags yet. Tap Add New Tag below:',
      footer: 'Tap a button or reply with its number',
      buttons,
      options,
      menuType: 'hashtag_picker',
    };
  }

  const subMeta = SUB_MENU_META[normalizedNode];
  const subButtons = CASCADING_LEVEL2_MAP[normalizedNode];
  if (subMeta && subButtons) {
    const buttons = subButtons.map((b) => ({ id: b.id, label: b.label }));
    const options = buttons.map((b) => buildOptionForButton(b, subMeta.parentCategory));
    return {
      nodeId: normalizedNode,
      title: subMeta.title,
      body: subMeta.body,
      footer: 'Tap a button or reply with its number',
      buttons,
      options,
      menuType: 'sub_menu',
    };
  }

  const buttons = CASCADING_LEVEL1_BUTTONS.map((b) => ({ id: b.id, label: b.label }));
  const options = buttons.map((b) => ({
    label: b.label,
    actionKey: b.id,
    requiresInput: false,
    payload: { buttonId: b.id },
  }));

  return {
    nodeId: 'btn:nav:home',
    title: MAIN_TOUCH_MENU_TITLE,
    body: 'Tap a category below to see only related actions:',
    footer: 'Reply menu anytime • Zero typing needed',
    buttons,
    options,
    menuType: 'main_menu',
  };
}

function normalizeParentCategory(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? '').trim().toLowerCase();
  if (!clean) return fallback;
  return clean.startsWith('btn:cat:') ? clean.slice('btn:cat:'.length) || fallback : clean;
}

export function getInputPromptStep(
  actionKey: string,
  parentCategory?: string
): { promptText: string; buttons: TouchButton[]; parentCategory: string } {
  const trimmed = (actionKey ?? '').trim();

  const catalogEntry =
    ACTION_BY_BUTTON_ID.get(trimmed) ?? ACTION_BY_KEY.get(trimmed);

  if (catalogEntry) {
    const resolvedParent = normalizeParentCategory(
      parentCategory,
      catalogEntry.parentCategory
    );
    return {
      promptText:
        catalogEntry.promptHint ??
        `Send details for ${catalogEntry.label}. Reply *cancel* to stop.`,
      buttons: [
        { id: 'btn:act:cancel', label: '❌ Cancel' },
        { id: `btn:cat:${resolvedParent}`, label: '⬅️ Back' },
      ],
      parentCategory: resolvedParent,
    };
  }

  let customTag: string | null = null;
  if (trimmed.startsWith('btn:act:tag:')) {
    customTag = trimmed.slice('btn:act:tag:'.length).trim().toLowerCase();
  } else if (trimmed.startsWith('hashtag:#')) {
    customTag = trimmed.slice('hashtag:#'.length).trim().toLowerCase();
  } else if (trimmed.startsWith('hashtag:')) {
    customTag = trimmed.slice('hashtag:'.length).trim().toLowerCase();
  }

  if (customTag) {
    const tagWithoutHash = customTag.startsWith('#') ? customTag.slice(1) : customTag;
    const resolvedParent = normalizeParentCategory(parentCategory, 'tags');
    return {
      promptText: `🏷️ *#${tagWithoutHash} selected!* Send text, a photo, or a voice note now (no #hashtag needed). Reply *cancel* to stop.`,
      buttons: [
        { id: 'btn:act:cancel', label: '❌ Cancel' },
        { id: `btn:cat:${resolvedParent}`, label: '⬅️ Back' },
      ],
      parentCategory: resolvedParent,
    };
  }

  const resolvedParent = normalizeParentCategory(parentCategory, 'notes');
  return {
    promptText: 'Send your details, photo, or voice note now. Reply *cancel* to stop.',
    buttons: [
      { id: 'btn:act:cancel', label: '❌ Cancel' },
      { id: `btn:cat:${resolvedParent}`, label: '⬅️ Back' },
    ],
    parentCategory: resolvedParent,
  };
}

export function getPostActionButtons(actionKey: string): TouchButton[] {
  const key = (actionKey ?? '').trim().toLowerCase();

  // Walk-in token
  if (key === 'cmd:/token' || key === 'btn:act:token') {
    return [
      { id: 'btn:act:next', label: '📢 Call In Now' },
      { id: 'btn:act:token', label: '➕ Add Another' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ];
  }

  // Reminder (check before generic hashtag:#*)
  if (key === 'hashtag:#reminder' || key === 'btn:act:reminder') {
    return [
      { id: 'btn:act:reminder', label: '⏰ Add Another' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ];
  }

  // Built-in finance / therapy / notes actions
  if (key === 'hashtag:#expense' || key === 'btn:act:expense') {
    return [
      { id: 'btn:act:expense', label: '➕ Log Another' },
      { id: 'btn:act:summary', label: '📊 Today Summary' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ];
  }
  if (key === 'hashtag:#income' || key === 'btn:act:income') {
    return [
      { id: 'btn:act:income', label: '➕ Log Another' },
      { id: 'btn:act:summary', label: '📊 Today Summary' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ];
  }
  if (key === 'hashtag:#therapy' || key === 'btn:act:therapy') {
    return [
      { id: 'btn:act:therapy', label: '➕ Log Another' },
      { id: 'btn:act:summary', label: '📊 Today Summary' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ];
  }
  if (key === 'hashtag:#notes' || key === 'btn:act:notes') {
    return [
      { id: 'btn:act:notes', label: '➕ Log Another' },
      { id: 'btn:act:summary', label: '📊 Today Summary' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ];
  }

  // Custom hashtag
  if (key.startsWith('btn:act:tag:')) {
    const tagWithoutHash = key.slice('btn:act:tag:'.length).replace(/^#+/, '').trim();
    if (tagWithoutHash) {
      return [
        { id: `btn:act:tag:${tagWithoutHash}`, label: '➕ Log Another' },
        { id: 'btn:act:summary', label: '📊 Today Summary' },
        { id: 'btn:nav:home', label: '🏠 Main Menu' },
      ];
    }
  }
  if (key.startsWith('hashtag:#') || key.startsWith('hashtag:')) {
    const rawTag = key.startsWith('hashtag:#')
      ? key.slice('hashtag:#'.length)
      : key.slice('hashtag:'.length);
    const tagWithoutHash = rawTag.replace(/^#+/, '').trim();
    if (tagWithoutHash) {
      return [
        { id: `btn:act:tag:${tagWithoutHash}`, label: '➕ Log Another' },
        { id: 'btn:act:summary', label: '📊 Today Summary' },
        { id: 'btn:nav:home', label: '🏠 Main Menu' },
      ];
    }
  }

  return [{ id: 'btn:nav:home', label: '🏠 Main Menu' }];
}

export function buildDraftHashtagButtons(
  draftId: string,
  suggestedTags: DynamicTagEntry[]
): TouchButton[] {
  const cleanDraftId = draftId.trim();
  const topTags = normalizeTagList(suggestedTags).slice(0, 3);
  const buttons: TouchButton[] = topTags.map((item) => ({
    id: `btn:draft:${cleanDraftId}:${item.tagWithoutHash}`,
    label: `${item.icon} ${item.hashtag}`,
  }));
  buttons.push({
    id: `btn:draft:${cleanDraftId}:dismiss`,
    label: '❌ Dismiss',
  });
  return buttons;
}

const KEYCAP_DIGITS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];

export function formatNumberedButtonFallback(step: {
  title?: string;
  body: string;
  footer?: string;
  buttons: TouchButton[];
}): string {
  const lines: string[] = [];
  if (step.title?.trim()) {
    lines.push(`*${step.title.trim()}*`);
  }
  if (step.body.trim()) {
    lines.push(step.body.trim());
  }
  if (step.buttons.length > 0) {
    if (lines.length > 0) lines.push('');
    step.buttons.forEach((btn, idx) => {
      const marker = KEYCAP_DIGITS[idx] ?? `${idx + 1}.`;
      lines.push(`${marker} ${btn.label}`);
    });
  }
  if (step.footer?.trim()) {
    if (lines.length > 0) lines.push('');
    lines.push(`_${step.footer.trim()}_`);
  }
  return lines.join('\n');
}

function normalizeLabelForMatch(text: string): string {
  return text
    .trim()
    .replace(
      /^[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0E\uFE0F\u200D\u20E3\u27A1\u2B05\s]+/u,
      ''
    )
    .replace(/\uFE0F/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function resolveButtonInput(
  rawButtonIdOrNumber: string | null | undefined,
  activeMenuOptions: TouchMenuOption[]
): TouchMenuOption | null {
  if (!rawButtonIdOrNumber || activeMenuOptions.length === 0) return null;
  const trimmed = rawButtonIdOrNumber.trim();
  if (!trimmed) return null;

  // 1. Exact actionKey or payload.buttonId match
  for (const opt of activeMenuOptions) {
    if (opt.actionKey === trimmed) return opt;
    const btnId = opt.payload?.buttonId;
    if (typeof btnId === 'string' && btnId === trimmed) return opt;
  }

  // 2. 1-based numeric reply (supports plain "1"-"99" and keycap "1️⃣"-"9️⃣")
  const numericCandidate = trimmed.replace(/\uFE0F?\u20E3/g, '');
  if (/^[1-9]\d*$/.test(numericCandidate)) {
    const idx = Number.parseInt(numericCandidate, 10);
    if (idx >= 1 && idx <= activeMenuOptions.length) {
      return activeMenuOptions[idx - 1];
    }
  }

  // 3. Case-insensitive exact label match (ignoring leading emoji variation)
  const normalizedInput = normalizeLabelForMatch(trimmed);
  if (!normalizedInput) return null;

  for (const opt of activeMenuOptions) {
    if (normalizeLabelForMatch(opt.label) === normalizedInput) {
      return opt;
    }
  }

  return null;
}

export function buildHashtagPickerOptions(
  routes: DynamicTagEntry[]
): TouchMenuOption[] {
  const maxRouteOptions = 11;
  const normalized = normalizeTagList(routes);
  const options: TouchMenuOption[] = [];

  for (const item of normalized) {
    const friendly = item.label ? ` (${item.label})` : '';
    const label = `${item.icon} ${item.hashtag}${friendly}`.slice(0, 95);

    options.push({
      label,
      actionKey: `hashtag:${item.hashtag}`,
      requiresInput: false,
      payload: {
        hashtag: item.hashtag,
        buttonId: `btn:act:tag:${item.tagWithoutHash}`,
      },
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
