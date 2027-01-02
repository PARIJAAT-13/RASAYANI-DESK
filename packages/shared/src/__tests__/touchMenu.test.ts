import { describe, expect, it } from 'vitest';
import {
  DISMISS_DRAFT_ACTION_KEY,
  DISMISS_DRAFT_LABEL,
  MAIN_TOUCH_MENU_OPTIONS,
  applyTapSessionToInput,
  buildHashtagPickerOptions,
  isTouchMenuTrigger,
  mapEmojiReactionToAction,
} from '../touchMenu.js';

describe('Update 16 — Touch Menu Shared Helpers', () => {
  it('detects touch menu triggers case-insensitively and ignores normal chat', () => {
    for (const trigger of ['menu', 'MENU', '/menu', 'tap', '/tap', '?', 'commands', 'start', '  Menu  ']) {
      expect(isTouchMenuTrigger(trigger)).toBe(true);
    }
    for (const normal of ['hello', '/paid 500 ramesh', 'menu please check', '', null, undefined]) {
      expect(isTouchMenuTrigger(normal)).toBe(false);
    }
  });

  it('exposes exactly 10 crisp main menu options within WhatsApp poll limits', () => {
    expect(MAIN_TOUCH_MENU_OPTIONS.length).toBe(10);
    const keys = new Set(MAIN_TOUCH_MENU_OPTIONS.map((o) => o.actionKey));
    expect(keys.size).toBe(10);
    expect(keys.has('cmd:/token')).toBe(true);
    expect(keys.has('cmd:/next')).toBe(true);
    expect(keys.has('hashtag:#expense')).toBe(true);
    expect(keys.has('hashtag:#income')).toBe(true);
    expect(keys.has('cmd:/summary')).toBe(true);
  });

  it('rewrites text, bare photo, and bare voice note with active tap session prefix', () => {
    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, '450 herbs', false)
    ).toEqual({
      rewrittenText: '#expense 450 herbs',
      clearSession: true,
      cancelled: false,
    });

    // Bare bill photo with no caption
    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, null, true)
    ).toEqual({
      rewrittenText: '#expense',
      clearSession: true,
      cancelled: false,
    });

    // Bare command prefix (e.g. Walk-In Token)
    expect(
      applyTapSessionToInput({ action_key: 'cmd:/token' }, 'Ramesh consultation', false)
    ).toEqual({
      rewrittenText: '/token Ramesh consultation',
      clearSession: true,
      cancelled: false,
    });
  });

  it('cancels session on cancel/❌ and respects explicit /command or #hashtag overrides', () => {
    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, 'cancel', false)
    ).toEqual({ rewrittenText: '', clearSession: true, cancelled: true });

    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, '❌', false)
    ).toEqual({ rewrittenText: '', clearSession: true, cancelled: true });

    // Explicit command overrides tapped prefix cleanly
    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, '/paid 1200 suresh', false)
    ).toEqual({
      rewrittenText: '/paid 1200 suresh',
      clearSession: true,
      cancelled: false,
    });

    // Explicit hashtag overrides tapped prefix cleanly
    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, '#therapy Suresh Abhyanga', false)
    ).toEqual({
      rewrittenText: '#therapy Suresh Abhyanga',
      clearSession: true,
      cancelled: false,
    });
  });

  it('builds dynamic hashtag picker capped at 12 options including Dismiss Draft', () => {
    const manyRoutes = Array.from({ length: 15 }, (_, i) => ({
      tag: `#tag${i}`,
      label: `Tag ${i}`,
      bucket: i === 0 ? 'expense' : 'custom_log',
    }));
    const options = buildHashtagPickerOptions(manyRoutes);
    expect(options.length).toBe(12);
    expect(options[0].label).toContain('💸 #tag0');
    expect(options[11]).toEqual({
      label: DISMISS_DRAFT_LABEL,
      actionKey: DISMISS_DRAFT_ACTION_KEY,
      requiresInput: false,
    });
  });

  it('maps native emoji reactions accurately per entity type', () => {
    expect(mapEmojiReactionToAction('✅', 'token')).toBe('complete_token');
    expect(mapEmojiReactionToAction('📢', 'token')).toBe('call_in_token');
    expect(mapEmojiReactionToAction('❌', 'token')).toBe('cancel_token');

    expect(mapEmojiReactionToAction('✅', 'reminder')).toBe('complete_reminder');
    expect(mapEmojiReactionToAction('⏰', 'reminder')).toBe('snooze_reminder_15m');
    expect(mapEmojiReactionToAction('❌', 'reminder')).toBe('cancel_reminder');

    expect(mapEmojiReactionToAction('✅', 'expense_draft')).toBe('approve_expense_draft');
    expect(mapEmojiReactionToAction('❌', 'expense_draft')).toBe('reject_expense_draft');

    expect(mapEmojiReactionToAction('✅', 'rough_draft')).toBe('file_rough_draft');
    expect(mapEmojiReactionToAction('❌', 'rough_draft')).toBe('dismiss_rough_draft');

    // Unsupported combos return null safely
    expect(mapEmojiReactionToAction('📢', 'reminder')).toBeNull();
    expect(mapEmojiReactionToAction('⏰', 'token')).toBeNull();
    expect(mapEmojiReactionToAction('❤️', 'token')).toBeNull();
  });
});
