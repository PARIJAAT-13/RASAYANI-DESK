import { describe, expect, it } from 'vitest';
import {
  defaultPlus24hIST,
  formatIST,
  getISTDayBounds,
  parseAmountINR,
  parseDateIST,
  parseDeterministicMessage,
  parseEmojiReaction,
  parseHashtagMessage,
  parseSlashCommand,
} from '../parser.js';

describe('parseAmountINR', () => {
  it('parses currency-prefixed and suffixed INR amounts', () => {
    expect(parseAmountINR('Paid ₹500 for consultation')?.amountInr).toBe(500);
    expect(parseAmountINR('Rs. 1,250.50 received')?.amountInr).toBe(1250.5);
    expect(parseAmountINR('INR 2k advance')?.amountInr).toBe(2000);
    expect(parseAmountINR('Paid 750/- cash')?.amountInr).toBe(750);
    expect(parseAmountINR('1.5k bill')?.amountInr).toBe(1500);
  });

  it('rejects 10-digit Indian mobile numbers when bare numbers are allowed', () => {
    expect(
      parseAmountINR('Call 9876543210 for follow up', { allowBareNumber: true })
    ).toBeNull();
    expect(
      parseAmountINR('1200 Ramesh 9876543210', { allowBareNumber: true })
        ?.amountInr
    ).toBe(1200);
  });
});

describe('IST Date helpers & parseDateIST', () => {
  it('computes exact Asia/Kolkata day boundaries across UTC midnight', () => {
    // 2026-12-30T20:00:00.000Z === 2026-12-31T01:30:00.000+05:30 (Dec 31 in IST!)
    const utcNight = new Date('2026-12-30T20:00:00.000Z');
    const bounds = getISTDayBounds(utcNight);
    expect(bounds.dateLabel).toBe('31-12-2026');
    expect(bounds.startIso).toBe('2026-12-30T18:30:00.000Z');
    expect(bounds.endIso).toBe('2026-12-31T18:29:59.999Z');
  });

  it('defaults +24h IST accurately', () => {
    const now = new Date('2026-12-30T06:30:00.000Z'); // 12:00 PM IST
    const plus24 = defaultPlus24hIST(now);
    expect(plus24).toBe('2026-12-31T06:30:00.000Z');
    expect(formatIST(plus24)).toContain('31 Dec 2026');
  });

  it('parses tomorrow, kal, +24h, and DD/MM/YYYY in IST', () => {
    const now = new Date('2026-12-30T06:30:00.000Z'); // 30 Dec 2026 12:00 IST
    const tom = parseDateIST('tomorrow 5pm', now);
    expect(tom?.isoUtc).toBe('2026-12-31T11:30:00.000Z'); // 31 Dec 17:00 IST = 11:30 UTC

    const explicit = parseDateIST('05/01/2027 10:30am', now);
    expect(explicit?.isoUtc).toBe('2027-01-05T05:00:00.000Z'); // 05 Jan 10:30 IST = 05:00 UTC
  });
});

describe('parseSlashCommand', () => {
  const now = new Date('2026-12-30T06:30:00.000Z');

  it('parses /paid, /due, /undo, /edit, and /today', () => {
    const paid = parseSlashCommand('/paid 1500 Ramesh - panchakarma', now);
    expect(paid?.command).toBe('paid');
    expect(paid?.amountInr).toBe(1500);
    expect(paid?.partyName).toBe('Ramesh');

    const due = parseSlashCommand('/due 800 Anita kal', now);
    expect(due?.command).toBe('due');
    expect(due?.amountInr).toBe(800);
    expect(due?.dueAtIso).toBe('2026-12-31T04:30:00.000Z');

    const undo = parseSlashCommand('/undo RD-1042', now);
    expect(undo?.command).toBe('undo');
    expect(undo?.shortCode).toBe('RD-1042');

    const edit = parseSlashCommand('/edit RD-1042 1800 note=Updated bill', now);
    expect(edit?.command).toBe('edit');
    expect(edit?.shortCode).toBe('RD-1042');
    expect(edit?.amountInr).toBe(1800);
    expect(edit?.description).toBe('Updated bill');

    const today = parseSlashCommand('/today', now);
    expect(today?.command).toBe('today');
  });
});

describe('parseHashtagMessage', () => {
  const now = new Date('2026-12-30T06:30:00.000Z');

  it('parses #paid, #due, #book, #stock, #followup, #ignore', () => {
    const paid = parseHashtagMessage('Sita paid ₹950 #paid for abhyanga', now);
    expect(paid?.tag).toBe('paid');
    expect(paid?.amountInr).toBe(950);

    const stock = parseHashtagMessage('Ashwagandha churna low (2 jars left) #stock', now);
    expect(stock?.tag).toBe('stock');

    const followup = parseHashtagMessage('Call Mr Rao #followup', now);
    expect(followup?.tag).toBe('followup');
    expect(followup?.dueAtIso).toBe('2026-12-31T06:30:00.000Z');

    const ignored = parseHashtagMessage('Lunch break #paid #ignore', now);
    expect(ignored?.tag).toBe('ignore');
  });
});

describe('parseEmojiReaction & top-level deterministic router', () => {
  it('maps supported emojis and ignores unsupported ones', () => {
    expect(parseEmojiReaction('🧾')?.intent).toBe('receipt_capture');
    expect(parseEmojiReaction('⏰️')?.intent).toBe('followup_24h');
    expect(parseEmojiReaction('✅')?.intent).toBe('mark_done_or_paid');
    expect(parseEmojiReaction('🚨')?.intent).toBe('escalate');
    expect(parseEmojiReaction('❌')?.intent).toBe('void_or_ignore');
    expect(parseEmojiReaction('👍')).toBeNull();
  });

  it('returns null for unmatched natural language (triggers Module 1 hook)', () => {
    expect(
      parseDeterministicMessage({ text: 'Doctor will reach clinic at 11am' })
    ).toBeNull();
  });
});
