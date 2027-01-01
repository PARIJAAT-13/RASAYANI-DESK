-- ==============================================================================
-- Rasayani Desk — Update 10 (Clinic Operations & Growth Suite)
-- Front-Desk Token Queue · Visual Appointment Calendar · Patient Calling Hub ·
-- ★ Lead Pipeline & Auto-Drips
-- 100% Idempotent & Self-Contained (does NOT depend on 013_update9)
-- ==============================================================================

-- 1. Pillar 1: Front-Desk Token Queue
CREATE TABLE IF NOT EXISTS clinic_queue_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  queue_date DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Kolkata')::date,
  token_number INT NOT NULL,
  patient_name TEXT NOT NULL,
  patient_phone TEXT,
  patient_jid TEXT,
  visit_type TEXT NOT NULL DEFAULT 'consultation' CHECK (
    visit_type IN ('consultation', 'panchakarma', 'followup', 'walk_in')
  ),
  resource_name TEXT NOT NULL DEFAULT 'OPD Doctor',
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (
    status IN ('waiting', 'with_doctor', 'billing', 'done', 'skipped')
  ),
  appointment_id UUID,
  notes TEXT,
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  called_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  wa_last_notified_status TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_clinic_queue_org_date_token
  ON clinic_queue_tokens (org_id, queue_date, token_number);

CREATE INDEX IF NOT EXISTS idx_clinic_queue_org_date_status
  ON clinic_queue_tokens (org_id, queue_date, status);

-- 2. Pillar 2: Visual Appointment Calendar (Resources + Appointments)
CREATE TABLE IF NOT EXISTS clinic_resources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  resource_type TEXT NOT NULL DEFAULT 'doctor' CHECK (
    resource_type IN ('doctor', 'therapy_room')
  ),
  slot_duration_min INT NOT NULL DEFAULT 30 CHECK (slot_duration_min BETWEEN 10 AND 180),
  start_hour_ist INT NOT NULL DEFAULT 9 CHECK (start_hour_ist BETWEEN 0 AND 23),
  end_hour_ist INT NOT NULL DEFAULT 20 CHECK (end_hour_ist BETWEEN 1 AND 24),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_clinic_resources_org_lower_name
  ON clinic_resources (org_id, LOWER(name));

-- Seed 3 default resources idempotently for org_rasayani_hyd
INSERT INTO clinic_resources (org_id, name, resource_type, slot_duration_min, start_hour_ist, end_hour_ist)
SELECT 'org_rasayani_hyd', v.name, v.resource_type, v.slot_duration_min, v.start_hour_ist, v.end_hour_ist
FROM (VALUES
  ('Dr. Hegde (Ayurveda OPD)', 'doctor', 30, 9, 20),
  ('Therapy Room 1 (Panchakarma)', 'therapy_room', 60, 9, 20),
  ('Therapy Room 2 (Shirodhara / Basti)', 'therapy_room', 60, 9, 20)
) AS v(name, resource_type, slot_duration_min, start_hour_ist, end_hour_ist)
WHERE EXISTS (SELECT 1 FROM organizations WHERE id = 'org_rasayani_hyd')
  AND NOT EXISTS (
    SELECT 1 FROM clinic_resources r
    WHERE r.org_id = 'org_rasayani_hyd' AND LOWER(r.name) = LOWER(v.name)
  );

CREATE TABLE IF NOT EXISTS clinic_appointments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  resource_id UUID NOT NULL REFERENCES clinic_resources(id) ON DELETE CASCADE,
  appt_ref TEXT NOT NULL,
  patient_name TEXT NOT NULL,
  patient_phone TEXT,
  patient_jid TEXT,
  treatment_label TEXT NOT NULL DEFAULT 'Ayurvedic Consultation',
  slot_start_at TIMESTAMPTZ NOT NULL,
  slot_end_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (
    status IN ('pending', 'confirmed', 'checked_in', 'completed', 'rescheduled', 'cancelled', 'no_show')
  ),
  lead_id UUID,
  reminder_24h_sent_at TIMESTAMPTZ,
  reminder_2h_sent_at TIMESTAMPTZ,
  patient_confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- DB-enforced Zero Double-Booking Guard
CREATE UNIQUE INDEX IF NOT EXISTS idx_clinic_appt_no_double_book
  ON clinic_appointments (org_id, resource_id, slot_start_at)
  WHERE status IN ('confirmed', 'checked_in');

CREATE INDEX IF NOT EXISTS idx_clinic_appt_org_start
  ON clinic_appointments (org_id, slot_start_at ASC);

-- 3. Pillar 3: Patient Calling Hub
CREATE TABLE IF NOT EXISTS patient_call_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  patient_name TEXT NOT NULL,
  patient_phone TEXT NOT NULL,
  patient_jid TEXT,
  reason TEXT NOT NULL CHECK (
    reason IN ('unconfirmed_appt', 'missed_call', 'lead_callback', 'post_visit_checkin', 'refill_due', 'manual')
  ),
  priority INT NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'completed', 'snoozed')
  ),
  outcome TEXT CHECK (
    outcome IS NULL OR outcome IN ('answered', 'no_answer', 'busy', 'callback', 'booked', 'not_interested')
  ),
  outcome_notes TEXT,
  due_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  callback_at TIMESTAMPTZ,
  assigned_staff_id UUID REFERENCES staff_members(id) ON DELETE SET NULL,
  wa_auto_reply_sent_at TIMESTAMPTZ,
  linked_appointment_id UUID,
  linked_lead_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patient_call_tasks_org_status_prio
  ON patient_call_tasks (org_id, status, priority ASC, due_at ASC);

-- 4. Pillar 4: ★ Lead Pipeline, Auto-Drips & QR Campaigns
CREATE TABLE IF NOT EXISTS clinic_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_ref TEXT NOT NULL,
  patient_name TEXT NOT NULL,
  patient_phone TEXT,
  patient_jid TEXT,
  source TEXT NOT NULL DEFAULT 'whatsapp' CHECK (
    source IN ('whatsapp', 'website_form', 'qr_poster', 'meta_ctwa', 'missed_call', 'walk_in', 'referral')
  ),
  treatment_interest TEXT NOT NULL DEFAULT 'General Consultation',
  stage TEXT NOT NULL DEFAULT 'new' CHECK (
    stage IN ('new', 'contacted', 'consult_booked', 'visited', 'repeat_patient', 'lost')
  ),
  estimated_value_inr INT NOT NULL DEFAULT 1500,
  drip_status TEXT NOT NULL DEFAULT 'active' CHECK (
    drip_status IN ('active', 'paused', 'completed', 'stopped_replied', 'stopped_booked', 'opted_out')
  ),
  drip_step INT NOT NULL DEFAULT 0,
  next_drip_at TIMESTAMPTZ,
  post_visit_stage TEXT NOT NULL DEFAULT 'none' CHECK (
    post_visit_stage IN ('none', 'day3_sent', 'day7_review_sent', 'day25_refill_sent')
  ),
  next_retention_at TIMESTAMPTZ,
  visited_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_clinic_leads_org_ref
  ON clinic_leads (org_id, lead_ref);

CREATE INDEX IF NOT EXISTS idx_clinic_leads_next_drip
  ON clinic_leads (org_id, next_drip_at)
  WHERE drip_status = 'active' AND next_drip_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_clinic_leads_next_retention
  ON clinic_leads (org_id, next_retention_at)
  WHERE next_retention_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS lead_qr_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  treatment_tag TEXT NOT NULL,
  prefill_message TEXT NOT NULL,
  scans_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_lead_qr_campaigns_org_slug
  ON lead_qr_campaigns (org_id, slug);
