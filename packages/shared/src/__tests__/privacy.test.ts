import { describe, expect, it } from 'vitest';
import {
  extractFirstName,
  maskPhoneNumbers,
  sanitizeForStaffGroup,
} from '../privacy.js';
import {
  computeOwnerDigestMetrics,
  formatDuesRecall,
  formatMorningRoster,
  formatOwnerDigest,
} from '../digests.js';
import type { LedgerRecord } from '../types.js';

function makeRecord(overrides: Partial<LedgerRecord>): LedgerRecord {
  return {
    id: 'rec-1',
    short_code: 'RD-5001',
    org_id: 'org_rasayani_hyd',
    record_type: 'payment',
    status: 'paid',
    amount_inr: 1500,
    currency: 'INR',
    party_name: 'Preeti Sharma',
    party_phone: '9876543210',
    description: 'Abhyanga session',
    category: null,
    due_at: null,
    source_channel: 'ai_brain',
    source_chat_jid: '120363000000000001@g.us',
    source_wa_message_id: 'WA-1',
    created_by_phone: '919000000003',
    created_by_role: 'staff',
    utr_or_ref: null,
    ai_confidence: 0.92,
    transcript: null,
    source_media_type: 'text',
    assignee_name: null,
    payment_mode: 'UPI',
    is_patient_sensitive: false,
    metadata: {},
    created_at: '2026-12-30T06:00:00.000Z',
    updated_at: '2026-12-30T06:00:00.000Z',
    ...overrides,
  };
}

describe('Update 1 privacy helpers', () => {
  it('extractFirstName returns first token only and falls back to Patient', () => {
    expect(extractFirstName('Preeti Sharma')).toBe('Preeti');
    expect(extractFirstName('  Ramesh   Kumar  ')).toBe('Ramesh');
    expect(extractFirstName('Anita')).toBe('Anita');
    expect(extractFirstName(null)).toBe('Patient');
    expect(extractFirstName('   ')).toBe('Patient');
  });

  it('maskPhoneNumbers replaces Indian mobile numbers across +91 and 10-digit formats', () => {
    expect(maskPhoneNumbers('Call +91 98765 43210 or 9876543210 now')).toBe(
      'Call [phone hidden] or [phone hidden] now'
    );
    expect(maskPhoneNumbers('Contact: +91-91234-56789')).toBe(
      'Contact: [phone hidden]'
    );
    expect(maskPhoneNumbers('UTR 436512890123 paid ₹2500')).toBe(
      'UTR 436512890123 paid ₹2500'
    );
  });

  it('sanitizeForStaffGroup masks phones and strips Medical Note / Diagnosis / Symptoms lines', () => {
    const raw = [
      'Patient: Preeti',
      'Phone: +91 98765 43210',
      'Call 9876543210 after 5 PM',
      'Medical Note: Post-partum recovery',
      '• Diagnosis: Chronic migraine',
      'Symptoms: Severe vertigo',
      'Slot: 4:00 PM IST',
    ].join('\n');

    const cleaned = sanitizeForStaffGroup(raw);
    expect(cleaned).not.toContain('98765');
    expect(cleaned).not.toContain('9876543210');
    expect(cleaned).not.toContain('Post-partum');
    expect(cleaned).not.toContain('Chronic migraine');
    expect(cleaned).not.toContain('Severe vertigo');
    expect(cleaned).toContain('[phone hidden]');
    expect(cleaned).toContain('Patient: Preeti');
    expect(cleaned).toContain('Slot: 4:00 PM IST');
  });

  it('formatMorningRoster and formatDuesRecall mask surnames, phone numbers, and medical notes', () => {
    const now = new Date('2026-12-30T03:00:00.000Z');
    const records: LedgerRecord[] = [
      makeRecord({
        short_code: 'RD-5010',
        record_type: 'booking',
        status: 'open',
        party_name: 'Preeti Sharma',
        description: 'Abhyanga Room 2 call +91 98765 43210\nDiagnosis: Cervical spondylosis',
        due_at: '2026-12-30T05:00:00.000Z',
      }),
      makeRecord({
        short_code: 'RD-5011',
        record_type: 'due',
        status: 'open',
        amount_inr: 1200,
        party_name: 'Ramesh Reddy',
        description: 'Balance due 9876543210',
        due_at: '2026-12-29T05:00:00.000Z',
      }),
    ];

    const roster = formatMorningRoster('30-12-2026', records, {
      isGeneralOpsGroup: true,
      now,
    });
    expect(roster.text).toContain('Preeti');
    expect(roster.text).not.toContain('Sharma');
    expect(roster.text).not.toContain('98765');
    expect(roster.text).not.toContain('Cervical spondylosis');
    expect(roster.text).toContain('[phone hidden]');

    const recall = formatDuesRecall('30-12-2026', records, now);
    expect(recall.text).toContain('Ramesh');
    expect(recall.text).not.toContain('Reddy');
    expect(recall.text).not.toContain('9876543210');
  });
});

describe('Update 1 draft_pending_approval excluded from confirmed digest totals', () => {
  it('excludes draft_pending_approval from collections & dues and reports them separately', () => {
    const now = new Date('2026-12-30T15:30:00.000Z');
    const records: LedgerRecord[] = [
      makeRecord({
        short_code: 'RD-6001',
        record_type: 'payment',
        status: 'paid',
        amount_inr: 2000,
        payment_mode: 'UPI',
      }),
      makeRecord({
        short_code: 'RD-6002',
        record_type: 'payment',
        status: 'draft_pending_approval',
        amount_inr: 3500,
        payment_mode: 'UPI',
      }),
      makeRecord({
        short_code: 'RD-6003',
        record_type: 'due',
        status: 'draft_pending_approval',
        amount_inr: 1500,
      }),
      makeRecord({
        short_code: 'RD-6004',
        record_type: 'due',
        status: 'open',
        amount_inr: 800,
      }),
    ];

    const metrics = computeOwnerDigestMetrics(
      'Rasayani Ayurveda, Hyderabad',
      records,
      now
    );

    expect(metrics.collectionsTotalInr).toBe(2000);
    expect(metrics.transactionCount).toBe(1);
    expect(metrics.patientPendingTotalInr).toBe(800);
    expect(metrics.draftsAwaitingCount).toBe(2);
    expect(metrics.draftsAwaitingTotalInr).toBe(5000);

    const text = formatOwnerDigest('30-12-2026', metrics);
    expect(text).toContain('Drafts Awaiting Approval:* 2 (₹5,000)');
  });
});
