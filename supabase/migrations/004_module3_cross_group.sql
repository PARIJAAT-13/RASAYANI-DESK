-- ==============================================================================
-- Rasayani Desk — Module 3 (Cross-Group State Machine & SLA Escalations)
-- Target: Supabase PostgreSQL
-- ==============================================================================

-- Extend audit_logs action CHECK to allow stock_deduct & stock_restock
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
      'stock_restock'
    )
  );

-- ------------------------------------------------------------------------------
-- 1. Group Routing Rules (Per-org Event -> Target Group routing table)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS group_routing_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_group_role TEXT NOT NULL CHECK (
    source_group_role IN ('front_desk', 'therapy', 'pharmacy', 'ops', 'owner', 'any')
  ) DEFAULT 'any',
  trigger_event TEXT NOT NULL CHECK (
    trigger_event IN ('booking.confirmed', 'session.completed', 'payment.logged', 'task.sla_breached')
  ),
  target_group_jid TEXT,
  action_type TEXT NOT NULL CHECK (
    action_type IN ('post_therapy_checklist', 'deduct_pharmacy_stock', 'batch_for_owner_digest', 'escalate_sla')
  ),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (org_id, trigger_event, action_type)
);

CREATE INDEX IF NOT EXISTS idx_group_routing_rules_lookup
  ON group_routing_rules (org_id, trigger_event, is_active);

-- ------------------------------------------------------------------------------
-- 2. Inventory Items (Pharmacy / Clinic consumables stock)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'units',
  current_stock NUMERIC(12, 2) NOT NULL DEFAULT 0,
  low_stock_threshold NUMERIC(12, 2) NOT NULL DEFAULT 5,
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (org_id, sku)
);

DROP TRIGGER IF EXISTS trg_inventory_items_updated_at ON inventory_items;
CREATE TRIGGER trg_inventory_items_updated_at
  BEFORE UPDATE ON inventory_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ------------------------------------------------------------------------------
-- 3. Therapy Consumables (Maps therapy keywords -> inventory deductions)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS therapy_consumables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  therapy_keyword TEXT NOT NULL,
  inventory_item_id UUID NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  qty_per_session NUMERIC(12, 2) NOT NULL,
  UNIQUE (org_id, therapy_keyword, inventory_item_id)
);

-- ------------------------------------------------------------------------------
-- 4. SLA Escalations (Idempotency lock: escalate open task > 30 mins ONCE)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sla_escalations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  record_id UUID NOT NULL REFERENCES ledger_records(id) ON DELETE CASCADE,
  short_code TEXT NOT NULL,
  age_minutes INTEGER NOT NULL,
  target_jid TEXT,
  sent_message_id TEXT,
  escalated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (org_id, record_id)
);

-- ------------------------------------------------------------------------------
-- 5. State Machine Events (Trace & observability log)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS state_machine_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  source_group_jid TEXT,
  target_group_jid TEXT,
  record_id UUID REFERENCES ledger_records(id) ON DELETE SET NULL,
  short_code TEXT,
  status TEXT NOT NULL CHECK (
    status IN ('dispatched', 'batched_for_digest', 'skipped_no_target', 'skipped_flag_off', 'failed')
  ),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_state_machine_events_org_created
  ON state_machine_events (org_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 6. Pilot Seed for org_rasayani_hyd
-- ------------------------------------------------------------------------------
UPDATE organizations
SET modules = jsonb_set(modules, '{cross_group}', 'true'::jsonb)
WHERE id = 'org_rasayani_hyd';

INSERT INTO group_routing_rules (org_id, source_group_role, trigger_event, target_group_jid, action_type, config, is_active)
VALUES
  ('org_rasayani_hyd', 'front_desk', 'booking.confirmed', NULL, 'post_therapy_checklist', '{}'::jsonb, true),
  ('org_rasayani_hyd', 'therapy', 'session.completed', NULL, 'deduct_pharmacy_stock', '{}'::jsonb, true),
  ('org_rasayani_hyd', 'any', 'payment.logged', NULL, 'batch_for_owner_digest', '{}'::jsonb, true),
  ('org_rasayani_hyd', 'any', 'task.sla_breached', NULL, 'escalate_sla', '{"sla_minutes": 30}'::jsonb, true)
ON CONFLICT (org_id, trigger_event, action_type) DO NOTHING;

INSERT INTO inventory_items (org_id, sku, name, unit, current_stock, low_stock_threshold)
VALUES
  ('org_rasayani_hyd', 'OIL-ABH', 'Dhanwantharam Thailam (Abhyanga Oil)', 'ml', 1000, 250),
  ('org_rasayani_hyd', 'OIL-SHI', 'Ksheerabala Thailam (Shirodhara Oil)', 'ml', 1000, 300),
  ('org_rasayani_hyd', 'CON-SHT', 'Disposable Therapy Sheets', 'pcs', 50, 10),
  ('org_rasayani_hyd', 'CON-STM', 'Herbal Steam Pack', 'packs', 30, 8)
ON CONFLICT (org_id, sku) DO NOTHING;

-- Map therapy keywords -> consumables
INSERT INTO therapy_consumables (org_id, therapy_keyword, inventory_item_id, qty_per_session)
SELECT 'org_rasayani_hyd', 'abhyanga', id, 100
FROM inventory_items WHERE org_id = 'org_rasayani_hyd' AND sku = 'OIL-ABH'
ON CONFLICT (org_id, therapy_keyword, inventory_item_id) DO NOTHING;

INSERT INTO therapy_consumables (org_id, therapy_keyword, inventory_item_id, qty_per_session)
SELECT 'org_rasayani_hyd', 'abhyanga', id, 1
FROM inventory_items WHERE org_id = 'org_rasayani_hyd' AND sku = 'CON-SHT'
ON CONFLICT (org_id, therapy_keyword, inventory_item_id) DO NOTHING;

INSERT INTO therapy_consumables (org_id, therapy_keyword, inventory_item_id, qty_per_session)
SELECT 'org_rasayani_hyd', 'shirodhara', id, 200
FROM inventory_items WHERE org_id = 'org_rasayani_hyd' AND sku = 'OIL-SHI'
ON CONFLICT (org_id, therapy_keyword, inventory_item_id) DO NOTHING;

INSERT INTO therapy_consumables (org_id, therapy_keyword, inventory_item_id, qty_per_session)
SELECT 'org_rasayani_hyd', 'shirodhara', id, 1
FROM inventory_items WHERE org_id = 'org_rasayani_hyd' AND sku = 'CON-SHT'
ON CONFLICT (org_id, therapy_keyword, inventory_item_id) DO NOTHING;

INSERT INTO therapy_consumables (org_id, therapy_keyword, inventory_item_id, qty_per_session)
SELECT 'org_rasayani_hyd', 'panchakarma', id, 100
FROM inventory_items WHERE org_id = 'org_rasayani_hyd' AND sku = 'OIL-ABH'
ON CONFLICT (org_id, therapy_keyword, inventory_item_id) DO NOTHING;

INSERT INTO therapy_consumables (org_id, therapy_keyword, inventory_item_id, qty_per_session)
SELECT 'org_rasayani_hyd', 'panchakarma', id, 1
FROM inventory_items WHERE org_id = 'org_rasayani_hyd' AND sku = 'CON-STM'
ON CONFLICT (org_id, therapy_keyword, inventory_item_id) DO NOTHING;

INSERT INTO therapy_consumables (org_id, therapy_keyword, inventory_item_id, qty_per_session)
SELECT 'org_rasayani_hyd', 'panchakarma', id, 1
FROM inventory_items WHERE org_id = 'org_rasayani_hyd' AND sku = 'CON-SHT'
ON CONFLICT (org_id, therapy_keyword, inventory_item_id) DO NOTHING;
