import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { Organization, StaffMember } from '@rasayani/shared/types';
import { loadConfig, type GatewayConfig } from '../config.js';
import type { SupabaseRepo } from '../db/supabase.js';
import { InboxSync, type InboxSyncStore } from '../inbox/inboxSync.js';
import type { RoughDraftService } from '../logging/roughDraftService.js';
import type { DlqWorker } from '../reliability/dlqWorker.js';
import { IngressRouter } from '../router/index.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import type { OutboundQueue } from '../whatsapp/outboundQueue.js';
import {
  evaluatePrivacyAllowlist,
  parseCsvJids,
  resolveAllowedClinicGroupJids,
} from '../whatsapp/privacyAllowlist.js';

const CLINIC_GROUP = '120363111111111111@g.us';
const PERSONAL_GROUP = '120363999999999999@g.us';
const OWNER_GROUP = '120363222222222222@g.us';
const PATIENT_GROUP = '120363333333333333@g.us';

const BASE_ORG: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda, Hyderabad',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  ops_group_jids: [CLINIC_GROUP],
  patient_group_jids: [PATIENT_GROUP],
  owner_group_jid: OWNER_GROUP,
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

const BASE_CONFIG: GatewayConfig = {
  supabaseUrl: 'https://example.supabase.co',
  supabaseServiceRoleKey: 'test-service-role',
  orgId: 'org_rasayani_hyd',
  timezone: 'Asia/Kolkata',
  waAuthDir: './.baileys_auth',
  logLevel: 'silent',
  botReplyPrefix: '[RD]',
  disconnectAlertMs: 60_000,
  dlqPollIntervalMs: 5_000,
  queueMinJitterMs: 1500,
  queueMaxJitterMs: 3000,
  adminAlertWebhookUrl: null,
  geminiApiKey: null,
  geminiModel: 'gemini-2.5-flash',
  allowedGroupJids: [CLINIC_GROUP],
  allowPersonalDms: false,
};

function makeEvent(overrides: Partial<ExtractedWhatsAppEvent>): ExtractedWhatsAppEvent {
  return {
    waMessageId: 'WA_PRIV_1',
    chatJid: PERSONAL_GROUP,
    senderJid: '919876543210@s.whatsapp.net',
    senderPhone: '919876543210',
    isGroup: true,
    fromMe: false,
    messageType: 'text',
    bodyText: 'Personal family dinner tonight?',
    quotedWaMessageId: null,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
    ...overrides,
  };
}

describe('Strict Clinic-Only Privacy Allowlist', () => {
  const logger = pino({ level: 'silent' });

  it('parses CSV JIDs and defaults loadConfig to allowPersonalDms=false', () => {
    expect(parseCsvJids(` ${CLINIC_GROUP}, ,${OWNER_GROUP}, ${CLINIC_GROUP} `)).toEqual([
      CLINIC_GROUP,
      OWNER_GROUP,
    ]);

    const cfg = loadConfig({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'dummy-key',
      WHATSAPP_ALLOWED_GROUP_JIDS: `${CLINIC_GROUP}, ${OWNER_GROUP}`,
    });
    expect(cfg.allowedGroupJids).toEqual([CLINIC_GROUP, OWNER_GROUP]);
    expect(cfg.allowPersonalDms).toBe(false);

    const cfgDmsOn = loadConfig({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'dummy-key',
      ALLOW_PERSONAL_DMS: 'true',
    });
    expect(cfgDmsOn.allowPersonalDms).toBe(true);
    expect(cfgDmsOn.allowedGroupJids).toEqual([]);
  });

  it('resolves explicit env allowlist over org DB groups, or falls back to org DB groups', () => {
    const explicit = resolveAllowedClinicGroupJids([CLINIC_GROUP], BASE_ORG);
    expect([...explicit]).toEqual([CLINIC_GROUP]);

    const fromOrg = resolveAllowedClinicGroupJids([], BASE_ORG);
    expect(fromOrg.has(CLINIC_GROUP)).toBe(true);
    expect(fromOrg.has(OWNER_GROUP)).toBe(true);
    expect(fromOrg.has(PATIENT_GROUP)).toBe(true);
    expect(fromOrg.has(PERSONAL_GROUP)).toBe(false);
  });

  it('fails closed on non-whitelisted groups, empty group allowlist, and personal DMs', () => {
    expect(
      evaluatePrivacyAllowlist({
        chatJid: PERSONAL_GROUP,
        isGroup: true,
        allowedGroupJids: new Set(),
        allowPersonalDms: true,
      })
    ).toEqual({ allowed: false, reason: 'blocked_empty_group_allowlist' });

    expect(
      evaluatePrivacyAllowlist({
        chatJid: PERSONAL_GROUP,
        isGroup: true,
        allowedGroupJids: new Set([CLINIC_GROUP]),
        allowPersonalDms: true,
      })
    ).toEqual({ allowed: false, reason: 'blocked_non_clinic_group' });

    expect(
      evaluatePrivacyAllowlist({
        chatJid: '919111111111@s.whatsapp.net',
        isGroup: false,
        allowedGroupJids: new Set([CLINIC_GROUP]),
        allowPersonalDms: false,
        isAuthorizedStaff: false,
        isRegisteredPatient: false,
      })
    ).toEqual({ allowed: false, reason: 'blocked_personal_dm' });

    expect(
      evaluatePrivacyAllowlist({
        chatJid: '919111111111@s.whatsapp.net',
        isGroup: false,
        allowedGroupJids: new Set([CLINIC_GROUP]),
        allowPersonalDms: false,
        isAuthorizedStaff: true,
      })
    ).toEqual({ allowed: true, reason: 'allowed_registered_staff_dm' });

    expect(
      evaluatePrivacyAllowlist({
        chatJid: '919222222222@s.whatsapp.net',
        isGroup: false,
        allowedGroupJids: new Set([CLINIC_GROUP]),
        allowPersonalDms: false,
        isRegisteredPatient: true,
      })
    ).toEqual({ allowed: true, reason: 'allowed_registered_patient_dm' });
  });

  it('drops non-whitelisted personal groups and personal DMs BEFORE insertRawMessage, inboxSync, and RoughDraftService', async () => {
    const insertRawMessage = vi.fn();
    const syncInboundMessage = vi.fn();
    const captureRoughDraftAndAsk = vi.fn();
    const getStaffMember = vi.fn(async () => null as StaffMember | null);

    const repo = {
      getOrganization: async () => BASE_ORG,
      getStaffMember,
      insertRawMessage,
      updateRawMessageStatus: vi.fn(async () => undefined),
      getTodayLedgerRecords: vi.fn(async () => []),
      listRecordsForRange: vi.fn(async () => []),
      getTodaySummary: vi.fn(async () => ({
        paidTotal: 0,
        paidCount: 0,
        openDueTotal: 0,
        openDueCount: 0,
        bookingsCount: 0,
      })),
    } as unknown as SupabaseRepo;

    const router = new IngressRouter({
      config: BASE_CONFIG,
      repo,
      outboundQueue: { enqueue: vi.fn() } as unknown as OutboundQueue,
      dlqWorker: { enqueue: vi.fn() } as unknown as DlqWorker,
      inboxSync: { syncInboundMessage } as unknown as InboxSync,
      roughDraftService: { captureRoughDraftAndAsk } as unknown as RoughDraftService,
      isRegisteredPatient: async () => false,
      logger,
    });

    // 1. Personal non-clinic group message
    await router.routeExtractedEvent(makeEvent({ chatJid: PERSONAL_GROUP, isGroup: true }));
    expect(insertRawMessage).not.toHaveBeenCalled();
    expect(syncInboundMessage).not.toHaveBeenCalled();
    expect(captureRoughDraftAndAsk).not.toHaveBeenCalled();
    expect(getStaffMember).not.toHaveBeenCalled();

    // 2. Personal non-staff/non-patient DM with ALLOW_PERSONAL_DMS=false
    await router.routeExtractedEvent(
      makeEvent({
        waMessageId: 'WA_PRIV_2',
        chatJid: '919555555555@s.whatsapp.net',
        senderJid: '919555555555@s.whatsapp.net',
        senderPhone: '919555555555',
        isGroup: false,
        bodyText: 'Hey mom call me later',
      })
    );
    expect(insertRawMessage).not.toHaveBeenCalled();
    expect(syncInboundMessage).not.toHaveBeenCalled();
    expect(captureRoughDraftAndAsk).not.toHaveBeenCalled();
  });

  it('allows whitelisted clinic group messages through to insertRawMessage and inboxSync', async () => {
    const insertRawMessage = vi.fn(async () => ({
      row: { id: 'raw-1', processing_status: 'received' },
      duplicate: false,
    }));
    const syncInboundMessage = vi.fn(async () => ({
      optedOut: false,
      assignedStaffId: null,
    }));

    const repo = {
      getOrganization: async () => BASE_ORG,
      getStaffMember: async () => ({
        id: 'staff-1',
        org_id: BASE_ORG.id,
        display_name: 'Owner',
        role: 'owner',
        phone_e164: '919876543210',
        is_active: true,
      }),
      insertRawMessage,
      updateRawMessageStatus: vi.fn(async () => undefined),
      getTodayLedgerRecords: vi.fn(async () => []),
      listRecordsForRange: vi.fn(async () => []),
      getTodaySummary: vi.fn(async () => ({
        paidTotal: 0,
        paidCount: 0,
        openDueTotal: 0,
        openDueCount: 0,
        bookingsCount: 0,
      })),
    } as unknown as SupabaseRepo;

    const router = new IngressRouter({
      config: BASE_CONFIG,
      repo,
      outboundQueue: { enqueue: vi.fn() } as unknown as OutboundQueue,
      dlqWorker: { enqueue: vi.fn() } as unknown as DlqWorker,
      inboxSync: { syncInboundMessage } as unknown as InboxSync,
      logger,
    });

    await router.routeExtractedEvent(
      makeEvent({
        waMessageId: 'WA_CLINIC_1',
        chatJid: CLINIC_GROUP,
        isGroup: true,
        bodyText: '/today',
      })
    );

    expect(insertRawMessage).toHaveBeenCalledTimes(1);
    expect(syncInboundMessage).toHaveBeenCalledTimes(1);
  });

  it('blocks InboxSync.syncInboundMessage directly via defense-in-depth allowlistCheck', async () => {
    const upsertThread = vi.fn();
    const getThreadByChat = vi.fn();
    const markContactOptedOut = vi.fn();

    const store: InboxSyncStore = {
      getThreadByChat,
      upsertThread,
      listAgents: async () => [],
      markContactOptedOut,
    };

    const sync = new InboxSync(
      store,
      logger,
      () => new Date(),
      (evt) => evt.chatJid === CLINIC_GROUP
    );

    const res = await sync.syncInboundMessage(
      BASE_ORG.id,
      makeEvent({ chatJid: PERSONAL_GROUP, bodyText: 'STOP' })
    );

    expect(res.dropped).toBe(true);
    expect(getThreadByChat).not.toHaveBeenCalled();
    expect(upsertThread).not.toHaveBeenCalled();
    expect(markContactOptedOut).not.toHaveBeenCalled();
  });
});
