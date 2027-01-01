-- ==============================================================================
-- Rasayani Desk — Update 7 (The Periskope-Killer Enterprise Suite)
-- Idempotent additive migration
-- ==============================================================================

-- 1. Extend staff_members with online/shift/label-scoping fields
ALTER TABLE staff_members
  ADD COLUMN IF NOT EXISTS is_online BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS shift_start_ist TEXT NOT NULL DEFAULT '09:00',
  ADD COLUMN IF NOT EXISTS shift_end_ist TEXT NOT NULL DEFAULT '20:00',
  ADD COLUMN IF NOT EXISTS allowed_labels TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- 2. Extend receptionist_contacts with STOP opt-out tracking
ALTER TABLE receptionist_contacts
  ADD COLUMN IF NOT EXISTS opted_out_broadcast BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS opted_out_at TIMESTAMPTZ;

-- 3. Unified Inbox & Private Internal Notes
CREATE TABLE IF NOT EXISTS inbox_threads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('meta_cloud', 'baileys_group', 'baileys_dm')),
  external_chat_id TEXT NOT NULL,
  display_title TEXT NOT NULL,
  linked_conversation_id UUID REFERENCES receptionist_conversations(id) ON DELETE SET NULL,
  assigned_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  assigned_staff_name TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved', 'snoozed')),
  labels TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  last_message_preview TEXT,
  last_inbound_at TIMESTAMPTZ,
  first_response_at TIMESTAMPTZ,
  first_response_seconds INT,
  resolved_at TIMESTAMPTZ,
  unread_count INT NOT NULL DEFAULT 0,
  is_unanswered BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, channel, external_chat_id)
);

CREATE INDEX IF NOT EXISTS idx_inbox_threads_org_status_updated
  ON inbox_threads (org_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS inbox_internal_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  thread_id UUID NOT NULL REFERENCES inbox_threads(id) ON DELETE CASCADE,
  author_name TEXT NOT NULL,
  note_body TEXT NOT NULL,
  mentions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inbox_internal_notes_thread_created
  ON inbox_internal_notes (thread_id, created_at ASC);

CREATE TABLE IF NOT EXISTS inbox_labels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#0F766E'
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inbox_labels_org_lower_name
  ON inbox_labels (org_id, LOWER(name));

-- 4. Safe Anti-Ban Broadcast Campaigns
CREATE TABLE IF NOT EXISTS broadcast_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('meta_cloud', 'baileys_dm')),
  segment_tag TEXT NOT NULL,
  message_template TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled')
  ),
  daily_cap INT NOT NULL DEFAULT 50 CHECK (daily_cap BETWEEN 1 AND 500),
  min_jitter_ms INT NOT NULL DEFAULT 4000,
  max_jitter_ms INT NOT NULL DEFAULT 8000,
  respect_quiet_hours BOOLEAN NOT NULL DEFAULT true,
  total_recipients INT NOT NULL DEFAULT 0,
  sent_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  opted_out_skipped INT NOT NULL DEFAULT 0,
  scheduled_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES broadcast_campaigns(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  first_name TEXT NOT NULL DEFAULT 'Guest',
  rendered_message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'sent', 'failed', 'skipped_opt_out')
  ),
  error_message TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_broadcast_recipients_campaign_status
  ON broadcast_recipients (campaign_id, status);

-- 5. AI Self-Training FAQ Miner
CREATE TABLE IF NOT EXISTS kb_training_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  suggested_question TEXT NOT NULL,
  suggested_answer TEXT NOT NULL,
  source_excerpt TEXT,
  occurrence_count INT NOT NULL DEFAULT 1,
  confidence NUMERIC(4,3) NOT NULL DEFAULT 0.850,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'dismissed')),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kb_training_org_status_created
  ON kb_training_suggestions (org_id, status, created_at DESC);

-- 6. Seed 4 starter inbox_labels for org_rasayani_hyd
INSERT INTO inbox_labels (org_id, name, color_hex)
SELECT 'org_rasayani_hyd', v.name, v.color_hex
FROM (VALUES
  ('VIP Patient', '#7C3AED'),
  ('Urgent', '#DC2626'),
  ('Billing', '#0284C7'),
  ('New Lead', '#0F766E')
) AS v(name, color_hex)
WHERE NOT EXISTS (
  SELECT 1 FROM inbox_labels WHERE org_id = 'org_rasayani_hyd' AND LOWER(name) = LOWER(v.name)
);

-- 7. Extend audit_logs.action CHECK constraint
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
      'mcp_tool_called'
    )
  );
