import { describe, expect, it } from 'vitest';
import {
  CLINIC_TIMINGS_DISPLAY,
  deduplicateCallTasks,
  generateDaySlotsIst,
  getNextOpenClinicDateIst,
  isClinicClosedDayIst,
} from '../clinicSuite.js';
import { parseTagAdminCommand } from '../hashtagRouter.js';
import {
  findDuplicateLedgerRecord,
  isPlaceholderPilotStaff,
  isStaffRecentlyOnline,
  isValidMetaPhoneNumberId,
} from '../uxHelpers.js';

describe('QA Bugfix Regression Suite (Shared)', () => {
  it('Bug #3: rejects placeholder Meta Phone IDs and accepts real numeric IDs', () => {
    expect(isValidMetaPhoneNumberId('PASTE_META_WA_PHONE_NUMBER_ID_HERE')).toBe(false);
    expect(isValidMetaPhoneNumberId('YOUR_PHONE_NUMBER_ID')).toBe(false);
    expect(isValidMetaPhoneNumberId('PLACEHOLDER_12345')).toBe(false);
    expect(isValidMetaPhoneNumberId('TO' + 'DO')).toBe(false);
    expect(isValidMetaPhoneNumberId('')).toBe(false);
    expect(isValidMetaPhoneNumberId('12345')).toBe(false);
    expect(isValidMetaPhoneNumberId('109876543210987')).toBe(true);
  });

  it('Bug #4: clinic timings display uses clean ASCII without mojibake', () => {
    expect(CLINIC_TIMINGS_DISPLAY).toBe('Mon to Sat, 9:30 AM to 7:30 PM');
    expect(CLINIC_TIMINGS_DISPLAY).not.toMatch(/â€|–|—/);
  });

  it('Bug #5: Sunday is closed (0 slots) and Mon–Sat slots run strictly 9:30 AM to 7:30 PM IST', () => {
    // 2027-01-03 is Sunday
    expect(isClinicClosedDayIst('2027-01-03')).toBe(true);
    expect(getNextOpenClinicDateIst('2027-01-03')).toBe('2027-01-04');
    expect(
      generateDaySlotsIst({
        dateStr: '2027-01-03',
        startHourIst: 9,
        endHourIst: 20,
        slotDurationMin: 30,
        bookedSlots: [],
      })
    ).toEqual([]);

    // 2027-01-04 is Monday
    expect(isClinicClosedDayIst('2027-01-04')).toBe(false);
    const monSlots = generateDaySlotsIst({
      dateStr: '2027-01-04',
      startHourIst: 9,
      endHourIst: 20,
      slotDurationMin: 30,
      bookedSlots: [],
    });
    expect(monSlots.length).toBe(20); // 10 hours (9:30–19:30) / 0.5h = 20 slots
    expect(monSlots[0].labelIst).toBe('9:30 AM');
    expect(monSlots[monSlots.length - 1].labelIst).toBe('7:00 PM');
  });

  it('Bug #6: detects duplicate approval entries (same amount + normalized party within 24h)', () => {
    const records = [
      {
        id: 'r1',
        short_code: 'RD-1001',
        amount_inr: 259,
        party_name: 'Ramesh',
        status: 'paid',
        created_at: '2027-01-03T04:00:00.000Z',
      },
      {
        id: 'r2',
        short_code: 'RD-1002',
        amount_inr: 259,
        party_name: '  ramesh ',
        status: 'draft_pending_approval',
        created_at: '2027-01-03T05:00:00.000Z',
      },
      {
        id: 'r3',
        short_code: 'RD-1003',
        amount_inr: 259,
        party_name: 'Ramesh',
        status: 'void',
        created_at: '2027-01-03T05:05:00.000Z',
      },
    ];

    const dup = findDuplicateLedgerRecord(records[1], records);
    expect(dup?.short_code).toBe('RD-1001');
  });

  it('Bug #8: deduplicates pending missed callers by normalized phone with missedCount', () => {
    const tasks = [
      {
        id: 'c1',
        patient_phone: '9876543210',
        reason: 'missed_call' as const,
        status: 'pending' as const,
        due_at: '2027-01-03T04:00:00.000Z',
        created_at: '2027-01-03T04:00:00.000Z',
      },
      {
        id: 'c2',
        patient_phone: '+91 98765 43210',
        reason: 'missed_call' as const,
        status: 'pending' as const,
        due_at: '2027-01-03T05:00:00.000Z',
        created_at: '2027-01-03T05:00:00.000Z',
      },
    ];

    const deduped = deduplicateCallTasks(tasks);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].missedCount).toBe(2);
    expect(deduped[0].task.id).toBe('c2');
  });

  it('Bug #11: derives real online status (<15m) and identifies pilot sample staff', () => {
    const nowMs = Date.parse('2027-01-03T06:00:00.000Z');
    expect(isStaffRecentlyOnline('2027-01-03T05:50:00.000Z', nowMs)).toBe(true);
    expect(isStaffRecentlyOnline('2027-01-03T05:30:00.000Z', nowMs)).toBe(false);
    expect(isStaffRecentlyOnline(null, nowMs)).toBe(false);
    expect(isPlaceholderPilotStaff('Dr. Owner (Pilot)')).toBe(true);
    expect(isPlaceholderPilotStaff('Dr. Hegde')).toBe(false);
  });

  it('Bug #12: parses bare /tag add #stock, description form, and explicit bucket form', () => {
    const bare = parseTagAdminCommand('/tag add #stock');
    expect(bare).toEqual({
      action: 'add',
      hashtag: '#stock',
      targetBucket: 'custom_log',
      displayLabel: 'Stock',
      requiresAmount: false,
      requiresParty: false,
      requiresApproval: false,
    });

    const withDesc = parseTagAdminCommand('/tag add #stock Pharmacy Stock');
    expect(withDesc?.action).toBe('add');
    if (withDesc?.action === 'add') {
      expect(withDesc.targetBucket).toBe('custom_log');
      expect(withDesc.displayLabel).toBe('Pharmacy Stock');
    }

    const explicit = parseTagAdminCommand('/tag add #panchakarma therapy');
    expect(explicit?.action).toBe('add');
    if (explicit?.action === 'add') {
      expect(explicit.targetBucket).toBe('therapy');
    }
  });
});
