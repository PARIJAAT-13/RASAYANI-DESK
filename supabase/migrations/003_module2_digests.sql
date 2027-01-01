-- ==============================================================================
-- Rasayani Desk — Module 2 (Automated Digests & Recall) Additive Migration
-- Target: Supabase PostgreSQL
-- Default Timezone: Asia/Kolkata (IST, +05:30)
-- ==============================================================================

-- Optional metadata columns on organizations & ledger_records for digest routing/filtering
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS owner_group_jid TEXT;

ALTER TABLE ledger_records
  ADD COLUMN IF NOT EXISTS assignee_name TEXT,
  ADD COLUMN IF NOT EXISTS payment_mode TEXT,
  ADD COLUMN IF NOT EXISTS is_patient_sensitive BOOLEAN NOT NULL DEFAULT FALSE;

-- ------------------------------------------------------------------------------
-- 1. Digest Schedules (per-org configurable IST schedules)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS digest_schedules (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  morning_roster_time TEXT NOT NULL DEFAULT '08:30',
  recall_time TEXT NOT NULL DEFAULT '10:00',
  owner_digest_time TEXT NOT NULL DEFAULT '21:00',
  ops_group_jid TEXT,
  owner_group_jid TEXT,
  enabled_jobs JSONB NOT NULL DEFAULT '{
    "morning_roster": true,
    "dues_recall": true,
    "owner_digest": true
  }'::jsonb,
  updated_at TIMESTAMPTZ DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_digest_schedules_updated_at ON digest_schedules;
CREATE TRIGGER trg_digest_schedules_updated_at
  BEFORE UPDATE ON digest_schedules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- 2. Digest Runs (idempotency lock + delivery audit trail)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS digest_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL CHECK (job_type IN ('morning_roster', 'dues_recall', 'owner_digest')),
  run_date_ist TEXT NOT NULL,
  triggered_by TEXT NOT NULL CHECK (triggered_by IN ('cron', 'manual_command', 'dashboard_preview')) DEFAULT 'cron',
  status TEXT NOT NULL CHECK (status IN ('sent', 'skipped_empty', 'failed', 'preview')) DEFAULT 'sent',
  target_jid TEXT,
  items_count INTEGER DEFAULT 0,
  summary_text TEXT NOT NULL,
  sent_message_id TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_digest_runs_org_created
  ON digest_runs (org_id, created_at DESC);

-- Guarantee cron restarts NEVER double-send the same day's digest
CREATE UNIQUE INDEX IF NOT EXISTS idx_digest_runs_cron_idempotent
  ON digest_runs (org_id, job_type, run_date_ist)
  WHERE triggered_by = 'cron' AND status IN ('sent', 'skipped_empty');

-- ------------------------------------------------------------------------------
-- 3. Enable Module 2 Digests flag & seed default schedule for pilot org
-- ------------------------------------------------------------------------------
UPDATE organizations
SET modules = jsonb_set(modules, '{digests}', 'true'::jsonb)
WHERE id = 'org_rasayani_hyd';

INSERT INTO digest_schedules (
  org_id,
  morning_roster_time,
  recall_time,
  owner_digest_time,
  enabled_jobs
) VALUES (
  'org_rasayani_hyd',
  '08:30',
  '10:00',
  '21:00',
  '{
    "morning_roster": true,
    "dues_recall": true,
    "owner_digest": true
  }'::jsonb
)
ON CONFLICT (org_id) DO UPDATE SET
  morning_roster_time = EXCLUDED.morning_roster_time,
  recall_time = EXCLUDED.recall_time,
  owner_digest_time = EXCLUDED.owner_digest_time,
  enabled_jobs = EXCLUDED.enabled_jobs;
