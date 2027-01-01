import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  BookingMode,
  BookingRequest,
  BookingRequestStatus,
  ClinicKnowledgeBase,
  MetaAdReferral,
  ReceptionistContact,
  ReceptionistContactTag,
  ReceptionistConversation,
  ReceptionistConversationStatus,
  ReceptionistMessage,
  ReceptionistMessageDirection,
} from './types.js';

export interface UpdateContactPatch {
  tag?: ReceptionistContactTag;
  display_name?: string | null;
  ad_source?: string | null;
  ad_id?: string | null;
  ad_headline?: string | null;
}

export interface UpdateConversationPatch {
  status?: ReceptionistConversationStatus;
  language_detected?: string;
  unresolved_turns?: number;
  handoff_reason?: string | null;
  ai_paused_until?: string | null;
  ad_referral?: MetaAdReferral | null;
}

export interface SaveMessageInput {
  org_id: string;
  conversation_id: string;
  wa_message_id?: string | null;
  direction: ReceptionistMessageDirection;
  body_text: string;
  safety_flag?: string | null;
}

export interface CreateBookingRequestInput {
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
  staff_note?: string | null;
  ledger_record_id?: string | null;
  confirmed_by?: string | null;
  confirmed_at?: string | null;
}

export interface CreateLedgerBookingInput {
  org_id: string;
  party_name: string;
  description: string;
  lead_code: string;
}

export interface ReceptionistRepository {
  isModuleEnabled(orgId: string): Promise<boolean>;
  getKnowledgeBase(orgId: string): Promise<ClinicKnowledgeBase | null>;
  getOrCreateContact(
    orgId: string,
    phoneE164: string,
    displayName: string | null,
    adReferral: MetaAdReferral | null
  ): Promise<ReceptionistContact>;
  updateContact(
    orgId: string,
    contactId: string,
    patch: UpdateContactPatch
  ): Promise<ReceptionistContact>;
  getOrCreateConversation(
    orgId: string,
    contact: ReceptionistContact,
    adReferral: MetaAdReferral | null
  ): Promise<ReceptionistConversation>;
  getConversationById(
    orgId: string,
    conversationId: string
  ): Promise<ReceptionistConversation | null>;
  getLatestConversationByPhone(
    orgId: string,
    phoneE164: string
  ): Promise<ReceptionistConversation | null>;
  updateConversation(
    orgId: string,
    conversationId: string,
    patch: UpdateConversationPatch
  ): Promise<ReceptionistConversation>;
  getRecentMessages(
    orgId: string,
    conversationId: string,
    limit: number
  ): Promise<ReceptionistMessage[]>;
  saveMessage(input: SaveMessageInput): Promise<ReceptionistMessage>;
  createBookingRequest(input: CreateBookingRequestInput): Promise<BookingRequest>;
  updateBookingRequest(
    orgId: string,
    bookingId: string,
    patch: Partial<BookingRequest>
  ): Promise<BookingRequest>;
  createLedgerBookingRecord(input: CreateLedgerBookingInput): Promise<{ id: string }>;
  getOrganizationAlertTargetJid(orgId: string): Promise<string | null>;
  enqueueOutboundApiRequest(
    orgId: string,
    targetGroupJid: string,
    messageText: string
  ): Promise<void>;
}

export class SupabaseReceptionistRepository implements ReceptionistRepository {
  constructor(private readonly supabase: SupabaseClient) {}

  async isModuleEnabled(orgId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .from('organizations')
      .select('modules')
      .eq('id', orgId)
      .single();

    if (error || !data) {
      return false;
    }

    const modules = (data.modules ?? {}) as Record<string, unknown>;
    return modules.ai_receptionist === true;
  }

  async getKnowledgeBase(orgId: string): Promise<ClinicKnowledgeBase | null> {
    const { data, error } = await this.supabase
      .from('clinic_knowledge_base')
      .select('*')
      .eq('org_id', orgId)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return data as ClinicKnowledgeBase;
  }

  async getOrCreateContact(
    orgId: string,
    phoneE164: string,
    displayName: string | null,
    adReferral: MetaAdReferral | null
  ): Promise<ReceptionistContact> {
    const { data: existing } = await this.supabase
      .from('receptionist_contacts')
      .select('*')
      .eq('org_id', orgId)
      .eq('phone_e164', phoneE164)
      .maybeSingle();

    if (existing) {
      return existing as ReceptionistContact;
    }

    const { data: created, error } = await this.supabase
      .from('receptionist_contacts')
      .insert({
        org_id: orgId,
        phone_e164: phoneE164,
        display_name: displayName,
        tag: 'unknown',
        ad_source: adReferral ? 'meta_ctwa' : null,
        ad_id: adReferral?.source_id ?? null,
        ad_headline: adReferral?.headline ?? null,
      })
      .select('*')
      .single();

    if (error || !created) {
      throw new Error(
        `Failed to create receptionist contact: ${error?.message ?? 'unknown error'}`
      );
    }

    return created as ReceptionistContact;
  }

  async updateContact(
    orgId: string,
    contactId: string,
    patch: UpdateContactPatch
  ): Promise<ReceptionistContact> {
    const { data, error } = await this.supabase
      .from('receptionist_contacts')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('org_id', orgId)
      .eq('id', contactId)
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to update receptionist contact: ${error?.message ?? 'unknown error'}`
      );
    }

    return data as ReceptionistContact;
  }

  async getOrCreateConversation(
    orgId: string,
    contact: ReceptionistContact,
    adReferral: MetaAdReferral | null
  ): Promise<ReceptionistConversation> {
    const { data: existing } = await this.supabase
      .from('receptionist_conversations')
      .select('*')
      .eq('org_id', orgId)
      .eq('phone_e164', contact.phone_e164)
      .in('status', ['active', 'handed_off', 'booked'])
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existing) {
      return existing as ReceptionistConversation;
    }

    const { data: created, error } = await this.supabase
      .from('receptionist_conversations')
      .insert({
        org_id: orgId,
        contact_id: contact.id,
        phone_e164: contact.phone_e164,
        status: 'active',
        ad_referral: adReferral ?? null,
      })
      .select('*')
      .single();

    if (error || !created) {
      throw new Error(
        `Failed to create receptionist conversation: ${error?.message ?? 'unknown error'}`
      );
    }

    return created as ReceptionistConversation;
  }

  async getConversationById(
    orgId: string,
    conversationId: string
  ): Promise<ReceptionistConversation | null> {
    const { data, error } = await this.supabase
      .from('receptionist_conversations')
      .select('*')
      .eq('org_id', orgId)
      .eq('id', conversationId)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return data as ReceptionistConversation;
  }

  async getLatestConversationByPhone(
    orgId: string,
    phoneE164: string
  ): Promise<ReceptionistConversation | null> {
    const { data, error } = await this.supabase
      .from('receptionist_conversations')
      .select('*')
      .eq('org_id', orgId)
      .eq('phone_e164', phoneE164)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return data as ReceptionistConversation;
  }

  async updateConversation(
    orgId: string,
    conversationId: string,
    patch: UpdateConversationPatch
  ): Promise<ReceptionistConversation> {
    const { data, error } = await this.supabase
      .from('receptionist_conversations')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('org_id', orgId)
      .eq('id', conversationId)
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to update receptionist conversation: ${error?.message ?? 'unknown error'}`
      );
    }

    return data as ReceptionistConversation;
  }

  async getRecentMessages(
    orgId: string,
    conversationId: string,
    limit: number
  ): Promise<ReceptionistMessage[]> {
    const { data, error } = await this.supabase
      .from('receptionist_messages')
      .select('*')
      .eq('org_id', orgId)
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error || !data) {
      return [];
    }

    return (data as ReceptionistMessage[]).reverse();
  }

  async saveMessage(input: SaveMessageInput): Promise<ReceptionistMessage> {
    const { data, error } = await this.supabase
      .from('receptionist_messages')
      .insert({
        org_id: input.org_id,
        conversation_id: input.conversation_id,
        wa_message_id: input.wa_message_id ?? null,
        direction: input.direction,
        body_text: input.body_text,
        safety_flag: input.safety_flag ?? null,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to save receptionist message: ${error?.message ?? 'unknown error'}`
      );
    }

    return data as ReceptionistMessage;
  }

  async createBookingRequest(
    input: CreateBookingRequestInput
  ): Promise<BookingRequest> {
    const { data, error } = await this.supabase
      .from('booking_requests')
      .insert({
        org_id: input.org_id,
        conversation_id: input.conversation_id,
        contact_id: input.contact_id,
        lead_code: input.lead_code,
        patient_first_name: input.patient_first_name,
        service_requested: input.service_requested,
        preferred_date: input.preferred_date,
        preferred_time: input.preferred_time,
        booking_mode: input.booking_mode,
        status: input.status,
        staff_note: input.staff_note ?? null,
        ledger_record_id: input.ledger_record_id ?? null,
        confirmed_by: input.confirmed_by ?? null,
        confirmed_at: input.confirmed_at ?? null,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to create booking request: ${error?.message ?? 'unknown error'}`
      );
    }

    return data as BookingRequest;
  }

  async updateBookingRequest(
    orgId: string,
    bookingId: string,
    patch: Partial<BookingRequest>
  ): Promise<BookingRequest> {
    const { data, error } = await this.supabase
      .from('booking_requests')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('org_id', orgId)
      .eq('id', bookingId)
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to update booking request: ${error?.message ?? 'unknown error'}`
      );
    }

    return data as BookingRequest;
  }

  async createLedgerBookingRecord(
    input: CreateLedgerBookingInput
  ): Promise<{ id: string }> {
    const { data, error } = await this.supabase
      .from('ledger_records')
      .insert({
        org_id: input.org_id,
        record_type: 'booking',
        status: 'open',
        party_name: input.party_name,
        description: input.description,
        source_channel: 'ai_brain',
        is_patient_sensitive: true,
        metadata: {
          lead_code: input.lead_code,
          source: 'ai_receptionist',
        },
      })
      .select('id')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to create ledger booking record: ${error?.message ?? 'unknown error'}`
      );
    }

    return { id: String(data.id) };
  }

  async getOrganizationAlertTargetJid(orgId: string): Promise<string | null> {
    const { data, error } = await this.supabase
      .from('organizations')
      .select('ops_group_jids, owner_group_jid')
      .eq('id', orgId)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    const opsJids = Array.isArray(data.ops_group_jids)
      ? (data.ops_group_jids as string[]).filter(Boolean)
      : [];
    if (opsJids.length > 0) return opsJids[0];
    return typeof data.owner_group_jid === 'string' && data.owner_group_jid.trim()
      ? data.owner_group_jid.trim()
      : null;
  }

  async enqueueOutboundApiRequest(
    orgId: string,
    targetGroupJid: string,
    messageText: string
  ): Promise<void> {
    const { error } = await this.supabase.from('outbound_api_requests').insert({
      org_id: orgId,
      target_group_jid: targetGroupJid,
      message_text: messageText,
      status: 'queued',
    });

    if (error) {
      throw new Error(`Failed to enqueue privacy-safe alert: ${error.message}`);
    }
  }
}
