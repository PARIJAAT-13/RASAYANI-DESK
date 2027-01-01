-- ==============================================================================
-- Rasayani Desk — Update 4 (Connections & API Vault)
-- Idempotent additive migration
-- ==============================================================================

-- 1. Encrypted Integration Secrets Vault
CREATE TABLE IF NOT EXISTS integration_secrets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (
    provider IN ('meta_whatsapp', 'gemini_ai', 'optional_services')
  ),
  secret_key TEXT NOT NULL,
  encrypted_value TEXT NOT NULL,
  masked_preview TEXT NOT NULL,
  is_secret BOOLEAN NOT NULL DEFAULT true,
  last_test_status TEXT NOT NULL DEFAULT 'untested' CHECK (
    last_test_status IN ('untested', 'connected', 'error')
  ),
  last_test_message TEXT,
  last_tested_at TIMESTAMPTZ,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, secret_key)
);

CREATE INDEX IF NOT EXISTS idx_integration_secrets_org_provider
  ON integration_secrets (org_id, provider);

-- 2. Extend audit_logs.action CHECK constraint with integration_* actions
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
      'integration_deleted'
    )
  );
