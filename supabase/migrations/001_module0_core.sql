-- ==============================================================================
-- Rasayani Desk — Module 0 (Zero-AI Core Engine) Schema & Seed
-- Target: Supabase PostgreSQL
-- Default Timezone: Asia/Kolkata (IST, +05:30)
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Sequence for human-friendly ledger reference codes (RD-1001, RD-1002, ...)
CREATE SEQUENCE IF NOT EXISTS ledger_short_seq START WITH 1001 INCREMENT BY 1;

-- ------------------------------------------------------------------------------
-- 1. Organizations (Multi-tenant root + Module 1-4 feature flags)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  currency TEXT NOT NULL DEFAULT 'INR',
  assistant_jid TEXT,
  admin_alert_jid TEXT,
  ops_group_jids TEXT[] NOT NULL DEFAULT '{}',
  patient_group_jids TEXT[] NOT NULL DEFAULT '{}',
  modules JSONB NOT NULL DEFAULT '{
    "core": true,
    "ai_brain": false,
    "voice_ocr": false,
    "reminders": false,
    "analytics": false
  }'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 2. Staff Members (Role Guard: Owner / Manager / Staff + Phone/LID mapping)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  jid TEXT,
  lid TEXT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, phone_e164)
);

CREATE INDEX IF NOT EXISTS idx_staff_org_jid ON staff_members(org_id, jid);
CREATE INDEX IF NOT EXISTS idx_staff_org_lid ON staff_members(org_id, lid);

-- ------------------------------------------------------------------------------
-- 3. Persistent LID-to-Phone Mapping Cache (Baileys LID resolution)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS jid_lid_map (
  lid TEXT PRIMARY KEY,
  phone_jid TEXT NOT NULL,
  phone_e164 TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 4. Raw Messages (Immutable ingress log before deterministic routing)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS raw_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  wa_message_id TEXT NOT NULL,
  chat_jid TEXT NOT NULL,
  sender_jid TEXT NOT NULL,
  sender_phone TEXT,
  message_type TEXT NOT NULL CHECK (
    message_type IN ('text', 'image', 'video', 'document', 'audio', 'reaction', 'unknown')
  ),
  body_text TEXT,
  quoted_wa_message_id TEXT,
  quoted_text TEXT,
  reaction_emoji TEXT,
  target_wa_message_id TEXT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_group BOOLEAN NOT NULL DEFAULT FALSE,
  processing_status TEXT NOT NULL DEFAULT 'received' CHECK (
    processing_status IN ('received', 'matched_core', 'ignored', 'unmatched_hook', 'failed')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, wa_message_id)
);

CREATE INDEX IF NOT EXISTS idx_raw_messages_org_created ON raw_messages(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_raw_messages_wa_id ON raw_messages(org_id, wa_message_id);

-- ------------------------------------------------------------------------------
-- 5. Ledger Records (Payments, Dues, Bookings, Stock, Follow-ups, Escalations)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ledger_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_code TEXT NOT NULL DEFAULT ('RD-' || nextval('ledger_short_seq')::TEXT),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  record_type TEXT NOT NULL CHECK (
    record_type IN ('payment', 'due', 'booking', 'stock', 'followup', 'escalation', 'expense')
  ),
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'paid', 'done', 'void', 'escalated')
  ),
  amount_inr NUMERIC(12, 2),
  currency TEXT NOT NULL DEFAULT 'INR',
  party_name TEXT,
  party_phone TEXT,
  description TEXT NOT NULL,
  category TEXT,
  due_at TIMESTAMPTZ,
  source_channel TEXT NOT NULL CHECK (
    source_channel IN ('slash_command', 'hashtag', 'emoji_reaction', 'web_dashboard')
  ),
  source_chat_jid TEXT,
  source_wa_message_id TEXT,
  created_by_phone TEXT,
  created_by_role TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, short_code)
);

CREATE INDEX IF NOT EXISTS idx_ledger_org_created ON ledger_records(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_org_status ON ledger_records(org_id, status);
CREATE INDEX IF NOT EXISTS idx_ledger_source_wa_id ON ledger_records(org_id, source_wa_message_id);

-- ------------------------------------------------------------------------------
-- 6. Audit Logs (Append-only trail for WhatsApp & Web Dashboard mutations)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  record_id UUID REFERENCES ledger_records(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (
    action IN ('create', 'mark_paid', 'mark_done', 'void', 'edit', 'escalate', 'undo', 'status_change')
  ),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('whatsapp_user', 'web_user', 'system_dlq')),
  actor_identifier TEXT NOT NULL,
  actor_role TEXT,
  previous_state JSONB,
  new_state JSONB,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_org_created ON audit_logs(org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_record ON audit_logs(record_id);

-- ------------------------------------------------------------------------------
-- 7. Failed Events DLQ (3x exponential backoff: 5s / 15s / 45s)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS failed_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('ingress_message', 'emoji_reaction', 'outbound_reply', 'db_write')
  ),
  payload JSONB NOT NULL,
  error_message TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'resolved', 'dead')
  ),
  last_error_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_failed_events_due ON failed_events(status, next_retry_at)
  WHERE status = 'pending';

-- ------------------------------------------------------------------------------
-- Updated_at trigger helper
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_organizations_updated_at ON organizations;
CREATE TRIGGER trg_organizations_updated_at
  BEFORE UPDATE ON organizations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_staff_members_updated_at ON staff_members;
CREATE TRIGGER trg_staff_members_updated_at
  BEFORE UPDATE ON staff_members
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_ledger_records_updated_at ON ledger_records;
CREATE TRIGGER trg_ledger_records_updated_at
  BEFORE UPDATE ON ledger_records
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_failed_events_updated_at ON failed_events;
CREATE TRIGGER trg_failed_events_updated_at
  BEFORE UPDATE ON failed_events
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- Seed: Pilot Client — Rasayani Ayurveda, Hyderabad
-- ------------------------------------------------------------------------------
INSERT INTO organizations (
  id,
  name,
  timezone,
  currency,
  assistant_jid,
  admin_alert_jid,
  ops_group_jids,
  patient_group_jids,
  modules
) VALUES (
  'org_rasayani_hyd',
  'Rasayani Ayurveda, Hyderabad',
  'Asia/Kolkata',
  'INR',
  NULL,
  NULL,
  '{}',
  '{}',
  '{
    "core": true,
    "ai_brain": false,
    "voice_ocr": false,
    "reminders": false,
    "analytics": false
  }'::jsonb
)
ON CONFLICT (id) DO NOTHING;

-- Sample clinic staff seed (replace phone numbers with real clinic numbers before production)
INSERT INTO staff_members (org_id, display_name, phone_e164, jid, role)
VALUES
  ('org_rasayani_hyd', 'Dr. Owner (Pilot)', '919000000001', '919000000001@s.whatsapp.net', 'owner'),
  ('org_rasayani_hyd', 'Clinic Manager', '919000000002', '919000000002@s.whatsapp.net', 'manager'),
  ('org_rasayani_hyd', 'Front Desk Staff', '919000000003', '919000000003@s.whatsapp.net', 'staff')
ON CONFLICT (org_id, phone_e164) DO NOTHING;
