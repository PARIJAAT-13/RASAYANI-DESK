import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { computeFinancialTotals, parseSlashCommand } from '@rasayani/shared/parser';
import type { LedgerRecord, Organization, StaffMember } from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import { handleSlashCommand } from '../router/commandHandler.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';

const ORG: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda, Hyderabad',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  ops_group_jids: ['120363111111111111@g.us'],
  patient_group_jids: [],
  owner_group_jid: null,
  admin_alert_jid: null,
  assistant_jid: null,
  modules: {
    core: true,
    ai_brain: true,
    digests: true,
    cross_group: true,
    erp_bus: false,
    ai_receptionist: true,
    reminders: true,
    super_assistant: true,
    voice_ocr: true,
    analytics: true,
  },
  created_at: '2027-01-01T00:00:00.000Z',
  updated_at: '2027-01-01T00:00:00.000Z',
};

const STAFF: StaffMember = {
  id: 'staff-1',
  org_id: ORG.id,
  display_name: 'Owner',
  role: 'owner',
  phone_e164: '919876543210',
  jid: '919876543210@s.whatsapp.net',
  lid: null,
  is_active: true,
  created_at: '2027-01-01T00:00:00.000Z',
  updated_at: '2027-01-01T00:00:00.000Z',
};

function makeHarness() {
  const created: LedgerRecord[] = [];
  const replies: string[] = [];

  const repo = {
    createLedgerRecord: vi.fn(async (input: Partial<LedgerRecord>) => {
      const rec = {
        id: `rec-${created.length + 1}`,
        short_code: `RD-100${created.length + 1}`,
        org_id: input.org_id,
        record_type: input.record_type,
        status: input.status,
        amount_inr: input.amount_inr,
        currency: 'INR',
        party_name: input.party_name ?? null,
        party_phone: null,
        description: input.description ?? '',
        category: input.category ?? null,
        due_at: null,
        source_channel: 'slash_command',
        source_chat_jid: input.source_chat_jid ?? null,
        source_wa_message_id: input.source_wa_message_id ?? null,
        created_by_phone: input.created_by_phone ?? null,
        created_by_role: input.created_by_role ?? null,
        utr_or_ref: null,
        ai_confidence: null,
        transcript: null,
        source_media_type: null,
        metadata: input.metadata ?? {},
        created_at: '2027-01-03T06:00:00.000Z',
        updated_at: '2027-01-03T06:00:00.000Z',
      } as LedgerRecord;
      created.push(rec);
      return rec;
    }),
  } as unknown as SupabaseRepo;

  const outboundQueue = {
    enqueue: vi.fn((task: { text: string }) => {
      replies.push(task.text);
    }),
  } as unknown as OutboundQueue;

  const run = async (text: string) => {
    const parsed = parseSlashCommand(text);
    if (!parsed) throw new Error(`Failed to parse: ${text}`);
    await handleSlashCommand(
      { repo, outboundQueue, botReplyPrefix: '[RD]' },
      {
        org: ORG,
        staff: STAFF,
        event: {
          waMessageId: `WA-${created.length + 1}`,
          chatJid: '120363111111111111@g.us',
          senderJid: STAFF.jid!,
          senderPhone: STAFF.phone_e164,
          isGroup: true,
          fromMe: false,
          messageType: 'text',
          bodyText: text,
          quotedWaMessageId: null,
          quotedText: null,
          reactionEmoji: null,
          targetWaMessageId: null,
          rawPayload: {},
        },
        parsed,
      }
    );
  };

  return { created, replies, run, logger: pino({ level: 'silent' }) };
}

describe('Financial Direction Regression Tests', () => {
  it('routes "/paid 1000 to ramesh" to expense (₹1,000 Expenses, ₹0 Collection)', async () => {
    const h = makeHarness();
    await h.run('/paid 1000 to ramesh');

    expect(h.created).toHaveLength(1);
    expect(h.created[0].record_type).toBe('expense');
    expect(h.created[0].amount_inr).toBe(1000);
    expect(h.created[0].metadata.direction).toBe('expense');
    expect(h.replies[0]).toContain('Expense (Paid Out)');

    const totals = computeFinancialTotals(h.created, { onlyDateIst: '2027-01-03' });
    expect(totals.expenseTotal).toBe(1000);
    expect(totals.collectionTotal).toBe(0);
    expect(totals.netTotal).toBe(-1000);
  });

  it('routes "/received 1000 from ramesh" to income (₹1,000 Collection, ₹0 Expenses)', async () => {
    const h = makeHarness();
    await h.run('/received 1000 from ramesh');

    expect(h.created).toHaveLength(1);
    expect(h.created[0].record_type).toBe('payment');
    expect(h.created[0].amount_inr).toBe(1000);
    expect(h.created[0].metadata.direction).toBe('income');
    expect(h.replies[0]).toContain('Collection (Received)');

    const totals = computeFinancialTotals(h.created, { onlyDateIst: '2027-01-03' });
    expect(totals.collectionTotal).toBe(1000);
    expect(totals.expenseTotal).toBe(0);
    expect(totals.netTotal).toBe(1000);
  });
});
