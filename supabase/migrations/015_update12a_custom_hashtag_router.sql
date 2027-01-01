-- ============================================================================
-- Rasayani Desk — Update 12A: User-Defined Dynamic Hashtag Routing Engine
-- Idempotent, additive migration (references existing ledger_records & orgs)
-- ============================================================================

CREATE SEQUENCE IF NOT EXISTS desk_log_short_seq START WITH 1001 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS hashtag_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  hashtag TEXT NOT NULL,
  aliases TEXT[] NOT NULL DEFAULT '{}',
  display_label TEXT NOT NULL,
  target_bucket TEXT NOT NULL CHECK (
    target_bucket IN (
      'income',
      'expense',
      'vendor_payment',
      'finance',
      'therapy',
      'notes',
      'reminders',
      'custom_log'
    )
  ),
  default_category TEXT NOT NULL DEFAULT 'general',
  requires_amount BOOLEAN NOT NULL DEFAULT false,
  requires_party BOOLEAN NOT NULL DEFAULT false,
  requires_approval BOOLEAN NOT NULL DEFAULT false,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_by_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_hashtag_routes_org_tag
  ON hashtag_routes (org_id, hashtag);

CREATE INDEX IF NOT EXISTS idx_hashtag_routes_org_active
  ON hashtag_routes (org_id, is_active);

CREATE TABLE IF NOT EXISTS desk_category_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  log_ref TEXT NOT NULL DEFAULT ('DL-' || nextval('desk_log_short_seq')::TEXT),
  hashtag TEXT NOT NULL,
  target_bucket TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL,
  party_name TEXT,
  amount_inr NUMERIC(12,2),
  raw_message TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  linked_record_id UUID REFERENCES ledger_records(id) ON DELETE SET NULL,
  created_by_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  source_wa_msg_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_desk_category_logs_org_ref
  ON desk_category_logs (org_id, log_ref);

CREATE INDEX IF NOT EXISTS idx_desk_category_logs_org_created
  ON desk_category_logs (org_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_desk_category_logs_org_bucket
  ON desk_category_logs (org_id, target_bucket, created_at DESC);

-- Seed default clinic hashtags idempotently for org_rasayani_hyd
INSERT INTO hashtag_routes (
  org_id, hashtag, aliases, display_label, target_bucket,
  default_category, requires_amount, requires_party, requires_approval,
  description, is_active, is_system
)
VALUES
  (
    'org_rasayani_hyd', '#finance', ARRAY['#fin'], 'Finance', 'finance',
    'finance', true, false, true,
    'General finance & cashflow entries needing owner check.', true, true
  ),
  (
    'org_rasayani_hyd', '#income', ARRAY['#in', '#collection', '#fee'], 'Income', 'income',
    'consultation', true, false, true,
    'Patient fees and clinic collections.', true, true
  ),
  (
    'org_rasayani_hyd', '#expense', ARRAY['#exp', '#spend'], 'Expenses', 'expense',
    'clinic_expense', true, false, true,
    'Daily clinic expenses, supplies, and bills.', true, true
  ),
  (
    'org_rasayani_hyd', '#vendor', ARRAY['#vendorpayment', '#supplier', '#herbs'], 'Vendor Payments', 'vendor_payment',
    'vendor_payment', true, true, true,
    'Payments made to herb suppliers and vendors.', true, true
  ),
  (
    'org_rasayani_hyd', '#therapy', ARRAY['#panchakarma', '#treatment', '#session'], 'Therapy Logs', 'therapy',
    'panchakarma', false, false, false,
    'Abhyanga, Shirodhara, and Panchakarma session notes.', true, true
  ),
  (
    'org_rasayani_hyd', '#notes', ARRAY['#note', '#memo'], 'Clinic Notes', 'notes',
    'clinic_note', false, false, false,
    'Internal clinic memos and handover notes.', true, true
  ),
  (
    'org_rasayani_hyd', '#reminder', ARRAY['#remind', '#followup'], 'Reminders', 'reminders',
    'followup', false, false, false,
    'Scheduled text or voice reminders.', true, true
  )
ON CONFLICT (org_id, hashtag) DO NOTHING;
