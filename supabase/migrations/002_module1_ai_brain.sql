-- ==============================================================================
-- Rasayani Desk — Module 1 (AI Hinglish & Media Brain) Additive Migration
-- Target: Supabase PostgreSQL
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Extend ledger_records with AI, UTR, voice transcript & media metadata
-- ------------------------------------------------------------------------------
ALTER TABLE ledger_records
  ADD COLUMN IF NOT EXISTS utr_or_ref TEXT,
  ADD COLUMN IF NOT EXISTS ai_confidence NUMERIC(3, 2),
  ADD COLUMN IF NOT EXISTS transcript TEXT,
  ADD COLUMN IF NOT EXISTS source_media_type TEXT;

-- Allow Module 1 record_type ('task') and source_channel ('ai_brain', 'ai_review_queue')
ALTER TABLE ledger_records
  DROP CONSTRAINT IF EXISTS ledger_records_record_type_check;

ALTER TABLE ledger_records
  ADD CONSTRAINT ledger_records_record_type_check CHECK (
    record_type IN ('payment', 'due', 'task', 'booking', 'stock', 'followup', 'escalation', 'expense')
  );

ALTER TABLE ledger_records
  DROP CONSTRAINT IF EXISTS ledger_records_source_channel_check;

ALTER TABLE ledger_records
  ADD CONSTRAINT ledger_records_source_channel_check CHECK (
    source_channel IN ('slash_command', 'hashtag', 'emoji_reaction', 'web_dashboard', 'ai_brain', 'ai_review_queue')
  );

-- Guarantee zero duplicate UPI revenue entries at the DB level
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_unique_utr
  ON ledger_records (org_id, utr_or_ref)
  WHERE utr_or_ref IS NOT NULL AND status <> 'void';

CREATE INDEX IF NOT EXISTS idx_ledger_soft_dedup
  ON ledger_records (org_id, amount_inr, created_at DESC)
  WHERE status <> 'void';

-- ------------------------------------------------------------------------------
-- 2. Pending Clarifications (5-minute TTL memory for 0.50-0.84 confidence & disambiguation)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pending_clarifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  group_jid TEXT NOT NULL,
  sender_phone TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  bot_prompt_message_id TEXT,
  draft_payload JSONB NOT NULL,
  question_text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'resolved', 'expired', 'cancelled')) DEFAULT 'waiting',
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '5 minutes'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pending_clarifications_lookup
  ON pending_clarifications (org_id, group_jid, sender_phone, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_pending_clarifications_bot_msg
  ON pending_clarifications (org_id, bot_prompt_message_id)
  WHERE bot_prompt_message_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 3. AI Review Queue (silent storage for < 0.50 low-confidence or borderline messages)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_review_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  group_jid TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  sender_phone TEXT,
  raw_text TEXT,
  transcript TEXT,
  media_type TEXT,
  suggested_payload JSONB NOT NULL,
  confidence NUMERIC(3, 2) NOT NULL,
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'dismissed')) DEFAULT 'pending',
  promoted_record_id UUID REFERENCES ledger_records(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_review_queue_org_status
  ON ai_review_queue (org_id, status, created_at DESC);

-- ------------------------------------------------------------------------------
-- 4. Enable Module 1 AI Brain flag on pilot org seed
-- ------------------------------------------------------------------------------
UPDATE organizations
SET modules = jsonb_set(modules, '{ai_brain}', 'true'::jsonb)
WHERE id = 'org_rasayani_hyd';
