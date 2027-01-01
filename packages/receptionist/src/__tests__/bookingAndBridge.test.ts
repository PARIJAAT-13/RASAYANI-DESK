import { describe, expect, it, vi } from 'vitest';
import {
  ReceptionistOrchestrator,
  computeAdAttribution,
  computeRoiFunnel,
  enqueuePrivacySafeStaffAlert,
  extractBookingHeuristic,
  extractBookingIntent,
  formatPrivacySafeStaffAlert,
  getMissingBookingFields,
  type BookingMode,
  type BookingRequest,
  type ClinicKnowledgeBase,
  type MetaCloudSender,
  type MetaInboundMessage,
  type ReceptionistContact,
  type ReceptionistConversation,
  type ReceptionistHookEvent,
  type ReceptionistMessage,
  type ReceptionistRepository,
} from '../index.js';

const ORG_ID = 'org_rasayani_hyd';
const OPS_GROUP_JID = '120363000000000001@g.us';

function makeKb(bookingMode: BookingMode = 'request_slot'): ClinicKnowledgeBase {
  return {
    org_id: ORG_ID,
    clinic_name: 'Rasayani Ayurveda, Hyderabad',
    address: 'Road No. 12, Banjara Hills, Hyderabad',
    timings: 'Mon–Sat 9:30 AM – 7:30 PM',
    languages: ['English', 'Hindi', 'Telugu', 'Hinglish'],
    services: [
      {
        name: 'Ayurvedic Consultation',
        price_inr: 500,
        duration_mins: 30,
        description: 'Consultation with our Vaidya.',
      },
      {
        name: 'Abhyanga Therapy',
        price_inr: 1800,
        duration_mins: 60,
        description: 'Warm medicated oil massage.',
      },
    ],
    faqs: [],
    policies: 'No unapproved discounts.',
    booking_mode: bookingMode,
    updated_at: '2026-12-30T00:00:00.000Z',
  };
}

function makeHarness(bookingMode: BookingMode = 'request_slot') {
  let seq = 1001;
  let idSeq = 1;
  const contacts = new Map<string, ReceptionistContact>();
  const conversations = new Map<string, ReceptionistConversation>();
  const messages: ReceptionistMessage[] = [];
  const bookings: BookingRequest[] = [];
  const ledgerBookings: Array<{
    id: string;
    org_id: string;
    party_name: string;
    description: string;
    lead_code: string;
  }> = [];
  const queuedAlerts: Array<{ orgId: string; targetGroupJid: string; text: string }> = [];
  const sentMessages: Array<{ to: string; body: string }> = [];
  const hooks: ReceptionistHookEvent[] = [];

  const kb = makeKb(bookingMode);

  const repo: ReceptionistRepository = {
    async isModuleEnabled() {
      return true;
    },
    async getKnowledgeBase() {
      return kb;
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
    async updateContact(_orgId, contactId, patch) {
      for (const [k, c] of contacts.entries()) {
        if (c.id === contactId) {
          const updated = { ...c, ...patch, updated_at: new Date().toISOString() };
          contacts.set(k, updated);
          return updated;
        }
      }
      throw new Error('Contact not found');
    },
    async getOrCreateConversation(orgId, contact, adReferral) {
      for (const conv of conversations.values()) {
        if (conv.org_id === orgId && conv.phone_e164 === contact.phone_e164) {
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
    async getConversationById(_orgId, id) {
      return conversations.get(id) ?? null;
    },
    async getLatestConversationByPhone(orgId, phone) {
      return (
        Array.from(conversations.values()).find(
          (c) => c.org_id === orgId && c.phone_e164 === phone
        ) ?? null
      );
    },
    async updateConversation(_orgId, id, patch) {
      const existing = conversations.get(id)!;
      const updated = { ...existing, ...patch, updated_at: new Date().toISOString() };
      conversations.set(id, updated);
      return updated;
    },
    async getRecentMessages(_orgId, conversationId, limit) {
      return messages.filter((m) => m.conversation_id === conversationId).slice(-limit);
    },
    async saveMessage(input) {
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
      const b: BookingRequest = {
        id: `br-${idSeq++}`,
        ...input,
        staff_note: input.staff_note ?? null,
        ledger_record_id: input.ledger_record_id ?? null,
        confirmed_by: input.confirmed_by ?? null,
        confirmed_at: input.confirmed_at ?? null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      bookings.push(b);
      return b;
    },
    async updateBookingRequest(_orgId, bookingId, patch) {
      const idx = bookings.findIndex((b) => b.id === bookingId);
      const updated = { ...bookings[idx], ...patch, updated_at: new Date().toISOString() };
      bookings[idx] = updated;
      return updated;
    },
    async createLedgerBookingRecord(input) {
      const id = `lr-${idSeq++}`;
      ledgerBookings.push({ id, ...input });
      return { id };
    },
    async getOrganizationAlertTargetJid() {
      return OPS_GROUP_JID;
    },
    async enqueueOutboundApiRequest(orgId, targetGroupJid, text) {
      queuedAlerts.push({ orgId, targetGroupJid, text });
    },
  };

  const metaClient: MetaCloudSender = {
    sendTextMessage: vi.fn(async (to, body) => {
      sentMessages.push({ to, body });
      return { ok: true, waMessageId: `wamid.out.${sentMessages.length}` };
    }),
  };

  const orchestrator = new ReceptionistOrchestrator({
    repository: repo,
    metaClient,
    llm: null,
    bookingExtractorFn: async (input) => extractBookingHeuristic(input),
    onReceptionistEscalationOrBooking: async (event) => {
      hooks.push(event);
      await enqueuePrivacySafeStaffAlert(repo, event);
    },
  });

  return {
    repo,
    contacts,
    conversations,
    messages,
    bookings,
    ledgerBookings,
    queuedAlerts,
    sentMessages,
    hooks,
    orchestrator,
  };
}

function makeMsg(overrides: Partial<MetaInboundMessage> = {}): MetaInboundMessage {
  return {
    wa_message_id: `wamid.${Math.random().toString(36).slice(2, 10)}`,
    phone_number_id: '12345',
    from_phone_e164: '+919876543210',
    display_name: 'Meera Reddy',
    body_text: 'I want to book Abhyanga tomorrow at 11 AM',
    timestamp: new Date().toISOString(),
    referral: null,
    ...overrides,
  };
}

describe('Booking Capture (Update 3)', () => {
  it('asks a single polite follow-up when booking intent is missing date/time fields', async () => {
    const h = makeHarness('request_slot');
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeMsg({
        display_name: 'Meera Reddy',
        body_text: 'I want to book Abhyanga please',
      }),
      { flushImmediately: true }
    );

    expect(res.action).toBe('flushed_booking_followup');
    expect(h.bookings).toHaveLength(0);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.sentMessages[0].body.toLowerCase()).toContain('preferred day/date');
    expect(h.sentMessages[0].body.toLowerCase()).toContain('preferred time');

    const extracted = await extractBookingIntent({
      messageText: 'My name is Ravi Sharma, I want Shirodhara tomorrow at 5 PM',
      history: [],
      knowledgeBase: makeKb(),
    });
    expect(getMissingBookingFields(extracted)).toEqual([]);
    expect(extracted.firstName).toBe('Ravi');
  });

  it('request_slot mode creates pending_staff_confirm, sets conversation handed_off, and queues privacy-safe alert', async () => {
    const h = makeHarness('request_slot');
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeMsg({
        from_phone_e164: '+919876543210',
        display_name: 'Preeti Sharma',
        body_text: 'I want to book Abhyanga Therapy tomorrow at 11 AM',
      }),
      { flushImmediately: true }
    );

    expect(res.action).toBe('flushed_booking_requested');
    expect(h.bookings).toHaveLength(1);
    expect(h.bookings[0]).toMatchObject({
      booking_mode: 'request_slot',
      status: 'pending_staff_confirm',
      patient_first_name: 'Preeti',
      service_requested: 'Abhyanga Therapy',
      preferred_date: 'tomorrow',
      preferred_time: '11 AM',
    });
    expect(h.ledgerBookings).toHaveLength(0);

    const conv = Array.from(h.conversations.values())[0];
    expect(conv.status).toBe('handed_off');
    expect(conv.handoff_reason).toBe('booking_request');

    expect(h.queuedAlerts).toHaveLength(1);
    expect(h.queuedAlerts[0].targetGroupJid).toBe(OPS_GROUP_JID);
    expect(h.queuedAlerts[0].text).toContain('LD-1001');
    expect(h.queuedAlerts[0].text).toContain('Preeti');
    expect(h.queuedAlerts[0].text).not.toContain('9876543210');
    expect(h.queuedAlerts[0].text).not.toContain('Sharma');
  });

  it('auto_book mode creates auto_confirmed, marks conversation booked, logs internal ledger booking, and queues alert', async () => {
    const h = makeHarness('auto_book');
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeMsg({
        from_phone_e164: '+919811122233',
        display_name: 'Kiran Rao',
        body_text: 'Book Ayurvedic Consultation Friday at 4 PM',
      }),
      { flushImmediately: true }
    );

    expect(res.action).toBe('flushed_booking_auto_confirmed');
    expect(h.bookings).toHaveLength(1);
    expect(h.bookings[0]).toMatchObject({
      booking_mode: 'auto_book',
      status: 'auto_confirmed',
      patient_first_name: 'Kiran',
    });
    expect(h.bookings[0].ledger_record_id).toBeTruthy();

    expect(h.ledgerBookings).toHaveLength(1);
    expect(h.ledgerBookings[0].party_name).toBe('Kiran');
    expect(h.ledgerBookings[0].description).not.toContain('9811122233');

    const conv = Array.from(h.conversations.values())[0];
    expect(conv.status).toBe('booked');
    expect(h.sentMessages[0].body).toContain('confirmed');
    expect(h.queuedAlerts).toHaveLength(1);
    expect(h.queuedAlerts[0].text).toContain('Auto-Confirmed Booking');
  });
});

describe('Privacy-Safe LD-xxxx Staff Bridge Invariant', () => {
  it('NEVER leaks E.164 phone numbers, 10-digit numbers, surnames, or medical symptoms', () => {
    const alert = formatPrivacySafeStaffAlert({
      orgId: ORG_ID,
      leadCode: 'LD-1042',
      conversationId: 'conv-42',
      contactId: 'c-42',
      phoneE164: '+919848012345',
      displayName: 'Lakshmi Narayanan',
      languageDetected: 'English',
      reason: 'medical_red_flag',
      eventType: 'handoff',
      latestMessageText:
        'I am 4 months pregnant with severe bleeding and BP medication. Call me at 9848012345 or +91 99887 76655.',
      aiReplyText: 'Safety handoff reply',
      adReferral: null,
      occurredAtIso: '2026-12-30T10:00:00.000Z',
    });

    expect(alert).toContain('LD-1042');
    expect(alert).toContain('Lakshmi');
    expect(alert).toContain('Human Handoff — Clinical Question');
    expect(alert).toContain('Open Rasayani Desk → AI Receptionist to view & confirm.');

    // Strict privacy assertions
    expect(alert).not.toContain('Narayanan');
    expect(alert).not.toContain('9848012345');
    expect(alert).not.toContain('99887');
    expect(alert).not.toContain('+91');
    expect(alert.toLowerCase()).not.toContain('pregnant');
    expect(alert.toLowerCase()).not.toContain('bleeding');
    expect(alert.toLowerCase()).not.toContain('medication');
  });

  it('masks any phone number accidentally embedded in serviceRequested', () => {
    const alert = formatPrivacySafeStaffAlert({
      orgId: ORG_ID,
      leadCode: 'LD-1099',
      conversationId: 'conv-99',
      contactId: 'c-99',
      phoneE164: '+919876543210',
      displayName: 'Arjun Patel',
      firstName: 'Arjun',
      languageDetected: 'English',
      reason: 'booking_requested',
      eventType: 'booking_requested',
      serviceRequested: 'Abhyanga Therapy (call 9876543210)',
      preferredDate: 'Saturday',
      preferredTime: '10 AM',
      bookingMode: 'request_slot',
      latestMessageText: 'Book Saturday 10 AM',
      aiReplyText: 'Sent request',
      adReferral: null,
      occurredAtIso: '2026-12-30T10:00:00.000Z',
    });

    expect(alert).not.toContain('9876543210');
    expect(alert).not.toContain('Patel');
    expect(alert).toContain('LD-1099');
    expect(alert).toContain('Saturday · 10 AM');
  });
});

describe('ROI Funnel & Meta CTWA Attribution', () => {
  it('computes funnel conversion metrics and ad attribution accurately', () => {
    const contacts = [
      { id: 'c1', tag: 'active_lead' as const, ad_source: 'meta_ctwa', ad_headline: 'Abhyanga Ad' },
      { id: 'c2', tag: 'existing_patient' as const, ad_source: null, ad_headline: null },
      { id: 'c3', tag: 'active_lead' as const, ad_source: 'meta_ctwa', ad_headline: 'Abhyanga Ad' },
      { id: 'c4', tag: 'spam' as const, ad_source: null, ad_headline: null },
    ];
    const conversations = [
      { id: 'v1', status: 'booked' as const, contact_id: 'c1', ad_referral: { source_type: 'ad', source_id: '1', headline: 'Abhyanga Ad', source_url: null, body: null } },
      { id: 'v2', status: 'handed_off' as const, contact_id: 'c2', ad_referral: null },
      { id: 'v3', status: 'active' as const, contact_id: 'c3', ad_referral: { source_type: 'ad', source_id: '1', headline: 'Abhyanga Ad', source_url: null, body: null } },
      { id: 'v4', status: 'closed' as const, contact_id: 'c4', ad_referral: null },
    ];
    const bookings = [
      { id: 'b1', conversation_id: 'v1', status: 'confirmed' as const },
      { id: 'b2', conversation_id: 'v2', status: 'pending_staff_confirm' as const },
    ];

    const funnel = computeRoiFunnel(conversations, contacts, bookings);
    expect(funnel).toEqual({
      inquiriesCaught: 4,
      qualifiedLeads: 3,
      bookingRequests: 2,
      confirmedBookings: 1,
      leadToBookingRate: 66.7,
      bookingConfirmRate: 50,
    });

    const attr = computeAdAttribution(conversations, contacts, bookings);
    expect(attr).toEqual([
      {
        adSource: 'meta_ctwa',
        adHeadline: 'Abhyanga Ad',
        inquiries: 2,
        confirmedBookings: 1,
      },
    ]);
  });
});

describe('1-Tap Confirm & Decline Repository Flow', () => {
  it('promotes pending_staff_confirm booking to confirmed with ledger link, or declined', async () => {
    const h = makeHarness('request_slot');
    const res = await h.orchestrator.handleInboundMessage(
      ORG_ID,
      makeMsg({
        display_name: 'Sita Devi',
        body_text: 'Book Shirodhara Therapy tomorrow at 3 PM',
      }),
      { flushImmediately: true }
    );

    const booking = h.bookings[0];
    expect(res.action).toBe('flushed_booking_requested');
    expect(booking.status).toBe('pending_staff_confirm');

    // Confirm flow
    const ledgerRec = await h.repo.createLedgerBookingRecord({
      org_id: ORG_ID,
      party_name: booking.patient_first_name,
      description: `${booking.service_requested} · ${booking.preferred_date} at ${booking.preferred_time}`,
      lead_code: booking.lead_code,
    });
    const confirmed = await h.repo.updateBookingRequest(ORG_ID, booking.id, {
      status: 'confirmed',
      ledger_record_id: ledgerRec.id,
      confirmed_by: 'front_desk',
      confirmed_at: new Date().toISOString(),
    });
    const convAfterConfirm = await h.repo.updateConversation(ORG_ID, booking.conversation_id, {
      status: 'booked',
    });

    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.ledger_record_id).toBe(ledgerRec.id);
    expect(convAfterConfirm.status).toBe('booked');

    // Decline flow
    const declined = await h.repo.updateBookingRequest(ORG_ID, booking.id, {
      status: 'declined',
      staff_note: 'Slot full — please try 5 PM',
    });
    expect(declined.status).toBe('declined');
    expect(declined.staff_note).toBe('Slot full — please try 5 PM');
  });
});
