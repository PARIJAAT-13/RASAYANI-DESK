-- ==============================================================================
-- Rasayani Desk — Module 4 (Developer & ERP Bus) Additive Migration
-- Target: Supabase PostgreSQL
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. API Keys (Per-org scoped REST API keys; SHA-256 hash only, never plaintext)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['records:read', 'messages:send', 'webhooks:write'],
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_api_keys_org_active
  ON api_keys (org_id, is_active);

-- ------------------------------------------------------------------------------
-- 2. Webhook Endpoints (Registered outbound URLs with wildcard event filters)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_url TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  event_filters TEXT[] NOT NULL DEFAULT ARRAY['payment.*', 'booking.*', 'task.*', 'stock.*'],
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_org_active
  ON webhook_endpoints (org_id, is_active);

-- ------------------------------------------------------------------------------
-- 3. Webhook Deliveries (Delivery log & retry audit trail)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  webhook_endpoint_id UUID NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  signature TEXT NOT NULL,
  http_status INTEGER,
  response_snippet TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('delivered', 'retrying', 'failed')),
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_org_created
  ON webhook_deliveries (org_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 4. Outbound API Requests (Bridge between POST /api/v1/messages/send & Baileys FIFO queue)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS outbound_api_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  api_key_id UUID REFERENCES api_keys(id) ON DELETE SET NULL,
  target_group_jid TEXT NOT NULL,
  message_text TEXT NOT NULL,
  media_url TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sent', 'failed')) DEFAULT 'queued',
  sent_message_id TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_outbound_api_requests_queued
  ON outbound_api_requests (status, created_at ASC)
  WHERE status = 'queued';

-- ------------------------------------------------------------------------------
-- 5. Enable Module 4 ERP Bus flag on pilot org seed
-- ------------------------------------------------------------------------------
UPDATE organizations
SET modules = jsonb_set(modules, '{erp_bus}', 'true'::jsonb)
WHERE id = 'org_rasayani_hyd';
