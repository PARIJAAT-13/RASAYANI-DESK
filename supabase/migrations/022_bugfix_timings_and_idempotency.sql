-- ============================================================================
-- Rasayani Desk — Migration 022: Bug Fixes (Timings Mojibake, 1-to-1
-- Idempotency, Sample Staff Cleanup & Quiet Heartbeat Watermark Trigger)
-- Idempotent migration (safe to re-run)
-- ============================================================================

-- 1. Bug #4: Fix garbled UTF-8 mojibake & en-dashes in clinic timings / templates
DO $$
BEGIN
  IF to_regclass('public.clinic_knowledge_base') IS NOT NULL THEN
    UPDATE public.clinic_knowledge_base
    SET timings = REPLACE(REPLACE(REPLACE(timings, 'â€“', ' to '), '–', ' to '), '  to  ', ' to ')
    WHERE timings LIKE '%â€%' OR timings LIKE '%–%';

    UPDATE public.clinic_knowledge_base
    SET policies = REPLACE(REPLACE(REPLACE(policies, 'â€“', ' to '), 'â€”', ' - '), 'â€™', '''')
    WHERE policies LIKE '%â€%';
  END IF;

  IF to_regclass('public.assistant_notes') IS NOT NULL THEN
    UPDATE public.assistant_notes
    SET content = REPLACE(REPLACE(REPLACE(REPLACE(content, 'â€“', ' to '), '–', ' to '), 'â€”', ' - '), 'â€™', '''')
    WHERE content LIKE '%â€%' OR content LIKE '%–%';
  END IF;

  IF to_regclass('public.faq_entries') IS NOT NULL THEN
    EXECUTE $q$
      UPDATE public.faq_entries
      SET answer = REPLACE(REPLACE(REPLACE(answer, 'â€“', ' to '), '–', ' to '), 'â€™', '''')
      WHERE answer LIKE '%â€%' OR answer LIKE '%–%'
    $q$;
  END IF;

  IF to_regclass('public.quick_replies') IS NOT NULL THEN
    EXECUTE $q$
      UPDATE public.quick_replies
      SET body = REPLACE(REPLACE(REPLACE(body, 'â€“', ' to '), '–', ' to '), 'â€™', '''')
      WHERE body LIKE '%â€%' OR body LIKE '%–%'
    $q$;
  END IF;

  IF to_regclass('public.clinic_settings') IS NOT NULL THEN
    EXECUTE $q$
      UPDATE public.clinic_settings
      SET timings = REPLACE(REPLACE(timings, 'â€“', ' to '), '–', ' to ')
      WHERE timings LIKE '%â€%' OR timings LIKE '%–%'
    $q$;
  END IF;
END $$;

-- 2. Bug #1: Strict 1-to-1 idempotency indexes by (org_id, source_wa_message_id)
-- Note: Safe partial unique indexes (only created if no existing duplicates block creation)
DO $$
BEGIN
  IF to_regclass('public.ledger_records') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = 'uq_ledger_records_org_wa_msg'
    ) THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.ledger_records
        WHERE source_wa_message_id IS NOT NULL AND status <> 'void'
        GROUP BY org_id, source_wa_message_id
        HAVING COUNT(*) > 1
      ) THEN
        CREATE UNIQUE INDEX uq_ledger_records_org_wa_msg
          ON public.ledger_records (org_id, source_wa_message_id)
          WHERE source_wa_message_id IS NOT NULL AND status <> 'void';
      END IF;
    END IF;
  END IF;

  IF to_regclass('public.desk_category_logs') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = 'uq_desk_category_logs_org_wa_msg'
    ) THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.desk_category_logs
        WHERE source_wa_msg_id IS NOT NULL
        GROUP BY org_id, source_wa_msg_id
        HAVING COUNT(*) > 1
      ) THEN
        CREATE UNIQUE INDEX uq_desk_category_logs_org_wa_msg
          ON public.desk_category_logs (org_id, source_wa_msg_id)
          WHERE source_wa_msg_id IS NOT NULL;
      END IF;
    END IF;
  END IF;

  IF to_regclass('public.desk_rough_drafts') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = 'uq_desk_rough_drafts_org_wa_msg'
    ) THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.desk_rough_drafts
        WHERE source_wa_msg_id IS NOT NULL
        GROUP BY org_id, source_wa_msg_id
        HAVING COUNT(*) > 1
      ) THEN
        CREATE UNIQUE INDEX uq_desk_rough_drafts_org_wa_msg
          ON public.desk_rough_drafts (org_id, source_wa_msg_id)
          WHERE source_wa_msg_id IS NOT NULL;
      END IF;
    END IF;
  END IF;
END $$;

-- 3. Bug #11: Deactivate fake pilot sample staff so Team list shows real staff only
DO $$
BEGIN
  IF to_regclass('public.staff_members') IS NOT NULL THEN
    UPDATE public.staff_members
    SET is_active = false
    WHERE display_name = 'Dr. Owner (Pilot)'
      AND phone_e164 = '919000000001';
  END IF;
END $$;

-- 4. Polling Fix #3: Routine 30s gateway_heartbeats pings must NOT bump gateway_ver
-- Only fire when connection status / QR / control_command actually changes!
DO $$
BEGIN
  IF to_regclass('public.gateway_heartbeats') IS NOT NULL
     AND to_regprocedure('public.bump_org_sync_watermark()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_sync_wm_gateway_heartbeats ON public.gateway_heartbeats;
    CREATE TRIGGER trg_sync_wm_gateway_heartbeats
      AFTER INSERT OR DELETE ON public.gateway_heartbeats
      FOR EACH ROW EXECUTE FUNCTION public.bump_org_sync_watermark('gateway_ver', 'WhatsApp gateway updated');

    DROP TRIGGER IF EXISTS trg_sync_wm_gateway_heartbeats_upd ON public.gateway_heartbeats;
    CREATE TRIGGER trg_sync_wm_gateway_heartbeats_upd
      AFTER UPDATE ON public.gateway_heartbeats
      FOR EACH ROW
      WHEN (
        OLD.status IS DISTINCT FROM NEW.status
        OR OLD.wa_connected IS DISTINCT FROM NEW.wa_connected
        OR OLD.connection_state IS DISTINCT FROM NEW.connection_state
        OR OLD.qr_code IS DISTINCT FROM NEW.qr_code
        OR OLD.control_command IS DISTINCT FROM NEW.control_command
      )
      EXECUTE FUNCTION public.bump_org_sync_watermark('gateway_ver', 'WhatsApp connection changed');
  END IF;
END $$;
