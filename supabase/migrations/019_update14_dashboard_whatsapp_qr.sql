-- ============================================================================
-- Rasayani Desk — Update 14: Live In-Dashboard WhatsApp QR Pairing &
-- Remote Gateway Control
-- Idempotent migration extending gateway_heartbeats
-- ============================================================================

ALTER TABLE IF EXISTS gateway_heartbeats
  ADD COLUMN IF NOT EXISTS qr_code TEXT,
  ADD COLUMN IF NOT EXISTS qr_generated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS qr_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS connection_state TEXT NOT NULL DEFAULT 'offline',
  ADD COLUMN IF NOT EXISTS control_command TEXT,
  ADD COLUMN IF NOT EXISTS control_command_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS control_command_ack_at TIMESTAMPTZ;

DO $$
BEGIN
  IF to_regclass('public.gateway_heartbeats') IS NOT NULL THEN
    -- Ensure connection_state CHECK constraint exists and matches allowed states
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'gateway_heartbeats_connection_state_check'
        AND conrelid = 'public.gateway_heartbeats'::regclass
    ) THEN
      ALTER TABLE public.gateway_heartbeats
        ADD CONSTRAINT gateway_heartbeats_connection_state_check
        CHECK (connection_state IN ('offline', 'connecting', 'awaiting_qr', 'connected', 'logged_out'));
    END IF;

    -- Ensure control_command CHECK constraint exists and matches allowed commands
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'gateway_heartbeats_control_command_check'
        AND conrelid = 'public.gateway_heartbeats'::regclass
    ) THEN
      ALTER TABLE public.gateway_heartbeats
        ADD CONSTRAINT gateway_heartbeats_control_command_check
        CHECK (control_command IS NULL OR control_command IN ('reconnect', 'reset_session', 'logout'));
    END IF;

    -- Re-confirm RLS remains enabled (service-role only, zero public anon policies)
    ALTER TABLE public.gateway_heartbeats ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;
