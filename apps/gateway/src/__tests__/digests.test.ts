import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { parseSlashCommand } from '@rasayani/shared/parser';
import type {
  DigestRun,
  DigestSchedule,
  LedgerRecord,
  Organization,
  StaffMember,
} from '@rasayani/shared/types';
import type { SupabaseRepo } from '../db/supabase.js';
import { DigestDispatcher } from '../digests/digestDispatcher.js';
import {
  computeOwnerDigestMetrics,
  formatDuesRecall,
  formatMorningRoster,
  formatOwnerDigest,
} from '../digests/formatters.js';
import { DigestScheduler } from '../digests/scheduler.js';
import { DlqWorker } from '../reliability/dlqWorker.js';
import { handleSlashCommand } from '../router/commandHandler.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { evaluateLoopGuard } from '../whatsapp/loopGuard.js';
import { OutboundQueue } from '../whatsapp/outboundQueue.js';

const silentLogger = pino({ level: 'silent' });

// 2026-12-30T15:30:00.000Z === 2026-12-30 21:00 IST
const NOW_NIGHT = new Date('2026-12-30T15:30:00.000Z');
// 2026-12-30T03:00:00.000Z === 2026-12-30 08:30 IST
const NOW_MORNING = new Date('2026-12-30T03:00:00.000Z');

const baseOrg: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda, Hyderabad',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  assistant_jid: '919999999999@s.whatsapp.net',
  admin_alert_jid: '919000000001@s.whatsapp.net',
  owner_group_jid: '120363000000000002@g.us',
  ops_group_jids: ['120363000000000001@g.us'],
  patient_group_jids: ['120363000000000099@g.us'],
  modules: {
    core: true,
    ai_brain: true,
    digests: true,
    voice_ocr: false,
    reminders: false,
    analytics: false,
  },
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const baseSchedule: DigestSchedule = {
  org_id: 'org_rasayani_hyd',
  morning_roster_time: '08:30',
  recall_time: '10:00',
  owner_digest_time: '21:00',
  ops_group_jid: '120363000000000001@g.us',
  owner_group_jid: '120363000000000002@g.us',
  enabled_jobs: {
    morning_roster: true,
    dues_recall: true,
    owner_digest: true,
  },
  updated_at: '2026-12-30T00:00:00.000Z',
};

const staffUser: StaffMember = {
  id: 'staff-1',
  org_id: 'org_rasayani_hyd',
  display_name: 'Front Desk',
  phone_e164: '919000000003',
  jid: '919000000003@s.whatsapp.net',
  lid: null,
  role: 'staff',
  is_active: true,
  created_at: '2026-12-30T00:00:00.000Z',
  updated_at: '2026-12-30T00:00:00.000Z',
};

const ownerUser: StaffMember = {
  ...staffUser,
  id: 'owner-1',
  display_name: 'Dr. Owner',
  phone_e164: '919000000001',
  jid: '919000000001@s.whatsapp.net',
  role: 'owner',
};

function makeRecord(overrides: Partial<LedgerRecord>): LedgerRecord {
  return {
    id: 'rec-1',
    short_code: 'RD-1001',
    org_id: 'org_rasayani_hyd',
    record_type: 'payment',
    status: 'paid',
    amount_inr: 1000,
    currency: 'INR',
    party_name: 'Patient A',
    party_phone: null,
    description: 'Consultation',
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
    payment_mode: null,
    is_patient_sensitive: false,
    metadata: {},
    created_at: '2026-12-30T06:00:00.000Z', // 11:30 IST today
    updated_at: '2026-12-30T06:00:00.000Z',
    ...overrides,
  };
}

describe('Module 2 Digest Formatters', () => {
  it('owner 9 PM digest sums Cash vs UPI vs Card/Bank, excludes void, and highlights missed/overdue follow-ups', () => {
    const records: LedgerRecord[] = [
      makeRecord({
        short_code: 'RD-1001',
        record_type: 'payment',
        status: 'paid',
        amount_inr: 1500,
        payment_mode: 'UPI',
      }),
      makeRecord({
        short_code: 'RD-1002',
        record_type: 'payment',
        status: 'paid',
        amount_inr: 800,
        metadata: { payment_mode: 'CASH' },
      }),
      makeRecord({
        short_code: 'RD-1003',
        record_type: 'payment',
        status: 'paid',
        amount_inr: 2200,
        payment_mode: 'BANK',
      }),
      // Void record must be strictly excluded
      makeRecord({
        short_code: 'RD-1004',
        record_type: 'payment',
        status: 'void',
        amount_inr: 9999,
        payment_mode: 'CASH',
      }),
      // Patient pending due
      makeRecord({
        short_code: 'RD-1005',
        record_type: 'due',
        status: 'open',
        amount_inr: 1200,
        party_name: 'Anita',
        due_at: '2026-12-28T05:00:00.000Z', // 2d overdue
      }),
      // Vendor due
      makeRecord({
        short_code: 'RD-1006',
        record_type: 'expense',
        status: 'open',
        amount_inr: 3500,
        party_name: 'Kottakkal Supplier',
        due_at: '2026-12-30T10:00:00.000Z',
      }),
      // Completed today follow-up
      makeRecord({
        short_code: 'RD-1007',
        record_type: 'followup',
        status: 'done',
        amount_inr: null,
      }),
      // Overdue missed follow-up
      makeRecord({
        short_code: 'RD-1008',
        record_type: 'followup',
        status: 'open',
        amount_inr: null,
        party_name: 'Ramesh Kumar',
        description: 'Post-Panchakarma call',
        due_at: '2026-12-29T05:00:00.000Z', // 1d overdue
      }),
    ];

    const metrics = computeOwnerDigestMetrics(
      baseOrg.name,
      records,
      NOW_NIGHT
    );

    expect(metrics.collectionsTotalInr).toBe(4500);
    expect(metrics.transactionCount).toBe(3);
    expect(metrics.upiTotalInr).toBe(1500);
    expect(metrics.cashTotalInr).toBe(800);
    expect(metrics.cardBankTotalInr).toBe(2200);
    expect(metrics.patientPendingTotalInr).toBe(1200);
    expect(metrics.vendorDueTotalInr).toBe(3500);
    expect(metrics.completedTodayCount).toBe(1);
    expect(metrics.missedOverdueCount).toBe(1);

    const text = formatOwnerDigest('30-12-2026', metrics);
    expect(text.startsWith('[RD] 🌙')).toBe(true);
    expect(text).toContain('₹4,500');
    expect(text).toContain('RD-1005');
    expect(text).toContain('RD-1006');
    expect(text).toContain('RD-1008');
    expect(text).not.toContain('RD-1004');
  });

  it('morning roster groups open tasks by assignee_name and filters out is_patient_sensitive records for general ops groups', () => {
    const records: LedgerRecord[] = [
      makeRecord({
        short_code: 'RD-2001',
        record_type: 'task',
        status: 'open',
        amount_inr: null,
        description: 'Prepare Basti decoction',
        assignee_name: 'Nurse Meena',
      }),
      makeRecord({
        short_code: 'RD-2002',
        record_type: 'followup',
        status: 'open',
        amount_inr: null,
        description: 'Confirm home visit slot',
        metadata: { assignee_name: 'Reception' },
      }),
      makeRecord({
        short_code: 'RD-2003',
        record_type: 'booking',
        status: 'open',
        amount_inr: null,
        party_name: 'Sensitive Case',
        description: 'Confidential gynecology consult',
        is_patient_sensitive: true,
        due_at: '2026-12-30T05:00:00.000Z',
      }),
      makeRecord({
        short_code: 'RD-2004',
        record_type: 'stock',
        status: 'open',
        amount_inr: null,
        description: 'Ashwagandha churna low',
      }),
    ];

    const roster = formatMorningRoster('30-12-2026', records, {
      isGeneralOpsGroup: true,
      now: NOW_MORNING,
    });

    expect(roster.text.startsWith('[RD] ☀️')).toBe(true);
    expect(roster.itemsCount).toBe(3);
    expect(roster.text).toContain('*Nurse Meena*');
    expect(roster.text).toContain('*Reception*');
    expect(roster.text).toContain('RD-2004');
    expect(roster.text).not.toContain('RD-2003');
    expect(roster.text).not.toContain('Confidential gynecology');
  });

  it('recall engine surfaces due-today + overdue items and skips paid, done, and void records', () => {
    const records: LedgerRecord[] = [
      makeRecord({
        short_code: 'RD-3001',
        record_type: 'due',
        status: 'open',
        amount_inr: 750,
        party_name: 'Suresh',
        due_at: '2026-12-28T10:00:00.000Z', // overdue
      }),
      makeRecord({
        short_code: 'RD-3002',
        record_type: 'followup',
        status: 'open',
        amount_inr: null,
        party_name: 'Kavita',
        description: 'Follow-up on kashayam',
        due_at: '2026-12-30T12:00:00.000Z', // due today IST
      }),
      makeRecord({
        short_code: 'RD-3003',
        record_type: 'due',
        status: 'open',
        amount_inr: 2000,
        party_name: 'Future Patient',
        due_at: '2027-01-05T05:00:00.000Z', // future -> skip
      }),
      makeRecord({
        short_code: 'RD-3004',
        record_type: 'due',
        status: 'paid',
        amount_inr: 900,
        due_at: '2026-12-29T05:00:00.000Z', // paid -> skip
      }),
      makeRecord({
        short_code: 'RD-3005',
        record_type: 'followup',
        status: 'done',
        due_at: '2026-12-29T05:00:00.000Z', // done -> skip
      }),
      makeRecord({
        short_code: 'RD-3006',
        record_type: 'due',
        status: 'void',
        amount_inr: 500,
        due_at: '2026-12-29T05:00:00.000Z', // void -> skip
      }),
    ];

    const recall = formatDuesRecall('30-12-2026', records, NOW_MORNING);
    expect(recall.text.startsWith('[RD] 🔔')).toBe(true);
    expect(recall.itemsCount).toBe(2);
    expect(recall.text).toContain('RD-3001');
    expect(recall.text).toContain('RD-3002');
    expect(recall.text).not.toContain('RD-3003');
    expect(recall.text).not.toContain('RD-3004');
    expect(recall.text).not.toContain('RD-3005');
    expect(recall.text).not.toContain('RD-3006');
  });
});

describe('Module 2 Dispatcher, Scheduler, Guards & Commands', () => {
  it('idempotency guard sends cron owner_digest ONLY once for same (org_id, job_type, run_date_ist)', async () => {
    const runs: DigestRun[] = [];
    const sent: string[] = [];

    const repoMock = {
      getOrganization: vi.fn().mockResolvedValue(baseOrg),
      getDigestSchedule: vi.fn().mockResolvedValue(baseSchedule),
      listAllDigestSchedules: vi.fn().mockResolvedValue([baseSchedule]),
      getDigestCandidateRecords: vi.fn().mockResolvedValue([]),
      hasCronDigestRun: vi.fn().mockImplementation(async (orgId, jobType, dateIst) => {
        return runs.some(
          (r) =>
            r.org_id === orgId &&
            r.job_type === jobType &&
            r.run_date_ist === dateIst &&
            r.triggered_by === 'cron' &&
            (r.status === 'sent' || r.status === 'skipped_empty')
        );
      }),
      recordDigestRun: vi.fn().mockImplementation(async (input) => {
        const run: DigestRun = {
          id: `run-${runs.length + 1}`,
          ...input,
          sent_message_id: null,
          error_message: null,
          created_at: new Date().toISOString(),
        };
        runs.push(run);
        return run;
      }),
      updateDigestRunSentMessageId: vi.fn().mockResolvedValue(undefined),
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        sent.push(task.text);
        return `BOT-DIG-${sent.length}`;
      },
      logger: silentLogger,
    });

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const dispatcher = new DigestDispatcher({
      repo: repoMock,
      outboundQueue,
      dlqWorker,
      logger: silentLogger,
    });

    const first = await dispatcher.dispatch({
      orgId: baseOrg.id,
      jobType: 'owner_digest',
      triggeredBy: 'cron',
      now: NOW_NIGHT,
    });

    const second = await dispatcher.dispatch({
      orgId: baseOrg.id,
      jobType: 'owner_digest',
      triggeredBy: 'cron',
      now: NOW_NIGHT,
    });

    // Also test scheduler tick at 21:00 IST on the same day
    const scheduler = new DigestScheduler({
      repo: repoMock,
      dispatcher,
      logger: silentLogger,
    });
    const tickCount = await scheduler.tick(NOW_NIGHT);

    await outboundQueue.drain(500);

    expect(first.status).toBe('sent');
    expect(second.status).toBe('already_sent');
    expect(tickCount).toBe(0);
    expect(sent).toHaveLength(1);
    expect(runs).toHaveLength(1);
  });

  it('performs zero sends when org.modules.digests is false', async () => {
    const disabledOrg: Organization = {
      ...baseOrg,
      modules: { ...baseOrg.modules, digests: false },
    };
    const sent: string[] = [];

    const repoMock = {
      getOrganization: vi.fn().mockResolvedValue(disabledOrg),
      listAllDigestSchedules: vi.fn().mockResolvedValue([baseSchedule]),
      getDigestSchedule: vi.fn().mockResolvedValue(baseSchedule),
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        sent.push(task.text);
      },
      logger: silentLogger,
    });

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const dispatcher = new DigestDispatcher({
      repo: repoMock,
      outboundQueue,
      dlqWorker,
      logger: silentLogger,
    });

    const scheduler = new DigestScheduler({
      repo: repoMock,
      dispatcher,
      logger: silentLogger,
    });

    await scheduler.tick(NOW_NIGHT);
    await outboundQueue.drain(500);

    expect(sent).toHaveLength(0);
  });

  it('allows /digest for owner/manager and denies /digest for staff while allowing /roster for staff', async () => {
    const sent: string[] = [];
    const repoMock = {
      getOrganization: vi.fn().mockResolvedValue(baseOrg),
      getDigestSchedule: vi.fn().mockResolvedValue(baseSchedule),
      getDigestCandidateRecords: vi.fn().mockResolvedValue([]),
      recordDigestRun: vi.fn().mockResolvedValue({
        id: 'run-manual-1',
        org_id: baseOrg.id,
        job_type: 'owner_digest',
        run_date_ist: '2026-12-30',
        triggered_by: 'manual_command',
        status: 'sent',
        target_jid: baseOrg.ops_group_jids[0],
        items_count: 0,
        summary_text: 'ok',
        sent_message_id: null,
        error_message: null,
        created_at: new Date().toISOString(),
      }),
      updateDigestRunSentMessageId: vi.fn().mockResolvedValue(undefined),
    } as unknown as SupabaseRepo;

    const outboundQueue = new OutboundQueue({
      minJitterMs: 0,
      maxJitterMs: 0,
      sleepFn: async () => {},
      sendFn: async (task) => {
        sent.push(task.text);
        return 'BOT-CMD-1';
      },
      logger: silentLogger,
    });

    const dlqWorker = new DlqWorker({
      repo: repoMock,
      logger: silentLogger,
      pollIntervalMs: 5000,
      handlers: {},
    });

    const digestDispatcher = new DigestDispatcher({
      repo: repoMock,
      outboundQueue,
      dlqWorker,
      logger: silentLogger,
    });

    const makeEvt = (text: string, sender: StaffMember): ExtractedWhatsAppEvent => ({
      waMessageId: `WA-${text}`,
      chatJid: baseOrg.ops_group_jids[0],
      senderJid: sender.jid!,
      senderPhone: sender.phone_e164,
      isGroup: true,
      fromMe: false,
      messageType: 'text',
      bodyText: text,
      quotedWaMessageId: null,
      quotedText: null,
      reactionEmoji: null,
      targetWaMessageId: null,
      rawPayload: {},
    });

    // 1. Staff tries /digest -> denied
    const staffDigestOk = await handleSlashCommand(
      {
        repo: repoMock,
        outboundQueue,
        botReplyPrefix: '[Rasayani Desk]',
        digestDispatcher,
      },
      {
        org: baseOrg,
        staff: staffUser,
        event: makeEvt('/digest', staffUser),
        parsed: parseSlashCommand('/digest')!,
      }
    );

    // 2. Owner tries /digest -> allowed
    const ownerDigestOk = await handleSlashCommand(
      {
        repo: repoMock,
        outboundQueue,
        botReplyPrefix: '[Rasayani Desk]',
        digestDispatcher,
      },
      {
        org: baseOrg,
        staff: ownerUser,
        event: makeEvt('/digest', ownerUser),
        parsed: parseSlashCommand('/digest')!,
      }
    );

    // 3. Staff tries /roster -> allowed
    const staffRosterOk = await handleSlashCommand(
      {
        repo: repoMock,
        outboundQueue,
        botReplyPrefix: '[Rasayani Desk]',
        digestDispatcher,
      },
      {
        org: baseOrg,
        staff: staffUser,
        event: makeEvt('/roster', staffUser),
        parsed: parseSlashCommand('/roster')!,
      }
    );

    await outboundQueue.drain(500);

    expect(staffDigestOk).toBe(false);
    expect(ownerDigestOk).toBe(true);
    expect(staffRosterOk).toBe(true);
    expect(sent[0]).toBe(
      '[RD] ⚠️ Only Owner/Manager can request the financial digest.'
    );
    expect(sent[1].startsWith('[RD] 🌙')).toBe(true);
    expect(sent[2].startsWith('[RD] ☀️')).toBe(true);
  });

  it('loopGuard ignores [RD] 🌙, [RD] ☀️, and [RD] 🔔 digest messages', () => {
    for (const prefix of ['[RD] 🌙', '[RD] ☀️', '[RD] 🔔']) {
      expect(
        evaluateLoopGuard({
          fromMe: false,
          senderJid: '919000000003@s.whatsapp.net',
          assistantJid: baseOrg.assistant_jid,
          text: `${prefix} Summary...`,
          botReplyPrefix: '[Rasayani Desk]',
        }).shouldIgnore
      ).toBe(true);
    }
  });
});
