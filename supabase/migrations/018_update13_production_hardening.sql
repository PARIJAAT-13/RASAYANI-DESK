-- ============================================================================
-- Rasayani Desk — Update 13: Production Hardening & Gateway Heartbeats
-- Idempotent migration: gateway_heartbeats + RLS across all clinic tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS gateway_heartbeats (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'offline' CHECK (
    status IN ('online', 'connecting', 'degraded', 'offline')
  ),
  wa_connected BOOLEAN NOT NULL DEFAULT false,
  bot_phone_masked TEXT,
  uptime_sec INT NOT NULL DEFAULT 0,
  memory_mb INT NOT NULL DEFAULT 0,
  version TEXT,
  active_workers TEXT[] NOT NULL DEFAULT '{}',
  last_error TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row Level Security safely on every existing public clinic table.
-- No permissive anon policies are created: server-side API routes & gateway
-- use SUPABASE_SERVICE_ROLE_KEY (which bypasses RLS safely on the server
-- while blocking any accidental public/browser anon key access).
DO $$
DECLARE
  tbl TEXT;
  clinic_tables TEXT[] := ARRAY[
    'organizations',
    'staff_members',
    'jid_lid_map',
    'raw_messages',
    'ledger_records',
    'audit_logs',
    'failed_events',
    'pending_clarifications',
    'ai_review_queue',
    'digest_schedules',
    'digest_runs',
    'group_routing_rules',
    'inventory_items',
    'therapy_consumables',
    'sla_escalations',
    'state_machine_events',
    'api_keys',
    'webhook_endpoints',
    'webhook_deliveries',
    'outbound_api_requests',
    'receptionist_contacts',
    'clinic_knowledge_base',
    'receptionist_conversations',
    'receptionist_messages',
    'booking_requests',
    'integration_secrets',
    'reminders',
    'reminder_prefs',
    'assistant_notes',
    'assistant_checklists',
    'assistant_contacts',
    'recurring_bills',
    'staff_tasks',
    'staff_attendance',
    'staff_leave_requests',
    'assistant_habits',
    'focus_sessions',
    'assistant_polls',
    'assistant_goals',
    'inbox_threads',
    'inbox_internal_notes',
    'inbox_labels',
    'broadcast_campaigns',
    'broadcast_recipients',
    'kb_training_suggestions',
    'voice_profiles',
    'clinic_queue_tokens',
    'clinic_resources',
    'clinic_appointments',
    'patient_call_tasks',
    'clinic_leads',
    'lead_qr_campaigns',
    'hashtag_routes',
    'desk_category_logs',
    'desk_rough_drafts',
    'desk_media_logs',
    'gateway_heartbeats'
  ];
BEGIN
  FOREACH tbl IN ARRAY clinic_tables LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    END IF;
  END LOOP;
END $$;
