-- ============================================================================
-- Rasayani Desk — Update 16: Zero-Typing Tap-to-Automate WhatsApp Menu,
-- 1-Tap Hashtag Picker & Emoji Quick-Actions
-- Idempotent migration using 100% native WhatsApp Polls + RLS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.wa_touch_menus (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  chat_jid TEXT NOT NULL,
  wa_message_id TEXT NOT NULL UNIQUE,
  menu_type TEXT NOT NULL CHECK (menu_type IN ('main_menu', 'hashtag_picker', 'token_actions')),
  message_secret_b64 TEXT NOT NULL,
  options_json JSONB NOT NULL,
  target_entity_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days')
);

CREATE INDEX IF NOT EXISTS idx_wa_touch_menus_org_msg
  ON public.wa_touch_menus (org_id, wa_message_id);

CREATE INDEX IF NOT EXISTS idx_wa_touch_menus_org_chat_created
  ON public.wa_touch_menus (org_id, chat_jid, created_at DESC);

CREATE TABLE IF NOT EXISTS public.wa_tap_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  chat_jid TEXT NOT NULL,
  sender_jid TEXT NOT NULL,
  action_key TEXT NOT NULL,
  display_label TEXT NOT NULL,
  prompt_hint TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '5 minutes'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, chat_jid, sender_jid)
);

CREATE TABLE IF NOT EXISTS public.wa_action_targets (
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  wa_message_id TEXT NOT NULL,
  chat_jid TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (
    entity_type IN ('token', 'reminder', 'rough_draft', 'expense_draft')
  ),
  entity_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, wa_message_id)
);

-- Enable Row Level Security (service-role only, zero public anon policies)
ALTER TABLE public.wa_touch_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wa_tap_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wa_action_targets ENABLE ROW LEVEL SECURITY;

-- Extend gateway_heartbeats to support remote 'send_touch_menu' command + target chat_jid
ALTER TABLE IF EXISTS public.gateway_heartbeats
  ADD COLUMN IF NOT EXISTS control_command_payload JSONB;

DO $$
BEGIN
  IF to_regclass('public.gateway_heartbeats') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'gateway_heartbeats_control_command_check'
        AND conrelid = 'public.gateway_heartbeats'::regclass
    ) THEN
      ALTER TABLE public.gateway_heartbeats
        DROP CONSTRAINT gateway_heartbeats_control_command_check;
    END IF;

    ALTER TABLE public.gateway_heartbeats
      ADD CONSTRAINT gateway_heartbeats_control_command_check
      CHECK (
        control_command IS NULL
        OR control_command IN ('reconnect', 'reset_session', 'logout', 'send_touch_menu')
      );
  END IF;
END $$;

-- Attach Update 15 live-sync watermark triggers safely
DO $$
BEGIN
  IF to_regprocedure('public.bump_org_sync_watermark()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_sync_wm_wa_touch_menus ON public.wa_touch_menus;
    CREATE TRIGGER trg_sync_wm_wa_touch_menus
      AFTER INSERT OR UPDATE OR DELETE ON public.wa_touch_menus
      FOR EACH ROW EXECUTE FUNCTION public.bump_org_sync_watermark('gateway_ver', 'WhatsApp tap menu sent');

    DROP TRIGGER IF EXISTS trg_sync_wm_wa_tap_sessions ON public.wa_tap_sessions;
    CREATE TRIGGER trg_sync_wm_wa_tap_sessions
      AFTER INSERT OR UPDATE OR DELETE ON public.wa_tap_sessions
      FOR EACH ROW EXECUTE FUNCTION public.bump_org_sync_watermark('gateway_ver', 'WhatsApp tap session updated');
  END IF;
END $$;
