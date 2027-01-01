import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BurstMessageBuffer,
  MetaCloudClient,
  PAUSE_DURATION_MS,
  ReceptionistOrchestrator,
  checkSafetyAndDiscount,
  evaluateContact,
  parseMetaWebhookPayload,
  verifyMetaSignature,
  type ClinicKnowledgeBase,
  type GroundedQAInput,
  type GroundedQAResponse,
  type MetaAdReferral,
  type MetaCloudSender,
  type MetaInboundMessage,
  type ReceptionistContact,
  type ReceptionistConversation,
  type ReceptionistHookEvent,
  type ReceptionistLLM,
  type ReceptionistMessage,
  type ReceptionistRepository,
  type SaveMessageInput,
  type UpdateContactPatch,
  type UpdateConversationPatch,
} from '../index.js';

const ORG_ID = 'org_rasayani_hyd';

const BASE_KB: ClinicKnowledgeBase = {
  org_id: ORG_ID,
  clinic_name: 'Rasayani Ayurveda, Hyderabad',
  address: 'Road No. 12, Banjara Hills, Hyderabad, Telangana',
  timings: 'Mon–Sat 9:30 AM – 7:30 PM (Closed Sundays)',
  languages: ['English', 'Hindi', 'Telugu', 'Hinglish'],
  services: [
    {
      name: 'Ayurvedic Consultation',
      price_inr: 500,
      duration_mins: 30,
      description: 'Initial consultation with our Vaidya.',
    },
    {
      name: 'Abhyanga Therapy',
      price_inr: 1800,
      duration_mins: 60,
      description: 'Full-body warm medicated oil massage.',
    },
  ],
  faqs: [
    { q: 'Payment modes?', a: 'UPI, Cash, and Card accepted.' },
  ],
  policies: 'No unapproved discounts.',
  booking_mode: 'request_slot',
  updated_at: '2026-12-30T00:00:00.000Z',
};

function makeInMemoryRepo(options: {
  moduleEnabled?: boolean;
  seedContacts?: Partial<ReceptionistContact>[];
} = {}) {
  let seq = 1001;
  let idSeq = 1;
  const contacts = new Map<string, ReceptionistContact>();
  const conversations = new Map<string, ReceptionistConversation>();
  const messages: ReceptionistMessage[] = [];

  for (const seed of options.seedContacts ?? []) {
    const id = seed.id ?? `c-${idSeq++}`;
    const phone = seed.phone_e164 ?? '+919000000001';
    contacts.set(`${ORG_ID}:${phone}`, {
      id,
      org_id: ORG_ID,
      phone_e164: phone,
      display_name: seed.display_name ?? null,
      tag: seed.tag ?? 'unknown',
      ad_source: seed.ad_source ?? null,
      ad_id: seed.ad_id ?? null,
      ad_headline: seed.ad_headline ?? null,
      notes: seed.notes ?? null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  }

  const repo: ReceptionistRepository = {
    async isModuleEnabled() {
      return options.moduleEnabled ?? true;
    },
    async getKnowledgeBase() {
      return BASE_KB;
    },
    async getOrCreateContact(orgId, phoneE164, displayName, adReferral) {
      const key = `${orgId}:${phoneE164}`;
      const existing = contacts.get(key);
      if (existing) return existing;
      const created: ReceptionistContact = {
        id: `c-${idSeq++}`,
        org_id: orgId,
        phone_e164: phoneE164,
        display_name: displayName,
        tag: 'unknown',
        ad_source: adReferral ? 'meta_ctwa' : null,
        ad_id: adReferral?.source_id ?? null,
        ad_headline: adReferral?.headline ?? null,
        notes: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      contacts.set(key, created);
      return created;
    },
    async updateContact(_orgId, contactId, patch: UpdateContactPatch) {
      for (const [k, c] of contacts.entries()) {
        if (c.id === contactId) {
          const updated: ReceptionistContact = {
            ...c,
            ...patch,
            updated_at: new Date().toISOString(),
          };
          contacts.set(k, updated);
          return updated;
        }
      }
      throw new Error(`Contact ${contactId} not found`);
    },
    async getOrCreateConversation(orgId, contact, adReferral) {
      for (const conv of conversations.values()) {
        if (
          conv.org_id === orgId &&
          conv.phone_e164 === contact.phone_e164 &&
          ['active', 'handed_off', 'booked'].includes(conv.status)
        ) {
          return conv;
        }
      }
      const created: ReceptionistConversation = {
        id: `conv-${idSeq++}`,
        lead_code: `LD-${seq++}`,
        org_id: orgId,
        contact_id: contact.id,
        phone_e164: contact.phone_e164,
        status: 'active',
        language_detected: 'English',
        unresolved_turns: 0,
        handoff_reason: null,
        ai_paused_until: null,
        ad_referral: adReferral ?? null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      conversations.set(created.id, created);
      return created;
    },
    async getConversationById(_orgId, conversationId) {
      return conversations.get(conversationId) ?? null;
    },
    async getLatestConversationByPhone(orgId, phoneE164) {
      const list = Array.from(conversations.values()).filter(
        (c) => c.org_id === orgId && c.phone_e164 === phoneE164
      );
      return list.length > 0 ? list[list.length - 1] : null;
    },
    async updateConversation(_orgId, conversationId, patch: UpdateConversationPatch) {
      const existing = conversations.get(conversationId);
      if (!existing) throw new Error(`Conversation ${conversationId} not found`);
      const updated: ReceptionistConversation = {
        ...existing,
        ...patch,
        updated_at: new Date().toISOString(),
      };
      conversations.set(conversationId, updated);
      return updated;
    },
    async getRecentMessages(_orgId, conversationId, limit) {
      return messages
        .filter((m) => m.conversation_id === conversationId)
        .slice(-limit);
    },
    async saveMessage(input: SaveMessageInput) {
      const msg: ReceptionistMessage = {
        id: `m-${idSeq++}`,
        org_id: input.org_id,
        conversation_id: input.conversation_id,
        wa_message_id: input.wa_message_id ?? null,
        direction: input.direction,
        body_text: input.body_text,
        safety_flag: input.safety_flag ?? null,
        created_at: new Date().toISOString(),
      };
      messages.push(msg);
      return msg;
    },
    async createBookingRequest(input) {
      return {
        id: `br-${idSeq++}`,
        ...input,
        staff_note: input.staff_note ?? null,
        ledger_record_id: input.ledger_record_id ?? null,
        confirmed_by: input.confirmed_by ?? null,
        confirmed_at: input.confirmed_at ?? null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    },
    async updateBookingRequest(orgId, bookingId, patch) {
      return {
        id: bookingId,
        org_id: orgId,
        conversation_id: patch.conversation_id ?? 'conv-1',
        contact_id: patch.contact_id ?? 'c-1',
        lead_code: patch.lead_code ?? 'LD-1001',
        patient_first_name: patch.patient_first_name ?? 'Guest',
        service_requested: patch.service_requested ?? 'Ayurvedic Consultation',
        preferred_date: patch.preferred_date ?? 'tomorrow',
        preferred_time: patch.preferred_time ?? '11 AM',
        booking_mode: patch.booking_mode ?? 'request_slot',
        status: patch.status ?? 'pending_staff_confirm',
        staff_note: patch.staff_note ?? null,
        ledger_record_id: patch.ledger_record_id ?? null,
        confirmed_by: patch.confirmed_by ?? null,
        confirmed_at: patch.confirmed_at ?? null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    },
    async createLedgerBookingRecord() {
      return { id: `lr-${idSeq++}` };
    },
    async getOrganizationAlertTargetJid() {
      return '120363000000000001@g.us';
    },
    async enqueueOutboundApiRequest() {
      return;
    },
  };

  return { repo, contacts, conversations, messages };
}

function makeInbound(overrides: Partial<MetaInboundMessage> = {}): MetaInboundMessage {
  return {
    wa_message_id: `wamid.${Math.random().toString(36).slice(2, 10)}`,
    phone_number_id: '1234567890',
    from_phone_e164: '+919876543210',
    display_name: 'Ananya',
    body_text: 'What is the consultation fee?',
    timestamp: new Date().toISOString(),
    referral: null,
    ...overrides,
  };
}

function makeHarness(opts: {
  moduleEnabled?: boolean;
  seedContacts?: Partial<ReceptionistContact>[];
  llmAnswer?: (input: GroundedQAInput) => Promise<GroundedQAResponse>;
  burstBufferMs?: number;
  nowMs?: number;
} = {}) {
  const store = makeInMemoryRepo({
    moduleEnabled: opts.moduleEnabled,
    seedContacts: opts.seedContacts,
  });

  const sentMessages: Array<{ to: string; body: string }> = [];
  let msgIdx = 1;
  const metaClient: MetaCloudSender = {
    sendTextMessage: vi.fn(async (to, body) => {
      sentMessages.push({ to, body });
      return { ok: true, waMessageId: `wamid.out.${msgIdx++}` };
    }),
  };

  const llmCalls: GroundedQAInput[] = [];
  const llm: ReceptionistLLM = {
    answer: vi.fn(async (input: GroundedQAInput): Promise<GroundedQAResponse> => {
      llmCalls.push(input);
      if (opts.llmAnswer) return opts.llmAnswer(input);
      return {
        reply_text: 'Ayurvedic Consultation is ₹500 (30 mins). Timings: Mon–Sat 9:30 AM – 7:30 PM.',
        language_detected: 'English',
        answered_from_kb: true,
        wants_booking: false,
        detected_safety_flag: 'none',
        confidence: 0.96,
      };
    }),
  };

  const hooks: ReceptionistHookEvent[] = [];
  let currentNow = opts.nowMs ?? Date.parse('2026-12-30T06:00:00.000Z');

  const orchestrator = new ReceptionistOrchestrator({
    repository: store.repo,
    metaClient,
    llm,
    burstBufferMs: opts.burstBufferMs ?? 7000,
    nowFn: () => currentNow,
    onReceptionistEscalationOrBooking: async (evt) => {
      hooks.push(evt);
    },
  });

  return {
    ...store,
    metaClient,
    sentMessages,
    llm,
    llmCalls,
    hooks,
    orchestrator,
    advanceNow(ms: number) {
      currentNow += ms;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Meta webhook signature & payload parser', () => {
  it('verifies valid X-Hub-Signature-256 and rejects tampered bodies or wrong secrets', () => {
    const secret = 'meta_app_secret_test';
    const rawBody = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const sig =
      'sha256=' + crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');

    expect(verifyMetaSignature(rawBody, secret, sig)).toBe(true);
    expect(verifyMetaSignature(rawBody + ' ', secret, sig)).toBe(false);
    expect(verifyMetaSignature(rawBody, 'wrong_secret', sig)).toBe(false);
    expect(verifyMetaSignature(rawBody, secret, null)).toBe(false);
    expect(verifyMetaSignature(rawBody, secret, 'sha256=not-hex')).toBe(false);
  });

  it('parses inbound messages with CTWA referral and human outbound echoes', () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '999', display_phone_number: '919111111111' },
                contacts: [{ wa_id: '919876500001', profile: { name: 'Karthik' } }],
                messages: [
                  {
                    id: 'wamid.in.1',
                    from: '919876500001',
                    timestamp: '1767074400',
                    type: 'text',
                    text: { body: 'Interested in Abhyanga' },
                    referral: {
                      source_type: 'ad',
                      source_id: 'ad_555',
                      headline: 'Relieve Stress with Ayurveda',
                      source_url: 'https://fb.me/xyz',
                    },
                  },
                ],
                message_echoes: [
                  {
                    id: 'wamid.echo.1',
                    to: '919876500001',
                    timestamp: '1767074500',
                    type: 'text',
                    text: { body: 'Sure, calling you in 5 mins.' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const parsed = parseMetaWebhookPayload(payload);
    expect(parsed.inboundMessages).toHaveLength(1);
    expect(parsed.inboundMessages[0]).toMatchObject({
      wa_message_id: 'wamid.in.1',
      from_phone_e164: '+919876500001',
      display_name: 'Karthik',
      body_text: 'Interested in Abhyanga',
      referral: {
        source_type: 'ad',
        source_id: 'ad_555',
        headline: 'Relieve Stress with Ayurveda',
      },
    });
    expect(parsed.echoMessages).toHaveLength(1);
    expect(parsed.echoMessages[0].to_phone_e164).toBe('+919876500001');
  });
});

describe('6–8s Burst-Message Buffer', () => {
  it('merges 3 rapid messages ("Hi", "Price?", "Tomorrow?") into 1 single LLM call', async () => {
    vi.useFakeTimers();
    const h = makeHarness({ burstBufferMs: 7000 });

    await h.orchestrator.handleInboundMessage(ORG_ID, makeInbound({ wa_message_id: 'm1', body_text: 'Hi' }));
    vi.advanceTimersByTime(2000);
    await h.orchestrator.handleInboundMessage(ORG_ID, makeInbound({ wa_message_id: 'm2', body_text: 'Price?' }));
    vi.advanceTimersByTime(2000);
    await h.orchestrator.handleInboundMessage(ORG_ID, makeInbound({ wa_message_id: 'm3', body_text: 'Tomorrow?' }));

    // Before debounce window expires, zero LLM calls
    expect(h.llmCalls).toHaveLength(0);

    // Flush remaining debounce window
    await vi.advanceTimersByTimeAsync(7500);

    expect(h.llmCalls).toHaveLength(1);
    expect(h.llmCalls[0].messageText).toBe('Hi\nPrice?\nTomorrow?');
    expect(h.sentMessages).toHaveLength(1);
  });

  it('caps total buffer wait at maxWaitMs even if messages keep arriving', async () => {
    vi.useFakeTimers();
    const flushed: string[] = [];
    const buffer = new BurstMessageBuffer({ windowMs: 7000, maxWaitMs: 12000 });

    buffer.enqueue(ORG_ID, '+919999999999', { text: 'a', waMessageId: '1', meta: null }, (b) => {
      flushed.push(b.mergedText);
    });
    await vi.advanceTimersByTimeAsync(5000);
    buffer.enqueue(ORG_ID, '+919999999999', { text: 'b', waMessageId: '2', meta: null }, (b) => {
      flushed.push(b.mergedText);
    });
    await vi.advanceTimersByTimeAsync(5000);
    buffer.enqueue(ORG_ID, '+919999999999', { text: 'c', waMessageId: '3', meta: null }, (b) => {
      flushed.push(b.mergedText);
    });
    await vi.advanceTimersByTimeAsync(2500);

    expect(flushed).toEqual(['a\nb\nc']);
  });
});

describe('Smart Contact Gatekeeper & Ad-Referral Auto-Tagging', () => {
  it.each(['family', 'friend', 'vendor', 'staff', 'spam'] as const)(
    'silently ignores contact tagged "%s"',
    async (tag) => {
      const h = makeHarness({
        seedContacts: [{ phone_e164: '+919000001111', tag }],
      });

      const res = await h.orchestrator.handleInboundMessage(
        ORG_ID,
        makeInbound({ from_phone_e164: '+919000001111', body_text: 'Hey what time?' }),
        { flushImmediately: true }
      );

      expect(res.action).toBe('silent_ignore');
      expect(h.llmCalls).toHaveLength(0);
      expect(h.sentMessages).toHaveLength(0);
    }
  );

  it('skips intro pitch for existing_patient contacts', async () => {
    const decision = evaluateContact({ tag: 'existing_patient' }, 'Can I book Friday?', false);
    expect(decision).toEqual({
      action: 'route_enquiry',
      skipIntro: true,
      isAdLead: false,
    });

    const h = makeHarness({
      seedContacts: [{ phone_e164: '+919000002222', tag: 'existing_patient' }],
    });
    await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ from_phone_e164: '+919000002222', body_text: 'Same Abhyanga price?' }),
      { flushImmediately: true }
    );
    expect(h.llmCalls[0].skipIntro).toBe(true);
  });

  it('auto-tags obvious SEO/vendor spam pitch on unknown number and stays silent', async () => {
    const h = makeHarness();
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({
        from_phone_e164: '+919000003333',
        body_text: 'Hi sir, we offer guaranteed #1 Google ranking, SEO backlinks, and website redesign package.',
      }),
      { flushImmediately: true }
    );

    expect(res).toEqual({ action: 'silent_ignore', reason: 'spam_detected' });
    expect(h.contacts.get(`${ORG_ID}:+919000003333`)?.tag).toBe('spam');
    expect(h.llmCalls).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);
  });

  it('auto-tags Meta CTWA referral payloads as active_lead with ad_source=meta_ctwa', async () => {
    const referral: MetaAdReferral = {
      source_type: 'ad',
      source_id: 'ctwa_9981',
      headline: 'Banjara Hills Ayurveda Consultation',
      source_url: 'https://fb.me/ad',
      body: 'Book your visit',
    };
    const h = makeHarness();
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({
        from_phone_e164: '+919000004444',
        body_text: 'Hi, saw your ad. Timings please?',
        referral,
      }),
      { flushImmediately: true }
    );

    expect(res.action).toBe('flushed_replied');
    const contact = h.contacts.get(`${ORG_ID}:+919000004444`);
    expect(contact?.tag).toBe('active_lead');
    expect(contact?.ad_source).toBe('meta_ctwa');
    expect(contact?.ad_id).toBe('ctwa_9981');
    const conv = Array.from(h.conversations.values())[0];
    expect(conv.ad_referral?.source_id).toBe('ctwa_9981');
  });
});

describe('Medical Red-Flag, Discount Guard, 2-Turn Handoff & 24h Override', () => {
  it('triggers immediate handoff + 24h pause on pregnancy question without calling LLM', async () => {
    const h = makeHarness();
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'I am 4 months pregnant, can I do Panchakarma?' }),
      { flushImmediately: true }
    );

    expect(res.action).toBe('flushed_handoff');
    expect(res.reason).toBe('medical_red_flag');
    expect(h.llmCalls).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0].body.toLowerCase()).toContain('safety');

    const conv = Array.from(h.conversations.values())[0];
    expect(conv.status).toBe('handed_off');
    expect(conv.ai_paused_until).not.toBeNull();
    expect(h.hooks).toHaveLength(1);
    expect(h.hooks[0].reason).toBe('medical_red_flag');
  });

  it('triggers immediate handoff + 24h pause on discount request without promising prices', async () => {
    const h = makeHarness();
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'Give me 20% discount for Abhyanga' }),
      { flushImmediately: true }
    );

    expect(res.action).toBe('flushed_handoff');
    expect(res.reason).toBe('discount_request');
    expect(h.llmCalls).toHaveLength(0);
    expect(h.sentMessages[0].body.toLowerCase()).toContain('unable to offer');
    expect(h.hooks[0].reason).toBe('discount_request');

    // Multilingual guard checks (Hindi / Telugu / Hinglish)
    expect(checkSafetyAndDiscount('मैं गर्भवती हूँ, क्या थेरेपी ले सकती हूँ?').flag).toBe('medical_red_flag');
    expect(checkSafetyAndDiscount('నేను గర్భవతిని, పంచకర్మ చేయవచ్చా?').flag).toBe('medical_red_flag');
    expect(checkSafetyAndDiscount('Bhai thoda discount kam karo na').flag).toBe('discount_request');
  });

  it('escalates to handed_off + 24h pause after 2 consecutive unresolved KB turns', async () => {
    const h = makeHarness({
      llmAnswer: async () => ({
        reply_text: 'Let me check that with the front desk.',
        language_detected: 'English',
        answered_from_kb: false,
        wants_booking: false,
        detected_safety_flag: 'none',
        confidence: 0.4,
      }),
    });

    const first = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'Do you sell imported saffron capsules?' }),
      { flushImmediately: true }
    );
    expect(first.action).toBe('flushed_replied');
    expect(Array.from(h.conversations.values())[0].unresolved_turns).toBe(1);
    expect(h.hooks).toHaveLength(0);

    const second = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'And do you offer home yoga packages?' }),
      { flushImmediately: true }
    );
    expect(second.action).toBe('flushed_handoff');
    expect(second.reason).toBe('unresolved_2_turns');
    expect(Array.from(h.conversations.values())[0].status).toBe('handed_off');
    expect(h.hooks).toHaveLength(1);
    expect(h.hooks[0].reason).toBe('unresolved_2_turns');
  });

  it('silences AI for 24 hours after recordHumanStaffReply while still logging patient messages', async () => {
    const h = makeHarness();

    await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'What are your timings?' }),
      { flushImmediately: true }
    );
    const conv = Array.from(h.conversations.values())[0];
    expect(h.llmCalls).toHaveLength(1);

    const staffRes = await h.orchestrator.recordHumanStaffReply(
      ORG_ID,
      conv.id,
      'Namaste, Dr. Rao is available at 4 PM today.'
    );
    expect(staffRes.sent).toBe(true);
    expect(staffRes.message.direction).toBe('outbound_human');
    expect(staffRes.conversation.ai_paused_until).not.toBeNull();

    // 2 hours later: patient replies -> logged silently, ZERO AI replies
    h.advanceNow(2 * 60 * 60 * 1000);
    const pausedRes = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'Okay I will come at 4 PM' }),
      { flushImmediately: true }
    );
    expect(pausedRes.action).toBe('paused_human_override');
    expect(h.llmCalls).toHaveLength(1);
    expect(h.sentMessages).toHaveLength(2); // initial AI reply + human reply only
    expect(
      h.messages.some((m) => m.direction === 'inbound' && m.body_text === 'Okay I will come at 4 PM')
    ).toBe(true);

    // Past 24 hours: AI resumes cleanly
    h.advanceNow(PAUSE_DURATION_MS);
    const resumedRes = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'Thanks, what is the address?' }),
      { flushImmediately: true }
    );
    expect(resumedRes.action).toBe('flushed_replied');
    expect(h.llmCalls).toHaveLength(2);
  });
});

describe('Grounded multilingual Q&A, booking hook, module flag & MetaCloudClient', () => {
  it('answers verified prices/timings across English, Hindi, Telugu, and Hinglish and emits booking_intent hook', async () => {
    const replies: Record<string, GroundedQAResponse> = {
      English: {
        reply_text: 'Abhyanga Therapy is ₹1,800 (60 mins). Open Mon–Sat 9:30 AM – 7:30 PM.',
        language_detected: 'English',
        answered_from_kb: true,
        wants_booking: false,
        detected_safety_flag: 'none',
        confidence: 0.95,
      },
      Hindi: {
        reply_text: 'आयुर्वेदिक परामर्श ₹500 (30 मिनट) है। समय: सोम–शनि सुबह 9:30 से शाम 7:30 बजे।',
        language_detected: 'Hindi',
        answered_from_kb: true,
        wants_booking: false,
        detected_safety_flag: 'none',
        confidence: 0.94,
      },
      Telugu: {
        reply_text: 'ఆయుర్వేద కన్సల్టేషన్ ₹500 (30 నిమిషాలు). సమయం: సోమ–శని ఉదయం 9:30 – సాయంత్రం 7:30.',
        language_detected: 'Telugu',
        answered_from_kb: true,
        wants_booking: false,
        detected_safety_flag: 'none',
        confidence: 0.93,
      },
      Hinglish: {
        reply_text: 'Ji, kal ke liye consultation slot note kar rahe hain (₹500, 30 mins). Front desk confirm karega.',
        language_detected: 'Hinglish',
        answered_from_kb: true,
        wants_booking: true,
        detected_safety_flag: 'none',
        confidence: 0.95,
      },
    };

    let idx = 0;
    const langs = ['English', 'Hindi', 'Telugu', 'Hinglish'] as const;
    const h = makeHarness({
      llmAnswer: async () => replies[langs[idx++]],
    });

    const inputs = [
      'How much is Abhyanga?',
      'परामर्श शुल्क कितना है?',
      'కన్సల్టేషన్ ఫీజు ఎంత?',
      'Kal 11 AM ke liye consultation book kardo please',
    ];

    for (const body_text of inputs) {
      await h.orchestrator.handleInboundMessage(
        ORG_ID,
        makeInbound({ body_text }),
        { flushImmediately: true }
      );
    }

    expect(h.sentMessages.slice(0, 3).map((m) => m.body)).toEqual([
      replies.English.reply_text,
      replies.Hindi.reply_text,
      replies.Telugu.reply_text,
    ]);
    expect(h.sentMessages[3].body).toContain('Thank you Ananya!');
    expect(h.sentMessages[3].body).toContain('Abhyanga Therapy');
    expect(h.sentMessages[3].body).toContain('11 AM');
    expect(h.hooks).toHaveLength(1);
    expect(h.hooks[0].reason).toBe('booking_requested');
  });

  it('no-ops cleanly when org.modules.ai_receptionist is disabled', async () => {
    const h = makeHarness({ moduleEnabled: false });
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeInbound({ body_text: 'Hello' }),
      { flushImmediately: true }
    );

    expect(res).toEqual({ action: 'module_disabled', reason: 'ai_receptionist_off' });
    expect(h.llmCalls).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(0);
  });

  it('MetaCloudClient gracefully degrades when credentials are unset', async () => {
    const unconfigured = new MetaCloudClient({});
    const res = await unconfigured.sendTextMessage('+919876543210', 'Hi');
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
  });
});
