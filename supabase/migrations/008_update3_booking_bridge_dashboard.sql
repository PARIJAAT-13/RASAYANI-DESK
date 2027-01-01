-- ==============================================================================
-- Rasayani Desk — Update 3 (Booking Capture, Privacy-Safe Bridge & ROI Dashboard)
-- Idempotent additive migration
-- ==============================================================================

-- 1. Booking Requests table
CREATE TABLE IF NOT EXISTS booking_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES receptionist_conversations(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES receptionist_contacts(id) ON DELETE CASCADE,
  lead_code TEXT NOT NULL,
  patient_first_name TEXT NOT NULL,
  service_requested TEXT NOT NULL,
  preferred_date TEXT NOT NULL,
  preferred_time TEXT NOT NULL,
  booking_mode TEXT NOT NULL CHECK (booking_mode IN ('request_slot', 'auto_book')),
  status TEXT NOT NULL CHECK (
    status IN (
      'pending_staff_confirm',
      'confirmed',
      'auto_confirmed',
      'declined',
      'rescheduled'
    )
  ),
  staff_note TEXT,
  ledger_record_id UUID REFERENCES ledger_records(id) ON DELETE SET NULL,
  confirmed_by TEXT,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_booking_requests_org_status
  ON booking_requests (org_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_booking_requests_org_lead
  ON booking_requests (org_id, lead_code);

-- 2. Extend audit_logs.action CHECK constraint with booking_confirmed / booking_declined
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
      'booking_declined'
    )
  );
