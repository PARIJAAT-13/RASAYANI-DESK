-- ============================================================================
-- Rasayani Desk — Update 12B: Smart Clarification Follow-Up & Rough Drafts
-- Idempotent, additive migration (Zero-Lost-Log Engine)
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS rough_draft_short_seq START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS desk_rough_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  draft_ref TEXT NOT NULL DEFAULT ('DF-' || nextval('rough_draft_short_seq')::TEXT),
  sender_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  sender_name TEXT,
  group_jid TEXT NOT NULL,
  source_wa_msg_id TEXT,
  bot_followup_wa_msg_id TEXT,
  raw_text TEXT NOT NULL,
  input_modality TEXT NOT NULL DEFAULT 'text' CHECK (
    input_modality IN ('text', 'photo_ocr', 'voice_note', 'pdf_ocr')
  ),
  rough_category TEXT NOT NULL DEFAULT 'uncategorized' CHECK (
    rough_category IN (
      'expense',
      'income',
      'vendor_payment',
      'finance',
      'therapy',
      'notes',
      'reminders',
      'uncategorized'
    )
  ),
  suggested_hashtag TEXT,
  extracted_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  missing_fields TEXT[] NOT NULL DEFAULT '{}',
  followup_question TEXT,
  followup_attempts INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'awaiting_reply' CHECK (
    status IN ('awaiting_reply', 'in_drafts', 'filed', 'discarded')
  ),
  filed_target_bucket TEXT,
  filed_record_ref TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_desk_rough_drafts_org_ref
  ON desk_rough_drafts (org_id, draft_ref);

CREATE INDEX IF NOT EXISTS idx_desk_rough_drafts_org_status_created
  ON desk_rough_drafts (org_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_desk_rough_drafts_followup_msg
  ON desk_rough_drafts (org_id, bot_followup_wa_msg_id)
  WHERE bot_followup_wa_msg_id IS NOT NULL;
