import { describe, expect, it } from 'vitest';
import {
  CASCADING_LEVEL1_BUTTONS,
  CASCADING_LEVEL2_MAP,
  DISMISS_DRAFT_ACTION_KEY,
  DISMISS_DRAFT_LABEL,
  MAIN_TOUCH_MENU_OPTIONS,
  applyTapSessionToInput,
  buildDraftHashtagButtons,
  buildHashtagPickerOptions,
  formatNumberedButtonFallback,
  getInputPromptStep,
  getMenuStep,
  getPostActionButtons,
  isTapSessionCancelText,
  isTouchMenuTrigger,
  mapEmojiReactionToAction,
  resolveButtonInput,
} from '../touchMenu.js';

describe('Update 17 — Cascading Contextual WhatsApp Interactive Buttons', () => {
  it('detects touch menu triggers case-insensitively and ignores normal chat', () => {
    for (const trigger of ['menu', 'MENU', '/menu', 'tap', '/tap', '?', 'commands', 'start', '  Menu  ']) {
      expect(isTouchMenuTrigger(trigger)).toBe(true);
    }
    for (const normal of ['hello', '/paid 500 ramesh', 'menu please check', '', null, undefined]) {
      expect(isTouchMenuTrigger(normal)).toBe(false);
    }
  });

  it('detects tap session cancel texts cleanly', () => {
    expect(isTapSessionCancelText('cancel')).toBe(true);
    expect(isTapSessionCancelText('CANCEL')).toBe(true);
    expect(isTapSessionCancelText('❌')).toBe(true);
    expect(isTapSessionCancelText('stop')).toBe(true);
    expect(isTapSessionCancelText('hello')).toBe(false);
    expect(isTapSessionCancelText(null)).toBe(false);
  });

  it('exports exact Level 1 categories and Level 2 contextual map', () => {
    expect(CASCADING_LEVEL1_BUTTONS).toEqual([
      { id: 'btn:cat:queue', label: '🎫 Clinic Queue' },
      { id: 'btn:cat:money', label: '💰 Money & Bills' },
      { id: 'btn:cat:notes', label: '📋 Notes & Reminders' },
      { id: 'btn:cat:calls', label: '📞 Calls & Summary' },
    ]);

    expect(CASCADING_LEVEL2_MAP['btn:cat:queue'].map((b) => b.id)).toEqual([
      'btn:act:token',
      'btn:act:next',
      'btn:nav:home',
    ]);
    expect(CASCADING_LEVEL2_MAP['btn:cat:money'].map((b) => b.id)).toEqual([
      'btn:act:expense',
      'btn:act:income',
      'btn:act:therapy',
      'btn:nav:home',
    ]);
    expect(CASCADING_LEVEL2_MAP['btn:cat:notes'].map((b) => b.id)).toEqual([
      'btn:act:reminder',
      'btn:act:notes',
      'btn:cat:tags',
      'btn:nav:home',
    ]);
    expect(CASCADING_LEVEL2_MAP['btn:cat:calls'].map((b) => b.id)).toEqual([
      'btn:act:missed',
      'btn:act:summary',
      'btn:nav:home',
    ]);
  });

  it('derives MAIN_TOUCH_MENU_OPTIONS cleanly with all 10 unique actions', () => {
    expect(MAIN_TOUCH_MENU_OPTIONS.length).toBe(10);
    const keys = new Set(MAIN_TOUCH_MENU_OPTIONS.map((o) => o.actionKey));
    expect(keys.size).toBe(10);
    expect(keys.has('cmd:/token')).toBe(true);
    expect(keys.has('cmd:/next')).toBe(true);
    expect(keys.has('hashtag:#expense')).toBe(true);
    expect(keys.has('hashtag:#income')).toBe(true);
    expect(keys.has('cmd:/summary')).toBe(true);
  });

  it('builds Level 1 and Level 2 MenuStep nodes with ONLY related sub-buttons', () => {
    const home = getMenuStep('btn:nav:home');
    expect(home.menuType).toBe('main_menu');
    expect(home.buttons.map((b) => b.id)).toEqual([
      'btn:cat:queue',
      'btn:cat:money',
      'btn:cat:notes',
      'btn:cat:calls',
    ]);
    expect(home.options).toHaveLength(4);

    const money = getMenuStep('btn:cat:money');
    expect(money.menuType).toBe('sub_menu');
    expect(money.buttons.map((b) => b.id)).toEqual([
      'btn:act:expense',
      'btn:act:income',
      'btn:act:therapy',
      'btn:nav:home',
    ]);
    // Must not leak unrelated queue or call buttons
    expect(money.buttons.some((b) => b.id === 'btn:act:token')).toBe(false);
    expect(money.buttons.some((b) => b.id === 'btn:act:missed')).toBe(false);

    const unknown = getMenuStep('btn:nonexistent');
    expect(unknown.nodeId).toBe('btn:nav:home');
    expect(unknown.menuType).toBe('main_menu');
  });

  it('paginates btn:cat:tags dynamically with Add New Tag and Main Menu', () => {
    // Empty tags
    const emptyTags = getMenuStep('btn:cat:tags', []);
    expect(emptyTags.menuType).toBe('hashtag_picker');
    expect(emptyTags.buttons.map((b) => b.id)).toEqual([
      'btn:act:tag_add',
      'btn:nav:home',
    ]);

    // <= 3 tags: no Next button
    const threeTags = getMenuStep('btn:cat:tags', [
      { tag: '#herbs', bucket: 'expense' },
      { tag: 'lab_bills', bucket: 'finance' },
      { tag: '#courier', bucket: 'vendor_payment' },
    ]);
    expect(threeTags.buttons.map((b) => b.id)).toEqual([
      'btn:act:tag:herbs',
      'btn:act:tag:lab_bills',
      'btn:act:tag:courier',
      'btn:act:tag_add',
      'btn:nav:home',
    ]);

    // > 3 tags: 3 per page + Next ➡️
    const fiveTags = [
      { tag: '#herbs', bucket: 'expense' },
      { tag: '#herbs', bucket: 'expense' }, // duplicate should be skipped
      { tag: '#lab', bucket: 'finance' },
      { tag: '#courier', bucket: 'vendor_payment' },
      { tag: '#rent', bucket: 'expense' },
      { tag: '#utility', bucket: 'expense' },
    ];
    const page0 = getMenuStep('btn:cat:tags', fiveTags);
    expect(page0.nodeId).toBe('btn:cat:tags');
    expect(page0.title).toContain('(1/2)');
    expect(page0.buttons.map((b) => b.id)).toEqual([
      'btn:act:tag:herbs',
      'btn:act:tag:lab',
      'btn:act:tag:courier',
      'btn:cat:tags:1',
      'btn:act:tag_add',
      'btn:nav:home',
    ]);

    const page1 = getMenuStep('btn:cat:tags:1', fiveTags);
    expect(page1.nodeId).toBe('btn:cat:tags:1');
    expect(page1.title).toContain('(2/2)');
    expect(page1.buttons.map((b) => b.id)).toEqual([
      'btn:act:tag:rent',
      'btn:act:tag:utility',
      'btn:act:tag_add',
      'btn:nav:home',
    ]);
  });

  it('returns concise input prompt steps with Cancel and Back buttons', () => {
    const expensePrompt = getInputPromptStep('btn:act:expense');
    expect(expensePrompt.parentCategory).toBe('money');
    expect(expensePrompt.buttons).toEqual([
      { id: 'btn:act:cancel', label: '❌ Cancel' },
      { id: 'btn:cat:money', label: '⬅️ Back' },
    ]);
    expect(expensePrompt.promptText).toContain('#expense');

    const customTagPrompt = getInputPromptStep('btn:act:tag:lab_bills');
    expect(customTagPrompt.parentCategory).toBe('tags');
    expect(customTagPrompt.buttons).toEqual([
      { id: 'btn:act:cancel', label: '❌ Cancel' },
      { id: 'btn:cat:tags', label: '⬅️ Back' },
    ]);
    expect(customTagPrompt.promptText).toContain('#lab_bills');

    const overrideBack = getInputPromptStep('cmd:/token', 'btn:cat:queue');
    expect(overrideBack.parentCategory).toBe('queue');
    expect(overrideBack.buttons[1]).toEqual({ id: 'btn:cat:queue', label: '⬅️ Back' });
  });

  it('returns contextual post-action buttons for each workflow', () => {
    expect(getPostActionButtons('cmd:/token')).toEqual([
      { id: 'btn:act:next', label: '📢 Call In Now' },
      { id: 'btn:act:token', label: '➕ Add Another' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ]);
    expect(getPostActionButtons('btn:act:token')).toEqual(getPostActionButtons('cmd:/token'));

    expect(getPostActionButtons('hashtag:#expense')).toEqual([
      { id: 'btn:act:expense', label: '➕ Log Another' },
      { id: 'btn:act:summary', label: '📊 Today Summary' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ]);
    expect(getPostActionButtons('btn:act:income')[0].id).toBe('btn:act:income');
    expect(getPostActionButtons('btn:act:therapy')[0].id).toBe('btn:act:therapy');
    expect(getPostActionButtons('hashtag:#lab_bills')[0]).toEqual({
      id: 'btn:act:tag:lab_bills',
      label: '➕ Log Another',
    });
    expect(getPostActionButtons('btn:act:tag:courier')[0]).toEqual({
      id: 'btn:act:tag:courier',
      label: '➕ Log Another',
    });

    expect(getPostActionButtons('hashtag:#reminder')).toEqual([
      { id: 'btn:act:reminder', label: '⏰ Add Another' },
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ]);

    expect(getPostActionButtons('btn:act:cancel')).toEqual([
      { id: 'btn:nav:home', label: '🏠 Main Menu' },
    ]);
  });

  it('builds rough draft top-3 hashtag buttons plus Dismiss', () => {
    const buttons = buildDraftHashtagButtons('draft-42', [
      { tag: '#herbs', bucket: 'expense' },
      { tag: 'therapy', bucket: 'therapy' },
      { tag: '#notes', bucket: 'notes' },
      { tag: '#extra', bucket: 'income' },
    ]);
    expect(buttons).toEqual([
      { id: 'btn:draft:draft-42:herbs', label: '💸 #herbs' },
      { id: 'btn:draft:draft-42:therapy', label: '🌿 #therapy' },
      { id: 'btn:draft:draft-42:notes', label: '📝 #notes' },
      { id: 'btn:draft:draft-42:dismiss', label: '❌ Dismiss' },
    ]);
  });

  it('formats numbered WhatsApp fallback text card cleanly', () => {
    const step = getMenuStep('btn:cat:queue');
    const card = formatNumberedButtonFallback(step);
    expect(card).toContain('*🎫 Clinic Queue*');
    expect(card).toContain('1️⃣ ➕ New Walk-In Token');
    expect(card).toContain('2️⃣ 📢 Call Next Patient');
    expect(card).toContain('3️⃣ ⬅️ Main Menu');
    expect(card).toContain('_Tap a button or reply with its number_');
  });

  it('resolves button replies by exact id, actionKey, numeric reply, or label ignoring emoji', () => {
    const moneyStep = getMenuStep('btn:cat:money');

    expect(resolveButtonInput('btn:act:income', moneyStep.options)?.actionKey).toBe(
      'hashtag:#income'
    );
    expect(resolveButtonInput('hashtag:#therapy', moneyStep.options)?.actionKey).toBe(
      'hashtag:#therapy'
    );
    expect(resolveButtonInput('2', moneyStep.options)?.actionKey).toBe(
      'hashtag:#income'
    );
    expect(resolveButtonInput('4️⃣', moneyStep.options)?.actionKey).toBe(
      'btn:nav:home'
    );
    expect(resolveButtonInput('log expense', moneyStep.options)?.actionKey).toBe(
      'hashtag:#expense'
    );
    expect(resolveButtonInput('MAIN MENU', moneyStep.options)?.actionKey).toBe(
      'btn:nav:home'
    );
    expect(resolveButtonInput('5', moneyStep.options)).toBeNull();
    expect(resolveButtonInput('unrelated text', moneyStep.options)).toBeNull();
  });

  it('rewrites text, bare photo, and bare voice note with active tap session prefix', () => {
    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, '450 herbs', false)
    ).toEqual({
      rewrittenText: '#expense 450 herbs',
      clearSession: true,
      cancelled: false,
    });

    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, null, true)
    ).toEqual({
      rewrittenText: '#expense',
      clearSession: true,
      cancelled: false,
    });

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

    expect(
      applyTapSessionToInput({ action_key: 'hashtag:#expense' }, '/paid 1200 suresh', false)
    ).toEqual({
      rewrittenText: '/paid 1200 suresh',
      clearSession: true,
      cancelled: false,
    });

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

    expect(mapEmojiReactionToAction('📢', 'reminder')).toBeNull();
    expect(mapEmojiReactionToAction('⏰', 'token')).toBeNull();
    expect(mapEmojiReactionToAction('❤️', 'token')).toBeNull();
  });
});
