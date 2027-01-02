import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildDraftHashtagButtons,
  getInputPromptStep,
  getMenuStep,
  getPostActionButtons,
  mapEmojiReactionToAction,
  resolveButtonInput,
  type DynamicTagEntry,
  type MappedEmojiAction,
  type TouchButton,
  type TouchMenuOption,
  type TouchMenuType,
  type WaActionEntityType,
  type WaTapSession,
} from '@rasayani/shared/touchMenu';
import type {
  InteractiveButtonsPayload,
  SentInteractiveButtonsResult,
} from '../whatsapp/client.js';

export interface StoredTouchMenu {
  org_id: string;
  chat_jid: string;
  wa_message_id: string;
  menu_type: TouchMenuType;
  message_secret_b64: string;
  options_json: TouchMenuOption[];
  target_entity_id: string | null;
  created_at?: string;
  expires_at?: string;
}

export interface StoredActionTarget {
  org_id: string;
  wa_message_id: string;
  chat_jid: string;
  entity_type: WaActionEntityType;
  entity_id: string;
}

export interface TouchMenuStore {
  saveMenu(menu: StoredTouchMenu): Promise<void>;
  getMenuByMessageId(orgId: string, waMessageId: string): Promise<StoredTouchMenu | null>;
  getLatestMenuForChat?(
    orgId: string,
    chatJid: string,
    sinceIso: string
  ): Promise<StoredTouchMenu | null>;
  upsertTapSession(session: WaTapSession): Promise<void>;
  getActiveTapSession(
    orgId: string,
    chatJid: string,
    senderJid: string,
    nowIso: string
  ): Promise<WaTapSession | null>;
  deleteTapSession(orgId: string, chatJid: string, senderJid: string): Promise<void>;
  saveActionTarget(target: StoredActionTarget): Promise<void>;
  getActionTarget(orgId: string, waMessageId: string): Promise<StoredActionTarget | null>;
  getActiveHashtagRoutes(
    orgId: string
  ): Promise<Array<{ tag: string; label?: string; bucket?: string }>>;
}

export class SupabaseTouchMenuStore implements TouchMenuStore {
  constructor(private readonly client: SupabaseClient) {}

  async saveMenu(menu: StoredTouchMenu): Promise<void> {
    const { error } = await this.client
      .from('wa_touch_menus')
      .upsert(menu, { onConflict: 'wa_message_id' });
    if (error && error.code !== '42P01') {
      throw new Error(`Failed to persist wa_touch_menus: ${error.message}`);
    }
  }

  async getMenuByMessageId(
    orgId: string,
    waMessageId: string
  ): Promise<StoredTouchMenu | null> {
    const { data, error } = await this.client
      .from('wa_touch_menus')
      .select(
        'org_id, chat_jid, wa_message_id, menu_type, message_secret_b64, options_json, target_entity_id, created_at, expires_at'
      )
      .eq('org_id', orgId)
      .eq('wa_message_id', waMessageId)
      .maybeSingle();
    if (error || !data) return null;
    return data as StoredTouchMenu;
  }

  async getLatestMenuForChat(
    orgId: string,
    chatJid: string,
    sinceIso: string
  ): Promise<StoredTouchMenu | null> {
    const { data, error } = await this.client
      .from('wa_touch_menus')
      .select(
        'org_id, chat_jid, wa_message_id, menu_type, message_secret_b64, options_json, target_entity_id, created_at, expires_at'
      )
      .eq('org_id', orgId)
      .eq('chat_jid', chatJid)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return data as StoredTouchMenu;
  }

  async upsertTapSession(session: WaTapSession): Promise<void> {
    const { error } = await this.client
      .from('wa_tap_sessions')
      .upsert(session, { onConflict: 'org_id,chat_jid,sender_jid' });
    if (error && error.code !== '42P01') {
      throw new Error(`Failed to upsert wa_tap_sessions: ${error.message}`);
    }
  }

  async getActiveTapSession(
    orgId: string,
    chatJid: string,
    senderJid: string,
    nowIso: string
  ): Promise<WaTapSession | null> {
    const { data, error } = await this.client
      .from('wa_tap_sessions')
      .select('org_id, chat_jid, sender_jid, action_key, display_label, prompt_hint, expires_at')
      .eq('org_id', orgId)
      .eq('chat_jid', chatJid)
      .eq('sender_jid', senderJid)
      .gt('expires_at', nowIso)
      .maybeSingle();
    if (error || !data) return null;
    return data as WaTapSession;
  }

  async deleteTapSession(
    orgId: string,
    chatJid: string,
    senderJid: string
  ): Promise<void> {
    const { error } = await this.client
      .from('wa_tap_sessions')
      .delete()
      .eq('org_id', orgId)
      .eq('chat_jid', chatJid)
      .eq('sender_jid', senderJid);
    if (error && error.code !== '42P01') {
      // Non-fatal cleanup error
    }
  }

  async saveActionTarget(target: StoredActionTarget): Promise<void> {
    const { error } = await this.client
      .from('wa_action_targets')
      .upsert(target, { onConflict: 'org_id,wa_message_id' });
    if (error && error.code !== '42P01') {
      // Best-effort non-blocking target tracking
    }
  }

  async getActionTarget(
    orgId: string,
    waMessageId: string
  ): Promise<StoredActionTarget | null> {
    const { data, error } = await this.client
      .from('wa_action_targets')
      .select('org_id, wa_message_id, chat_jid, entity_type, entity_id')
      .eq('org_id', orgId)
      .eq('wa_message_id', waMessageId)
      .maybeSingle();
    if (error || !data) return null;
    return data as StoredActionTarget;
  }

  async getActiveHashtagRoutes(
    orgId: string
  ): Promise<Array<{ tag: string; label?: string; bucket?: string }>> {
    const { data, error } = await this.client
      .from('hashtag_routes')
      .select('hashtag, display_label, target_bucket')
      .eq('org_id', orgId)
      .eq('is_active', true)
      .order('is_system', { ascending: false })
      .order('hashtag', { ascending: true });
    if (error || !data) return [];
    return (
      data as Array<{
        hashtag: string;
        display_label?: string;
        target_bucket?: string;
      }>
    ).map((r) => ({
      tag: r.hashtag,
      label: r.display_label,
      bucket: r.target_bucket,
    }));
  }
}

export interface TouchMenuServiceDeps {
  orgId: string;
  store: TouchMenuStore;
  botReplyPrefix: string;
  logger: Logger;
  sendButtonsFn: (
    chatJid: string,
    payload: InteractiveButtonsPayload
  ) => Promise<SentInteractiveButtonsResult>;
  onInstantCommand?: (input: {
    chatJid: string;
    senderJid: string;
    senderPhone: string | null;
    actionKey: string;
  }) => Promise<void>;
  onHashtagPicked?: (input: {
    chatJid: string;
    senderJid: string;
    senderPhone: string | null;
    draftRef: string;
    actionKey: string;
    hashtag: string | null;
    dismiss: boolean;
  }) => Promise<void>;
  onEmojiAction?: (input: {
    chatJid: string;
    senderJid: string;
    senderPhone: string | null;
    entityType: WaActionEntityType;
    entityId: string;
    action: MappedEmojiAction;
    waMessageId: string;
  }) => Promise<boolean>;
  nowFn?: () => number;
}

const MAX_CACHE_ENTRIES = 200;
const MAX_DEDUPE_ENTRIES = 500;
const TAP_SESSION_TTL_MS = 5 * 60_000;
const DEFAULT_MENU_LOOKBACK_MS = 5 * 60_000;

const DEFAULT_FALLBACK_TAGS: DynamicTagEntry[] = [
  { tag: '#expense', label: 'Expense', bucket: 'expense' },
  { tag: '#income', label: 'Income', bucket: 'income' },
  { tag: '#vendor', label: 'Vendor', bucket: 'vendor_payment' },
  { tag: '#therapy', label: 'Therapy', bucket: 'therapy' },
  { tag: '#notes', label: 'Notes', bucket: 'notes' },
  { tag: '#reminder', label: 'Reminder', bucket: 'reminders' },
];

const INSTANT_ACTION_KEYS = new Set([
  'btn:act:next',
  'btn:act:summary',
  'btn:act:tag_list',
]);

function normalizeBareJid(jid: string): string {
  const [left, domain] = jid.split('@');
  if (!left || !domain) return jid;
  const user = left.split(':')[0] ?? left;
  return `${user}@${domain}`;
}

/**
 * Maps any menu type to the 3 allowed DB CHECK constraint values in
 * public.wa_touch_menus ('main_menu' | 'hashtag_picker' | 'token_actions').
 */
function toDbMenuType(raw: string | undefined): TouchMenuType {
  if (raw === 'main_menu' || raw === 'hashtag_picker' || raw === 'token_actions') {
    return raw;
  }
  return 'token_actions';
}

function buttonsToOptions(buttons: TouchButton[]): TouchMenuOption[] {
  return buttons.map((btn) => {
    const isDraftDismiss = btn.id.startsWith('btn:draft:') && btn.id.endsWith(':dismiss');
    const isDraftTag = btn.id.startsWith('btn:draft:') && !isDraftDismiss;
    const tagPart = isDraftTag ? btn.id.split(':').slice(3).join(':') : '';
    const isInstant =
      btn.id.startsWith('btn:nav:') ||
      btn.id.startsWith('btn:cat:') ||
      btn.id === 'btn:act:cancel' ||
      INSTANT_ACTION_KEYS.has(btn.id) ||
      btn.id.startsWith('btn:draft:');

    return {
      label: btn.label,
      actionKey: isDraftTag
        ? `hashtag:${tagPart.startsWith('#') ? tagPart : `#${tagPart}`}`
        : isDraftDismiss
          ? 'draft:dismiss'
          : btn.id,
      requiresInput: !isInstant,
      payload: { buttonId: btn.id },
    };
  });
}

function inferActionKeyFromButtonId(buttonId: string): string {
  if (buttonId === 'btn:act:token') return 'cmd:/token';
  if (buttonId === 'btn:act:missed') return 'cmd:/missed';
  if (buttonId === 'btn:act:next') return 'cmd:/next';
  if (buttonId === 'btn:act:summary') return 'cmd:/summary';
  if (buttonId === 'btn:act:tag_list') return 'cmd:/tag_list';
  if (buttonId === 'btn:act:tag_add') return 'cmd:/tag_add';
  if (buttonId.startsWith('btn:act:tag:')) {
    const rawTag = buttonId.slice('btn:act:tag:'.length).trim().toLowerCase();
    return `hashtag:${rawTag.startsWith('#') ? rawTag : `#${rawTag}`}`;
  }
  if (buttonId === 'btn:act:expense') return 'hashtag:#expense';
  if (buttonId === 'btn:act:income') return 'hashtag:#income';
  if (buttonId === 'btn:act:vendor') return 'hashtag:#vendor';
  if (buttonId === 'btn:act:therapy') return 'hashtag:#therapy';
  if (buttonId === 'btn:act:note' || buttonId === 'btn:act:notes') return 'hashtag:#notes';
  if (buttonId === 'btn:act:reminder') return 'hashtag:#reminder';
  return buttonId;
}

function inferParentCategoryFromAction(actionOrButtonId: string): string {
  const lower = actionOrButtonId.toLowerCase();
  if (lower.includes('token') || lower.includes('next') || lower.includes('queue')) {
    return 'queue';
  }
  if (
    lower.includes('expense') ||
    lower.includes('income') ||
    lower.includes('vendor') ||
    lower.includes('money')
  ) {
    return 'money';
  }
  if (lower.includes('tag:')) return 'tags';
  if (
    lower.includes('note') ||
    lower.includes('reminder') ||
    lower.includes('therapy')
  ) {
    return 'notes';
  }
  if (
    lower.includes('missed') ||
    lower.includes('summary') ||
    lower.includes('tag_list') ||
    lower.includes('tag_add')
  ) {
    return 'calls';
  }
  return 'home';
}

function extractButtonId(
  rawInput: string,
  matched: TouchMenuOption | null
): string | null {
  if (matched) {
    const payloadId = matched.payload?.buttonId;
    if (typeof payloadId === 'string' && payloadId.startsWith('btn:')) {
      return payloadId;
    }
    if (matched.actionKey.startsWith('btn:')) {
      return matched.actionKey;
    }
  }
  const trimmed = rawInput.trim();
  if (trimmed.startsWith('btn:')) {
    return trimmed;
  }
  return null;
}

function parseDraftButtonId(
  buttonId: string
): { draftRef: string; tag: string | null; dismiss: boolean } | null {
  if (!buttonId.startsWith('btn:draft:')) return null;
  const rest = buttonId.slice('btn:draft:'.length);
  const sepIdx = rest.indexOf(':');
  if (sepIdx <= 0) return null;
  const draftRef = rest.slice(0, sepIdx).trim();
  const tail = rest.slice(sepIdx + 1).trim();
  if (!draftRef || !tail) return null;
  if (tail.toLowerCase() === 'dismiss') {
    return { draftRef, tag: null, dismiss: true };
  }
  const cleanTag = tail.toLowerCase().startsWith('#')
    ? tail.toLowerCase()
    : `#${tail.toLowerCase()}`;
  return { draftRef, tag: cleanTag, dismiss: false };
}

export class TouchMenuService {
  private readonly menusByMsgId = new Map<string, StoredTouchMenu>();
  private readonly lastMenuByChat = new Map<
    string,
    { menu: StoredTouchMenu; sentAtMs: number }
  >();
  private readonly seenTapKeys = new Set<string>();
  private readonly nowFn: () => number;

  constructor(private readonly deps: TouchMenuServiceDeps) {
    this.nowFn = deps.nowFn ?? (() => Date.now());
  }

  private rememberMenu(menu: StoredTouchMenu): void {
    const nowMs = this.nowFn();

    if (this.menusByMsgId.has(menu.wa_message_id)) {
      this.menusByMsgId.delete(menu.wa_message_id);
    } else if (this.menusByMsgId.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.menusByMsgId.keys().next().value;
      if (oldestKey) this.menusByMsgId.delete(oldestKey);
    }
    this.menusByMsgId.set(menu.wa_message_id, menu);

    if (this.lastMenuByChat.has(menu.chat_jid)) {
      this.lastMenuByChat.delete(menu.chat_jid);
    } else if (this.lastMenuByChat.size >= MAX_CACHE_ENTRIES) {
      const oldestChat = this.lastMenuByChat.keys().next().value;
      if (oldestChat) this.lastMenuByChat.delete(oldestChat);
    }
    this.lastMenuByChat.set(menu.chat_jid, {
      menu: { ...menu, created_at: menu.created_at ?? new Date(nowMs).toISOString() },
      sentAtMs: nowMs,
    });
  }

  private rememberTapKey(key: string): boolean {
    if (this.seenTapKeys.has(key)) return false;
    if (this.seenTapKeys.size >= MAX_DEDUPE_ENTRIES) {
      const oldest = this.seenTapKeys.values().next().value;
      if (oldest) this.seenTapKeys.delete(oldest);
    }
    this.seenTapKeys.add(key);
    return true;
  }

  private async persistAndCacheMenu(input: {
    chatJid: string;
    messageId: string;
    menuType: TouchMenuType;
    options: TouchMenuOption[];
    targetEntityId?: string | null;
  }): Promise<StoredTouchMenu> {
    const record: StoredTouchMenu = {
      org_id: this.deps.orgId,
      chat_jid: input.chatJid,
      wa_message_id: input.messageId,
      menu_type: toDbMenuType(input.menuType),
      message_secret_b64: '',
      options_json: input.options,
      target_entity_id: input.targetEntityId ?? null,
      created_at: new Date(this.nowFn()).toISOString(),
    };

    this.rememberMenu(record);
    await this.deps.store.saveMenu(record).catch((err) => {
      this.deps.logger.warn(
        { err, chatJid: input.chatJid, menuType: record.menu_type },
        'Could not persist wa_touch_menus record'
      );
    });
    return record;
  }

  async sendMainButtonMenu(chatJid: string): Promise<SentInteractiveButtonsResult> {
    const step = getMenuStep('btn:nav:home');
    const sent = await this.deps.sendButtonsFn(chatJid, {
      title: step.title,
      body: step.body,
      footer: step.footer,
      buttons: step.buttons,
    });

    if (sent.messageId) {
      const options =
        step.options && step.options.length > 0
          ? step.options
          : buttonsToOptions(step.buttons);
      await this.persistAndCacheMenu({
        chatJid,
        messageId: sent.messageId,
        menuType: 'main_menu',
        options,
      });
    }
    return sent;
  }

  async sendSubMenu(
    chatJid: string,
    categoryId: string
  ): Promise<SentInteractiveButtonsResult> {
    const normalizedId = categoryId.startsWith('btn:cat:')
      ? categoryId
      : `btn:cat:${categoryId}`;

    let dynamicTags: DynamicTagEntry[] | undefined;
    if (normalizedId === 'btn:cat:tags' || normalizedId.startsWith('btn:cat:tags:')) {
      const liveRoutes = await this.deps.store.getActiveHashtagRoutes(this.deps.orgId);
      dynamicTags = liveRoutes.length > 0 ? liveRoutes : undefined;
    }

    const step = getMenuStep(normalizedId, dynamicTags);
    const sent = await this.deps.sendButtonsFn(chatJid, {
      title: step.title,
      body: step.body,
      footer: step.footer,
      buttons: step.buttons,
    });

    if (sent.messageId) {
      const options =
        step.options && step.options.length > 0
          ? step.options
          : buttonsToOptions(step.buttons);
      await this.persistAndCacheMenu({
        chatJid,
        messageId: sent.messageId,
        menuType: toDbMenuType(step.menuType),
        options,
      });
    }
    return sent;
  }

  async sendDraftHashtagButtons(
    chatJid: string,
    draftRef: string,
    previewText: string,
    suggestedTags?: Array<string | DynamicTagEntry>
  ): Promise<SentInteractiveButtonsResult> {
    const liveRoutes = await this.deps.store.getActiveHashtagRoutes(this.deps.orgId);
    const routeByTag = new Map<string, DynamicTagEntry>();
    for (const r of [...liveRoutes, ...DEFAULT_FALLBACK_TAGS]) {
      const key = r.tag.trim().toLowerCase().startsWith('#')
        ? r.tag.trim().toLowerCase()
        : `#${r.tag.trim().toLowerCase()}`;
      if (!routeByTag.has(key)) {
        routeByTag.set(key, { ...r, tag: key });
      }
    }

    const entries: DynamicTagEntry[] = [];
    const seen = new Set<string>();
    const addEntry = (raw: string | DynamicTagEntry) => {
      const rawTag = typeof raw === 'string' ? raw : raw.tag;
      const clean = rawTag.trim().toLowerCase().startsWith('#')
        ? rawTag.trim().toLowerCase()
        : `#${rawTag.trim().toLowerCase()}`;
      if (!clean || clean === '#' || seen.has(clean)) return;
      seen.add(clean);
      if (typeof raw === 'string') {
        entries.push(routeByTag.get(clean) ?? { tag: clean });
      } else {
        const known = routeByTag.get(clean);
        entries.push({
          tag: clean,
          label: raw.label ?? known?.label,
          bucket: raw.bucket ?? known?.bucket,
        });
      }
    };

    if (suggestedTags && suggestedTags.length > 0) {
      for (const t of suggestedTags) {
        addEntry(t);
        if (entries.length >= 3) break;
      }
    }

    if (entries.length < 3) {
      const pool = liveRoutes.length > 0 ? liveRoutes : DEFAULT_FALLBACK_TAGS;
      for (const t of pool) {
        addEntry(t);
        if (entries.length >= 3) break;
      }
    }

    const buttons = buildDraftHashtagButtons(draftRef, entries);
    const cleanPreview = previewText.replace(/\s+/g, ' ').trim().slice(0, 80);
    const sent = await this.deps.sendButtonsFn(chatJid, {
      title: `📌 File Draft ${draftRef}`,
      body: `Tap a category to file "${cleanPreview}"`,
      footer: 'Or reply 1–4',
      buttons,
    });

    if (sent.messageId) {
      await this.persistAndCacheMenu({
        chatJid,
        messageId: sent.messageId,
        menuType: 'hashtag_picker',
        options: buttonsToOptions(buttons),
        targetEntityId: draftRef,
      });
    }
    return sent;
  }

  async sendPostActionMenu(
    chatJid: string,
    actionKey: string,
    confirmationText: string
  ): Promise<SentInteractiveButtonsResult> {
    const buttons = getPostActionButtons(actionKey);
    const sent = await this.deps.sendButtonsFn(chatJid, {
      body: confirmationText,
      buttons,
    });

    if (sent.messageId && buttons.length > 0) {
      await this.persistAndCacheMenu({
        chatJid,
        messageId: sent.messageId,
        menuType: 'token_actions',
        options: buttonsToOptions(buttons),
      });
    }
    return sent;
  }

  async getLatestMenuForChat(
    chatJid: string,
    maxAgeMs = DEFAULT_MENU_LOOKBACK_MS
  ): Promise<StoredTouchMenu | null> {
    const nowMs = this.nowFn();
    const cached = this.lastMenuByChat.get(chatJid);
    if (cached && nowMs - cached.sentAtMs <= maxAgeMs) {
      return cached.menu;
    }

    if (this.deps.store.getLatestMenuForChat) {
      const sinceIso = new Date(nowMs - maxAgeMs).toISOString();
      const dbMenu = await this.deps.store
        .getLatestMenuForChat(this.deps.orgId, chatJid, sinceIso)
        .catch(() => null);
      if (dbMenu) {
        this.menusByMsgId.set(dbMenu.wa_message_id, dbMenu);
        this.lastMenuByChat.set(chatJid, {
          menu: dbMenu,
          sentAtMs: dbMenu.created_at ? Date.parse(dbMenu.created_at) || nowMs : nowMs,
        });
        return dbMenu;
      }
    }
    return null;
  }

  async getActiveTapSession(
    chatJid: string,
    senderJid: string
  ): Promise<WaTapSession | null> {
    const nowIso = new Date(this.nowFn()).toISOString();
    return this.deps.store.getActiveTapSession(
      this.deps.orgId,
      chatJid,
      normalizeBareJid(senderJid),
      nowIso
    );
  }

  async consumeTapSession(chatJid: string, senderJid: string): Promise<void> {
    await this.deps.store.deleteTapSession(
      this.deps.orgId,
      chatJid,
      normalizeBareJid(senderJid)
    );
  }

  async recordActionTarget(
    waMessageId: string | null | undefined,
    chatJid: string,
    entityType: WaActionEntityType,
    entityId: string
  ): Promise<void> {
    if (!waMessageId) return;
    await this.deps.store
      .saveActionTarget({
        org_id: this.deps.orgId,
        wa_message_id: waMessageId,
        chat_jid: chatJid,
        entity_type: entityType,
        entity_id: entityId,
      })
      .catch(() => undefined);
  }

  async handleButtonTap(input: {
    chatJid: string;
    senderJid: string;
    senderPhone: string | null;
    buttonIdOrChoice: string;
    waMessageId?: string | null;
  }): Promise<boolean> {
    const normalizedSender = normalizeBareJid(input.senderJid);
    const rawChoice = input.buttonIdOrChoice.trim();
    if (!rawChoice) return false;

    if (input.waMessageId) {
      const dedupeKey = `${input.chatJid}:${normalizedSender}:${input.waMessageId}`;
      if (!this.rememberTapKey(dedupeKey)) {
        this.deps.logger.debug({ dedupeKey }, 'Skipping duplicate button tap event');
        return true;
      }
    }

    const latestMenu = await this.getLatestMenuForChat(input.chatJid);
    const matched = latestMenu
      ? resolveButtonInput(rawChoice, latestMenu.options_json)
      : null;

    const actionId = extractButtonId(rawChoice, matched);
    const effectiveActionKey =
      matched?.actionKey ??
      (actionId ? inferActionKeyFromButtonId(actionId) : null);

    if (!actionId && !effectiveActionKey) {
      return false;
    }

    // Level 1: Home / Main Menu
    if (actionId === 'btn:nav:home') {
      await this.sendMainButtonMenu(input.chatJid);
      return true;
    }

    // Level 2: Category sub-menu
    if (actionId?.startsWith('btn:cat:')) {
      await this.sendSubMenu(input.chatJid, actionId);
      return true;
    }

    // Cancel active tap session
    if (actionId === 'btn:act:cancel' || effectiveActionKey === 'btn:act:cancel') {
      await this.consumeTapSession(input.chatJid, normalizedSender);
      const homeBtn: TouchButton = { id: 'btn:nav:home', label: '🏠 Main Menu' };
      const sent = await this.deps.sendButtonsFn(input.chatJid, {
        body: `${this.deps.botReplyPrefix} Cancelled.`,
        buttons: [homeBtn],
      });
      if (sent.messageId) {
        await this.persistAndCacheMenu({
          chatJid: input.chatJid,
          messageId: sent.messageId,
          menuType: 'token_actions',
          options: buttonsToOptions([homeBtn]),
        });
      }
      return true;
    }

    // Rough draft 1-tap filing or dismissal
    const draftParsed = actionId ? parseDraftButtonId(actionId) : null;
    if (draftParsed) {
      await this.deps.onHashtagPicked?.({
        chatJid: input.chatJid,
        senderJid: normalizedSender,
        senderPhone: input.senderPhone,
        draftRef: draftParsed.draftRef,
        actionKey: draftParsed.dismiss
          ? 'draft:dismiss'
          : `hashtag:${draftParsed.tag}`,
        hashtag: draftParsed.tag,
        dismiss: draftParsed.dismiss,
      });
      return true;
    }

    if (
      latestMenu?.menu_type === 'hashtag_picker' &&
      latestMenu.target_entity_id &&
      matched
    ) {
      const dismiss = matched.actionKey === 'draft:dismiss';
      const hashtag = dismiss
        ? null
        : matched.actionKey.startsWith('hashtag:')
          ? matched.actionKey.slice('hashtag:'.length)
          : null;
      await this.deps.onHashtagPicked?.({
        chatJid: input.chatJid,
        senderJid: normalizedSender,
        senderPhone: input.senderPhone,
        draftRef: latestMenu.target_entity_id,
        actionKey: matched.actionKey,
        hashtag,
        dismiss,
      });
      return true;
    }

    // Instant commands (no input required) + contextual follow-up buttons
    const isInstantCommand =
      (actionId !== null && INSTANT_ACTION_KEYS.has(actionId)) ||
      (matched !== null &&
        matched.requiresInput === false &&
        matched.actionKey.startsWith('cmd:'));

    if (isInstantCommand) {
      const commandKey =
        actionId && INSTANT_ACTION_KEYS.has(actionId)
          ? actionId
          : matched?.actionKey ?? actionId!;
      await this.deps.onInstantCommand?.({
        chatJid: input.chatJid,
        senderJid: normalizedSender,
        senderPhone: input.senderPhone,
        actionKey: commandKey,
      });
      const followUpKey = actionId ?? commandKey;
      const followUpButtons = getPostActionButtons(followUpKey);
      if (followUpButtons.length > 0) {
        await this.sendPostActionMenu(
          input.chatJid,
          followUpKey,
          `${this.deps.botReplyPrefix} Next quick action:`
        );
      }
      return true;
    }

    // Level 3: Input-required action (incl. btn:act:tag:<name> and btn:act:tag_add)
    if (actionId?.startsWith('btn:act:') || matched?.requiresInput) {
      const targetKey =
        matched?.actionKey && !matched.actionKey.startsWith('btn:act:')
          ? matched.actionKey
          : actionId
            ? inferActionKeyFromButtonId(actionId)
            : effectiveActionKey!;
      const parentCat = inferParentCategoryFromAction(actionId ?? targetKey);
      const promptStep = getInputPromptStep(targetKey, parentCat);
      const expiresAt = new Date(this.nowFn() + TAP_SESSION_TTL_MS).toISOString();

      await this.deps.store.upsertTapSession({
        org_id: this.deps.orgId,
        chat_jid: input.chatJid,
        sender_jid: normalizedSender,
        action_key: targetKey,
        display_label: matched?.label ?? targetKey,
        prompt_hint: promptStep.promptText,
        expires_at: expiresAt,
      });

      const sent = await this.deps.sendButtonsFn(input.chatJid, {
        body: `${this.deps.botReplyPrefix} ${promptStep.promptText}`,
        buttons: promptStep.buttons,
      });

      if (sent.messageId) {
        await this.persistAndCacheMenu({
          chatJid: input.chatJid,
          messageId: sent.messageId,
          menuType: 'token_actions',
          options: buttonsToOptions(promptStep.buttons),
        });
      }
      return true;
    }

    return false;
  }

  async handleEmojiActionReaction(input: {
    chatJid: string;
    targetWaMessageId: string;
    reactionEmoji: string | null | undefined;
    senderJid: string;
    senderPhone: string | null;
  }): Promise<boolean> {
    if (!input.reactionEmoji || !this.deps.onEmojiAction) return false;
    const target = await this.deps.store.getActionTarget(
      this.deps.orgId,
      input.targetWaMessageId
    );
    if (!target) return false;

    const action = mapEmojiReactionToAction(input.reactionEmoji, target.entity_type);
    if (!action) return false;

    return this.deps.onEmojiAction({
      chatJid: input.chatJid,
      senderJid: normalizeBareJid(input.senderJid),
      senderPhone: input.senderPhone,
      entityType: target.entity_type,
      entityId: target.entity_id,
      action,
      waMessageId: input.targetWaMessageId,
    });
  }
}
