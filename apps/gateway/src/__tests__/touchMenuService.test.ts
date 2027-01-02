import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { WAMessage } from '@whiskeysockets/baileys';
import type { WaTapSession } from '@rasayani/shared/touchMenu';
import {
  TouchMenuService,
  type StoredActionTarget,
  type StoredTouchMenu,
  type TouchMenuStore,
} from '../touch/touchMenuService.js';
import type { InteractiveButtonsPayload } from '../whatsapp/client.js';
import { extractButtonTap, extractWhatsAppEvent } from '../whatsapp/extractor.js';

function createMemoryStore(
  initialRoutes: Array<{ tag: string; label?: string; bucket?: string }> = []
) {
  const menus = new Map<string, StoredTouchMenu>();
  const sessions = new Map<string, WaTapSession>();
  const targets = new Map<string, StoredActionTarget>();

  const store: TouchMenuStore = {
    saveMenu: async (menu) => {
      menus.set(menu.wa_message_id, menu);
    },
    getMenuByMessageId: async (_orgId, id) => menus.get(id) ?? null,
    getLatestMenuForChat: async (orgId, chatJid, sinceIso) => {
      const candidates = Array.from(menus.values())
        .filter(
          (m) =>
            m.org_id === orgId &&
            m.chat_jid === chatJid &&
            (m.created_at ?? '') >= sinceIso
        )
        .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
      return candidates[0] ?? null;
    },
    upsertTapSession: async (session) => {
      sessions.set(`${session.org_id}:${session.chat_jid}:${session.sender_jid}`, session);
    },
    getActiveTapSession: async (orgId, chatJid, senderJid, nowIso) => {
      const s = sessions.get(`${orgId}:${chatJid}:${senderJid}`);
      if (!s || s.expires_at <= nowIso) return null;
      return s;
    },
    deleteTapSession: async (orgId, chatJid, senderJid) => {
      sessions.delete(`${orgId}:${chatJid}:${senderJid}`);
    },
    saveActionTarget: async (target) => {
      targets.set(`${target.org_id}:${target.wa_message_id}`, target);
    },
    getActionTarget: async (orgId, waMessageId) =>
      targets.get(`${orgId}:${waMessageId}`) ?? null,
    getActiveHashtagRoutes: async () => initialRoutes,
  };

  return { store, menus, sessions, targets };
}

describe('Update 17 — Extractor button tap parsing', () => {
  it('extracts buttonId and displayText from interactiveResponseMessage', async () => {
    const msg: WAMessage = {
      key: {
        remoteJid: '120363000000000000@g.us',
        participant: '919888877777@s.whatsapp.net',
        id: 'MSG_NATIVE_1',
        fromMe: false,
      },
      message: {
        interactiveResponseMessage: {
          body: { text: '💰 Money & Bills' },
          nativeFlowResponseMessage: {
            name: 'quick_reply',
            paramsJson: JSON.stringify({
              id: 'btn:cat:money',
              display_text: '💰 Money & Bills',
            }),
            version: 3,
          },
        },
      },
    };

    expect(extractButtonTap(msg.message)).toEqual({
      buttonId: 'btn:cat:money',
      displayText: '💰 Money & Bills',
    });

    const event = await extractWhatsAppEvent(msg);
    expect(event?.buttonId).toBe('btn:cat:money');
    expect(event?.bodyText).toBe('💰 Money & Bills');
    expect(event?.messageType).toBe('text');
  });

  it('extracts buttonId from buttonsResponseMessage and templateButtonReplyMessage', async () => {
    const btnMsg: WAMessage = {
      key: { remoteJid: '919888877777@s.whatsapp.net', id: 'MSG_BTN_1', fromMe: false },
      message: {
        buttonsResponseMessage: {
          selectedButtonId: 'btn:act:expense',
          selectedDisplayText: '💸 Log Expense',
        },
      },
    };
    const btnEvent = await extractWhatsAppEvent(btnMsg);
    expect(btnEvent?.buttonId).toBe('btn:act:expense');
    expect(btnEvent?.bodyText).toBe('💸 Log Expense');

    const tplMsg: WAMessage = {
      key: { remoteJid: '919888877777@s.whatsapp.net', id: 'MSG_TPL_1', fromMe: false },
      message: {
        ephemeralMessage: {
          message: {
            templateButtonReplyMessage: {
              selectedId: 'btn:draft:DF-1012:vendor',
              selectedDisplayText: '🚚 #vendor',
            },
          },
        },
      },
    };
    const tplEvent = await extractWhatsAppEvent(tplMsg);
    expect(tplEvent?.buttonId).toBe('btn:draft:DF-1012:vendor');
    expect(tplEvent?.bodyText).toBe('🚚 #vendor');
  });

  it('returns null safely on malformed nativeFlowResponseMessage JSON', () => {
    expect(
      extractButtonTap({
        interactiveResponseMessage: {
          nativeFlowResponseMessage: {
            name: 'quick_reply',
            paramsJson: '{broken-json',
          },
        },
      })
    ).toBeNull();
  });
});

describe('Update 17 — TouchMenuService cascading buttons engine', () => {
  const logger = pino({ level: 'silent' });
  const orgId = 'org_rasayani_hyd';
  const chatJid = '120363000000000000@g.us';

  it('branches Level 1 → Level 2 contextual sub-menus (only related buttons)', async () => {
    const { store, menus } = createMemoryStore([
      { tag: '#vendor', label: 'Vendor Payments', bucket: 'vendor_payment' },
      { tag: '#courier', label: 'Courier Bills', bucket: 'expense' },
      { tag: '#lab', label: 'Lab Bills', bucket: 'expense' },
      { tag: '#utilities', label: 'Utilities', bucket: 'expense' },
    ]);
    const sentCards: InteractiveButtonsPayload[] = [];
    let msgCounter = 0;

    const svc = new TouchMenuService({
      orgId,
      store,
      botReplyPrefix: '[RD]',
      logger,
      sendButtonsFn: async (_chat, payload) => {
        sentCards.push(payload);
        msgCounter += 1;
        return { messageId: `BTN_MSG_${msgCounter}`, usedFallback: false };
      },
    });

    await svc.sendMainButtonMenu(chatJid);
    expect(sentCards[0].buttons.map((b) => b.id)).toEqual([
      'btn:cat:queue',
      'btn:cat:money',
      'btn:cat:notes',
      'btn:cat:calls',
    ]);
    expect(menus.get('BTN_MSG_1')?.menu_type).toBe('main_menu');
    expect(menus.get('BTN_MSG_1')?.message_secret_b64).toBe('');

    // Tap Money & Bills → ONLY money buttons + Main Menu
    await svc.handleButtonTap({
      chatJid,
      senderJid: '919000011111:2@s.whatsapp.net',
      senderPhone: '919000011111',
      buttonIdOrChoice: 'btn:cat:money',
      waMessageId: 'TAP_1',
    });
    expect(sentCards[1].buttons.map((b) => b.id)).toEqual([
      'btn:act:expense',
      'btn:act:income',
      'btn:act:therapy',
      'btn:nav:home',
    ]);
    expect(menus.get('BTN_MSG_2')?.menu_type).toBe('token_actions');

    // Tap My Hashtags → loads live hashtag_routes dynamically with pagination
    await svc.handleButtonTap({
      chatJid,
      senderJid: '919000011111@s.whatsapp.net',
      senderPhone: '919000011111',
      buttonIdOrChoice: 'btn:cat:tags',
      waMessageId: 'TAP_2',
    });
    expect(sentCards[2].buttons.some((b) => b.id === 'btn:act:tag:vendor')).toBe(true);
    expect(sentCards[2].buttons.some((b) => b.id === 'btn:cat:tags:1')).toBe(true);
    expect(sentCards[2].buttons.some((b) => b.id === 'btn:act:tag_add')).toBe(true);
    expect(menus.get('BTN_MSG_3')?.menu_type).toBe('hashtag_picker');
  });

  it('handles Level 2 → Level 3 input prompt (Cancel & Back only) and cancel flow', async () => {
    const nowMs = Date.parse('2027-01-02T14:00:00.000Z');
    const { store } = createMemoryStore();
    const sentCards: InteractiveButtonsPayload[] = [];
    let seq = 0;

    const svc = new TouchMenuService({
      orgId,
      store,
      botReplyPrefix: '[RD]',
      logger,
      nowFn: () => nowMs,
      sendButtonsFn: async (_chat, payload) => {
        sentCards.push(payload);
        seq += 1;
        return { messageId: `PROMPT_${seq}`, usedFallback: false };
      },
    });

    await svc.sendSubMenu(chatJid, 'btn:cat:money');
    await svc.handleButtonTap({
      chatJid,
      senderJid: '123456789:3@lid',
      senderPhone: null,
      buttonIdOrChoice: 'btn:act:expense',
      waMessageId: 'TAP_EXP',
    });

    const promptCard = sentCards[1];
    expect(promptCard.buttons).toEqual([
      { id: 'btn:act:cancel', label: '❌ Cancel' },
      { id: 'btn:cat:money', label: '⬅️ Back' },
    ]);

    const active = await svc.getActiveTapSession(chatJid, '123456789@lid');
    expect(active?.action_key).toBe('hashtag:#expense');
    expect(active?.expires_at).toBe(new Date(nowMs + 5 * 60_000).toISOString());

    // Tap Cancel → deletes tap session and offers Main Menu button
    await svc.handleButtonTap({
      chatJid,
      senderJid: '123456789@lid',
      senderPhone: null,
      buttonIdOrChoice: 'btn:act:cancel',
      waMessageId: 'TAP_CANCEL',
    });
    expect(await svc.getActiveTapSession(chatJid, '123456789@lid')).toBeNull();
    expect(sentCards[2].body).toContain('Cancelled.');
    expect(sentCards[2].buttons).toEqual([
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ]);
  });

  it('invokes instant commands with contextual post-action buttons and dedupes duplicate taps', async () => {
    const { store, sessions } = createMemoryStore();
    const sentCards: InteractiveButtonsPayload[] = [];
    const onInstantCommand = vi.fn(async () => undefined);
    let seq = 0;

    const svc = new TouchMenuService({
      orgId,
      store,
      botReplyPrefix: '[RD]',
      logger,
      sendButtonsFn: async (_chat, payload) => {
        sentCards.push(payload);
        seq += 1;
        return { messageId: `INST_${seq}`, usedFallback: false };
      },
      onInstantCommand,
    });

    await svc.sendSubMenu(chatJid, 'btn:cat:queue');
    await svc.handleButtonTap({
      chatJid,
      senderJid: '919000011111:4@s.whatsapp.net',
      senderPhone: '919000011111',
      buttonIdOrChoice: 'btn:act:next',
      waMessageId: 'TAP_NEXT_1',
    });

    expect(onInstantCommand).toHaveBeenCalledTimes(1);
    expect(onInstantCommand).toHaveBeenCalledWith({
      chatJid,
      senderJid: '919000011111@s.whatsapp.net',
      senderPhone: '919000011111',
      actionKey: 'btn:act:next',
    });
    expect(sessions.size).toBe(0);
    expect(sentCards[1].buttons.length).toBeGreaterThan(0);

    // Duplicate tap with same waMessageId MUST be skipped
    const dup = await svc.handleButtonTap({
      chatJid,
      senderJid: '919000011111@s.whatsapp.net',
      senderPhone: '919000011111',
      buttonIdOrChoice: 'btn:act:next',
      waMessageId: 'TAP_NEXT_1',
    });
    expect(dup).toBe(true);
    expect(onInstantCommand).toHaveBeenCalledTimes(1);
  });

  it('supports numeric 1-4 fallback replies within 5 minutes and respects expiry', async () => {
    let nowMs = Date.parse('2027-01-02T14:00:00.000Z');
    const { store } = createMemoryStore();
    const sentCards: InteractiveButtonsPayload[] = [];
    let seq = 0;

    const svc = new TouchMenuService({
      orgId,
      store,
      botReplyPrefix: '[RD]',
      logger,
      nowFn: () => nowMs,
      sendButtonsFn: async (_chat, payload) => {
        sentCards.push(payload);
        seq += 1;
        return { messageId: `NUM_${seq}`, usedFallback: false };
      },
    });

    await svc.sendMainButtonMenu(chatJid);
    // Reply "2" → Money & Bills sub-menu
    const handled = await svc.handleButtonTap({
      chatJid,
      senderJid: '919000011111@s.whatsapp.net',
      senderPhone: '919000011111',
      buttonIdOrChoice: '2',
      waMessageId: 'NUM_REPLY_1',
    });
    expect(handled).toBe(true);
    expect(sentCards[1].title).toBe('💰 Money & Bills');

    // After 6 minutes, getLatestMenuForChat returns null
    nowMs += 6 * 60_000;
    expect(await svc.getLatestMenuForChat(chatJid)).toBeNull();
  });

  it('sends top-3 rough draft hashtag buttons + dismiss, supports 1-tap filing, dismissal & emoji actions', async () => {
    const { store } = createMemoryStore([
      { tag: '#vendor', label: 'Vendor Payments', bucket: 'vendor_payment' },
      { tag: '#expense', label: 'Expenses', bucket: 'expense' },
      { tag: '#income', label: 'Income', bucket: 'income' },
      { tag: '#notes', label: 'Notes', bucket: 'notes' },
    ]);
    const sentCards: InteractiveButtonsPayload[] = [];
    const onHashtagPicked = vi.fn(async () => undefined);
    const onEmojiAction = vi.fn(async () => true);

    const svc = new TouchMenuService({
      orgId,
      store,
      botReplyPrefix: '[RD]',
      logger,
      sendButtonsFn: async (_chat, payload) => {
        sentCards.push(payload);
        return { messageId: 'DRAFT_BTN_1', usedFallback: false };
      },
      onHashtagPicked,
      onEmojiAction,
    });

    await svc.sendDraftHashtagButtons(
      chatJid,
      'DF-1012',
      'Paid 2500 to herbs supplier',
      ['#vendor']
    );
    expect(sentCards[0].buttons.map((b) => b.id)).toEqual([
      'btn:draft:DF-1012:vendor',
      'btn:draft:DF-1012:expense',
      'btn:draft:DF-1012:income',
      'btn:draft:DF-1012:dismiss',
    ]);

    await svc.handleButtonTap({
      chatJid,
      senderJid: '919888877777@s.whatsapp.net',
      senderPhone: '919888877777',
      buttonIdOrChoice: 'btn:draft:DF-1012:vendor',
      waMessageId: 'TAP_DRAFT_1',
    });
    expect(onHashtagPicked).toHaveBeenCalledWith({
      chatJid,
      senderJid: '919888877777@s.whatsapp.net',
      senderPhone: '919888877777',
      draftRef: 'DF-1012',
      actionKey: 'hashtag:#vendor',
      hashtag: '#vendor',
      dismiss: false,
    });

    await svc.handleButtonTap({
      chatJid,
      senderJid: '919888877777@s.whatsapp.net',
      senderPhone: '919888877777',
      buttonIdOrChoice: 'btn:draft:DF-1012:dismiss',
      waMessageId: 'TAP_DRAFT_2',
    });
    expect(onHashtagPicked).toHaveBeenCalledWith({
      chatJid,
      senderJid: '919888877777@s.whatsapp.net',
      senderPhone: '919888877777',
      draftRef: 'DF-1012',
      actionKey: 'draft:dismiss',
      hashtag: null,
      dismiss: true,
    });

    await svc.recordActionTarget('WA_REM_MSG_1', chatJid, 'reminder', 'rem-uuid-1');
    const reacted = await svc.handleEmojiActionReaction({
      chatJid,
      targetWaMessageId: 'WA_REM_MSG_1',
      reactionEmoji: '⏰',
      senderJid: '919888877777@s.whatsapp.net',
      senderPhone: '919888877777',
    });

    expect(reacted).toBe(true);
    expect(onEmojiAction).toHaveBeenCalledWith({
      chatJid,
      senderJid: '919888877777@s.whatsapp.net',
      senderPhone: '919888877777',
      entityType: 'reminder',
      entityId: 'rem-uuid-1',
      action: 'snooze_reminder_15m',
      waMessageId: 'WA_REM_MSG_1',
    });
  });

  it('sends post-action contextual buttons for token creation', async () => {
    const { store } = createMemoryStore();
    const sentCards: InteractiveButtonsPayload[] = [];

    const svc = new TouchMenuService({
      orgId,
      store,
      botReplyPrefix: '[RD]',
      logger,
      sendButtonsFn: async (_chat, payload) => {
        sentCards.push(payload);
        return { messageId: 'POST_1', usedFallback: false };
      },
    });

    await svc.sendPostActionMenu(chatJid, 'cmd:/token', '✅ Token #12 created.');
    expect(sentCards[0].body).toBe('✅ Token #12 created.');
    expect(sentCards[0].buttons.map((b) => b.id)).toEqual([
      'btn:act:next',
      'btn:act:token',
      'btn:nav:home',
    ]);
  });
});
