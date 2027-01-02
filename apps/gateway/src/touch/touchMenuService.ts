import crypto from 'node:crypto';
import { decryptPollVote, type proto } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DISMISS_DRAFT_ACTION_KEY,
  MAIN_TOUCH_MENU_OPTIONS,
  MAIN_TOUCH_MENU_TITLE,
  buildHashtagPickerOptions,
  mapEmojiReactionToAction,
  type MappedEmojiAction,
  type TouchMenuOption,
  type TouchMenuType,
  type WaActionEntityType,
  type WaTapSession,
} from '@rasayani/shared/touchMenu';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';

export interface StoredTouchMenu {
  org_id: string;
  chat_jid: string;
  wa_message_id: string;
  menu_type: TouchMenuType;
  message_secret_b64: string;
  options_json: TouchMenuOption[];
  target_entity_id: string | null;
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
        'org_id, chat_jid, wa_message_id, menu_type, message_secret_b64, options_json, target_entity_id, expires_at'
      )
      .eq('org_id', orgId)
      .eq('wa_message_id', waMessageId)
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

export interface SentPollResult {
  messageId: string;
  messageSecretB64: string;
}

export interface PollVotePayload {
  pollMsgId: string;
  chatJid: string;
  pollCreatorJid: string;
  voterJid: string;
  voterPhone: string | null;
  voteTimestampMs?: number;
  encPayload: Uint8Array;
  encIv: Uint8Array;
}

export interface TouchMenuServiceDeps {
  orgId: string;
  store: TouchMenuStore;
  outboundQueue: OutboundQueue;
  botReplyPrefix: string;
  logger: Logger;
  sendPollFn: (
    chatJid: string,
    name: string,
    values: string[],
    selectableCount: number
  ) => Promise<SentPollResult | null>;
  getBotJid?: () => string | null;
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
  decryptPollVoteFn?: (
    vote: proto.Message.IPollEncValue,
    ctx: {
      pollCreatorJid: string;
      pollMsgId: string;
      pollEncKey: Uint8Array;
      voterJid: string;
    }
  ) => { selectedOptions?: Uint8Array[] | null };
  nowFn?: () => number;
}

const MAX_CACHE_ENTRIES = 200;
const MAX_DEDUPE_ENTRIES = 500;
const TAP_SESSION_TTL_MS = 5 * 60_000;

function sha256Hex(label: string): string {
  return crypto.createHash('sha256').update(label, 'utf8').digest('hex');
}

function normalizeBareJid(jid: string): string {
  const [left, domain] = jid.split('@');
  if (!left || !domain) return jid;
  const user = left.split(':')[0] ?? left;
  return `${user}@${domain}`;
}

export class TouchMenuService {
  private readonly menuCache = new Map<string, StoredTouchMenu>();
  private readonly seenVoteKeys = new Set<string>();
  private readonly decryptFn: NonNullable<TouchMenuServiceDeps['decryptPollVoteFn']>;
  private readonly nowFn: () => number;

  constructor(private readonly deps: TouchMenuServiceDeps) {
    this.decryptFn = deps.decryptPollVoteFn ?? decryptPollVote;
    this.nowFn = deps.nowFn ?? (() => Date.now());
  }

  private rememberMenu(menu: StoredTouchMenu): void {
    if (this.menuCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.menuCache.keys().next().value;
      if (oldestKey) this.menuCache.delete(oldestKey);
    }
    this.menuCache.set(menu.wa_message_id, menu);
  }

  private rememberVoteKey(key: string): boolean {
    if (this.seenVoteKeys.has(key)) return false;
    if (this.seenVoteKeys.size >= MAX_DEDUPE_ENTRIES) {
      const oldest = this.seenVoteKeys.values().next().value;
      if (oldest) this.seenVoteKeys.delete(oldest);
    }
    this.seenVoteKeys.add(key);
    return true;
  }

  async sendMainTouchMenu(chatJid: string): Promise<SentPollResult | null> {
    const options = [...MAIN_TOUCH_MENU_OPTIONS];
    const sent = await this.deps.sendPollFn(
      chatJid,
      MAIN_TOUCH_MENU_TITLE,
      options.map((o) => o.label),
      1
    );
    if (!sent) return null;

    const record: StoredTouchMenu = {
      org_id: this.deps.orgId,
      chat_jid: chatJid,
      wa_message_id: sent.messageId,
      menu_type: 'main_menu',
      message_secret_b64: sent.messageSecretB64,
      options_json: options,
      target_entity_id: null,
    };

    this.rememberMenu(record);
    await this.deps.store.saveMenu(record).catch((err) => {
      this.deps.logger.warn({ err }, 'Could not persist main touch menu');
    });
    return sent;
  }

  async sendHashtagPickerPoll(
    chatJid: string,
    draftRef: string,
    previewText: string
  ): Promise<SentPollResult | null> {
    const routes = await this.deps.store.getActiveHashtagRoutes(this.deps.orgId);
    const fallbackRoutes =
      routes.length > 0
        ? routes
        : [
            { tag: '#expense', label: 'Expense', bucket: 'expense' },
            { tag: '#income', label: 'Income', bucket: 'income' },
            { tag: '#vendor', label: 'Vendor', bucket: 'vendor_payment' },
            { tag: '#therapy', label: 'Therapy', bucket: 'therapy' },
            { tag: '#notes', label: 'Notes', bucket: 'notes' },
            { tag: '#reminder', label: 'Reminder', bucket: 'reminders' },
          ];

    const options = buildHashtagPickerOptions(fallbackRoutes);
    const cleanPreview = previewText.replace(/\s+/g, ' ').trim().slice(0, 60);
    const pollTitle = `📌 Pick a #hashtag to file draft ${draftRef}: "${cleanPreview}"`;

    const sent = await this.deps.sendPollFn(
      chatJid,
      pollTitle,
      options.map((o) => o.label),
      1
    );
    if (!sent) return null;

    const record: StoredTouchMenu = {
      org_id: this.deps.orgId,
      chat_jid: chatJid,
      wa_message_id: sent.messageId,
      menu_type: 'hashtag_picker',
      message_secret_b64: sent.messageSecretB64,
      options_json: options,
      target_entity_id: draftRef,
    };

    this.rememberMenu(record);
    await this.deps.store.saveMenu(record).catch((err) => {
      this.deps.logger.warn({ err, draftRef }, 'Could not persist hashtag picker poll');
    });
    return sent;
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

  async handlePollVote(vote: PollVotePayload): Promise<boolean> {
    const menu =
      this.menuCache.get(vote.pollMsgId) ??
      (await this.deps.store.getMenuByMessageId(this.deps.orgId, vote.pollMsgId));

    if (!menu) return false;

    const normalizedVoter = normalizeBareJid(vote.voterJid);
    const encSigHex = Buffer.from(vote.encPayload).subarray(0, 8).toString('hex');
    const dedupeKey = `${vote.pollMsgId}:${normalizedVoter}:${encSigHex}`;
    if (!this.rememberVoteKey(dedupeKey)) {
      this.deps.logger.debug({ dedupeKey }, 'Skipping duplicate poll vote event');
      return true;
    }

    const pollEncKey = Buffer.from(menu.message_secret_b64, 'base64');
    const candidateCreators = Array.from(
      new Set(
        [
          normalizeBareJid(vote.pollCreatorJid),
          this.deps.getBotJid?.() ? normalizeBareJid(this.deps.getBotJid()!) : null,
        ].filter((v): v is string => Boolean(v))
      )
    );

    const candidateVoters = Array.from(
      new Set([normalizedVoter, vote.voterJid].filter(Boolean))
    );

    let decrypted: { selectedOptions?: Uint8Array[] | null } | null = null;
    for (const creator of candidateCreators) {
      for (const voter of candidateVoters) {
        try {
          decrypted = this.decryptFn(
            { encPayload: vote.encPayload, encIv: vote.encIv },
            {
              pollCreatorJid: creator,
              pollMsgId: vote.pollMsgId,
              pollEncKey,
              voterJid: voter,
            }
          );
          if (decrypted) break;
        } catch {
          // Try next creator/voter JID normalization candidate (e.g., @lid vs @s.whatsapp.net)
        }
      }
      if (decrypted) break;
    }

    if (!decrypted?.selectedOptions || decrypted.selectedOptions.length === 0) {
      this.deps.logger.debug(
        { pollMsgId: vote.pollMsgId, voterJid: normalizedVoter },
        'Poll vote empty or could not be decrypted'
      );
      return false;
    }

    const selectedHashes = new Set(
      decrypted.selectedOptions.map((buf) => Buffer.from(buf).toString('hex'))
    );
    const matched = menu.options_json.find((opt) =>
      selectedHashes.has(sha256Hex(opt.label))
    );

    if (!matched) {
      this.deps.logger.warn(
        { pollMsgId: vote.pollMsgId },
        'Decrypted poll vote did not match any stored option'
      );
      return false;
    }

    // Handle 1-tap hashtag picker for Rough Drafts
    if (menu.menu_type === 'hashtag_picker' && menu.target_entity_id) {
      const dismiss = matched.actionKey === DISMISS_DRAFT_ACTION_KEY;
      const hashtag = dismiss
        ? null
        : matched.actionKey.startsWith('hashtag:')
          ? matched.actionKey.slice('hashtag:'.length)
          : matched.label.split(' ')[1] ?? null;

      await this.deps.onHashtagPicked?.({
        chatJid: vote.chatJid,
        senderJid: normalizedVoter,
        senderPhone: vote.voterPhone,
        draftRef: menu.target_entity_id,
        actionKey: matched.actionKey,
        hashtag,
        dismiss,
      });
      return true;
    }

    // Handle Main Touch Menu
    if (menu.menu_type === 'main_menu') {
      if (!matched.requiresInput) {
        await this.deps.onInstantCommand?.({
          chatJid: vote.chatJid,
          senderJid: normalizedVoter,
          senderPhone: vote.voterPhone,
          actionKey: matched.actionKey,
        });
        return true;
      }

      const expiresAt = new Date(this.nowFn() + TAP_SESSION_TTL_MS).toISOString();
      const promptHint =
        matched.promptHint ??
        `${matched.label} selected! Send your details (text, photo, or voice note) now. Reply *cancel* to stop.`;

      await this.deps.store.upsertTapSession({
        org_id: this.deps.orgId,
        chat_jid: vote.chatJid,
        sender_jid: normalizedVoter,
        action_key: matched.actionKey,
        display_label: matched.label,
        prompt_hint: promptHint,
        expires_at: expiresAt,
      });

      this.deps.outboundQueue.enqueue({
        orgId: this.deps.orgId,
        chatJid: vote.chatJid,
        text: `${this.deps.botReplyPrefix} ${promptHint}`,
      });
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
