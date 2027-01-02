import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isExpenseRecord, isIncomeRecord } from '@rasayani/shared/parser';
import type {
  AIReviewQueueItem,
  AuditAction,
  AuditActorType,
  DigestJobType,
  DigestRun,
  DigestRunStatus,
  DigestSchedule,
  DigestTriggerSource,
  DomainEventType,
  FailedEvent,
  FailedEventType,
  GroupRoutingRule,
  InventoryItem,
  LedgerRecord,
  MessageType,
  Organization,
  OutboundApiRequest,
  PendingClarification,
  PendingClarificationStatus,
  RawMessage,
  RawProcessingStatus,
  RecordStatus,
  RecordType,
  SlaEscalation,
  SourceChannel,
  StaffMember,
  StaffRole,
  StateMachineEvent,
  StateMachineEventStatus,
  TherapyConsumable,
  WebhookDelivery,
  WebhookDeliveryStatus,
  WebhookEndpoint,
} from '@rasayani/shared/types';

export interface InsertRawMessageInput {
  org_id: string;
  wa_message_id: string;
  chat_jid: string;
  sender_jid: string;
  sender_phone: string | null;
  message_type: MessageType;
  body_text: string | null;
  quoted_wa_message_id: string | null;
  quoted_text: string | null;
  reaction_emoji: string | null;
  target_wa_message_id: string | null;
  raw_payload: Record<string, unknown>;
  is_group: boolean;
}

export interface CreateLedgerRecordInput {
  org_id: string;
  record_type: RecordType;
  status: RecordStatus;
  amount_inr: number | null;
  currency?: string;
  party_name: string | null;
  party_phone?: string | null;
  description: string;
  category?: string | null;
  due_at?: string | null;
  source_channel: SourceChannel;
  source_chat_jid: string | null;
  source_wa_message_id: string | null;
  created_by_phone: string | null;
  created_by_role: StaffRole | null;
  utr_or_ref?: string | null;
  ai_confidence?: number | null;
  transcript?: string | null;
  source_media_type?: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditActorContext {
  actorType: AuditActorType;
  actorIdentifier: string;
  actorRole: string | null;
  reason?: string | null;
}

export interface TodaySummaryResult {
  paidTotalInr: number;
  paidCount: number;
  expenseTotalInr: number;
  expenseCount: number;
  netTotalInr: number;
  dueOpenTotalInr: number;
  dueOpenCount: number;
  bookingsCount: number;
  stockCount: number;
  followupCount: number;
  escalationCount: number;
  draftsCount: number;
  draftsTotalInr: number;
}

export class SupabaseRepo {
  public readonly client: SupabaseClient;

  constructor(supabaseUrl: string, serviceRoleKey: string) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async getOrganization(orgId: string): Promise<Organization> {
    const { data, error } = await this.client
      .from('organizations')
      .select('*')
      .eq('id', orgId)
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to load organization ${orgId}: ${error?.message ?? 'not found'}`
      );
    }
    return data as Organization;
  }

  async upsertLidMapping(
    lid: string,
    phoneJid: string,
    phoneE164: string
  ): Promise<void> {
    const { error } = await this.client.from('jid_lid_map').upsert(
      {
        lid,
        phone_jid: phoneJid,
        phone_e164: phoneE164,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'lid' }
    );
    if (error) {
      throw new Error(`Failed to upsert LID mapping (${lid}): ${error.message}`);
    }
  }

  async resolveLidFromDb(
    lid: string
  ): Promise<{ phone_jid: string; phone_e164: string } | null> {
    const { data, error } = await this.client
      .from('jid_lid_map')
      .select('phone_jid, phone_e164')
      .eq('lid', lid)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to lookup LID ${lid}: ${error.message}`);
    }
    return data as { phone_jid: string; phone_e164: string } | null;
  }

  async getStaffMember(
    orgId: string,
    phoneE164: string | null,
    senderJid: string
  ): Promise<StaffMember | null> {
    let query = this.client
      .from('staff_members')
      .select('*')
      .eq('org_id', orgId)
      .eq('is_active', true);

    if (phoneE164) {
      query = query.or(
        `phone_e164.eq.${phoneE164},jid.eq.${senderJid},lid.eq.${senderJid}`
      );
    } else {
      query = query.or(`jid.eq.${senderJid},lid.eq.${senderJid}`);
    }

    const { data, error } = await query.limit(1).maybeSingle();
    if (error) {
      throw new Error(`Failed to query staff_members: ${error.message}`);
    }
    return data as StaffMember | null;
  }

  async insertRawMessage(
    input: InsertRawMessageInput
  ): Promise<{ row: RawMessage; duplicate: boolean }> {
    const { data: existing } = await this.client
      .from('raw_messages')
      .select('*')
      .eq('org_id', input.org_id)
      .eq('wa_message_id', input.wa_message_id)
      .maybeSingle();

    if (existing) {
      return { row: existing as RawMessage, duplicate: true };
    }

    const { data, error } = await this.client
      .from('raw_messages')
      .insert({
        ...input,
        processing_status: 'received',
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to insert raw_message (${input.wa_message_id}): ${error?.message ?? 'unknown'}`
      );
    }
    return { row: data as RawMessage, duplicate: false };
  }

  async updateRawMessageStatus(
    rawMessageId: string,
    status: RawProcessingStatus
  ): Promise<void> {
    const { error } = await this.client
      .from('raw_messages')
      .update({ processing_status: status })
      .eq('id', rawMessageId);

    if (error) {
      throw new Error(
        `Failed to update raw_message ${rawMessageId} status: ${error.message}`
      );
    }
  }

  async getRawMessageByWaId(
    orgId: string,
    waMessageId: string
  ): Promise<RawMessage | null> {
    const { data, error } = await this.client
      .from('raw_messages')
      .select('*')
      .eq('org_id', orgId)
      .eq('wa_message_id', waMessageId)
      .maybeSingle();

    if (error) {
      throw new Error(
        `Failed to get raw_message ${waMessageId}: ${error.message}`
      );
    }
    return data as RawMessage | null;
  }

  async createLedgerRecord(
    input: CreateLedgerRecordInput,
    audit: AuditActorContext
  ): Promise<LedgerRecord> {
    // Bug #1: Strict 1-to-1 idempotency per (org_id, source_wa_message_id)
    if (input.source_wa_message_id) {
      const { data: existing } = await this.client
        .from('ledger_records')
        .select('*')
        .eq('org_id', input.org_id)
        .eq('source_wa_message_id', input.source_wa_message_id)
        .neq('status', 'void')
        .limit(1)
        .maybeSingle();
      if (existing) {
        return normalizeLedgerRecord(existing);
      }
    }

    const { data, error } = await this.client
      .from('ledger_records')
      .insert({
        org_id: input.org_id,
        record_type: input.record_type,
        status: input.status,
        amount_inr: input.amount_inr,
        currency: input.currency ?? 'INR',
        party_name: input.party_name,
        party_phone: input.party_phone ?? null,
        description: input.description,
        category: input.category ?? null,
        due_at: input.due_at ?? null,
        source_channel: input.source_channel,
        source_chat_jid: input.source_chat_jid,
        source_wa_message_id: input.source_wa_message_id,
        created_by_phone: input.created_by_phone,
        created_by_role: input.created_by_role,
        utr_or_ref: input.utr_or_ref ?? null,
        ai_confidence: input.ai_confidence ?? null,
        transcript: input.transcript ?? null,
        source_media_type: input.source_media_type ?? null,
        metadata: input.metadata ?? {},
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to create ledger_record: ${error?.message ?? 'unknown'}`
      );
    }

    const record = normalizeLedgerRecord(data);
    await this.writeAuditLog({
      org_id: record.org_id,
      record_id: record.id,
      action: 'create',
      actor_type: audit.actorType,
      actor_identifier: audit.actorIdentifier,
      actor_role: audit.actorRole,
      previous_state: null,
      new_state: record as unknown as Record<string, unknown>,
      reason: audit.reason ?? null,
    });

    return record;
  }

  async findRecordByWaMessageId(
    orgId: string,
    waMessageId: string
  ): Promise<LedgerRecord | null> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .eq('source_wa_message_id', waMessageId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(
        `Failed to find record by wa_message_id ${waMessageId}: ${error.message}`
      );
    }
    return data ? normalizeLedgerRecord(data) : null;
  }

  async findRecordByShortCode(
    orgId: string,
    shortCode: string
  ): Promise<LedgerRecord | null> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .eq('short_code', shortCode.toUpperCase())
      .maybeSingle();

    if (error) {
      throw new Error(
        `Failed to find record ${shortCode}: ${error.message}`
      );
    }
    return data ? normalizeLedgerRecord(data) : null;
  }

  async findLastRecordByActor(
    orgId: string,
    actorPhone: string
  ): Promise<LedgerRecord | null> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .eq('created_by_phone', actorPhone)
      .neq('status', 'void')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(
        `Failed to find last record for actor ${actorPhone}: ${error.message}`
      );
    }
    return data ? normalizeLedgerRecord(data) : null;
  }

  async findLastActiveRecord(orgId: string): Promise<LedgerRecord | null> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .neq('status', 'void')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to find last active record: ${error.message}`);
    }
    return data ? normalizeLedgerRecord(data) : null;
  }

  async updateLedgerRecord(
    existing: LedgerRecord,
    patch: Partial<{
      status: RecordStatus;
      amount_inr: number | null;
      description: string;
      due_at: string | null;
      metadata: Record<string, unknown>;
    }>,
    action: AuditAction,
    audit: AuditActorContext
  ): Promise<LedgerRecord> {
    const { data, error } = await this.client
      .from('ledger_records')
      .update(patch)
      .eq('id', existing.id)
      .eq('org_id', existing.org_id)
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to update ledger_record ${existing.short_code}: ${error?.message ?? 'unknown'}`
      );
    }

    const updated = normalizeLedgerRecord(data);
    await this.writeAuditLog({
      org_id: updated.org_id,
      record_id: updated.id,
      action,
      actor_type: audit.actorType,
      actor_identifier: audit.actorIdentifier,
      actor_role: audit.actorRole,
      previous_state: existing as unknown as Record<string, unknown>,
      new_state: updated as unknown as Record<string, unknown>,
      reason: audit.reason ?? null,
    });

    return updated;
  }

  async getTodaySummary(
    orgId: string,
    startIso: string,
    endIso: string
  ): Promise<TodaySummaryResult> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('record_type, status, amount_inr, category, metadata')
      .eq('org_id', orgId)
      .gte('created_at', startIso)
      .lte('created_at', endIso)
      .neq('status', 'void');

    if (error) {
      throw new Error(`Failed to load /today summary: ${error.message}`);
    }

    const summary: TodaySummaryResult = {
      paidTotalInr: 0,
      paidCount: 0,
      expenseTotalInr: 0,
      expenseCount: 0,
      netTotalInr: 0,
      dueOpenTotalInr: 0,
      dueOpenCount: 0,
      bookingsCount: 0,
      stockCount: 0,
      followupCount: 0,
      escalationCount: 0,
      draftsCount: 0,
      draftsTotalInr: 0,
    };

    for (const row of data ?? []) {
      const amount = row.amount_inr !== null ? Number(row.amount_inr) : 0;
      if (row.status === 'draft_pending_approval') {
        summary.draftsCount += 1;
        summary.draftsTotalInr += amount;
        continue;
      }
      if (isExpenseRecord(row)) {
        summary.expenseTotalInr += amount;
        summary.expenseCount += 1;
      } else if (isIncomeRecord(row)) {
        summary.paidTotalInr += amount;
        summary.paidCount += 1;
      } else if (row.record_type === 'due' && row.status === 'open') {
        summary.dueOpenTotalInr += amount;
        summary.dueOpenCount += 1;
      }
      if (row.record_type === 'booking') summary.bookingsCount += 1;
      if (row.record_type === 'stock') summary.stockCount += 1;
      if (row.record_type === 'followup') summary.followupCount += 1;
      if (row.record_type === 'escalation' || row.status === 'escalated') {
        summary.escalationCount += 1;
      }
    }

    summary.netTotalInr = summary.paidTotalInr - summary.expenseTotalInr;
    return summary;
  }

  async writeAuditLog(entry: {
    org_id: string;
    record_id: string | null;
    action: AuditAction;
    actor_type: AuditActorType;
    actor_identifier: string;
    actor_role: string | null;
    previous_state: Record<string, unknown> | null;
    new_state: Record<string, unknown> | null;
    reason: string | null;
  }): Promise<void> {
    const { error } = await this.client.from('audit_logs').insert(entry);
    if (error) {
      throw new Error(`Failed to write audit_log: ${error.message}`);
    }
  }

  async enqueueFailedEvent(
    orgId: string,
    eventType: FailedEventType,
    payload: Record<string, unknown>,
    errorMessage: string,
    maxRetries = 3
  ): Promise<FailedEvent> {
    const initialRetryAt = new Date(Date.now() + 5000).toISOString();
    const { data, error } = await this.client
      .from('failed_events')
      .insert({
        org_id: orgId,
        event_type: eventType,
        payload,
        error_message: errorMessage,
        retry_count: 0,
        max_retries: maxRetries,
        next_retry_at: initialRetryAt,
        status: 'pending',
        last_error_at: new Date().toISOString(),
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to enqueue failed_event: ${error?.message ?? 'unknown'}`
      );
    }
    return data as FailedEvent;
  }

  async fetchDueFailedEvents(limit = 10): Promise<FailedEvent[]> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from('failed_events')
      .select('*')
      .eq('status', 'pending')
      .lte('next_retry_at', nowIso)
      .order('next_retry_at', { ascending: true })
      .limit(limit);

    if (error) {
      throw new Error(`Failed to fetch failed_events: ${error.message}`);
    }
    return (data ?? []) as FailedEvent[];
  }

  async markFailedEventProcessing(id: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('failed_events')
      .update({ status: 'processing' })
      .eq('id', id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to claim failed_event ${id}: ${error.message}`);
    }
    return Boolean(data);
  }

  async markFailedEventResolved(id: string): Promise<void> {
    const { error } = await this.client
      .from('failed_events')
      .update({ status: 'resolved' })
      .eq('id', id);

    if (error) {
      throw new Error(`Failed to resolve failed_event ${id}: ${error.message}`);
    }
  }

  async scheduleFailedEventRetry(
    id: string,
    nextRetryCount: number,
    nextRetryAtIso: string,
    errorMessage: string
  ): Promise<void> {
    const { error } = await this.client
      .from('failed_events')
      .update({
        status: 'pending',
        retry_count: nextRetryCount,
        next_retry_at: nextRetryAtIso,
        error_message: errorMessage,
        last_error_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (error) {
      throw new Error(`Failed to reschedule failed_event ${id}: ${error.message}`);
    }
  }

  async markFailedEventDead(
    id: string,
    finalRetryCount: number,
    errorMessage: string
  ): Promise<void> {
    const { error } = await this.client
      .from('failed_events')
      .update({
        status: 'dead',
        retry_count: finalRetryCount,
        error_message: errorMessage,
        last_error_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (error) {
      throw new Error(`Failed to mark failed_event ${id} dead: ${error.message}`);
    }
  }

  async findRecordByUtr(
    orgId: string,
    utrOrRef: string
  ): Promise<LedgerRecord | null> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .eq('utr_or_ref', utrOrRef)
      .neq('status', 'void')
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to lookup UTR ${utrOrRef}: ${error.message}`);
    }
    return data ? normalizeLedgerRecord(data) : null;
  }

  async findRecentSimilarRecord(
    orgId: string,
    amountInr: number,
    entityName: string | null,
    windowMinutes = 10
  ): Promise<LedgerRecord | null> {
    const cutoffIso = new Date(
      Date.now() - windowMinutes * 60 * 1000
    ).toISOString();

    const { data, error } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .eq('amount_inr', amountInr)
      .neq('status', 'void')
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(10);

    if (error) {
      throw new Error(`Failed to check soft duplicate: ${error.message}`);
    }

    const rows = (data ?? []).map((r) => normalizeLedgerRecord(r));
    if (rows.length === 0) return null;

    if (!entityName) {
      return rows[0];
    }

    const needle = entityName.trim().toLowerCase();
    const matched = rows.find((r) => {
      const party = r.party_name?.trim().toLowerCase() ?? '';
      return (
        party === needle ||
        party.includes(needle) ||
        needle.includes(party)
      );
    });

    return matched ?? null;
  }

  async findMatchingEntityNames(
    orgId: string,
    tokenPrefix: string
  ): Promise<string[]> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('party_name')
      .eq('org_id', orgId)
      .neq('status', 'void')
      .ilike('party_name', `${tokenPrefix}%`)
      .order('created_at', { ascending: false })
      .limit(30);

    if (error) {
      throw new Error(
        `Failed to query entity names for ${tokenPrefix}: ${error.message}`
      );
    }

    const names: string[] = [];
    for (const row of data ?? []) {
      if (typeof row.party_name === 'string' && row.party_name.trim()) {
        names.push(row.party_name.trim());
      }
    }
    return names;
  }

  async createPendingClarification(input: {
    org_id: string;
    group_jid: string;
    sender_phone: string;
    source_message_id: string;
    draft_payload: Record<string, unknown>;
    question_text: string;
  }): Promise<PendingClarification> {
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const { data, error } = await this.client
      .from('pending_clarifications')
      .insert({
        ...input,
        status: 'waiting',
        expires_at: expiresAt,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to create pending_clarification: ${error?.message ?? 'unknown'}`
      );
    }
    return data as PendingClarification;
  }

  async setClarificationBotMessageId(
    id: string,
    botMessageId: string
  ): Promise<void> {
    const { error } = await this.client
      .from('pending_clarifications')
      .update({ bot_prompt_message_id: botMessageId })
      .eq('id', id);

    if (error) {
      throw new Error(
        `Failed to update bot_prompt_message_id on ${id}: ${error.message}`
      );
    }
  }

  async findActiveClarification(params: {
    orgId: string;
    groupJid: string;
    senderPhone: string;
    quotedBotMessageId: string | null;
    isGroup?: boolean;
  }): Promise<PendingClarification | null> {
    const nowIso = new Date().toISOString();

    if (params.quotedBotMessageId) {
      const { data, error } = await this.client
        .from('pending_clarifications')
        .select('*')
        .eq('org_id', params.orgId)
        .eq('bot_prompt_message_id', params.quotedBotMessageId)
        .eq('status', 'waiting')
        .gt('expires_at', nowIso)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        throw new Error(
          `Failed to find clarification by quoted bot id: ${error.message}`
        );
      }
      if (data) return data as PendingClarification;
    }

    // Strict quoted-reply lock: group chats never fall back to sender + TTL matching
    if (params.isGroup) {
      return null;
    }

    const { data, error } = await this.client
      .from('pending_clarifications')
      .select('*')
      .eq('org_id', params.orgId)
      .eq('group_jid', params.groupJid)
      .eq('sender_phone', params.senderPhone)
      .eq('status', 'waiting')
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to find active clarification: ${error.message}`);
    }
    return data as PendingClarification | null;
  }

  async updateClarificationStatus(
    id: string,
    status: PendingClarificationStatus
  ): Promise<void> {
    const { error } = await this.client
      .from('pending_clarifications')
      .update({ status })
      .eq('id', id);

    if (error) {
      throw new Error(
        `Failed to update clarification ${id} status: ${error.message}`
      );
    }
  }

  async enqueueAIReviewItem(input: {
    org_id: string;
    group_jid: string;
    source_message_id: string;
    sender_phone: string | null;
    raw_text: string | null;
    transcript: string | null;
    media_type: string | null;
    suggested_payload: Record<string, unknown>;
    confidence: number;
    reason: string | null;
  }): Promise<AIReviewQueueItem> {
    const { data, error } = await this.client
      .from('ai_review_queue')
      .insert({
        ...input,
        status: 'pending',
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to enqueue ai_review_queue item: ${error?.message ?? 'unknown'}`
      );
    }
    return data as AIReviewQueueItem;
  }

  async getDigestSchedule(orgId: string): Promise<DigestSchedule | null> {
    const { data, error } = await this.client
      .from('digest_schedules')
      .select('*')
      .eq('org_id', orgId)
      .maybeSingle();

    if (error) {
      throw new Error(
        `Failed to load digest_schedule for ${orgId}: ${error.message}`
      );
    }
    return data as DigestSchedule | null;
  }

  async listAllDigestSchedules(): Promise<DigestSchedule[]> {
    const { data, error } = await this.client
      .from('digest_schedules')
      .select('*');

    if (error) {
      throw new Error(`Failed to list digest_schedules: ${error.message}`);
    }
    return (data ?? []) as DigestSchedule[];
  }

  async getDigestCandidateRecords(orgId: string): Promise<LedgerRecord[]> {
    const { data, error } = await this.client
      .from('ledger_records')
      .select('*')
      .eq('org_id', orgId)
      .neq('status', 'void')
      .order('created_at', { ascending: false })
      .limit(1000);

    if (error) {
      throw new Error(
        `Failed to query ledger_records for digest: ${error.message}`
      );
    }
    return (data ?? []).map((r) => normalizeLedgerRecord(r));
  }

  async hasCronDigestRun(
    orgId: string,
    jobType: DigestJobType,
    runDateIst: string
  ): Promise<boolean> {
    const { data, error } = await this.client
      .from('digest_runs')
      .select('id')
      .eq('org_id', orgId)
      .eq('job_type', jobType)
      .eq('run_date_ist', runDateIst)
      .eq('triggered_by', 'cron')
      .in('status', ['sent', 'skipped_empty'])
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(
        `Failed to check digest_runs idempotency: ${error.message}`
      );
    }
    return Boolean(data);
  }

  async recordDigestRun(input: {
    org_id: string;
    job_type: DigestJobType;
    run_date_ist: string;
    triggered_by: DigestTriggerSource;
    status: DigestRunStatus;
    target_jid: string | null;
    items_count: number;
    summary_text: string;
    error_message?: string | null;
  }): Promise<DigestRun | null> {
    const { data, error } = await this.client
      .from('digest_runs')
      .insert({
        ...input,
        error_message: input.error_message ?? null,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        return null;
      }
      throw new Error(`Failed to record digest_run: ${error.message}`);
    }
    return data as DigestRun;
  }

  async updateDigestRunSentMessageId(
    runId: string,
    sentMessageId: string
  ): Promise<void> {
    const { error } = await this.client
      .from('digest_runs')
      .update({ sent_message_id: sentMessageId })
      .eq('id', runId);

    if (error) {
      throw new Error(
        `Failed to update digest_run ${runId} sent_message_id: ${error.message}`
      );
    }
  }

  async getActiveRoutingRules(
    orgId: string,
    triggerEvent: DomainEventType
  ): Promise<GroupRoutingRule[]> {
    const { data, error } = await this.client
      .from('group_routing_rules')
      .select('*')
      .eq('org_id', orgId)
      .eq('trigger_event', triggerEvent)
      .eq('is_active', true);

    if (error) {
      throw new Error(
        `Failed to load group_routing_rules for ${orgId}/${triggerEvent}: ${error.message}`
      );
    }
    return (data ?? []) as GroupRoutingRule[];
  }

  async listActiveSlaRules(): Promise<GroupRoutingRule[]> {
    const { data, error } = await this.client
      .from('group_routing_rules')
      .select('*')
      .eq('trigger_event', 'task.sla_breached')
      .eq('is_active', true);

    if (error) {
      throw new Error(`Failed to list active SLA rules: ${error.message}`);
    }
    return (data ?? []) as GroupRoutingRule[];
  }

  async getTherapyConsumablesWithItems(
    orgId: string
  ): Promise<TherapyConsumable[]> {
    const { data, error } = await this.client
      .from('therapy_consumables')
      .select('*, inventory_item:inventory_items(*)')
      .eq('org_id', orgId);

    if (error) {
      throw new Error(
        `Failed to load therapy_consumables for ${orgId}: ${error.message}`
      );
    }

    return (data ?? []).map((row) => {
      const inv = (row as { inventory_item?: Record<string, unknown> })
        .inventory_item;
      return {
        id: row.id as string,
        org_id: row.org_id as string,
        therapy_keyword: row.therapy_keyword as string,
        inventory_item_id: row.inventory_item_id as string,
        qty_per_session: Number(row.qty_per_session),
        inventory_item: inv
          ? {
              ...(inv as unknown as InventoryItem),
              current_stock: Number(inv.current_stock),
              low_stock_threshold: Number(inv.low_stock_threshold),
            }
          : undefined,
      };
    });
  }

  async updateInventoryStock(
    itemId: string,
    orgId: string,
    nextStock: number,
    audit: AuditActorContext & { recordId?: string | null }
  ): Promise<InventoryItem> {
    const { data: prev } = await this.client
      .from('inventory_items')
      .select('*')
      .eq('id', itemId)
      .eq('org_id', orgId)
      .maybeSingle();

    const { data, error } = await this.client
      .from('inventory_items')
      .update({ current_stock: nextStock })
      .eq('id', itemId)
      .eq('org_id', orgId)
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to update inventory_item ${itemId}: ${error?.message ?? 'unknown'}`
      );
    }

    await this.writeAuditLog({
      org_id: orgId,
      record_id: audit.recordId ?? null,
      action: 'stock_deduct',
      actor_type: audit.actorType,
      actor_identifier: audit.actorIdentifier,
      actor_role: audit.actorRole,
      previous_state: prev as Record<string, unknown> | null,
      new_state: data as Record<string, unknown>,
      reason: audit.reason ?? null,
    });

    return {
      ...(data as InventoryItem),
      current_stock: Number(data.current_stock),
      low_stock_threshold: Number(data.low_stock_threshold),
    };
  }

  async findBreachedSlaRecords(
    orgId: string,
    cutoffIso: string
  ): Promise<LedgerRecord[]> {
    const [{ data: recordsData, error: recErr }, { data: escalatedData, error: escErr }] =
      await Promise.all([
        this.client
          .from('ledger_records')
          .select('*')
          .eq('org_id', orgId)
          .in('record_type', ['task', 'booking', 'followup'])
          .eq('status', 'open')
          .lte('created_at', cutoffIso)
          .order('created_at', { ascending: true })
          .limit(50),
        this.client
          .from('sla_escalations')
          .select('record_id')
          .eq('org_id', orgId),
      ]);

    if (recErr) {
      throw new Error(`Failed to query SLA records: ${recErr.message}`);
    }
    if (escErr) {
      throw new Error(`Failed to query sla_escalations: ${escErr.message}`);
    }

    const escalatedIds = new Set(
      (escalatedData ?? []).map((r) => r.record_id as string)
    );

    return (recordsData ?? [])
      .filter((r) => !escalatedIds.has(r.id as string))
      .map((r) => normalizeLedgerRecord(r));
  }

  async createSlaEscalation(input: {
    org_id: string;
    record_id: string;
    short_code: string;
    age_minutes: number;
    target_jid: string | null;
  }): Promise<SlaEscalation | null> {
    const { data, error } = await this.client
      .from('sla_escalations')
      .insert(input)
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        return null;
      }
      throw new Error(`Failed to insert sla_escalation: ${error.message}`);
    }
    return data as SlaEscalation;
  }

  async updateSlaEscalationSentMessageId(
    escalationId: string,
    sentMessageId: string
  ): Promise<void> {
    const { error } = await this.client
      .from('sla_escalations')
      .update({ sent_message_id: sentMessageId })
      .eq('id', escalationId);

    if (error) {
      throw new Error(
        `Failed to update sla_escalation ${escalationId}: ${error.message}`
      );
    }
  }

  async logStateMachineEvent(input: {
    org_id: string;
    event_type: string;
    source_group_jid: string | null;
    target_group_jid: string | null;
    record_id: string | null;
    short_code: string | null;
    status: StateMachineEventStatus;
    details?: Record<string, unknown>;
  }): Promise<StateMachineEvent> {
    const { data, error } = await this.client
      .from('state_machine_events')
      .insert({
        ...input,
        details: input.details ?? {},
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to insert state_machine_event: ${error?.message ?? 'unknown'}`
      );
    }
    return data as StateMachineEvent;
  }

  async getActiveWebhookEndpoints(orgId: string): Promise<WebhookEndpoint[]> {
    const { data, error } = await this.client
      .from('webhook_endpoints')
      .select('*')
      .eq('org_id', orgId)
      .eq('is_active', true);

    if (error) {
      throw new Error(
        `Failed to load webhook_endpoints for ${orgId}: ${error.message}`
      );
    }
    return (data ?? []) as WebhookEndpoint[];
  }

  async recordWebhookDelivery(input: {
    org_id: string;
    webhook_endpoint_id: string;
    event_id: string;
    event_type: string;
    payload: Record<string, unknown>;
    signature: string;
    http_status: number | null;
    response_snippet: string | null;
    attempt_count: number;
    status: WebhookDeliveryStatus;
  }): Promise<WebhookDelivery> {
    const { data, error } = await this.client
      .from('webhook_deliveries')
      .insert(input)
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to insert webhook_delivery: ${error?.message ?? 'unknown'}`
      );
    }
    return data as WebhookDelivery;
  }

  async fetchQueuedOutboundApiRequests(
    limit = 10
  ): Promise<OutboundApiRequest[]> {
    const { data, error } = await this.client
      .from('outbound_api_requests')
      .select('*')
      .eq('status', 'queued')
      .order('created_at', { ascending: true })
      .limit(limit);

    if (error) {
      throw new Error(
        `Failed to fetch outbound_api_requests: ${error.message}`
      );
    }
    return (data ?? []) as OutboundApiRequest[];
  }

  async markOutboundApiRequestSent(
    id: string,
    sentMessageId: string | null
  ): Promise<void> {
    const { error } = await this.client
      .from('outbound_api_requests')
      .update({
        status: 'sent',
        sent_message_id: sentMessageId,
        sent_at: new Date().toISOString(),
      })
      .eq('id', id);

    if (error) {
      throw new Error(
        `Failed to mark outbound_api_request ${id} sent: ${error.message}`
      );
    }
  }

  async markOutboundApiRequestFailed(
    id: string,
    errorMessage: string
  ): Promise<void> {
    const { error } = await this.client
      .from('outbound_api_requests')
      .update({
        status: 'failed',
        error_message: errorMessage.slice(0, 500),
      })
      .eq('id', id);

    if (error) {
      throw new Error(
        `Failed to mark outbound_api_request ${id} failed: ${error.message}`
      );
    }
  }
}

function normalizeLedgerRecord(row: Record<string, unknown>): LedgerRecord {
  return {
    ...(row as unknown as LedgerRecord),
    amount_inr:
      row.amount_inr === null || row.amount_inr === undefined
        ? null
        : Number(row.amount_inr),
    ai_confidence:
      row.ai_confidence === null || row.ai_confidence === undefined
        ? null
        : Number(row.ai_confidence),
    is_patient_sensitive: Boolean(row.is_patient_sensitive),
  };
}
