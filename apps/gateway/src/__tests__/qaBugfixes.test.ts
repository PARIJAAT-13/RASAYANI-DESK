import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { HashtagRoute, Organization, ReminderRecord, StaffMember } from '@rasayani/shared/types';
import { SupabaseRepo } from '../db/supabase.js';
import { DeskLogDispatcher, type DeskLogStore } from '../logging/deskLogDispatcher.js';
import { ReminderEngine } from '../reminders/reminderEngine.js';
import type { ReminderRepoInterface } from '../reminders/reminderRepository.js';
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

describe('QA Bugfix Regression Suite (Gateway)', () => {
  const logger = pino({ level: 'silent' });

  it('Bug #1: createLedgerRecord returns existing record instead of duplicating same source_wa_message_id', async () => {
    const existingRow = {
      id: 'rec-existing',
      short_code: 'RD-1042',
      org_id: ORG.id,
      record_type: 'expense',
      status: 'paid',
      amount_inr: 259,
      currency: 'INR',
      party_name: 'Ramesh',
      party_phone: null,
      description: 'Paid Ramesh 259',
      category: 'clinic_expense',
      due_at: null,
      source_channel: 'slash_command',
      source_chat_jid: '120363111111111111@g.us',
      source_wa_message_id: 'WA-MSG-ONCE',
      created_by_phone: STAFF.phone_e164,
      created_by_role: 'owner',
      utr_or_ref: null,
      ai_confidence: null,
      transcript: null,
      source_media_type: null,
      metadata: { direction: 'expense' },
      created_at: '2027-01-03T05:00:00.000Z',
      updated_at: '2027-01-03T05:00:00.000Z',
    };

    const insertSpy = vi.fn();
    const fakeClient = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              neq: () => ({
                limit: () => ({
                  maybeSingle: async () => ({ data: existingRow, error: null }),
                }),
              }),
            }),
          }),
        }),
        insert: insertSpy,
      }),
    } as unknown as SupabaseClient;

    const repo = new SupabaseRepo('https://example.supabase.co', 'dummy');
    (repo as unknown as { client: SupabaseClient }).client = fakeClient;

    const result = await repo.createLedgerRecord(
      {
        org_id: ORG.id,
        record_type: 'expense',
        status: 'paid',
        amount_inr: 259,
        party_name: 'Ramesh',
        description: 'Paid Ramesh 259',
        source_channel: 'slash_command',
        source_chat_jid: '120363111111111111@g.us',
        source_wa_message_id: 'WA-MSG-ONCE',
        created_by_phone: STAFF.phone_e164,
        created_by_role: 'owner',
      },
      {
        actorType: 'whatsapp_user',
        actorIdentifier: STAFF.phone_e164,
        actorRole: 'owner',
      }
    );

    expect(result.short_code).toBe('RD-1042');
    expect(insertSpy).not.toHaveBeenCalled();
  });

  it('Bug #9: bare /done closes the most recently fired / overdue open reminder', async () => {
    const overdueReminder = {
      id: 'rem-99',
      short_code: 'RM-1099',
      org_id: ORG.id,
      title: 'Call supplier',
      due_at: '2027-01-03T04:00:00.000Z',
      fired_at: '2027-01-03T04:00:05.000Z',
      status: 'fired',
    } as unknown as ReminderRecord;

    const sent: string[] = [];
    const markDone = vi.fn(async () => ({ completed: overdueReminder, nextOccurrence: null }));

    const engine = new ReminderEngine({
      reminderRepo: {
        listOverdue: async () => [overdueReminder],
        listByWindow: async () => [overdueReminder],
        markDone,
      } as unknown as ReminderRepoInterface,
      outboundQueue: {
        enqueue: (task: { text: string }) => sent.push(task.text),
      } as unknown as OutboundQueue,
      botReplyPrefix: '[RD]',
      nowFn: () => new Date('2027-01-03T05:00:00.000Z'),
    });

    const handled = await engine.tryHandleReminderSlashCommand({
      org: ORG,
      staff: STAFF,
      event: {
        waMessageId: 'WA-DONE-1',
        chatJid: '120363111111111111@g.us',
        senderJid: STAFF.jid!,
        senderPhone: STAFF.phone_e164,
        isGroup: true,
        fromMe: false,
        messageType: 'text',
        bodyText: '/done',
        quotedWaMessageId: null,
        quotedText: null,
        reactionEmoji: null,
        targetWaMessageId: null,
        rawPayload: {},
      },
    });

    expect(handled).toBe(true);
    expect(markDone).toHaveBeenCalledWith(ORG.id, 'rem-99', STAFF.phone_e164);
    expect(sent[0]).toContain('Closed RM-1099');
  });

  it('Bug #12: /tag add #stock persists cleanly and replies with confirmation or exact error', async () => {
    const sent: string[] = [];
    const upsertRoute = vi.fn(async (input) => ({
      id: 'route-1',
      aliases: [],
      is_active: true,
      is_system: false,
      description: null,
      created_at: '2027-01-03T05:00:00.000Z',
      updated_at: '2027-01-03T05:00:00.000Z',
      ...input,
    }) as HashtagRoute);

    const dispatcher = new DeskLogDispatcher({
      store: {
        listActiveRoutes: async () => [],
        upsertRoute,
        disableRoute: async () => ({ ok: true }),
        insertLedgerRecord: vi.fn(),
        insertDeskCategoryLog: vi.fn(),
        insertAssistantNote: vi.fn(),
      } as unknown as DeskLogStore,
      outboundQueue: {
        enqueue: (task: { text: string }) => sent.push(task.text),
      } as unknown as OutboundQueue,
      botReplyPrefix: '[RD]',
      logger,
    });

    const handled = await dispatcher.tryHandleTagAdminCommand({
      org: ORG,
      staff: STAFF,
      event: {
        waMessageId: 'WA-TAG-1',
        chatJid: '120363111111111111@g.us',
        senderJid: STAFF.jid!,
        senderPhone: STAFF.phone_e164,
        isGroup: true,
        fromMe: false,
        messageType: 'text',
        bodyText: '/tag add #stock',
        quotedWaMessageId: null,
        quotedText: null,
        reactionEmoji: null,
        targetWaMessageId: null,
        rawPayload: {},
      },
    });

    expect(handled).toBe(true);
    expect(upsertRoute).toHaveBeenCalledTimes(1);
    expect(sent[0]).toContain('✅ Added #stock');

    // Simulate DB rejection -> explicit error reason replied
    upsertRoute.mockRejectedValueOnce(new Error('permission denied for table hashtag_routes'));
    await dispatcher.tryHandleTagAdminCommand({
      org: ORG,
      staff: STAFF,
      event: {
        waMessageId: 'WA-TAG-2',
        chatJid: '120363111111111111@g.us',
        senderJid: STAFF.jid!,
        senderPhone: STAFF.phone_e164,
        isGroup: true,
        fromMe: false,
        messageType: 'text',
        bodyText: '/tag add #herbs',
        quotedWaMessageId: null,
        quotedText: null,
        reactionEmoji: null,
        targetWaMessageId: null,
        rawPayload: {},
      },
    });
    expect(sent[1]).toContain('Could not add #herbs: permission denied for table hashtag_routes');
  });
});
