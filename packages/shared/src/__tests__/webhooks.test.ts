import { describe, expect, it } from 'vitest';
import type { LedgerRecord } from '../types.js';
import {
  buildWebhookEnvelope,
  formatRecordsAsCSV,
  formatRecordsAsTallyXML,
  matchesEventFilter,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../webhooks.js';

const sampleRecord: LedgerRecord = {
  id: 'rec-1',
  short_code: 'RD-0104',
  org_id: 'org_rasayani_hyd',
  record_type: 'payment',
  status: 'paid',
  amount_inr: 2500,
  currency: 'INR',
  party_name: 'Ramesh Kumar & Sons',
  party_phone: null,
  description: 'Panchakarma package, "Phase 1"',
  category: null,
  due_at: null,
  source_channel: 'emoji_reaction',
  source_chat_jid: '12036304@g.us',
  source_wa_message_id: 'BAE5F29',
  created_by_phone: '919876543210',
  created_by_role: 'staff',
  utr_or_ref: '436512890123',
  ai_confidence: 1.0,
  transcript: null,
  source_media_type: null,
  payment_mode: 'UPI',
  metadata: { emoji: '🧾' },
  created_at: '2026-12-30T02:15:00.000Z', // 07:45 IST
  updated_at: '2026-12-30T02:15:00.000Z',
};

describe('Module 4 Webhook Signing & Verification', () => {
  it('signs payload with sha256= HMAC and verifies valid vs tampered/wrong-secret payloads', () => {
    const body = JSON.stringify({ event_type: 'payment.logged', amount: 2500 });
    const secret = 'whsec_test_secret_123';
    const sig = signWebhookPayload(body, secret);

    expect(sig.startsWith('sha256=')).toBe(true);
    expect(verifyWebhookSignature(body, secret, sig)).toBe(true);
    expect(verifyWebhookSignature(`${body} `, secret, sig)).toBe(false);
    expect(verifyWebhookSignature(body, 'wrong_secret', sig)).toBe(false);
    expect(verifyWebhookSignature(body, secret, 'sha256=deadbeef')).toBe(false);
  });

  it('matches exact, wildcard prefix, catch-all, and rejects non-matching event types', () => {
    expect(matchesEventFilter('payment.logged', ['payment.*'])).toBe(true);
    expect(matchesEventFilter('stock.low', ['payment.*', 'stock.*'])).toBe(true);
    expect(matchesEventFilter('booking.confirmed', ['*'])).toBe(true);
    expect(matchesEventFilter('task.sla_breached', ['task.sla_breached'])).toBe(
      true
    );
    expect(matchesEventFilter('task.sla_breached', ['payment.*', 'booking.*'])).toBe(
      false
    );
  });

  it('builds standardized JSON envelope with +05:30 IST timestamp', () => {
    const env = buildWebhookEnvelope({
      eventId: 'evt_test123',
      eventType: 'payment.logged',
      orgId: 'org_rasayani_hyd',
      groupId: '12036304@g.us',
      record: sampleRecord,
      now: new Date('2026-12-30T02:15:00.000Z'),
    });

    expect(env).toEqual({
      event_id: 'evt_test123',
      event_type: 'payment.logged',
      org_id: 'org_rasayani_hyd',
      group_id: '12036304@g.us',
      source_message_id: 'BAE5F29',
      trigger_mode: 'emoji_receipt',
      confidence: 1.0,
      data: {
        ref_id: 'RD-0104',
        entity_name: 'Ramesh Kumar & Sons',
        amount: 2500,
        currency: 'INR',
        mode: 'UPI',
        utr: '436512890123',
        status: 'paid',
        logged_by_phone: '919876543210',
      },
      timestamp: '2026-12-30T07:45:00+05:30',
    });
  });
});

describe('Module 4 ERP Exporters (CSV & Tally Prime XML)', () => {
  it('formats RFC-4180 escaped CSV ready for Google Sheets / Excel', () => {
    const csv = formatRecordsAsCSV([sampleRecord]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'short_code,record_type,status,entity_name,amount,currency,payment_mode,utr_or_ref,due_at,created_at,notes'
    );
    expect(lines[1]).toContain('RD-0104,payment,paid,Ramesh Kumar & Sons,2500,INR,UPI,436512890123');
    expect(lines[1]).toContain('"Panchakarma package, ""Phase 1"""');
  });

  it('formats valid Tally Prime XML with escaped XML entities and Receipt/Payment vouchers', () => {
    const expenseRec: LedgerRecord = {
      ...sampleRecord,
      id: 'rec-2',
      short_code: 'RD-0105',
      record_type: 'expense',
      party_name: 'Kottakkal <Ayurveda>',
      amount_inr: 1200,
      utr_or_ref: null,
      payment_mode: 'CASH',
    };

    const xml = formatRecordsAsTallyXML('Rasayani & Co', [
      sampleRecord,
      expenseRec,
    ]);

    expect(xml).toContain('<ENVELOPE>');
    expect(xml).toContain('<SVCURRENTCOMPANY>Rasayani &amp; Co</SVCURRENTCOMPANY>');
    expect(xml).toContain('<VOUCHER VCHTYPE="Receipt" ACTION="Create">');
    expect(xml).toContain('<VOUCHER VCHTYPE="Payment" ACTION="Create">');
    expect(xml).toContain('Ramesh Kumar &amp; Sons');
    expect(xml).toContain('Kottakkal &lt;Ayurveda&gt;');
  });
});
