import {
  extractFirstName,
  maskPhoneNumbers,
  sanitizeForStaffGroup,
} from '@rasayani/shared/privacy';
import type { ReceptionistRepository } from './supabaseRepository.js';
import type {
  AdAttributionRow,
  BookingRequest,
  ReceptionistContact,
  ReceptionistConversation,
  ReceptionistHookEvent,
  RoiFunnelMetrics,
} from './types.js';

export type StaffAlertCategory =
  | 'Booking Request'
  | 'Auto-Confirmed Booking'
  | 'Human Handoff — Clinical Question'
  | 'Human Handoff — Pricing/Discount'
  | 'Human Handoff — Staff Requested';

function resolveCategory(event: ReceptionistHookEvent): StaffAlertCategory {
  if (event.eventType === 'booking_auto_confirmed' || event.reason === 'booking_auto_confirmed') {
    return 'Auto-Confirmed Booking';
  }
  if (event.eventType === 'booking_requested' || event.reason === 'booking_requested' || event.reason === 'booking_intent') {
    return 'Booking Request';
  }
  if (event.reason === 'medical_red_flag') {
    return 'Human Handoff — Clinical Question';
  }
  if (event.reason === 'discount_request') {
    return 'Human Handoff — Pricing/Discount';
  }
  return 'Human Handoff — Staff Requested';
}

/**
 * Formats a strictly privacy-safe staff WhatsApp alert.
 * Invariant: contains ONLY opaque LD-xxxx code, first name, high-level category,
 * requested service + date/time (if booking), and dashboard action hint.
 * NEVER includes raw phone numbers, symptoms, medical descriptions, or patient message text.
 */
export function formatPrivacySafeStaffAlert(
  event: ReceptionistHookEvent
): string {
  const category = resolveCategory(event);
  const rawName = event.firstName ?? event.displayName;
  const firstName = rawName?.trim() ? extractFirstName(rawName) : 'Guest';

  const lines: string[] = [
    `[RD] 📩 ${category} (${event.leadCode})`,
    `• Name: ${firstName}`,
  ];

  const isBookingCategory =
    category === 'Booking Request' || category === 'Auto-Confirmed Booking';

  if (isBookingCategory) {
    if (event.serviceRequested) {
      lines.push(`• Service: ${event.serviceRequested}`);
    }
    if (event.preferredDate || event.preferredTime) {
      const slot = [event.preferredDate, event.preferredTime]
        .filter(Boolean)
        .join(' · ');
      lines.push(`• Slot: ${slot}`);
    }
  }

  lines.push('Open Rasayani Desk → AI Receptionist to view & confirm.');

  return sanitizeForStaffGroup(maskPhoneNumbers(lines.join('\n')));
}

/**
 * Enqueues a privacy-safe LD-xxxx alert into `outbound_api_requests` targeting
 * the org's `ops_group_jids[0]` (or `owner_group_jid` fallback) for FIFO jitter dispatch.
 */
export async function enqueuePrivacySafeStaffAlert(
  repo: Pick<
    ReceptionistRepository,
    'getOrganizationAlertTargetJid' | 'enqueueOutboundApiRequest'
  >,
  event: ReceptionistHookEvent
): Promise<{ queued: boolean; targetGroupJid: string | null; alertText: string }> {
  const alertText = formatPrivacySafeStaffAlert(event);
  const targetGroupJid = await repo.getOrganizationAlertTargetJid(event.orgId);

  if (!targetGroupJid) {
    return { queued: false, targetGroupJid: null, alertText };
  }

  await repo.enqueueOutboundApiRequest(event.orgId, targetGroupJid, alertText);
  return { queued: true, targetGroupJid, alertText };
}

/**
 * Pure ROI funnel calculation for the shared Next.js dashboard & unit tests.
 */
export function computeRoiFunnel(
  conversations: Pick<ReceptionistConversation, 'id' | 'status' | 'contact_id'>[],
  contacts: Pick<ReceptionistContact, 'id' | 'tag'>[],
  bookings: Pick<BookingRequest, 'id' | 'status'>[]
): RoiFunnelMetrics {
  const contactTagMap = new Map<string, string>();
  for (const c of contacts) {
    contactTagMap.set(c.id, c.tag);
  }

  const inquiriesCaught = conversations.length;
  const qualifiedLeads = conversations.filter((conv) => {
    if (!conv.contact_id) return false;
    const tag = contactTagMap.get(conv.contact_id);
    return tag === 'active_lead' || tag === 'existing_patient';
  }).length;

  const bookingRequests = bookings.length;
  const confirmedBookings = bookings.filter(
    (b) => b.status === 'confirmed' || b.status === 'auto_confirmed'
  ).length;

  const leadToBookingRate =
    qualifiedLeads > 0
      ? Math.round((bookingRequests / qualifiedLeads) * 1000) / 10
      : 0;
  const bookingConfirmRate =
    bookingRequests > 0
      ? Math.round((confirmedBookings / bookingRequests) * 1000) / 10
      : 0;

  return {
    inquiriesCaught,
    qualifiedLeads,
    bookingRequests,
    confirmedBookings,
    leadToBookingRate,
    bookingConfirmRate,
  };
}

/**
 * Aggregates Meta CTWA ad referral attribution across conversations and bookings.
 */
export function computeAdAttribution(
  conversations: Pick<ReceptionistConversation, 'id' | 'contact_id' | 'ad_referral'>[],
  contacts: Pick<ReceptionistContact, 'id' | 'ad_source' | 'ad_headline'>[],
  bookings: Pick<BookingRequest, 'conversation_id' | 'status'>[]
): AdAttributionRow[] {
  const contactMap = new Map<string, Pick<ReceptionistContact, 'id' | 'ad_source' | 'ad_headline'>>();
  for (const c of contacts) {
    contactMap.set(c.id, c);
  }

  const confirmedByConv = new Set<string>();
  for (const b of bookings) {
    if (b.status === 'confirmed' || b.status === 'auto_confirmed') {
      confirmedByConv.add(b.conversation_id);
    }
  }

  const buckets = new Map<string, AdAttributionRow>();
  for (const conv of conversations) {
    const contact = conv.contact_id ? contactMap.get(conv.contact_id) : undefined;
    const hasReferral = Boolean(conv.ad_referral || contact?.ad_source);
    if (!hasReferral) continue;

    const adSource =
      conv.ad_referral?.source_type === 'ad'
        ? 'meta_ctwa'
        : contact?.ad_source ?? 'meta_ctwa';
    const adHeadline =
      conv.ad_referral?.headline ??
      contact?.ad_headline ??
      'Meta Click-to-WhatsApp Ad';

    const key = `${adSource}::${adHeadline}`;
    const existing = buckets.get(key) ?? {
      adSource,
      adHeadline,
      inquiries: 0,
      confirmedBookings: 0,
    };
    existing.inquiries += 1;
    if (confirmedByConv.has(conv.id)) {
      existing.confirmedBookings += 1;
    }
    buckets.set(key, existing);
  }

  return Array.from(buckets.values()).sort((a, b) => b.inquiries - a.inquiries);
}
