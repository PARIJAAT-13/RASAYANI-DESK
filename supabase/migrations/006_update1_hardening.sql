-- ==============================================================================
-- Rasayani Desk — Update 1 (Hardening) Additive Migration
-- ==============================================================================

-- 1. ledger_records.status: add 'draft_pending_approval' (AI financial drafts)
ALTER TABLE ledger_records
  DROP CONSTRAINT IF EXISTS ledger_records_status_check;

ALTER TABLE ledger_records
  ADD CONSTRAINT ledger_records_status_check CHECK (
    status IN ('open', 'paid', 'done', 'void', 'escalated', 'draft_pending_approval')
  );

-- 2. audit_logs.action: add 'approve_draft'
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
      'approve_draft'
    )
  );

CREATE INDEX IF NOT EXISTS idx_ledger_drafts_pending
  ON ledger_records (org_id, created_at DESC)
  WHERE status = 'draft_pending_approval';

-- 3. Pilot focus: Developer & ERP Bus hidden until enabled from the dashboard
UPDATE organizations
SET modules = jsonb_set(modules, '{erp_bus}', 'false'::jsonb)
WHERE id = 'org_rasayani_hyd';
