-- ==============================================================================
-- Rasayani Desk — Update 5 (Human-Grade WhatsApp Receptionist & Reminder Engine)
-- Idempotent additive migration
-- ==============================================================================

-- 1. Opaque reminder short code sequence: RM-1001, RM-1002, ...
CREATE SEQUENCE IF NOT EXISTS reminder_short_seq START WITH 1001 INCREMENT BY 1;

-- Optional helper RPC so clients can fetch RM-xxxx safely via supabase.rpc('next_reminder_short_code')
CREATE OR REPLACE FUNCTION next_reminder_short_code()
RETURNS TEXT
LANGUAGE sql
AS $$
  SELECT 'RM-' || nextval('reminder_short_seq')::TEXT;
$$;

-- 2. Reminders table
CREATE TABLE IF NOT EXISTS reminders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  short_code TEXT NOT NULL UNIQUE DEFAULT ('RM-' || nextval('reminder_short_seq')::TEXT),
  reminder_type TEXT NOT NULL CHECK (
    reminder_type IN (
      'reminder',
      'meeting',
      'followup',
      'callback',
      'payment_chase',
      'birthday_wish',
      'custom'
    )
  ),
  title TEXT NOT NULL,
  description TEXT,
  party_name TEXT,
  linked_ledger_id UUID REFERENCES ledger_records(id) ON DELETE SET NULL,
  linked_booking_id UUID REFERENCES booking_requests(id) ON DELETE SET NULL,
  assignee_name TEXT,
  assignee_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  target_chat_jid TEXT NOT NULL,
  due_at TIMESTAMPTZ NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  recurrence_rule TEXT NOT NULL DEFAULT 'none' CHECK (
    recurrence_rule IN (
      'none',
      'daily',
      'weekdays',
      'weekly',
      'biweekly',
      'monthly',
      'custom_days'
    )
  ),
  recurrence_interval_days INT CHECK (
    recurrence_interval_days IS NULL OR recurrence_interval_days >= 1
  ),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (
    priority IN ('low', 'normal', 'high', 'urgent')
  ),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (
    status IN ('scheduled', 'fired', 'snoozed', 'done', 'cancelled')
  ),
  pre_alert_minutes INT NOT NULL DEFAULT 15 CHECK (pre_alert_minutes >= 0),
  pre_alert_sent_at TIMESTAMPTZ,
  fired_at TIMESTAMPTZ,
  alert_wa_message_id TEXT,
  snooze_count INT NOT NULL DEFAULT 0,
  escalation_sent_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_via TEXT NOT NULL DEFAULT 'whatsapp_command' CHECK (
    created_via IN (
      'whatsapp_text',
      'whatsapp_voice',
      'whatsapp_command',
      'dashboard',
      'auto_followup'
    )
  ),
  created_by_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reminders_org_status_due
  ON reminders (org_id, status, due_at ASC);

CREATE INDEX IF NOT EXISTS idx_reminders_org_msg_id
  ON reminders (org_id, alert_wa_message_id)
  WHERE alert_wa_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reminders_org_party
  ON reminders (org_id, LOWER(party_name))
  WHERE party_name IS NOT NULL;

-- 3. Per-org reminder preferences
CREATE TABLE IF NOT EXISTS reminder_prefs (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  quiet_hours_enabled BOOLEAN NOT NULL DEFAULT true,
  quiet_start_ist TEXT NOT NULL DEFAULT '22:00',
  quiet_end_ist TEXT NOT NULL DEFAULT '07:30',
  default_pre_alert_minutes INT NOT NULL DEFAULT 15,
  high_priority_nudge_minutes INT NOT NULL DEFAULT 30,
  auto_due_followup_days INT NOT NULL DEFAULT 3,
  auto_due_followup_enabled BOOLEAN NOT NULL DEFAULT true,
  auto_booking_prep_minutes INT NOT NULL DEFAULT 60,
  auto_booking_checkin_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO reminder_prefs (org_id)
VALUES ('org_rasayani_hyd')
ON CONFLICT (org_id) DO NOTHING;

-- 4. Enable reminders module flag for org_rasayani_hyd
UPDATE organizations
SET modules = jsonb_set(modules, '{reminders}', 'true'::jsonb)
WHERE id = 'org_rasayani_hyd';

-- 5. Extend audit_logs.action CHECK constraint with reminder_* actions
ALTER TABLE audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_action_check;

ALTER TABLE audit_logs
  ADD CONSTRAINT audit_logs_action_check CHECK (
    action IN (
      'create',
      'mark_paid',
      'mark_done',
      'void',
      'edit',
      'escalate',
      'undo',
      'status_change',
      'stock_deduct',
      'stock_restock',
      'approve_draft',
      'booking_confirmed',
      'booking_declined',
      'integration_updated',
      'integration_tested',
      'integration_deleted',
      'reminder_created',
      'reminder_pre_alert',
      'reminder_fired',
      'reminder_snoozed',
      'reminder_rescheduled',
      'reminder_done',
      'reminder_cancelled',
      'reminder_escalated'
    )
  );
