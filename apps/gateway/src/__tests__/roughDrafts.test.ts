import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { classifyLogCompleteness } from '@rasayani/shared/roughDrafts';
import type {
  DeskCategoryLog,
  DeskRoughDraft,
  HashtagRoute,
  Organization,
  StaffMember,
} from '@rasayani/shared/types';
import {
  DeskLogDispatcher,
  type DeskLogStore,
} from '../logging/deskLogDispatcher.js';
import {
  RoughDraftService,
  type RoughDraftStore,
} from '../logging/roughDraftService.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue, type OutboundSendTask } from '../whatsapp/outboundQueue.js';

const logger = pino({ level: 'silent' });
const GROUP_JID = '120363000000000001@g.us';

const org: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  assistant_jid: null,
  admin_alert_jid: null,
  owner_group_jid: GROUP_JID,
  ops_group_jids: [GROUP_JID],
  patient_group_jids: [],
  modules: { core: true, ai_brain: true, voice_ocr: false, reminders: true, analytics: false },
  created_at: '2027-01-01T00:00:00Z',
  updated_at: '2027-01-01T00:00:00Z',
};

const staff: StaffMember = {
  id: 'st-1',
  org_id: org.id,
  display_name: 'Kavya',
  phone_e164: '919876543210',
  jid: '919876543210@s.whatsapp.net',
  lid: null,
  role: 'staff',
  is_active: true,
  created_at: '2027-01-01T00:00:00Z',
  updated_at: '2027-01-01T00:00:00Z',
};

function makeEvent(text: string, quotedId: string | null = null): ExtractedWhatsAppEvent {
  return {
    waMessageId: `WA-${Math.random().toString(36).slice(2, 8)}`,
    chatJid: GROUP_JID,
    senderJid: staff.jid!,
    senderPhone: staff.phone_e164,
    isGroup: true,
    fromMe: false,
    messageType: 'text',
    bodyText: text,
    quotedWaMessageId: quotedId,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
  };
}

function makeHarness() {
  let seq = 1;
  const drafts: DeskRoughDraft[] = [];
  const catLogs: DeskCategoryLog[] = [];
  const ledger: Array<{ id: string; short_code: string }> = [];
  const sent: OutboundSendTask[] = [];
  const routes: HashtagRoute[] = [
    {
      id: 'rt-vendor',
      org_id: org.id,
      hashtag: '#vendor',
      aliases: [],
      display_label: 'Vendor Payments',
      target_bucket: 'vendor_payment',
      default_category: 'vendor_payment',
      requires_amount: true,
      requires_party: true,
      requires_approval: true,
      description: null,
      is_active: true,
      is_system: true,
      created_by_staff_id: null,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
    },
    {
      id: 'rt-exp',
      org_id: org.id,
      hashtag: '#expense',
      aliases: [],
      display_label: 'Expenses',
      target_bucket: 'expense',
      default_category: 'clinic_expense',
      requires_amount: true,
      requires_party: false,
      requires_approval: true,
      description: null,
      is_active: true,
      is_system: true,
      created_by_staff_id: null,
      created_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
    },
  ];

  const deskStore: DeskLogStore = {
    async listActiveRoutes() {
      return routes;
    },
    async upsertRoute(input) {
      return { id: 'x', aliases: [], description: null, is_active: true, is_system: false, created_at: '', updated_at: '', ...input };
    },
    async disableRoute() {
      return { ok: true };
    },
    async insertLedgerRecord() {
      const r = { id: `led-${seq++}`, short_code: `RD-${1000 + seq}` };
      ledger.push(r);
      return r;
    },
    async insertDeskCategoryLog(input) {
      const row: DeskCategoryLog = { id: `cat-${seq++}`, log_ref: `DL-${1000 + seq}`, created_at: '', ...input };
      catLogs.push(row);
      return row;
    },
    async insertAssistantNote() {
      return { id: `n-${seq++}` };
    },
  };

  const draftStore: RoughDraftStore = {
    async createDraft(input) {
      const row: DeskRoughDraft = {
        id: `df-${seq++}`,
        draft_ref: `DF-${1000 + seq}`,
        bot_followup_wa_msg_id: null,
        followup_attempts: 1,
        status: 'awaiting_reply',
        filed_target_bucket: null,
        filed_record_ref: null,
        created_at: '2027-01-10T06:00:00.000Z',
        updated_at: '2027-01-10T06:00:00.000Z',
        ...input,
      };
      drafts.push(row);
      return row;
    },
    async attachFollowupMessageId(draftId, botWaMsgId) {
      const d = drafts.find((x) => x.id === draftId);
      if (d) d.bot_followup_wa_msg_id = botWaMsgId;
    },
    async findPendingDraftForReply(input) {
      return (
        drafts.find(
          (d) =>
            d.status === 'awaiting_reply' &&
            ((input.quotedMsgId && d.bot_followup_wa_msg_id === input.quotedMsgId) ||
              (d.group_jid === input.groupJid && d.sender_staff_id === input.senderStaffId))
        ) ?? null
      );
    },
    async markFiled(draftId, targetBucket, recordRef, mergedJson) {
      const d = drafts.find((x) => x.id === draftId);
      if (d) {
        d.status = 'filed';
        d.filed_target_bucket = targetBucket;
        d.filed_record_ref = recordRef;
        d.extracted_json = mergedJson;
      }
    },
    async markInDrafts(draftId, mergedJson, missing) {
      const d = drafts.find((x) => x.id === draftId);
      if (d) {
        d.status = 'in_drafts';
        d.extracted_json = mergedJson;
        d.missing_fields = missing;
      }
    },
    async listOpenDrafts() {
      return drafts.filter((d) => d.status === 'awaiting_reply' || d.status === 'in_drafts');
    },
  };

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    logger,
    sendFn: async (task) => {
      sent.push(task);
      return `BOT-${sent.length}`;
    },
  });

  const dispatcher = new DeskLogDispatcher({ store: deskStore, outboundQueue, botReplyPrefix: '[RD]', logger });
  const service = new RoughDraftService({
    store: draftStore,
    dispatcher,
    outboundQueue,
    botReplyPrefix: '[RD]',
    logger,
    nowFn: () => new Date('2027-01-10T06:00:00.000Z'),
  });

  return { service, drafts, catLogs, ledger, sent, flush: () => new Promise((r) => setTimeout(r, 15)) };
}

describe('Update 12B RoughDraftService (offline)', () => {
  it('captures "paid 1200", asks 1-line follow-up, and auto-files on reply', async () => {
    const h = makeHarness();
    const comp = classifyLogCompleteness({ rawText: 'paid 1200', matchedRoute: null });
    expect(comp.status).toBe('needs_clarification');

    const draft = await h.service.captureRoughDraftAndAsk({
      org,
      staff,
      event: makeEvent('paid 1200'),
      rawText: 'paid 1200',
      completeness: comp,
    });
    await h.flush();
    expect(draft.status).toBe('awaiting_reply');
    expect(h.sent[0].text).toContain(draft.draft_ref);

    const resolved = await h.service.tryResolvePendingFollowup({
      org,
      staff,
      event: makeEvent('Sharma Herbs #vendor', draft.bot_followup_wa_msg_id),
    });
    await h.flush();
    expect(resolved).toBe(true);
    expect(h.drafts[0].status).toBe('filed');
    expect(h.drafts[0].filed_target_bucket).toBe('vendor_payment');
    expect(h.sent[1].text).toContain('Filed');
  });

  it('enforces max-1-followup cap when reply is still ambiguous', async () => {
    const h = makeHarness();
    const comp = classifyLogCompleteness({ rawText: '#vendor', matchedRoute: null, unknownHashtags: ['#vendor'] });
    await h.service.captureRoughDraftAndAsk({
      org,
      staff,
      event: makeEvent('#vendor'),
      rawText: '#vendor',
      completeness: comp,
    });
    await h.flush();

    const resolved = await h.service.tryResolvePendingFollowup({
      org,
      staff,
      event: makeEvent('not sure'),
    });
    await h.flush();
    expect(resolved).toBe(true);
    expect(h.drafts[0].status).toBe('in_drafts');
  });
});
