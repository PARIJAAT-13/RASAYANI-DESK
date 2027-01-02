-- ============================================================================
-- Rasayani Desk — Update 15: Instant Zero-Refresh Live Sync Watermarks
-- Idempotent migration: org_sync_watermarks + generic AFTER triggers + RLS
-- ============================================================================

CREATE TABLE IF NOT EXISTS org_sync_watermarks (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  inbox_ver BIGINT NOT NULL DEFAULT 1,
  ledger_ver BIGINT NOT NULL DEFAULT 1,
  drafts_ver BIGINT NOT NULL DEFAULT 1,
  desk_logs_ver BIGINT NOT NULL DEFAULT 1,
  media_ver BIGINT NOT NULL DEFAULT 1,
  queue_ver BIGINT NOT NULL DEFAULT 1,
  calendar_ver BIGINT NOT NULL DEFAULT 1,
  calls_ver BIGINT NOT NULL DEFAULT 1,
  leads_ver BIGINT NOT NULL DEFAULT 1,
  reminders_ver BIGINT NOT NULL DEFAULT 1,
  assistant_ver BIGINT NOT NULL DEFAULT 1,
  gateway_ver BIGINT NOT NULL DEFAULT 1,
  last_event_summary TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row Level Security (no permissive anon policies — server-only access)
ALTER TABLE public.org_sync_watermarks ENABLE ROW LEVEL SECURITY;

-- Seed initial row for pilot organization idempotently
INSERT INTO public.org_sync_watermarks (org_id)
SELECT id FROM public.organizations WHERE id = 'org_rasayani_hyd'
ON CONFLICT (org_id) DO NOTHING;

-- Generic atomic trigger function bumping a single domain version column
CREATE OR REPLACE FUNCTION public.bump_org_sync_watermark()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_col TEXT := TG_ARGV[0];
  v_summary TEXT := TG_ARGV[1];
  v_org_id TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_org_id := OLD.org_id;
  ELSE
    v_org_id := NEW.org_id;
  END IF;

  IF v_org_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- Strictly whitelist column names before dynamic SQL
  IF v_col NOT IN (
    'inbox_ver',
    'ledger_ver',
    'drafts_ver',
    'desk_logs_ver',
    'media_ver',
    'queue_ver',
    'calendar_ver',
    'calls_ver',
    'leads_ver',
    'reminders_ver',
    'assistant_ver',
    'gateway_ver'
  ) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  EXECUTE format(
    'INSERT INTO public.org_sync_watermarks (org_id, %I, last_event_summary, updated_at) '
    'VALUES ($1, 2, $2, NOW()) '
    'ON CONFLICT (org_id) DO UPDATE SET '
    '%I = public.org_sync_watermarks.%I + 1, '
    'last_event_summary = $2, '
    'updated_at = NOW()',
    v_col, v_col, v_col
  ) USING v_org_id, v_summary;

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- Attach AFTER INSERT OR UPDATE OR DELETE triggers safely (checking to_regclass)
DO $$
DECLARE
  entry TEXT[];
  trigger_map TEXT[][] := ARRAY[
    ARRAY['inbox_threads', 'inbox_ver', 'New WhatsApp message'],
    ARRAY['inbox_internal_notes', 'inbox_ver', 'New internal note'],
    ARRAY['receptionist_messages', 'inbox_ver', 'New patient message'],
    ARRAY['receptionist_conversations', 'inbox_ver', 'Patient chat updated'],
    ARRAY['ledger_records', 'ledger_ver', 'Payment or ledger updated'],
    ARRAY['ai_review_queue', 'ledger_ver', 'AI review item updated'],
    ARRAY['review_queue', 'ledger_ver', 'AI review item updated'],
    ARRAY['desk_rough_drafts', 'drafts_ver', 'New Rough Draft saved'],
    ARRAY['desk_category_logs', 'desk_logs_ver', 'New hashtag log saved'],
    ARRAY['hashtag_routes', 'desk_logs_ver', 'Hashtag rules updated'],
    ARRAY['desk_media_logs', 'media_ver', 'New photo or voice log'],
    ARRAY['clinic_queue_tokens', 'queue_ver', 'Walk-in token updated'],
    ARRAY['clinic_appointments', 'calendar_ver', 'Appointment updated'],
    ARRAY['booking_requests', 'calendar_ver', 'Booking request updated'],
    ARRAY['receptionist_bookings', 'calendar_ver', 'Booking request updated'],
    ARRAY['patient_call_tasks', 'calls_ver', 'Call list updated'],
    ARRAY['clinic_leads', 'leads_ver', 'Lead pipeline updated'],
    ARRAY['reminders', 'reminders_ver', 'Reminder updated'],
    ARRAY['voice_profiles', 'reminders_ver', 'Voice profile updated'],
    ARRAY['assistant_notes', 'assistant_ver', 'Clinic note updated'],
    ARRAY['assistant_checklists', 'assistant_ver', 'Checklist updated'],
    ARRAY['assistant_lists', 'assistant_ver', 'Checklist updated'],
    ARRAY['staff_tasks', 'assistant_ver', 'Team task updated'],
    ARRAY['assistant_tasks', 'assistant_ver', 'Team task updated'],
    ARRAY['assistant_sops', 'assistant_ver', 'Clinic guide updated'],
    ARRAY['staff_attendance', 'assistant_ver', 'Attendance updated'],
    ARRAY['staff_leave_requests', 'assistant_ver', 'Leave request updated'],
    ARRAY['assistant_habits', 'assistant_ver', 'Habit updated'],
    ARRAY['gateway_heartbeats', 'gateway_ver', 'WhatsApp gateway updated']
  ];
  v_table TEXT;
  v_col TEXT;
  v_summary TEXT;
  v_trig_name TEXT;
BEGIN
  FOREACH entry SLICE 1 IN ARRAY trigger_map LOOP
    v_table := entry[1];
    v_col := entry[2];
    v_summary := entry[3];
    v_trig_name := 'trg_sync_wm_' || v_table;

    IF to_regclass('public.' || v_table) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', v_trig_name, v_table);
      EXECUTE format(
        'CREATE TRIGGER %I '
        'AFTER INSERT OR UPDATE OR DELETE ON public.%I '
        'FOR EACH ROW EXECUTE FUNCTION public.bump_org_sync_watermark(%L, %L)',
        v_trig_name, v_table, v_col, v_summary
      );
    END IF;
  END LOOP;
END $$;
