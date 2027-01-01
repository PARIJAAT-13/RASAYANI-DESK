export type ReceptionistContactTag =
  | 'unknown'
  | 'family'
  | 'friend'
  | 'vendor'
  | 'staff'
  | 'existing_patient'
  | 'active_lead'
  | 'spam';

export type ReceptionistConversationStatus =
  | 'active'
  | 'handed_off'
  | 'booked'
  | 'closed';

export type ReceptionistMessageDirection =
  | 'inbound'
  | 'outbound_ai'
  | 'outbound_human';

export type ReceptionistLanguage =
  | 'English'
  | 'Hindi'
  | 'Telugu'
  | 'Hinglish';

export type SafetyFlag = 'none' | 'medical_red_flag' | 'discount_request';

export type BookingMode = 'request_slot' | 'auto_book';

export type BookingRequestStatus =
  | 'pending_staff_confirm'
  | 'confirmed'
  | 'auto_confirmed'
  | 'declined'
  | 'rescheduled';

export interface MetaAdReferral {
  source_type: string | null;
  source_id: string | null;
  headline: string | null;
  source_url: string | null;
  body: string | null;
}

export interface MetaInboundMessage {
  wa_message_id: string;
  phone_number_id: string | null;
  from_phone_e164: string;
  display_name: string | null;
  body_text: string;
  timestamp: string;
  referral: MetaAdReferral | null;
}

export interface MetaEchoMessage {
  wa_message_id: string;
  phone_number_id: string | null;
  to_phone_e164: string;
  body_text: string;
  timestamp: string;
}

export interface ParsedMetaWebhookResult {
  inboundMessages: MetaInboundMessage[];
  echoMessages: MetaEchoMessage[];
}

export interface ReceptionistContact {
  id: string;
  org_id: string;
  phone_e164: string;
  display_name: string | null;
  tag: ReceptionistContactTag;
  ad_source: string | null;
  ad_id: string | null;
  ad_headline: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClinicService {
  name: string;
  price_inr: number;
  duration_mins: number;
  description: string;
}

export interface ClinicFaq {
  q: string;
  a: string;
}

export interface ClinicKnowledgeBase {
  org_id: string;
  clinic_name: string;
  address: string;
  timings: string;
  languages: string[];
  services: ClinicService[];
  faqs: ClinicFaq[];
  policies: string;
  booking_mode: BookingMode;
  updated_at: string;
}

export interface ReceptionistConversation {
  id: string;
  lead_code: string;
  org_id: string;
  contact_id: string | null;
  phone_e164: string;
  status: ReceptionistConversationStatus;
  language_detected: string;
  unresolved_turns: number;
  handoff_reason: string | null;
  ai_paused_until: string | null;
  ad_referral: MetaAdReferral | null;
  created_at: string;
  updated_at: string;
}

export interface ReceptionistMessage {
  id: string;
  org_id: string;
  conversation_id: string;
  wa_message_id: string | null;
  direction: ReceptionistMessageDirection;
  body_text: string;
  safety_flag: string | null;
  created_at: string;
}

export interface BookingRequest {
  id: string;
  org_id: string;
  conversation_id: string;
  contact_id: string;
  lead_code: string;
  patient_first_name: string;
  service_requested: string;
  preferred_date: string;
  preferred_time: string;
  booking_mode: BookingMode;
  status: BookingRequestStatus;
  staff_note: string | null;
  ledger_record_id: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookingExtraction {
  isBookingIntent: boolean;
  firstName: string | null;
  serviceRequested: string | null;
  preferredDate: string | null;
  preferredTime: string | null;
}

export interface RoiFunnelMetrics {
  inquiriesCaught: number;
  qualifiedLeads: number;
  bookingRequests: number;
  confirmedBookings: number;
  leadToBookingRate: number;
  bookingConfirmRate: number;
}

export interface AdAttributionRow {
  adSource: string;
  adHeadline: string;
  inquiries: number;
  confirmedBookings: number;
}

export interface GroundedQAResponse {
  reply_text: string;
  language_detected: ReceptionistLanguage;
  answered_from_kb: boolean;
  wants_booking: boolean;
  detected_safety_flag: SafetyFlag;
  confidence: number;
}

export type ReceptionistHookReason =
  | 'medical_red_flag'
  | 'discount_request'
  | 'unresolved_2_turns'
  | 'booking_intent'
  | 'booking_requested'
  | 'booking_auto_confirmed';

/**
 * Typed hook emitted on escalations & bookings, consumed by Update 3's
 * privacy-safe LD-xxxx staff WhatsApp bridge.
 */
export interface ReceptionistHookEvent {
  orgId: string;
  leadCode: string;
  conversationId: string;
  contactId: string | null;
  phoneE164: string;
  displayName: string | null;
  firstName?: string | null;
  languageDetected: string;
  reason: ReceptionistHookReason;
  eventType?: 'booking_requested' | 'booking_auto_confirmed' | 'handoff';
  serviceRequested?: string | null;
  preferredDate?: string | null;
  preferredTime?: string | null;
  bookingMode?: BookingMode;
  latestMessageText: string;
  aiReplyText: string | null;
  adReferral: MetaAdReferral | null;
  occurredAtIso: string;
}

export type ReceptionistEscalationOrBookingHook = (
  event: ReceptionistHookEvent
) => Promise<void> | void;
