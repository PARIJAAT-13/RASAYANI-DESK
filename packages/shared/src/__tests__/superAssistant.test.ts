import { describe, expect, it } from 'vitest';
import {
  computeGstBreakdown,
  computeHabitStreak,
  evaluateSafeMath,
  formatPnlSnapshot,
  formatReceiptText,
  parsePollCommand,
  renderProgressBar,
  substituteTemplate,
} from '../superAssistant.js';

describe('superAssistant shared helpers', () => {
  it('evaluateSafeMath handles precedence, parentheses, decimals, and rejects division by zero / injection', () => {
    expect(evaluateSafeMath('(1800 * 3) + 500')).toBe(5900);
    expect(evaluateSafeMath('100 / 4 + 2.5 * 2')).toBe(30);
    expect(evaluateSafeMath('-5 + 12')).toBe(7);
    expect(() => evaluateSafeMath('10 / 0')).toThrow(/Division by zero/);
    expect(() => evaluateSafeMath('process.exit(1)')).toThrow(/unsupported characters/);
    expect(() => evaluateSafeMath('Math.random()')).toThrow(/unsupported characters/);
  });

  it('computeGstBreakdown handles exclusive & inclusive GST accurately', () => {
    const excl = computeGstBreakdown(1000, 18, false);
    expect(excl).toMatchObject({
      baseAmount: 1000,
      cgst: 90,
      sgst: 90,
      totalGst: 180,
      grandTotal: 1180,
    });

    const incl = computeGstBreakdown(1180, 18, true);
    expect(incl).toMatchObject({
      baseAmount: 1000,
      cgst: 90,
      sgst: 90,
      totalGst: 180,
      grandTotal: 1180,
    });
  });

  it('formatReceiptText formats a clean WhatsApp payment receipt', () => {
    const text = formatReceiptText({
      short_code: 'RD-1042',
      record_type: 'payment',
      status: 'paid',
      amount_inr: 2500,
      party_name: 'Ramesh',
      description: 'Abhyanga Therapy',
      payment_mode: 'UPI',
      utr_or_ref: '436512890123',
      created_at: '2026-12-30T10:00:00.000Z',
    });
    expect(text).toContain('PAYMENT RECEIPT');
    expect(text).toContain('RD-1042');
    expect(text).toContain('2,500');
    expect(text).toContain('UPI');
    expect(text).toContain('436512890123');
  });

  it('renderProgressBar renders Unicode progress bars clamped 0..100', () => {
    expect(renderProgressBar(60, 10)).toBe('██████░░░░ 60%');
    expect(renderProgressBar(0, 5)).toBe('░░░░░ 0%');
    expect(renderProgressBar(140, 5)).toBe('█████ 100%');
  });

  it('computeHabitStreak handles same-day idempotency, consecutive increment, and gap reset', () => {
    expect(computeHabitStreak('2026-12-30', '2026-12-30', 5, 10)).toMatchObject({
      currentStreak: 5,
      bestStreak: 10,
      alreadyDoneToday: true,
    });
    expect(computeHabitStreak('2026-12-29', '2026-12-30', 5, 5)).toMatchObject({
      currentStreak: 6,
      bestStreak: 6,
      alreadyDoneToday: false,
    });
    expect(computeHabitStreak('2026-12-27', '2026-12-30', 5, 10)).toMatchObject({
      currentStreak: 1,
      bestStreak: 10,
      alreadyDoneToday: false,
    });
  });

  it('parsePollCommand and substituteTemplate work cleanly', () => {
    expect(parsePollCommand('Best time? | 10 AM | 4 PM | 6 PM')).toEqual({
      question: 'Best time?',
      options: ['10 AM', '4 PM', '6 PM'],
    });
    expect(parsePollCommand('Only one option | Yes')).toBeNull();
    expect(substituteTemplate('Hi {name}, see you for {therapy}.', { name: 'Preeti', therapy: 'Abhyanga' })).toBe(
      'Hi Preeti, see you for Abhyanga.'
    );
  });

  it('formatPnlSnapshot excludes void and separates pending drafts', () => {
    const snap = formatPnlSnapshot(
      [
        { record_type: 'payment', status: 'paid', amount_inr: 5000 },
        { record_type: 'payment', status: 'void', amount_inr: 9999 },
        { record_type: 'payment', status: 'draft_pending_approval', amount_inr: 1200 },
        { record_type: 'expense', status: 'open', amount_inr: 1500 },
        { record_type: 'due', status: 'open', amount_inr: 800 },
      ],
      'Today'
    );
    expect(snap).toMatchObject({
      confirmedRevenue: 5000,
      approvedExpenses: 1500,
      netCashflow: 3500,
      pendingDrafts: 1200,
      openDues: 800,
    });
  });
});
