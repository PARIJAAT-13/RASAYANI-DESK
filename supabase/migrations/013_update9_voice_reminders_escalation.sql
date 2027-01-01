-- ==============================================================================
-- Rasayani Desk — Update 9 (₹0/Month Custom Uploaded Voice PTT Reminders &
-- Urgent Escalation Engine)
-- Idempotent additive migration
-- ==============================================================================

-- 1. Voice Profiles table (stores compact uploaded voice samples/clips <= 10 MB)
CREATE TABLE IF NOT EXISTS voice_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'clone_local' CHECK (
    mode IN ('clone_local', 'uploaded_clip', 'clone_cloud', 'edge_tts')
  ),
  language_code TEXT NOT NULL DEFAULT 'en-IN' CHECK (
    language_code IN ('auto', 'en-IN', 'hi-IN', 'te-IN')
  ),
  audio_mime_type TEXT,
  audio_size_bytes INT CHECK (
    audio_size_bytes IS NULL OR (audio_size_bytes > 0 AND audio_size_bytes <= 10485760)
  ),
  audio_duration_sec NUMERIC(6,2),
  audio_base64 TEXT,
  external_voice_id TEXT,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_profiles_org_slug
  ON voice_profiles (org_id, slug);

CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_profiles_org_single_default
  ON voice_profiles (org_id)
  WHERE is_default = true;

-- 2. Extend reminders table for PTT voice delivery & urgent escalation ladder
ALTER TABLE reminders
  ADD COLUMN IF NOT EXISTS delivery_mode TEXT NOT NULL DEFAULT 'text' CHECK (
    delivery_mode IN ('text', 'voice', 'urgent_voice')
  ),
  ADD COLUMN IF NOT EXISTS voice_profile_id UUID REFERENCES voice_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS voice_locale TEXT NOT NULL DEFAULT 'auto' CHECK (
    voice_locale IN ('auto', 'en-IN', 'hi-IN', 'te-IN')
  ),
  ADD COLUMN IF NOT EXISTS escalation_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS escalation_step INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS escalation_max_steps INT NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS next_escalation_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sent_wa_msg_ids TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  ADD COLUMN IF NOT EXISTS voice_fallback_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_reminders_next_escalation
  ON reminders (org_id, next_escalation_at)
  WHERE escalation_enabled = true
    AND acknowledged_at IS NULL
    AND next_escalation_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reminders_sent_wa_msg_ids
  ON reminders USING GIN (sent_wa_msg_ids);

-- 3. Extend reminder_prefs table for voice & urgent quiet-hours defaults
ALTER TABLE reminder_prefs
  ADD COLUMN IF NOT EXISTS default_delivery_mode TEXT NOT NULL DEFAULT 'text' CHECK (
    default_delivery_mode IN ('text', 'voice', 'urgent_voice')
  ),
  ADD COLUMN IF NOT EXISTS default_voice_profile_id UUID REFERENCES voice_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS default_voice_locale TEXT NOT NULL DEFAULT 'auto' CHECK (
    default_voice_locale IN ('auto', 'en-IN', 'hi-IN', 'te-IN')
  ),
  ADD COLUMN IF NOT EXISTS urgent_override_quiet_hours BOOLEAN NOT NULL DEFAULT false;

-- 4. Extend audit_logs.action CHECK constraint with Update 9 actions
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
      'reminder_escalated',
      'assistant_action',
      'leave_approved',
      'leave_rejected',
      'task_assigned',
      'task_completed',
      'bill_paid',
      'inbox_assigned',
      'inbox_note_added',
      'inbox_ticket_created',
      'broadcast_launched',
      'kb_training_approved',
      'mcp_tool_called',
      'voice_profile_uploaded',
      'reminder_voice_sent',
      'reminder_acknowledged'
    )
  );
