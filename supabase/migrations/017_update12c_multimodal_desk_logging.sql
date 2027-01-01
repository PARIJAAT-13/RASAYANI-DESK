-- ============================================================================
-- Rasayani Desk — Update 12C: Multimodal Internal Desk Logging (OCR & Voice)
-- Idempotent, additive migration (Photo/PDF OCR & Multilingual Voice Notes)
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS desk_media_short_seq START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS desk_media_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  media_ref TEXT NOT NULL DEFAULT ('ML-' || nextval('desk_media_short_seq')::TEXT),
  sender_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  sender_name TEXT,
  group_jid TEXT NOT NULL,
  source_wa_msg_id TEXT,
  modality TEXT NOT NULL CHECK (modality IN ('photo_ocr', 'pdf_ocr', 'voice_note')),
  mime_type TEXT NOT NULL,
  preview_base64 TEXT,
  caption_text TEXT,
  ocr_or_transcript TEXT NOT NULL,
  detected_language TEXT NOT NULL DEFAULT 'en',
  detected_hashtag TEXT,
  confidence NUMERIC(4,3) NOT NULL DEFAULT 0.0,
  extracted_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  routing_outcome TEXT NOT NULL CHECK (
    routing_outcome IN ('auto_filed', 'pending_approval', 'rough_draft')
  ),
  linked_draft_id UUID REFERENCES desk_rough_drafts(id) ON DELETE SET NULL,
  linked_target_bucket TEXT,
  linked_record_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_desk_media_logs_org_ref
  ON desk_media_logs (org_id, media_ref);

CREATE INDEX IF NOT EXISTS idx_desk_media_logs_org_modality_created
  ON desk_media_logs (org_id, modality, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_desk_media_logs_org_draft
  ON desk_media_logs (org_id, linked_draft_id)
  WHERE linked_draft_id IS NOT NULL;
