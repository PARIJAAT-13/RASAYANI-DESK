export type StaffRole = 'owner' | 'manager' | 'staff';

export type RecordType =
  | 'payment'
  | 'due'
  | 'task'
  | 'booking'
  | 'stock'
  | 'followup'
  | 'escalation'
  | 'expense';

export type RecordStatus =
  | 'open'
  | 'paid'
  | 'done'
  | 'void'
  | 'escalated'
  | 'draft_pending_approval';

export type SourceChannel =
  | 'slash_command'
  | 'hashtag'
  | 'emoji_reaction'
  | 'web_dashboard'
  | 'ai_brain'
  | 'ai_review_queue';

export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'document'
  | 'audio'
  | 'reaction'
  | 'unknown';

export type RawProcessingStatus =
  | 'received'
  | 'matched_core'
  | 'ignored'
  | 'unmatched_hook'
  | 'failed';

export type AuditAction =
  | 'create'
  | 'mark_paid'
  | 'mark_done'
  | 'void'
  | 'edit'
  | 'escalate'
  | 'undo'
  | 'status_change'
  | 'stock_deduct'
  | 'stock_restock'
  | 'approve_draft'
  | 'booking_confirmed'
  | 'booking_declined'
  | 'integration_updated'
  | 'integration_tested'
  | 'integration_deleted'
  | 'reminder_created'
  | 'reminder_pre_alert'
  | 'reminder_fired'
  | 'reminder_snoozed'
  | 'reminder_rescheduled'
  | 'reminder_done'
  | 'reminder_cancelled'
  | 'reminder_escalated'
  | 'assistant_action'
  | 'leave_approved'
  | 'leave_rejected'
  | 'task_assigned'
  | 'task_completed'
  | 'bill_paid'
  | 'inbox_assigned'
  | 'inbox_note_added'
  | 'inbox_ticket_created'
  | 'broadcast_launched'
  | 'kb_training_approved'
  | 'mcp_tool_called'
  | 'voice_profile_uploaded'
  | 'reminder_voice_sent'
  | 'reminder_acknowledged';

export type InboxChannel = 'meta_cloud' | 'baileys_group' | 'baileys_dm';
export type InboxThreadStatus = 'open' | 'pending' | 'resolved' | 'snoozed';

export interface InboxThread {
  id: string;
  org_id: string;
  channel: InboxChannel;
  external_chat_id: string;
  display_title: string;
  linked_conversation_id: string | null;
  assigned_staff_id: string | null;
  assigned_staff_name: string | null;
  status: InboxThreadStatus;
  labels: string[];
  last_message_preview: string | null;
  last_inbound_at: string | null;
  first_response_at: string | null;
  first_response_seconds: number | null;
  resolved_at: string | null;
  unread_count: number;
  is_unanswered: boolean;
  created_at: string;
  updated_at: string;
}

export interface InboxInternalNote {
  id: string;
  org_id: string;
  thread_id: string;
  author_name: string;
  note_body: string;
  mentions: string[];
  created_at: string;
}

export interface InboxLabel {
  id: string;
  org_id: string;
  name: string;
  color_hex: string;
}

export type BroadcastChannel = 'meta_cloud' | 'baileys_dm';
export type BroadcastStatus =
  | 'draft'
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled';

export interface BroadcastCampaign {
  id: string;
  org_id: string;
  name: string;
  channel: BroadcastChannel;
  segment_tag: string;
  message_template: string;
  status: BroadcastStatus;
  daily_cap: number;
  min_jitter_ms: number;
  max_jitter_ms: number;
  respect_quiet_hours: boolean;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  opted_out_skipped: number;
  scheduled_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface BroadcastRecipient {
  id: string;
  campaign_id: string;
  org_id: string;
  phone_e164: string;
  first_name: string;
  rendered_message: string;
  status: 'queued' | 'sent' | 'failed' | 'skipped_opt_out';
  error_message: string | null;
  sent_at: string | null;
  created_at: string;
}

export interface KbTrainingSuggestion {
  id: string;
  org_id: string;
  suggested_question: string;
  suggested_answer: string;
  source_excerpt: string | null;
  occurrence_count: number;
  confidence: number;
  status: 'pending' | 'approved' | 'dismissed';
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
}

export type AssistantNoteCategory =
  | 'memory'
  | 'sop'
  | 'template'
  | 'media_note'
  | 'handover';

export interface AssistantNote {
  id: string;
  org_id: string;
  topic_key: string;
  category: AssistantNoteCategory;
  title: string;
  content: string;
  tags: string[];
  created_by_staff_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssistantChecklistItem {
  id: string;
  org_id: string;
  list_name: string;
  item_text: string;
  is_checked: boolean;
  checked_at: string | null;
  created_by_staff_id: string | null;
  created_at: string;
}

export interface AssistantContact {
  id: string;
  org_id: string;
  display_name: string;
  phone_e164: string;
  role_or_tag: string | null;
  notes: string | null;
  is_private: boolean;
  created_at: string;
}

export interface RecurringBill {
  id: string;
  org_id: string;
  bill_name: string;
  amount_inr: number;
  due_day_of_month: number;
  category: string | null;
  last_paid_month: string | null;
  last_reminded_month: string | null;
  is_active: boolean;
  created_at: string;
}

export interface StaffTask {
  id: string;
  org_id: string;
  short_code: string;
  assignee_name: string;
  assignee_staff_id: string | null;
  title: string;
  due_at: string | null;
  priority: ReminderPriority;
  status: 'open' | 'in_progress' | 'done' | 'cancelled';
  created_by_staff_id: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface StaffAttendance {
  id: string;
  org_id: string;
  staff_id: string | null;
  staff_name: string;
  work_date_ist: string;
  checkin_at: string | null;
  checkout_at: string | null;
  total_minutes: number | null;
  note: string | null;
}

export interface StaffLeaveRequest {
  id: string;
  org_id: string;
  staff_id: string | null;
  staff_name: string;
  date_range_text: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  request_wa_message_id: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface AssistantHabit {
  id: string;
  org_id: string;
  habit_name: string;
  current_streak: number;
  best_streak: number;
  last_completed_date_ist: string | null;
  is_active: boolean;
  created_at: string;
}

export interface FocusSession {
  id: string;
  org_id: string;
  staff_id: string | null;
  target_chat_jid: string;
  task_label: string;
  duration_minutes: number;
  ends_at: string;
  status: 'active' | 'completed' | 'cancelled';
  notified_at: string | null;
  created_at: string;
}

export interface AssistantPoll {
  id: string;
  org_id: string;
  short_code: string;
  chat_jid: string;
  question: string;
  options: string[];
  votes: Record<string, number>;
  is_open: boolean;
  created_at: string;
}

export interface AssistantGoal {
  id: string;
  org_id: string;
  short_code: string;
  title: string;
  target_date_text: string | null;
  progress_pct: number;
  status: 'active' | 'achieved' | 'paused';
  created_at: string;
  updated_at: string;
}

export type ReminderType =
  | 'reminder'
  | 'meeting'
  | 'followup'
  | 'callback'
  | 'payment_chase'
  | 'birthday_wish'
  | 'custom';

export type RecurrenceRule =
  | 'none'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'biweekly'
  | 'monthly'
  | 'custom_days';

export type ReminderPriority = 'low' | 'normal' | 'high' | 'urgent';

export type ReminderStatus =
  | 'scheduled'
  | 'fired'
  | 'snoozed'
  | 'done'
  | 'cancelled';

export type ReminderCreatedVia =
  | 'whatsapp_text'
  | 'whatsapp_voice'
  | 'whatsapp_command'
  | 'dashboard'
  | 'auto_followup';

export type VoiceProfileMode =
  | 'clone_local'
  | 'uploaded_clip'
  | 'clone_cloud'
  | 'edge_tts';

export type VoiceLocale = 'auto' | 'en-IN' | 'hi-IN' | 'te-IN';

export type ReminderDeliveryMode = 'text' | 'voice' | 'urgent_voice';

export interface VoiceProfile {
  id: string;
  org_id: string;
  created_by_staff_id: string | null;
  name: string;
  slug: string;
  mode: VoiceProfileMode;
  language_code: VoiceLocale;
  audio_mime_type: string | null;
  audio_size_bytes: number | null;
  audio_duration_sec: number | null;
  audio_base64?: string | null;
  external_voice_id: string | null;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReminderRecord {
  id: string;
  org_id: string;
  short_code: string;
  reminder_type: ReminderType;
  title: string;
  description: string | null;
  party_name: string | null;
  linked_ledger_id: string | null;
  linked_booking_id: string | null;
  assignee_name: string | null;
  assignee_staff_id: string | null;
  target_chat_jid: string;
  due_at: string;
  timezone: string;
  recurrence_rule: RecurrenceRule;
  recurrence_interval_days: number | null;
  priority: ReminderPriority;
  status: ReminderStatus;
  pre_alert_minutes: number;
  pre_alert_sent_at: string | null;
  fired_at: string | null;
  alert_wa_message_id: string | null;
  snooze_count: number;
  escalation_sent_at: string | null;
  completed_at: string | null;
  created_via: ReminderCreatedVia;
  created_by_staff_id: string | null;
  delivery_mode?: ReminderDeliveryMode;
  voice_profile_id?: string | null;
  voice_locale?: VoiceLocale;
  escalation_enabled?: boolean;
  escalation_step?: number;
  escalation_max_steps?: number;
  next_escalation_at?: string | null;
  acknowledged_at?: string | null;
  sent_wa_msg_ids?: string[];
  voice_fallback_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReminderPrefs {
  org_id: string;
  quiet_hours_enabled: boolean;
  quiet_start_ist: string;
  quiet_end_ist: string;
  default_pre_alert_minutes: number;
  high_priority_nudge_minutes: number;
  auto_due_followup_days: number;
  auto_due_followup_enabled: boolean;
  auto_booking_prep_minutes: number;
  auto_booking_checkin_enabled: boolean;
  default_delivery_mode?: ReminderDeliveryMode;
  default_voice_profile_id?: string | null;
  default_voice_locale?: VoiceLocale;
  urgent_override_quiet_hours?: boolean;
  updated_at: string;
}

// ============================================================================
// Update 10 — Clinic Operations & Growth Suite Types
// ============================================================================

export type QueueVisitType = 'consultation' | 'panchakarma' | 'followup' | 'walk_in';
export type QueueTokenStatus = 'waiting' | 'with_doctor' | 'billing' | 'done' | 'skipped';

export interface ClinicQueueToken {
  id: string;
  org_id: string;
  queue_date: string;
  token_number: number;
  patient_name: string;
  patient_phone: string | null;
  patient_jid: string | null;
  visit_type: QueueVisitType;
  resource_name: string;
  status: QueueTokenStatus;
  appointment_id: string | null;
  notes: string | null;
  checked_in_at: string;
  called_at: string | null;
  completed_at: string | null;
  wa_last_notified_status: string | null;
}

export type ClinicResourceType = 'doctor' | 'therapy_room';

export interface ClinicResource {
  id: string;
  org_id: string;
  name: string;
  resource_type: ClinicResourceType;
  slot_duration_min: number;
  start_hour_ist: number;
  end_hour_ist: number;
  is_active: boolean;
  created_at: string;
}

export type ClinicAppointmentStatus =
  | 'pending'
  | 'confirmed'
  | 'checked_in'
  | 'completed'
  | 'rescheduled'
  | 'cancelled'
  | 'no_show';

export interface ClinicAppointment {
  id: string;
  org_id: string;
  resource_id: string;
  appt_ref: string;
  patient_name: string;
  patient_phone: string | null;
  patient_jid: string | null;
  treatment_label: string;
  slot_start_at: string;
  slot_end_at: string;
  status: ClinicAppointmentStatus;
  lead_id: string | null;
  reminder_24h_sent_at: string | null;
  reminder_2h_sent_at: string | null;
  patient_confirmed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type CallTaskReason =
  | 'unconfirmed_appt'
  | 'missed_call'
  | 'lead_callback'
  | 'post_visit_checkin'
  | 'refill_due'
  | 'manual';

export type CallTaskStatus = 'pending' | 'completed' | 'snoozed';

export type CallTaskOutcome =
  | 'answered'
  | 'no_answer'
  | 'busy'
  | 'callback'
  | 'booked'
  | 'not_interested';

export interface PatientCallTask {
  id: string;
  org_id: string;
  patient_name: string;
  patient_phone: string;
  patient_jid: string | null;
  reason: CallTaskReason;
  priority: number;
  status: CallTaskStatus;
  outcome: CallTaskOutcome | null;
  outcome_notes: string | null;
  due_at: string;
  callback_at: string | null;
  assigned_staff_id: string | null;
  wa_auto_reply_sent_at: string | null;
  linked_appointment_id: string | null;
  linked_lead_id: string | null;
  created_at: string;
  updated_at: string;
}

export type ClinicLeadSource =
  | 'whatsapp'
  | 'website_form'
  | 'qr_poster'
  | 'meta_ctwa'
  | 'missed_call'
  | 'walk_in'
  | 'referral';

export type ClinicLeadStage =
  | 'new'
  | 'contacted'
  | 'consult_booked'
  | 'visited'
  | 'repeat_patient'
  | 'lost';

export type ClinicLeadDripStatus =
  | 'active'
  | 'paused'
  | 'completed'
  | 'stopped_replied'
  | 'stopped_booked'
  | 'opted_out';

export type PostVisitStage =
  | 'none'
  | 'day3_sent'
  | 'day7_review_sent'
  | 'day25_refill_sent';

export interface ClinicLead {
  id: string;
  org_id: string;
  lead_ref: string;
  patient_name: string;
  patient_phone: string | null;
  patient_jid: string | null;
  source: ClinicLeadSource;
  treatment_interest: string;
  stage: ClinicLeadStage;
  estimated_value_inr: number;
  drip_status: ClinicLeadDripStatus;
  drip_step: number;
  next_drip_at: string | null;
  post_visit_stage: PostVisitStage;
  next_retention_at: string | null;
  visited_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeadQrCampaign {
  id: string;
  org_id: string;
  title: string;
  slug: string;
  treatment_tag: string;
  prefill_message: string;
  scans_count: number;
  created_at: string;
}

export type AuditActorType = 'whatsapp_user' | 'web_user' | 'system_dlq';

export type FailedEventType =
  | 'ingress_message'
  | 'emoji_reaction'
  | 'outbound_reply'
  | 'db_write';

export type FailedEventStatus = 'pending' | 'processing' | 'resolved' | 'dead';

export interface OrganizationModules {
  core: boolean;
  ai_brain: boolean;
  ai_receptionist?: boolean;
  digests?: boolean;
  cross_group?: boolean;
  erp_bus?: boolean;
  voice_ocr: boolean;
  reminders: boolean;
  super_assistant?: boolean;
  analytics: boolean;
  [key: string]: boolean | undefined;
}

export interface Organization {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  assistant_jid: string | null;
  admin_alert_jid: string | null;
  owner_group_jid?: string | null;
  ops_group_jids: string[];
  patient_group_jids: string[];
  modules: OrganizationModules;
  created_at: string;
  updated_at: string;
}

export interface StaffMember {
  id: string;
  org_id: string;
  display_name: string;
  phone_e164: string;
  jid: string | null;
  lid: string | null;
  role: StaffRole;
  is_active: boolean;
  is_online?: boolean;
  shift_start_ist?: string;
  shift_end_ist?: string;
  allowed_labels?: string[];
  created_at: string;
  updated_at: string;
}

export interface RawMessage {
  id: string;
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
  processing_status: RawProcessingStatus;
  created_at: string;
}

export interface LedgerRecord {
  id: string;
  short_code: string;
  org_id: string;
  record_type: RecordType;
  status: RecordStatus;
  amount_inr: number | null;
  currency: string;
  party_name: string | null;
  party_phone: string | null;
  description: string;
  category: string | null;
  due_at: string | null;
  source_channel: SourceChannel;
  source_chat_jid: string | null;
  source_wa_message_id: string | null;
  created_by_phone: string | null;
  created_by_role: StaffRole | null;
  utr_or_ref: string | null;
  ai_confidence: number | null;
  transcript: string | null;
  source_media_type: string | null;
  assignee_name?: string | null;
  payment_mode?: PaymentMode | null;
  is_patient_sensitive?: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export type DigestJobType = 'morning_roster' | 'dues_recall' | 'owner_digest';

export type DigestTriggerSource =
  | 'cron'
  | 'manual_command'
  | 'dashboard_preview';

export type DigestRunStatus = 'sent' | 'skipped_empty' | 'failed' | 'preview';

export interface DigestEnabledJobs {
  morning_roster: boolean;
  dues_recall: boolean;
  owner_digest: boolean;
  [key: string]: boolean;
}

export interface DigestSchedule {
  org_id: string;
  morning_roster_time: string;
  recall_time: string;
  owner_digest_time: string;
  ops_group_jid: string | null;
  owner_group_jid: string | null;
  enabled_jobs: DigestEnabledJobs;
  updated_at: string;
}

export interface DigestRun {
  id: string;
  org_id: string;
  job_type: DigestJobType;
  run_date_ist: string;
  triggered_by: DigestTriggerSource;
  status: DigestRunStatus;
  target_jid: string | null;
  items_count: number;
  summary_text: string;
  sent_message_id: string | null;
  error_message: string | null;
  created_at: string;
}

export type SourceGroupRole =
  | 'front_desk'
  | 'therapy'
  | 'pharmacy'
  | 'ops'
  | 'owner'
  | 'any';

export type DomainEventType =
  | 'booking.confirmed'
  | 'session.completed'
  | 'payment.logged'
  | 'task.sla_breached'
  | 'stock.low';

export type RoutingActionType =
  | 'post_therapy_checklist'
  | 'deduct_pharmacy_stock'
  | 'batch_for_owner_digest'
  | 'escalate_sla';

export type StateMachineEventStatus =
  | 'dispatched'
  | 'batched_for_digest'
  | 'skipped_no_target'
  | 'skipped_flag_off'
  | 'failed';

export interface GroupRoutingRule {
  id: string;
  org_id: string;
  source_group_role: SourceGroupRole;
  trigger_event: DomainEventType;
  target_group_jid: string | null;
  action_type: RoutingActionType;
  config: Record<string, unknown>;
  is_active: boolean;
  created_at: string;
}

export interface InventoryItem {
  id: string;
  org_id: string;
  sku: string;
  name: string;
  unit: string;
  current_stock: number;
  low_stock_threshold: number;
  updated_at: string;
}

export interface TherapyConsumable {
  id: string;
  org_id: string;
  therapy_keyword: string;
  inventory_item_id: string;
  qty_per_session: number;
  inventory_item?: InventoryItem;
}

export interface SlaEscalation {
  id: string;
  org_id: string;
  record_id: string;
  short_code: string;
  age_minutes: number;
  target_jid: string | null;
  sent_message_id: string | null;
  escalated_at: string;
}

export interface StateMachineEvent {
  id: string;
  org_id: string;
  event_type: string;
  source_group_jid: string | null;
  target_group_jid: string | null;
  record_id: string | null;
  short_code: string | null;
  status: StateMachineEventStatus;
  details: Record<string, unknown>;
  created_at: string;
}

export interface DomainEventBase {
  orgId: string;
  record: LedgerRecord;
  sourceGroupJid: string | null;
  senderJid?: string | null;
  rawText?: string | null;
  isBotGenerated?: boolean;
  occurredAtIso?: string;
}

export type DomainEvent =
  | (DomainEventBase & { type: 'booking.confirmed' })
  | (DomainEventBase & { type: 'session.completed' })
  | (DomainEventBase & { type: 'payment.logged' })
  | (DomainEventBase & { type: 'task.sla_breached'; ageMinutes: number })
  | (DomainEventBase & {
      type: 'stock.low';
      inventoryItem: InventoryItem;
      previousStock: number;
      newStock: number;
    });

export interface ApiKeyRecord {
  id: string;
  org_id: string;
  name: string;
  key_prefix: string;
  key_hash?: string;
  scopes: string[];
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
}

export interface WebhookEndpoint {
  id: string;
  org_id: string;
  name: string;
  target_url: string;
  signing_secret: string;
  event_filters: string[];
  is_active: boolean;
  created_at: string;
}

export type WebhookDeliveryStatus = 'delivered' | 'retrying' | 'failed';

export interface WebhookDelivery {
  id: string;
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
  created_at: string;
}

export type OutboundApiRequestStatus = 'queued' | 'sent' | 'failed';

export interface OutboundApiRequest {
  id: string;
  org_id: string;
  api_key_id: string | null;
  target_group_jid: string;
  message_text: string;
  media_url: string | null;
  status: OutboundApiRequestStatus;
  sent_message_id: string | null;
  error_message: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface WebhookEnvelope {
  event_id: string;
  event_type: string;
  org_id: string;
  group_id: string | null;
  source_message_id: string | null;
  trigger_mode: string;
  confidence: number;
  data: {
    ref_id: string;
    entity_name: string | null;
    amount: number | null;
    currency: string;
    mode: string | null;
    utr: string | null;
    status: string;
    logged_by_phone: string | null;
    [key: string]: unknown;
  };
  timestamp: string;
}

export type PaymentMode = 'UPI' | 'CASH' | 'CARD' | 'BANK';

export interface AIExtractionResult {
  is_actionable: boolean;
  record_type: 'payment' | 'expense' | 'due' | 'task' | 'booking' | 'stock' | 'followup' | 'none';
  status_hint: 'paid' | 'pending' | 'open';
  entity_name: string | null;
  amount: number | null;
  payment_mode: PaymentMode | null;
  utr_or_ref: string | null;
  due_date_iso: string | null;
  assignee_name: string | null;
  notes: string | null;
  transcript: string | null;
  confidence: number;
  clarification_question: string | null;
  reason: string;
}

export type PendingClarificationStatus =
  | 'waiting'
  | 'resolved'
  | 'expired'
  | 'cancelled';

export interface PendingClarification {
  id: string;
  org_id: string;
  group_jid: string;
  sender_phone: string;
  source_message_id: string;
  bot_prompt_message_id: string | null;
  draft_payload: AIExtractionResult & Record<string, unknown>;
  question_text: string;
  status: PendingClarificationStatus;
  expires_at: string;
  created_at: string;
}

export type AIReviewQueueStatus = 'pending' | 'approved' | 'dismissed';

export interface AIReviewQueueItem {
  id: string;
  org_id: string;
  group_jid: string;
  source_message_id: string;
  sender_phone: string | null;
  raw_text: string | null;
  transcript: string | null;
  media_type: string | null;
  suggested_payload: AIExtractionResult & Record<string, unknown>;
  confidence: number;
  reason: string | null;
  status: AIReviewQueueStatus;
  promoted_record_id: string | null;
  created_at: string;
}

export interface AuditLog {
  id: string;
  org_id: string;
  record_id: string | null;
  action: AuditAction;
  actor_type: AuditActorType;
  actor_identifier: string;
  actor_role: string | null;
  previous_state: Record<string, unknown> | null;
  new_state: Record<string, unknown> | null;
  reason: string | null;
  created_at: string;
}

export interface FailedEvent {
  id: string;
  org_id: string;
  event_type: FailedEventType;
  payload: Record<string, unknown>;
  error_message: string;
  retry_count: number;
  max_retries: number;
  next_retry_at: string;
  status: FailedEventStatus;
  last_error_at: string;
  created_at: string;
  updated_at: string;
}

export type SlashCommandName =
  | 'paid'
  | 'income'
  | 'collect'
  | 'received'
  | 'due'
  | 'undo'
  | 'edit'
  | 'today'
  | 'digest'
  | 'roster'
  | 'recall';

export interface ParsedSlashCommand {
  kind: 'slash_command';
  command: SlashCommandName;
  shortCode: string | null;
  amountInr: number | null;
  partyName: string | null;
  description: string;
  dueAtIso: string | null;
  statusPatch: RecordStatus | null;
  direction?: 'expense' | 'income' | null;
  rawArgs: string;
}

export type HashtagName =
  | 'paid'
  | 'due'
  | 'book'
  | 'stock'
  | 'followup'
  | 'ignore';

export interface ParsedHashtagMessage {
  kind: 'hashtag';
  tag: HashtagName;
  allTags: HashtagName[];
  amountInr: number | null;
  partyName: string | null;
  description: string;
  dueAtIso: string | null;
  direction?: 'expense' | 'income' | null;
}

export type EmojiIntent =
  | 'receipt_capture'
  | 'followup_24h'
  | 'mark_done_or_paid'
  | 'escalate'
  | 'void_or_ignore';

export interface ParsedEmojiReaction {
  kind: 'emoji_reaction';
  emoji: string;
  intent: EmojiIntent;
}

export type DeterministicParseResult =
  | ParsedSlashCommand
  | ParsedHashtagMessage
  | ParsedEmojiReaction
  | null;

// ─── Update 12A: Dynamic Custom Hashtag Routing Engine ───
export type HashtagTargetBucket =
  | 'income'
  | 'expense'
  | 'vendor_payment'
  | 'finance'
  | 'therapy'
  | 'notes'
  | 'reminders'
  | 'custom_log';

export interface HashtagRoute {
  id: string;
  org_id: string;
  hashtag: string;
  aliases: string[];
  display_label: string;
  target_bucket: HashtagTargetBucket;
  default_category: string;
  requires_amount: boolean;
  requires_party: boolean;
  requires_approval: boolean;
  description: string | null;
  is_active: boolean;
  is_system: boolean;
  created_by_staff_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeskCategoryLog {
  id: string;
  org_id: string;
  log_ref: string;
  hashtag: string;
  target_bucket: HashtagTargetBucket | string;
  category: string;
  title: string;
  party_name: string | null;
  amount_inr: number | null;
  raw_message: string;
  metadata: Record<string, unknown>;
  linked_record_id: string | null;
  created_by_staff_id: string | null;
  source_wa_msg_id: string | null;
  created_at: string;
}

// ─── Update 12B: Smart Clarification Follow-Up & Rough Drafts ───
export type DeskInputModality = 'text' | 'photo_ocr' | 'voice_note' | 'pdf_ocr';

export type DeskRoughCategory =
  | 'expense'
  | 'income'
  | 'vendor_payment'
  | 'finance'
  | 'therapy'
  | 'notes'
  | 'reminders'
  | 'uncategorized';

export type DeskRoughDraftStatus =
  | 'awaiting_reply'
  | 'in_drafts'
  | 'filed'
  | 'discarded';

export interface DeskRoughDraft {
  id: string;
  org_id: string;
  draft_ref: string;
  sender_staff_id: string | null;
  sender_name: string | null;
  group_jid: string;
  source_wa_msg_id: string | null;
  bot_followup_wa_msg_id: string | null;
  raw_text: string;
  input_modality: DeskInputModality;
  rough_category: DeskRoughCategory;
  suggested_hashtag: string | null;
  extracted_json: {
    amount_inr?: number | null;
    party_name?: string | null;
    title?: string | null;
    chosen_hashtag?: string | null;
    summary?: string | null;
    invoice_no?: string | null;
    date_text?: string | null;
    [key: string]: unknown;
  };
  missing_fields: string[];
  followup_question: string | null;
  followup_attempts: number;
  status: DeskRoughDraftStatus;
  filed_target_bucket: string | null;
  filed_record_ref: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

// ─── Update 12C: Multimodal Internal Desk Logging ───
export type DeskMediaModality = 'photo_ocr' | 'pdf_ocr' | 'voice_note';

export type DeskMediaRoutingOutcome =
  | 'auto_filed'
  | 'pending_approval'
  | 'rough_draft';

export interface DeskMediaLog {
  id: string;
  org_id: string;
  media_ref: string;
  sender_staff_id: string | null;
  sender_name: string | null;
  group_jid: string;
  source_wa_msg_id: string | null;
  modality: DeskMediaModality;
  mime_type: string;
  preview_base64: string | null;
  caption_text: string | null;
  ocr_or_transcript: string;
  detected_language: string;
  detected_hashtag: string | null;
  confidence: number;
  extracted_fields: {
    amount_inr?: number | null;
    party_name?: string | null;
    date_text?: string | null;
    invoice_no?: string | null;
    line_items?: string[];
    summary?: string | null;
    missing_fields?: string[];
    [key: string]: unknown;
  };
  routing_outcome: DeskMediaRoutingOutcome;
  linked_draft_id: string | null;
  linked_target_bucket: string | null;
  linked_record_ref: string | null;
  created_at: string;
}
