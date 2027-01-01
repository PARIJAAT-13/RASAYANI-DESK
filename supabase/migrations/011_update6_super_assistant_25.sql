-- ==============================================================================
-- Rasayani Desk — Update 6 (25-Task WhatsApp AI Super-Assistant)
-- Idempotent additive migration
-- ==============================================================================

-- 1. Short code sequences & RPC helpers
CREATE SEQUENCE IF NOT EXISTS task_short_seq START WITH 1001 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS poll_short_seq START WITH 1001 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS goal_short_seq START WITH 1001 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION next_task_short_code() RETURNS TEXT LANGUAGE sql AS $$
  SELECT 'TK-' || nextval('task_short_seq')::TEXT;
$$;

CREATE OR REPLACE FUNCTION next_poll_short_code() RETURNS TEXT LANGUAGE sql AS $$
  SELECT 'PL-' || nextval('poll_short_seq')::TEXT;
$$;

CREATE OR REPLACE FUNCTION next_goal_short_code() RETURNS TEXT LANGUAGE sql AS $$
  SELECT 'GL-' || nextval('goal_short_seq')::TEXT;
$$;

-- 2. Pillar 1 & 2 & 4: Notes, SOPs, Templates, Media Notes & Shift Handovers
CREATE TABLE IF NOT EXISTS assistant_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  topic_key TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('memory', 'sop', 'template', 'media_note', 'handover')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_by_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_assistant_notes_org_cat_topic
  ON assistant_notes (org_id, category, LOWER(topic_key));

-- 3. Task 3: Interactive Checklists
CREATE TABLE IF NOT EXISTS assistant_checklists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  list_name TEXT NOT NULL,
  item_text TEXT NOT NULL,
  is_checked BOOLEAN NOT NULL DEFAULT false,
  checked_at TIMESTAMPTZ,
  created_by_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_assistant_checklists_org_list
  ON assistant_checklists (org_id, LOWER(list_name));

-- 4. Task 4: Private/Role-Aware Assistant Contacts
CREATE TABLE IF NOT EXISTS assistant_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  role_or_tag TEXT,
  notes TEXT,
  is_private BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_assistant_contacts_org_name
  ON assistant_contacts (org_id, LOWER(display_name));

-- 5. Task 12: Recurring Monthly Bills
CREATE TABLE IF NOT EXISTS recurring_bills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  bill_name TEXT NOT NULL,
  amount_inr NUMERIC(12,2) NOT NULL,
  due_day_of_month INT NOT NULL CHECK (due_day_of_month BETWEEN 1 AND 31),
  category TEXT,
  last_paid_month TEXT,
  last_reminded_month TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recurring_bills_org_active
  ON recurring_bills (org_id, is_active, due_day_of_month);

-- 6. Task 16: Staff Tasks (TK-xxxx)
CREATE TABLE IF NOT EXISTS staff_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  short_code TEXT NOT NULL UNIQUE DEFAULT ('TK-' || nextval('task_short_seq')::TEXT),
  assignee_name TEXT NOT NULL,
  assignee_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  due_at TIMESTAMPTZ,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  created_by_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_staff_tasks_org_status
  ON staff_tasks (org_id, status, created_at DESC);

-- 7. Task 17: Staff Attendance
CREATE TABLE IF NOT EXISTS staff_attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  staff_name TEXT NOT NULL,
  work_date_ist TEXT NOT NULL,
  checkin_at TIMESTAMPTZ,
  checkout_at TIMESTAMPTZ,
  total_minutes INT,
  note TEXT,
  UNIQUE (org_id, staff_id, work_date_ist)
);

CREATE INDEX IF NOT EXISTS idx_staff_attendance_org_date
  ON staff_attendance (org_id, work_date_ist DESC);

-- 8. Task 18: Staff Leave Requests
CREATE TABLE IF NOT EXISTS staff_leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  staff_name TEXT NOT NULL,
  date_range_text TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  request_wa_message_id TEXT,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_staff_leave_org_msg_id
  ON staff_leave_requests (org_id, request_wa_message_id)
  WHERE request_wa_message_id IS NOT NULL;

-- 9. Task 21: Habit Streaks
CREATE TABLE IF NOT EXISTS assistant_habits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  habit_name TEXT NOT NULL,
  current_streak INT NOT NULL DEFAULT 0,
  best_streak INT NOT NULL DEFAULT 0,
  last_completed_date_ist TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_habits_org_lower_name
  ON assistant_habits (org_id, LOWER(habit_name));

-- 10. Task 22: Timed Focus Sprints
CREATE TABLE IF NOT EXISTS focus_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  target_chat_jid TEXT NOT NULL,
  task_label TEXT NOT NULL,
  duration_minutes INT NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  notified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_focus_sessions_org_status_ends
  ON focus_sessions (org_id, status, ends_at ASC);

-- 11. Task 23: Group Decision Polls (PL-xxxx)
CREATE TABLE IF NOT EXISTS assistant_polls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  short_code TEXT NOT NULL UNIQUE DEFAULT ('PL-' || nextval('poll_short_seq')::TEXT),
  chat_jid TEXT NOT NULL,
  question TEXT NOT NULL,
  options JSONB NOT NULL,
  votes JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_open BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_assistant_polls_org_open
  ON assistant_polls (org_id, is_open, created_at DESC);

-- 12. Task 24: Goals with Progress Bars (GL-xxxx)
CREATE TABLE IF NOT EXISTS assistant_goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  short_code TEXT NOT NULL UNIQUE DEFAULT ('GL-' || nextval('goal_short_seq')::TEXT),
  title TEXT NOT NULL,
  target_date_text TEXT,
  progress_pct INT NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'achieved', 'paused')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. Starter Templates & SOP for org_rasayani_hyd
INSERT INTO assistant_notes (org_id, topic_key, category, title, content, tags)
SELECT 'org_rasayani_hyd', 'clinic_location', 'template', 'Clinic Location',
  'Namaste {name}! Rasayani Ayurveda is located at Road No. 12, Banjara Hills, Hyderabad. Timings: Mon–Sat 9:30 AM – 7:30 PM.',
  ARRAY['template', 'location']
WHERE NOT EXISTS (
  SELECT 1 FROM assistant_notes WHERE org_id = 'org_rasayani_hyd' AND category = 'template' AND topic_key = 'clinic_location'
);

INSERT INTO assistant_notes (org_id, topic_key, category, title, content, tags)
SELECT 'org_rasayani_hyd', 'post_therapy_care', 'template', 'Post Therapy Care',
  'Namaste {name}, thank you for visiting Rasayani Ayurveda. After {therapy}, please rest for 30 minutes, drink warm water, and avoid cold showers for 2 hours.',
  ARRAY['template', 'aftercare']
WHERE NOT EXISTS (
  SELECT 1 FROM assistant_notes WHERE org_id = 'org_rasayani_hyd' AND category = 'template' AND topic_key = 'post_therapy_care'
);

INSERT INTO assistant_notes (org_id, topic_key, category, title, content, tags)
SELECT 'org_rasayani_hyd', 'opening_checklist', 'sop', 'Clinic Opening Checklist',
  '1) Open therapy rooms & ventilate. 2) Check Dhanwantharam & Ksheerabala oil levels. 3) Warm steam unit 15 mins before first slot. 4) Review /morning briefing. 5) Confirm UPI QR standee at reception.',
  ARRAY['sop', 'opening']
WHERE NOT EXISTS (
  SELECT 1 FROM assistant_notes WHERE org_id = 'org_rasayani_hyd' AND category = 'sop' AND topic_key = 'opening_checklist'
);

-- 14. Enable super_assistant module flag
UPDATE organizations
SET modules = jsonb_set(modules, '{super_assistant}', 'true'::jsonb)
WHERE id = 'org_rasayani_hyd';

-- 15. Extend audit_logs.action CHECK constraint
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
      'bill_paid'
    )
  );
