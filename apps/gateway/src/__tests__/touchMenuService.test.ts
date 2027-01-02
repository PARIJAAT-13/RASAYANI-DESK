import crypto from 'node:crypto';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { WaTapSession } from '@rasayani/shared/touchMenu';
import {
  TouchMenuService,
  type StoredActionTarget,
  type StoredTouchMenu,
  type TouchMenuStore,
} from '../touch/touchMenuService.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';

function sha256Buf(text: string): Uint8Array {
  return crypto.createHash('sha256').update(text, 'utf8').digest();
}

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

describe('Update 16 — TouchMenuService', () => {
  const logger = pino({ level: 'silent' });
  const orgId = 'org_rasayani_hyd';
  const chatJid = '120363000000000000@g.us';

  it('routes instant main-menu poll vote (/next) directly without creating a tap session', async () => {
    const { store, sessions } = createMemoryStore();
    const sentTexts: string[] = [];
    const onInstantCommand = vi.fn(async () => undefined);

    const svc = new TouchMenuService({
      orgId,
      store,
      outboundQueue: {
        enqueue: (task: { text: string }) => {
          sentTexts.push(task.text);
        },
      } as unknown as OutboundQueue,
      botReplyPrefix: '[RD]',
      logger,
      sendPollFn: async () => ({
        messageId: 'POLL_MAIN_1',
        messageSecretB64: Buffer.alloc(32, 7).toString('base64'),
      }),
      onInstantCommand,
      decryptPollVoteFn: () => ({
        selectedOptions: [sha256Buf('📢 Call Next Patient')],
      }),
    });

    await svc.sendMainTouchMenu(chatJid);

    const handled = await svc.handlePollVote({
      pollMsgId: 'POLL_MAIN_1',
      chatJid,
      pollCreatorJid: '919701137948:12@s.whatsapp.net',
      voterJid: '919000011111:4@s.whatsapp.net',
      voterPhone: '919000011111',
      encPayload: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      encIv: new Uint8Array(12),
    });

    expect(handled).toBe(true);
    expect(onInstantCommand).toHaveBeenCalledWith({
      chatJid,
      senderJid: '919000011111@s.whatsapp.net',
      senderPhone: '919000011111',
      actionKey: 'cmd:/next',
    });
    expect(sessions.size).toBe(0);

    // Duplicate poll-vote event MUST be ignored (no double execution)
    const dup = await svc.handlePollVote({
      pollMsgId: 'POLL_MAIN_1',
      chatJid,
      pollCreatorJid: '919701137948@s.whatsapp.net',
      voterJid: '919000011111@s.whatsapp.net',
      voterPhone: '919000011111',
      encPayload: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      encIv: new Uint8Array(12),
    });
    expect(dup).toBe(true);
    expect(onInstantCommand).toHaveBeenCalledTimes(1);
  });

  it('creates 5-min stateful tap session when input-requiring option is tapped and supports LID voter JIDs', async () => {
    const nowMs = Date.parse('2027-01-02T14:00:00.000Z');
    const { store } = createMemoryStore();
    const sentTexts: string[] = [];

    const svc = new TouchMenuService({
      orgId,
      store,
      outboundQueue: {
        enqueue: (task: { text: string }) => sentTexts.push(task.text),
      } as unknown as OutboundQueue,
      botReplyPrefix: '[RD]',
      logger,
      nowFn: () => nowMs,
      sendPollFn: async () => ({
        messageId: 'POLL_MAIN_2',
        messageSecretB64: Buffer.alloc(32, 9).toString('base64'),
      }),
      decryptPollVoteFn: (_vote, ctx) => {
        if (ctx.voterJid !== '123456789@lid') {
          throw new Error('bad MAC for non-LID');
        }
        return { selectedOptions: [sha256Buf('💸 Log Expense')] };
      },
    });

    await svc.sendMainTouchMenu(chatJid);
    const handled = await svc.handlePollVote({
      pollMsgId: 'POLL_MAIN_2',
      chatJid,
      pollCreatorJid: '919701137948@s.whatsapp.net',
      voterJid: '123456789:3@lid',
      voterPhone: null,
      encPayload: new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]),
      encIv: new Uint8Array(12),
    });

    expect(handled).toBe(true);
    expect(sentTexts[0]).toContain('#expense selected');

    const active = await svc.getActiveTapSession(chatJid, '123456789@lid');
    expect(active?.action_key).toBe('hashtag:#expense');
    expect(active?.expires_at).toBe(new Date(nowMs + 5 * 60_000).toISOString());

    await svc.consumeTapSession(chatJid, '123456789@lid');
    expect(await svc.getActiveTapSession(chatJid, '123456789@lid')).toBeNull();
  });

  it('files rough draft on 1-tap hashtag picker poll vote and supports emoji quick-actions', async () => {
    const { store } = createMemoryStore([
      { tag: '#vendor', label: 'Vendor Payments', bucket: 'vendor_payment' },
      { tag: '#expense', label: 'Expenses', bucket: 'expense' },
    ]);
    const onHashtagPicked = vi.fn(async () => undefined);
    const onEmojiAction = vi.fn(async () => true);

    const svc = new TouchMenuService({
      orgId,
      store,
      outboundQueue: { enqueue: () => undefined } as unknown as OutboundQueue,
      botReplyPrefix: '[RD]',
      logger,
      sendPollFn: async () => ({
        messageId: 'POLL_DRAFT_1',
        messageSecretB64: Buffer.alloc(32, 3).toString('base64'),
      }),
      onHashtagPicked,
      onEmojiAction,
      decryptPollVoteFn: () => ({
        selectedOptions: [sha256Buf('🚚 #vendor (Vendor Payments)')],
      }),
    });

    await svc.sendHashtagPickerPoll(chatJid, 'DF-1012', 'Paid 2500 to herbs supplier');
    await svc.handlePollVote({
      pollMsgId: 'POLL_DRAFT_1',
      chatJid,
      pollCreatorJid: '919701137948@s.whatsapp.net',
      voterJid: '919888877777@s.whatsapp.net',
      voterPhone: '919888877777',
      encPayload: new Uint8Array([4, 4, 4, 4, 4, 4, 4, 4]),
      encIv: new Uint8Array(12),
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

    // Emoji quick-action against wa_action_targets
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
});
