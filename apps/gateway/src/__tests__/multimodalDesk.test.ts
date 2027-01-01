import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type {
  DeskCategoryLog,
  DeskMediaLog,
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
  MultimodalDeskPipeline,
  type DeskMediaLogStore,
} from '../logging/multimodalDeskPipeline.js';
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
  modules: { core: true, ai_brain: true, voice_ocr: true, reminders: true, analytics: false },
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

function makeHarness() {
  let seq = 1;
  const mediaLogs: DeskMediaLog[] = [];
  const drafts: DeskRoughDraft[] = [];
  const catLogs: DeskCategoryLog[] = [];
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
      id: 'rt-therapy',
      org_id: org.id,
      hashtag: '#therapy',
      aliases: [],
      display_label: 'Therapy Logs',
      target_bucket: 'therapy',
      default_category: 'panchakarma',
      requires_amount: false,
      requires_party: false,
      requires_approval: false,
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
      return { id: `led-${seq++}`, short_code: `RD-${1000 + seq}` };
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
        created_at: '',
        updated_at: '',
        ...input,
      };
      drafts.push(row);
      return row;
    },
    async attachFollowupMessageId() {},
    async findPendingDraftForReply() {
      return null;
    },
    async markFiled() {},
    async markInDrafts() {},
    async listOpenDrafts() {
      return drafts;
    },
  };

  const mediaStore: DeskMediaLogStore = {
    async insertMediaLog(input) {
      const row: DeskMediaLog = {
        id: `ml-${seq++}`,
        media_ref: `ML-${1000 + seq}`,
        created_at: '2027-01-10T06:00:00Z',
        ...input,
      };
      mediaLogs.push(row);
      return row;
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
  const roughDrafts = new RoughDraftService({ store: draftStore, dispatcher, outboundQueue, botReplyPrefix: '[RD]', logger });

  const makePipeline = (ocrConfidence: number) =>
    new MultimodalDeskPipeline({
      store: mediaStore,
      dispatcher,
      roughDrafts,
      outboundQueue,
      botReplyPrefix: '[RD]',
      logger,
      adapters: {
        downloadMediaFn: async (evt) => ({
          buffer: Buffer.from('fake-media'),
          mimeType: evt.messageType === 'audio' ? 'audio/ogg' : 'image/jpeg',
        }),
        extractOcrFn: async () => ({
          ocr_text: 'Sharma Herbs Bill Rs 3500',
          suggested_hashtag: '#vendor',
          confidence: ocrConfidence,
          amount_inr: 3500,
          party_name: 'Sharma Herbs',
          invoice_no: 'INV-42',
          date_text: '2027-01-10',
          line_items: ['Ashwagandha 1kg'],
          summary: 'Sharma Herbs ₹3,500',
          detected_language: 'en',
          missing_fields: [],
        }),
        transcribeAudioFn: async () => ({
          transcript: 'hashtag therapy, Rajesh ji ka abhyangam complete ho gaya',
          detectedLanguage: 'hinglish',
          confidence: 0.92,
        }),
      },
    });

  return { makePipeline, mediaLogs, drafts, catLogs, sent, flush: () => new Promise((r) => setTimeout(r, 15)) };
}

function makeMediaEvent(type: 'image' | 'audio', caption: string | null): ExtractedWhatsAppEvent {
  return {
    waMessageId: `WA-${Math.random().toString(36).slice(2, 8)}`,
    chatJid: GROUP_JID,
    senderJid: staff.jid!,
    senderPhone: staff.phone_e164,
    isGroup: true,
    fromMe: false,
    messageType: type,
    bodyText: caption,
    quotedWaMessageId: null,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
  };
}

describe('Update 12C MultimodalDeskPipeline (offline)', () => {
  it('auto-files clear vendor bill photo with #vendor caption', async () => {
    const h = makeHarness();
    const pipeline = h.makePipeline(0.93);
    const log = await pipeline.handleDeskPhotoOrPdf({
      org,
      staff,
      event: makeMediaEvent('image', '#vendor bill'),
    });
    await h.flush();
    expect(log).not.toBeNull();
    expect(log!.routing_outcome).toBe('pending_approval'); // staff requires owner OK
    expect(h.catLogs[0].party_name).toBe('Sharma Herbs');
    expect(h.sent[0].text).toContain('OCR Logged');
  });

  it('routes blurry receipt photo to Rough Drafts (DF-xxxx) with 1-line follow-up', async () => {
    const h = makeHarness();
    const pipeline = h.makePipeline(0.45);
    const log = await pipeline.handleDeskPhotoOrPdf({
      org,
      staff,
      event: makeMediaEvent('image', '#vendor'),
    });
    await h.flush();
    expect(log!.routing_outcome).toBe('rough_draft');
    expect(h.drafts).toHaveLength(1);
    expect(h.sent[0].text).toContain(h.drafts[0].draft_ref);
  });

  it('transcribes Hinglish voice note and routes spoken hashtag to Therapy Logs', async () => {
    const h = makeHarness();
    const pipeline = h.makePipeline(0.9);
    const log = await pipeline.handleDeskVoiceNote({
      org,
      staff,
      event: makeMediaEvent('audio', null),
    });
    await h.flush();
    expect(log!.modality).toBe('voice_note');
    expect(log!.routing_outcome).toBe('auto_filed');
    expect(log!.detected_hashtag).toBe('#therapy');
    expect(h.sent[0].text).toContain('Voice Logged');
  });
});
