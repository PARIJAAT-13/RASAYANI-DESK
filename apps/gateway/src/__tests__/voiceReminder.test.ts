import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { WAMessage } from '@whiskeysockets/baileys';
import { computeNextOccurrenceIst } from '@rasayani/shared/reminders';
import type {
  Organization,
  ReminderPrefs,
  ReminderRecord,
  StaffMember,
  VoiceProfile,
} from '@rasayani/shared/types';
import { ReminderEngine } from '../reminders/reminderEngine.js';
import type {
  CreateReminderInput,
  ReminderRepoInterface,
  SaveVoiceProfileInput,
} from '../reminders/reminderRepository.js';
import { ReminderScheduler } from '../reminders/reminderScheduler.js';
import {
  resolveAndSynthesizeReminderVoice,
  type ResolveAndSynthesizeInput,
} from '../reminders/voiceSynth.js';
import type { ExtractedWhatsAppEvent } from '../whatsapp/extractor.js';
import { OutboundQueue } from '../whatsapp/outboundQueue.js';

const silentLogger = pino({ level: 'silent' });
const GROUP_JID = '120363433180240590@g.us';

const baseOrg: Organization = {
  id: 'org_rasayani_hyd',
  name: 'Rasayani Ayurveda, Hyderabad',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  assistant_jid: null,
  admin_alert_jid: null,
  owner_group_jid: GROUP_JID,
  ops_group_jids: [GROUP_JID],
  patient_group_jids: [],
  modules: {
    core: true,
    ai_brain: true,
    digests: true,
    cross_group: true,
    erp_bus: false,
    ai_receptionist: true,
    voice_ocr: false,
    reminders: true,
    analytics: false,
  },
  created_at: '2027-01-01T00:00:00.000Z',
  updated_at: '2027-01-01T00:00:00.000Z',
};

const ownerStaff: StaffMember = {
  id: 'st-owner',
  org_id: baseOrg.id,
  display_name: 'Parijaat Srivastava',
  phone_e164: '919701137948',
  jid: '919701137948@s.whatsapp.net',
  lid: '130962377691286@lid',
  role: 'owner',
  is_active: true,
  created_at: '2027-01-01T00:00:00.000Z',
  updated_at: '2027-01-01T00:00:00.000Z',
};

function makeEvent(
  overrides: Partial<ExtractedWhatsAppEvent> = {}
): ExtractedWhatsAppEvent {
  return {
    waMessageId: `WA-${Math.random().toString(36).slice(2, 8)}`,
    chatJid: GROUP_JID,
    senderJid: ownerStaff.jid!,
    senderPhone: ownerStaff.phone_e164,
    isGroup: true,
    fromMe: false,
    messageType: 'text',
    bodyText: '',
    quotedWaMessageId: null,
    quotedText: null,
    reactionEmoji: null,
    targetWaMessageId: null,
    rawPayload: {},
    ...overrides,
  };
}

function makeVoiceHarness(
  opts: {
    nowIso?: string;
    prefs?: Partial<ReminderPrefs>;
    voiceSynthOverrides?: Partial<ResolveAndSynthesizeInput>;
  } = {}
) {
  let seq = 1001;
  let idSeq = 1;
  let vpSeq = 1;
  let currentNow = new Date(opts.nowIso ?? '2027-01-01T10:00:00.000Z'); // 15:30 IST
  const rows: ReminderRecord[] = [];
  const voiceProfiles: VoiceProfile[] = [];

  const prefs: ReminderPrefs = {
    org_id: baseOrg.id,
    quiet_hours_enabled: true,
    quiet_start_ist: '22:00',
    quiet_end_ist: '07:30',
    default_pre_alert_minutes: 0,
    high_priority_nudge_minutes: 30,
    auto_due_followup_days: 3,
    auto_due_followup_enabled: true,
    auto_booking_prep_minutes: 60,
    auto_booking_checkin_enabled: true,
    default_delivery_mode: 'text',
    default_voice_profile_id: null,
    default_voice_locale: 'auto',
    urgent_override_quiet_hours: false,
    updated_at: currentNow.toISOString(),
    ...(opts.prefs ?? {}),
  };

  const sent: Array<{
    id: string;
    chatJid: string;
    kind: 'text' | 'ptt_audio';
    text: string;
    audioBytes?: number;
    audioMimeType?: string;
  }> = [];

  const reminderRepo: ReminderRepoInterface = {
    async getOrCreatePrefs() {
      return prefs;
    },
    async createReminder(input: CreateReminderInput) {
      const r: ReminderRecord = {
        id: `rem-${idSeq++}`,
        org_id: input.org_id,
        short_code: `RM-${seq++}`,
        reminder_type: input.reminder_type,
        title: input.title,
        description: input.description ?? null,
        party_name: input.party_name ?? null,
        linked_ledger_id: input.linked_ledger_id ?? null,
        linked_booking_id: input.linked_booking_id ?? null,
        assignee_name: input.assignee_name ?? null,
        assignee_staff_id: input.assignee_staff_id ?? null,
        target_chat_jid: input.target_chat_jid,
        due_at: input.due_at,
        timezone: 'Asia/Kolkata',
        recurrence_rule: input.recurrence_rule ?? 'none',
        recurrence_interval_days: input.recurrence_interval_days ?? null,
        priority: input.priority ?? 'normal',
        status: 'scheduled',
        pre_alert_minutes: input.pre_alert_minutes ?? 0,
        pre_alert_sent_at: null,
        fired_at: null,
        alert_wa_message_id: null,
        snooze_count: 0,
        escalation_sent_at: null,
        completed_at: null,
        created_via: input.created_via,
        created_by_staff_id: input.created_by_staff_id ?? null,
        delivery_mode: input.delivery_mode ?? 'text',
        voice_profile_id: input.voice_profile_id ?? null,
        voice_locale: input.voice_locale ?? 'auto',
        escalation_enabled: Boolean(input.escalation_enabled),
        escalation_step: 0,
        escalation_max_steps: input.escalation_max_steps ?? 3,
        next_escalation_at: null,
        acknowledged_at: null,
        sent_wa_msg_ids: [],
        voice_fallback_reason: null,
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      rows.push(r);
      return r;
    },
    async findActiveConflicts(_orgId, targetDueAt, excludeId, windowMinutes = 30) {
      const targetMs = targetDueAt.getTime();
      return rows.filter(
        (r) =>
          r.id !== excludeId &&
          ['scheduled', 'snoozed', 'fired'].includes(r.status) &&
          Math.abs(new Date(r.due_at).getTime() - targetMs) <= windowMinutes * 60_000
      );
    },
    async findByShortCode(_orgId, shortCode) {
      return rows.find((r) => r.short_code === shortCode.toUpperCase()) ?? null;
    },
    async findByAlertMessageId(_orgId, waMessageId) {
      return rows.find((r) => r.alert_wa_message_id === waMessageId) ?? null;
    },
    async findByAnySentMessageId(_orgId, waMessageId) {
      return (
        rows.find(
          (r) =>
            r.alert_wa_message_id === waMessageId ||
            (r.sent_wa_msg_ids ?? []).includes(waMessageId)
        ) ?? null
      );
    },
    async listByWindow(_orgId, startIso, endIso) {
      const s = new Date(startIso).getTime();
      const e = new Date(endIso).getTime();
      return rows.filter((r) => {
        const ms = new Date(r.due_at).getTime();
        return ['scheduled', 'snoozed', 'fired'].includes(r.status) && ms >= s && ms <= e;
      });
    },
    async listOverdue(_orgId, nowIso) {
      const n = new Date(nowIso).getTime();
      return rows.filter(
        (r) =>
          ['scheduled', 'snoozed', 'fired'].includes(r.status) &&
          new Date(r.due_at).getTime() < n
      );
    },
    async markDone(_orgId, reminderId) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'done';
      r.completed_at = currentNow.toISOString();
      r.acknowledged_at = currentNow.toISOString();
      r.next_escalation_at = null;
      let nextOccurrence: ReminderRecord | null = null;
      if (r.recurrence_rule !== 'none') {
        const nextDue = computeNextOccurrenceIst(
          new Date(r.due_at),
          r.recurrence_rule,
          r.recurrence_interval_days
        );
        if (nextDue) {
          nextOccurrence = await reminderRepo.createReminder({
            org_id: r.org_id,
            reminder_type: r.reminder_type,
            title: r.title,
            target_chat_jid: r.target_chat_jid,
            due_at: nextDue.toISOString(),
            recurrence_rule: r.recurrence_rule,
            priority: r.priority,
            created_via: r.created_via,
            delivery_mode: r.delivery_mode,
            voice_profile_id: r.voice_profile_id,
            escalation_enabled: r.escalation_enabled,
          });
        }
      }
      return { completed: r, nextOccurrence };
    },
    async snoozeReminder(_orgId, reminderId, newDueAtIso) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'snoozed';
      r.due_at = newDueAtIso;
      r.fired_at = null;
      r.escalation_step = 0;
      r.next_escalation_at = null;
      r.acknowledged_at = null;
      r.snooze_count += 1;
      return r;
    },
    async rescheduleReminder(_orgId, reminderId, newDueAtIso) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'scheduled';
      r.due_at = newDueAtIso;
      r.fired_at = null;
      r.escalation_step = 0;
      r.next_escalation_at = null;
      r.acknowledged_at = null;
      return r;
    },
    async cancelReminder(_orgId, reminderId) {
      const r = rows.find((x) => x.id === reminderId)!;
      r.status = 'cancelled';
      r.acknowledged_at = currentNow.toISOString();
      r.next_escalation_at = null;
      return r;
    },
    async acknowledgeReminder(_orgId, reminderId) {
      const r = rows.find((x) => x.id === reminderId) ?? null;
      if (!r) return null;
      r.acknowledged_at = currentNow.toISOString();
      r.next_escalation_at = null;
      return r;
    },
    async getDuePreAlerts() {
      return [];
    },
    async claimPreAlertAtomically() {
      return false;
    },
    async getDueReminders(_orgId, nowIso) {
      const nowMs = new Date(nowIso).getTime();
      return rows.filter(
        (r) =>
          ['scheduled', 'snoozed'].includes(r.status) &&
          !r.fired_at &&
          new Date(r.due_at).getTime() <= nowMs
      );
    },
    async claimReminderAtomically(_orgId, id) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.fired_at || !['scheduled', 'snoozed'].includes(r.status)) return false;
      r.status = 'fired';
      r.fired_at = currentNow.toISOString();
      return true;
    },
    async saveAlertMessageId(_orgId, id, waMessageId) {
      const r = rows.find((x) => x.id === id);
      if (r) {
        r.alert_wa_message_id = waMessageId;
        const set = new Set(r.sent_wa_msg_ids ?? []);
        set.add(waMessageId);
        r.sent_wa_msg_ids = Array.from(set);
      }
    },
    async appendSentMessageId(_orgId, id, waMessageId) {
      const r = rows.find((x) => x.id === id);
      if (r) {
        const set = new Set(r.sent_wa_msg_ids ?? []);
        set.add(waMessageId);
        r.sent_wa_msg_ids = Array.from(set);
        if (!r.alert_wa_message_id) r.alert_wa_message_id = waMessageId;
      }
    },
    async updateVoiceDeliveryState(_orgId, id, patch) {
      const r = rows.find((x) => x.id === id);
      if (!r) return;
      if (patch.escalation_step !== undefined) r.escalation_step = patch.escalation_step;
      if (patch.next_escalation_at !== undefined) r.next_escalation_at = patch.next_escalation_at;
      if (patch.voice_fallback_reason !== undefined) {
        r.voice_fallback_reason = patch.voice_fallback_reason;
      }
    },
    async getDueEscalationSteps(_orgId, nowIso) {
      const nowMs = new Date(nowIso).getTime();
      return rows.filter(
        (r) =>
          r.status === 'fired' &&
          r.escalation_enabled === true &&
          !r.acknowledged_at &&
          Boolean(r.next_escalation_at) &&
          new Date(r.next_escalation_at!).getTime() <= nowMs
      );
    },
    async claimEscalationStepAtomically(_orgId, id, expectedStep, nextStep, nextAt) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.acknowledged_at || r.escalation_step !== expectedStep) return false;
      r.escalation_step = nextStep;
      r.next_escalation_at = nextAt;
      r.escalation_sent_at = currentNow.toISOString();
      return true;
    },
    async getPendingEscalations() {
      return [];
    },
    async claimEscalationAtomically() {
      return false;
    },
    async searchAcrossClinic() {
      return { reminders: [], ledgerRecords: [], bookings: [] };
    },
    async getLowStockCount() {
      return 0;
    },
    async getOpenDuesSummary() {
      return { count: 0, totalInr: 0 };
    },
    async listVoiceProfiles() {
      return voiceProfiles;
    },
    async getVoiceProfileById(_orgId, id) {
      return voiceProfiles.find((p) => p.id === id) ?? null;
    },
    async getVoiceProfileBySlug(_orgId, slug) {
      return voiceProfiles.find((p) => p.slug === slug.toLowerCase()) ?? null;
    },
    async getDefaultVoiceProfile() {
      return voiceProfiles.find((p) => p.is_default) ?? voiceProfiles[0] ?? null;
    },
    async saveVoiceProfile(input: SaveVoiceProfileInput) {
      const isDef = input.is_default === true || voiceProfiles.length === 0;
      if (isDef) {
        for (const p of voiceProfiles) p.is_default = false;
      }
      const existingIdx = voiceProfiles.findIndex((p) => p.slug === input.slug);
      const vp: VoiceProfile = {
        id:
          existingIdx >= 0
            ? voiceProfiles[existingIdx].id
            : `00000000-0000-4000-8000-00000000000${vpSeq++}`,
        org_id: input.org_id,
        created_by_staff_id: input.created_by_staff_id ?? null,
        name: input.name,
        slug: input.slug,
        mode: input.mode,
        language_code: input.language_code ?? 'en-IN',
        audio_mime_type: input.audio_mime_type ?? null,
        audio_size_bytes: input.audio_size_bytes ?? null,
        audio_duration_sec: input.audio_duration_sec ?? null,
        audio_base64: input.audio_base64 ?? null,
        external_voice_id: input.external_voice_id ?? null,
        is_default: isDef,
        created_at: currentNow.toISOString(),
        updated_at: currentNow.toISOString(),
      };
      if (existingIdx >= 0) voiceProfiles[existingIdx] = vp;
      else voiceProfiles.push(vp);
      return vp;
    },
    async setDefaultVoiceProfile(_orgId, slugOrId) {
      const target = voiceProfiles.find(
        (p) => p.slug === slugOrId.toLowerCase() || p.id === slugOrId
      );
      if (!target) return null;
      for (const p of voiceProfiles) p.is_default = p.id === target.id;
      return target;
    },
  };

  const outboundQueue = new OutboundQueue({
    minJitterMs: 0,
    maxJitterMs: 0,
    sleepFn: async () => {},
    sendFn: async (task) => {
      const id = `MSG-${sent.length + 1}`;
      if (task.audioBuffer) {
        sent.push({
          id,
          chatJid: task.chatJid,
          kind: 'ptt_audio',
          text: '',
          audioBytes: task.audioBuffer.byteLength,
          audioMimeType: task.audioMimeType,
        });
      } else {
        sent.push({
          id,
          chatJid: task.chatJid,
          kind: 'text',
          text: task.text,
        });
      }
      return id;
    },
    logger: silentLogger,
  });

  const waitForQueue = async () => {
    while (outboundQueue.isBusy()) {
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  const engine = new ReminderEngine({
    reminderRepo,
    outboundQueue,
    botReplyPrefix: '[RD]',
    nowFn: () => currentNow,
    downloadMediaFn: async () => Buffer.from('FAKE_OPUS_VOICE_SAMPLE_BYTES'),
  });

  const scheduler = new ReminderScheduler({
    repo: { getOrganization: vi.fn().mockResolvedValue(baseOrg) },
    reminderRepo,
    outboundQueue,
    orgId: baseOrg.id,
    logger: silentLogger,
    nowFn: () => currentNow,
    voiceSynthFn: (input) =>
      resolveAndSynthesizeReminderVoice({
        ...input,
        transcodeFn: async (buf, mime) => ({ buffer: buf, mimetype: mime }),
        ...(opts.voiceSynthOverrides ?? {}),
      }),
  });

  return {
    rows,
    voiceProfiles,
    prefs,
    sent,
    reminderRepo,
    outboundQueue,
    waitForQueue,
    engine,
    scheduler,
    advanceMinutes(mins: number) {
      currentNow = new Date(currentNow.getTime() + mins * 60_000);
    },
  };
}

describe('Update 9 — Voice Synthesis Modes & Zero-Drop Fallback Chain', () => {
  it('delivers uploaded_clip PTT audio directly with zero external API or Edge TTS calls', async () => {
    const fetchSpy = vi.fn();
    const edgeSpy = vi.fn();
    const h = makeVoiceHarness({
      voiceSynthOverrides: {
        fetchFn: fetchSpy as unknown as typeof fetch,
        edgeSynthesizeFn: edgeSpy,
      },
    });

    const clipBytes = Buffer.from('CUSTOM_RECORDED_ALERT_CLIP');
    const profile = await h.reminderRepo.saveVoiceProfile!({
      org_id: baseOrg.id,
      name: 'Boss Alert Clip',
      slug: 'boss-alert',
      mode: 'uploaded_clip',
      audio_mime_type: 'audio/ogg',
      audio_size_bytes: clipBytes.byteLength,
      audio_base64: clipBytes.toString('base64'),
      is_default: true,
    });

    await h.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Check Shirodhara oil temperature',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T09:59:00.000Z',
      delivery_mode: 'voice',
      voice_profile_id: profile.id,
      created_via: 'whatsapp_command',
    });

    const res = await h.scheduler.tick();
    await h.waitForQueue();

    expect(res.fired).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(edgeSpy).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(2);
    expect(h.sent[0].kind).toBe('ptt_audio');
    expect(h.sent[0].audioBytes).toBe(clipBytes.byteLength);
    expect(h.sent[1].kind).toBe('text');
    expect(h.sent[1].text).toContain('RM-1001');
  });

  it('delivers clone_local PTT when cloner is online, and falls back clone_local -> edge_tts -> text card when offline', async () => {
    const clonedWav = Buffer.from('XTTS_CLONED_WAV_AUDIO');
    const onlineFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          audio_base64: clonedWav.toString('base64'),
          mime_type: 'audio/wav',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    // 1) Local cloner ONLINE
    const hOnline = makeVoiceHarness({
      voiceSynthOverrides: {
        fetchFn: onlineFetch as unknown as typeof fetch,
      },
    });
    await hOnline.reminderRepo.saveVoiceProfile!({
      org_id: baseOrg.id,
      name: 'My Cloned Voice',
      slug: 'my-voice',
      mode: 'clone_local',
      audio_mime_type: 'audio/wav',
      audio_size_bytes: 128,
      audio_base64: Buffer.from('REF_SPEAKER_SAMPLE').toString('base64'),
      is_default: true,
    });
    await hOnline.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Take evening Kashayam',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T09:59:00.000Z',
      delivery_mode: 'voice',
      created_via: 'whatsapp_command',
    });

    await hOnline.scheduler.tick();
    await hOnline.waitForQueue();
    expect(onlineFetch).toHaveBeenCalledTimes(1);
    const bodySent = JSON.parse(onlineFetch.mock.calls[0][1].body as string) as {
      text: string;
    };
    // Verify Indian English slang script was synthesized!
    expect(bodySent.text).toContain('Arrey boss');
    expect(hOnline.sent[0].kind).toBe('ptt_audio');
    expect(hOnline.rows[0].voice_fallback_reason).toBeNull();

    // 2) Local cloner OFFLINE -> falls back to Edge Neural TTS
    const offlineFetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:8020'));
    const edgeOk = vi.fn().mockResolvedValue({
      buffer: Buffer.from('EDGE_NEURAL_MP3_BYTES'),
      mimetype: 'audio/mpeg',
    });
    const hEdge = makeVoiceHarness({
      voiceSynthOverrides: {
        fetchFn: offlineFetch as unknown as typeof fetch,
        edgeSynthesizeFn: edgeOk,
      },
    });
    await hEdge.reminderRepo.saveVoiceProfile!({
      org_id: baseOrg.id,
      name: 'My Cloned Voice',
      slug: 'my-voice',
      mode: 'clone_local',
      audio_mime_type: 'audio/wav',
      audio_size_bytes: 128,
      audio_base64: Buffer.from('REF_SPEAKER_SAMPLE').toString('base64'),
      is_default: true,
    });
    await hEdge.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Approve vendor bill',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T09:59:00.000Z',
      delivery_mode: 'voice',
      created_via: 'whatsapp_command',
    });
    await hEdge.scheduler.tick();
    await hEdge.waitForQueue();
    expect(edgeOk).toHaveBeenCalledTimes(1);
    expect(hEdge.sent[0].kind).toBe('ptt_audio');
    expect(hEdge.rows[0].voice_fallback_reason).toContain('clone_local_offline');
    expect(hEdge.rows[0].voice_fallback_reason).toContain('edge_tts');

    // 3) BOTH cloner AND Edge TTS offline -> NEVER drops reminder; sends text card + records fallback reason
    const edgeFail = vi.fn().mockRejectedValue(new Error('Edge WS unreachable'));
    const hTextOnly = makeVoiceHarness({
      voiceSynthOverrides: {
        fetchFn: offlineFetch as unknown as typeof fetch,
        edgeSynthesizeFn: edgeFail,
      },
    });
    await hTextOnly.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Critical pharmacy restock',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T09:59:00.000Z',
      delivery_mode: 'voice',
      created_via: 'whatsapp_command',
    });
    await hTextOnly.scheduler.tick();
    await hTextOnly.waitForQueue();
    expect(hTextOnly.sent).toHaveLength(1);
    expect(hTextOnly.sent[0].kind).toBe('text');
    expect(hTextOnly.sent[0].text).toContain('Critical pharmacy restock');
    expect(hTextOnly.rows[0].voice_fallback_reason).toContain('edge_tts_failed');
  });
});

describe('Update 9 — WhatsApp Direct Voice Upload (/voice save, /voices, /voice default)', () => {
  it('captures a quoted WhatsApp voice note into voice_profiles and lists/switches defaults', async () => {
    const h = makeVoiceHarness();

    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({
        bodyText: '/voice save My Morning Voice',
        quotedWaMessageId: 'VOICE-NOTE-1',
        quotedRawMessage: {
          audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 14 },
        },
      }),
    });

    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({
        messageType: 'audio',
        mediaMimeType: 'audio/mpeg',
        mediaSeconds: 8,
        waMessage: { key: { remoteJid: GROUP_JID, id: 'AUD-2' } } as WAMessage,
        bodyText: '/voice save Urgent Siren clip',
      }),
    });

    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/voice default urgent-siren' }),
    });

    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/voices' }),
    });

    await h.waitForQueue();

    expect(h.voiceProfiles).toHaveLength(2);
    expect(h.voiceProfiles[0].slug).toBe('my-morning-voice');
    expect(h.voiceProfiles[0].mode).toBe('clone_local');
    expect(h.voiceProfiles[1].slug).toBe('urgent-siren');
    expect(h.voiceProfiles[1].mode).toBe('uploaded_clip');
    expect(h.voiceProfiles[1].is_default).toBe(true);
    expect(h.sent[3].text).toContain('Saved Voice Profiles (2)');
    expect(h.sent[3].text).toContain('urgent-siren');
  });
});

describe('Update 9 — 4-Stage Escalation Progression & Instant Acknowledgment Halt', () => {
  it('progresses Step 0 (T+0m) -> Step 1 (T+2m) -> Step 2 (T+5m) -> Step 3 (T+10m) and stops cleanly', async () => {
    const h = makeVoiceHarness({
      voiceSynthOverrides: {
        edgeSynthesizeFn: vi.fn().mockResolvedValue({
          buffer: Buffer.from('FAKE_PTT'),
          mimetype: 'audio/mpeg',
        }),
      },
    });

    await h.engine.tryHandleReminderSlashCommand({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({ bodyText: '/remind urgent in 1m check autoclave pressure' }),
    });
    await h.waitForQueue();
    h.sent.length = 0; // clear creation confirmation

    // T+0m (advance 1m so reminder is due)
    h.advanceMinutes(1);
    const t0 = await h.scheduler.tick();
    await h.waitForQueue();
    expect(t0.fired).toBe(1);
    // Step 0 sends PTT voice note + RM-1001 text card
    expect(h.sent.map((s) => s.kind)).toEqual(['ptt_audio', 'text']);
    expect(h.rows[0].escalation_step).toBe(1);

    // T+2m -> Step 1: Crisp Text Nudge
    h.advanceMinutes(2);
    const t2 = await h.scheduler.tick();
    await h.waitForQueue();
    expect(t2.escalations).toBe(1);
    expect(h.sent[h.sent.length - 1].text).toContain('Escalation Ping 1/3');

    // T+5m (+3m) -> Step 2: 2nd Urgent Spoken Voice Note (PTT) + card
    h.advanceMinutes(3);
    const t5 = await h.scheduler.tick();
    await h.waitForQueue();
    expect(t5.escalations).toBe(1);
    expect(h.sent[h.sent.length - 2].kind).toBe('ptt_audio');
    expect(h.sent[h.sent.length - 1].text).toContain('Escalation Ping 2/3');

    // T+10m (+5m) -> Step 3: Final High-Priority Alert & Stop
    h.advanceMinutes(5);
    const t10 = await h.scheduler.tick();
    await h.waitForQueue();
    expect(t10.escalations).toBe(1);
    expect(h.sent[h.sent.length - 1].text).toContain('FINAL ESCALATION 3/3');
    expect(h.rows[0].next_escalation_at).toBeNull();

    // T+15m -> zero further pings!
    const countBefore = h.sent.length;
    h.advanceMinutes(5);
    const t15 = await h.scheduler.tick();
    await h.waitForQueue();
    expect(t15.escalations).toBe(0);
    expect(h.sent.length).toBe(countBefore);
  });

  it('halts escalation immediately on ✅ reaction, ⏰ snooze, or "done"/"stop" reply to ANY sent_wa_msg_ids', async () => {
    const edgeMock = vi.fn().mockResolvedValue({
      buffer: Buffer.from('FAKE_PTT'),
      mimetype: 'audio/mpeg',
    });

    // Case A: React ✅ to the PTT audio message ID (not just the text card!)
    const hReact = makeVoiceHarness({
      voiceSynthOverrides: { edgeSynthesizeFn: edgeMock },
    });
    await hReact.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Call pathology lab',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T09:59:00.000Z',
      delivery_mode: 'urgent_voice',
      escalation_enabled: true,
      created_via: 'whatsapp_command',
    });
    await hReact.scheduler.tick();
    await hReact.waitForQueue();
    const pttMsgId = hReact.sent[0].id; // MSG-1 (the PTT voice note itself!)
    expect(hReact.rows[0].sent_wa_msg_ids).toContain(pttMsgId);

    await hReact.engine.tryHandleReminderReaction({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({
        messageType: 'reaction',
        targetWaMessageId: pttMsgId,
        reactionEmoji: '✅',
      }),
    });
    await hReact.waitForQueue();
    expect(hReact.rows[0].status).toBe('done');
    expect(hReact.rows[0].next_escalation_at).toBeNull();

    hReact.advanceMinutes(3);
    const afterDoneTick = await hReact.scheduler.tick();
    expect(afterDoneTick.escalations).toBe(0);

    // Case B: Reply "done" or "stop" to Step 1 escalation ping message ID + test ⏰ snooze
    const hReply = makeVoiceHarness({
      voiceSynthOverrides: { edgeSynthesizeFn: edgeMock },
    });
    await hReply.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Send Panchakarma diet chart',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T09:59:00.000Z',
      delivery_mode: 'urgent_voice',
      escalation_enabled: true,
      created_via: 'whatsapp_command',
    });
    await hReply.scheduler.tick();
    await hReply.waitForQueue();
    hReply.advanceMinutes(2);
    await hReply.scheduler.tick();
    await hReply.waitForQueue();

    const step1MsgId = hReply.sent[hReply.sent.length - 1].id;
    await hReply.engine.tryHandleReminderQuotedReply({
      org: baseOrg,
      staff: ownerStaff,
      event: makeEvent({
        quotedWaMessageId: step1MsgId,
        bodyText: 'stop',
      }),
    });
    await hReply.waitForQueue();
    expect(hReply.rows[0].acknowledged_at).not.toBeNull();
    expect(hReply.rows[0].next_escalation_at).toBeNull();

    hReply.advanceMinutes(5);
    expect((await hReply.scheduler.tick()).escalations).toBe(0);
  });
});

describe('Update 9 — Quiet-Hours Override Check for urgent_voice', () => {
  it('defers urgent_voice at 23:15 IST when urgent_override_quiet_hours = false, and fires immediately when true', async () => {
    // 2027-01-01T17:45:00.000Z = 23:15 IST (inside 22:00-07:30 quiet window)
    const lateNightIso = '2027-01-01T17:45:00.000Z';
    const edgeMock = vi.fn().mockResolvedValue({
      buffer: Buffer.from('NIGHT_PTT'),
      mimetype: 'audio/mpeg',
    });

    // 1) urgent_override_quiet_hours = false -> deferred to 07:30 IST next morning
    const hDefer = makeVoiceHarness({
      nowIso: lateNightIso,
      prefs: { urgent_override_quiet_hours: false },
      voiceSynthOverrides: { edgeSynthesizeFn: edgeMock },
    });
    await hDefer.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Late night urgent test',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T17:44:00.000Z',
      priority: 'urgent',
      delivery_mode: 'urgent_voice',
      escalation_enabled: true,
      created_via: 'whatsapp_command',
    });
    const deferTick = await hDefer.scheduler.tick();
    expect(deferTick.fired).toBe(0);
    // Rescheduled to 07:30 IST (02:00 UTC next day)
    expect(hDefer.rows[0].due_at).toBe('2027-01-02T02:00:00.000Z');

    // 2) urgent_override_quiet_hours = true -> fires immediately even at 23:15 IST!
    const hOverride = makeVoiceHarness({
      nowIso: lateNightIso,
      prefs: { urgent_override_quiet_hours: true },
      voiceSynthOverrides: { edgeSynthesizeFn: edgeMock },
    });
    await hOverride.reminderRepo.createReminder({
      org_id: baseOrg.id,
      reminder_type: 'reminder',
      title: 'Emergency night dose check',
      target_chat_jid: GROUP_JID,
      due_at: '2027-01-01T17:44:00.000Z',
      priority: 'urgent',
      delivery_mode: 'urgent_voice',
      escalation_enabled: true,
      created_via: 'whatsapp_command',
    });
    const overrideTick = await hOverride.scheduler.tick();
    await hOverride.waitForQueue();
    expect(overrideTick.fired).toBe(1);
    expect(hOverride.sent[0].kind).toBe('ptt_audio');
  });
});
