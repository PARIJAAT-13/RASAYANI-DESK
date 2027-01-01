-- ==============================================================================
-- Rasayani Desk — Update 2 (AI Receptionist Core — Official Meta Cloud API)
-- Idempotent additive migration
-- ==============================================================================

-- 1. Opaque lead reference sequence: LD-1001, LD-1002, ...
CREATE SEQUENCE IF NOT EXISTS lead_short_seq START WITH 1001 INCREMENT BY 1;

-- 2. Smart Contact Gatekeeper table
CREATE TABLE IF NOT EXISTS receptionist_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  phone_e164 TEXT NOT NULL,
  display_name TEXT,
  tag TEXT NOT NULL CHECK (
    tag IN (
      'unknown',
      'family',
      'friend',
      'vendor',
      'staff',
      'existing_patient',
      'active_lead',
      'spam'
    )
  ) DEFAULT 'unknown',
  ad_source TEXT,
  ad_id TEXT,
  ad_headline TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, phone_e164)
);

CREATE INDEX IF NOT EXISTS idx_receptionist_contacts_org_tag
  ON receptionist_contacts (org_id, tag);

-- 3. Clinic Knowledge Base (strict grounding source for AI Receptionist)
CREATE TABLE IF NOT EXISTS clinic_knowledge_base (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  clinic_name TEXT NOT NULL,
  address TEXT NOT NULL,
  timings TEXT NOT NULL,
  languages TEXT[] NOT NULL DEFAULT ARRAY['English', 'Hindi', 'Telugu', 'Hinglish'],
  services JSONB NOT NULL DEFAULT '[]'::jsonb,
  faqs JSONB NOT NULL DEFAULT '[]'::jsonb,
  policies TEXT NOT NULL DEFAULT '',
  booking_mode TEXT NOT NULL CHECK (booking_mode IN ('request_slot', 'auto_book')) DEFAULT 'request_slot',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Receptionist Conversations
CREATE TABLE IF NOT EXISTS receptionist_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_code TEXT NOT NULL DEFAULT ('LD-' || nextval('lead_short_seq')::TEXT),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES receptionist_contacts(id) ON DELETE SET NULL,
  phone_e164 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'handed_off', 'booked', 'closed')) DEFAULT 'active',
  language_detected TEXT DEFAULT 'English',
  unresolved_turns INTEGER NOT NULL DEFAULT 0,
  handoff_reason TEXT,
  ai_paused_until TIMESTAMPTZ,
  ad_referral JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, lead_code)
);

CREATE INDEX IF NOT EXISTS idx_receptionist_conversations_org_phone
  ON receptionist_conversations (org_id, phone_e164, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_receptionist_conversations_org_status
  ON receptionist_conversations (org_id, status);

-- 5. Receptionist Messages
CREATE TABLE IF NOT EXISTS receptionist_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES receptionist_conversations(id) ON DELETE CASCADE,
  wa_message_id TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound_ai', 'outbound_human')),
  body_text TEXT NOT NULL,
  safety_flag TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_receptionist_messages_conv_created
  ON receptionist_messages (conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_receptionist_messages_wa_id
  ON receptionist_messages (org_id, wa_message_id)
  WHERE wa_message_id IS NOT NULL;

-- 6. Pilot Seed for org_rasayani_hyd
UPDATE organizations
SET modules = jsonb_set(modules, '{ai_receptionist}', 'true'::jsonb)
WHERE id = 'org_rasayani_hyd';

INSERT INTO clinic_knowledge_base (
  org_id,
  clinic_name,
  address,
  timings,
  languages,
  services,
  faqs,
  policies,
  booking_mode
)
VALUES (
  'org_rasayani_hyd',
  'Rasayani Ayurveda, Hyderabad',
  'Road No. 12, Banjara Hills, Hyderabad, Telangana',
  'Mon–Sat 9:30 AM – 7:30 PM (Closed Sundays)',
  ARRAY['English', 'Hindi', 'Telugu', 'Hinglish'],
  '[
    {
      "name": "Ayurvedic Consultation",
      "price_inr": 500,
      "duration_mins": 30,
      "description": "Initial in-person pulse (Nadi) & Prakriti assessment with our Vaidya."
    },
    {
      "name": "Abhyanga Therapy",
      "price_inr": 1800,
      "duration_mins": 60,
      "description": "Traditional warm medicated oil full-body Ayurvedic massage followed by steam."
    },
    {
      "name": "Shirodhara Therapy",
      "price_inr": 2200,
      "duration_mins": 60,
      "description": "Continuous gentle stream of warm herbal oil on the forehead for stress and sleep support."
    },
    {
      "name": "Panchakarma Consultation",
      "price_inr": 800,
      "duration_mins": 45,
      "description": "Detailed detox planning consultation prior to personalized Panchakarma programs."
    }
  ]'::jsonb,
  '[
    {
      "q": "Do I need a prior appointment?",
      "a": "Walk-ins are welcome based on availability, though booking a slot in advance is recommended for therapies like Abhyanga and Shirodhara."
    },
    {
      "q": "What payment modes are accepted?",
      "a": "We accept UPI (GPay, PhonePe, Paytm), Cash, and Cards at the front desk."
    },
    {
      "q": "Can I book a therapy directly without consultation?",
      "a": "First-time Panchakarma or therapeutic oil sessions are best guided after a brief consultation with our Vaidya so the right oil and protocol are chosen."
    },
    {
      "q": "What languages do your doctors and staff speak?",
      "a": "Our team speaks English, Hindi, Telugu, and Hinglish."
    }
  ]'::jsonb,
  'No unapproved discounts, promo codes, or custom pricing may be promised over WhatsApp. Medical eligibility for pregnancy, post-surgery recovery, emergencies, or prescription medication interactions must be reviewed directly by our Vaidya/front desk. All slot requests are confirmed by the front desk team.',
  'request_slot'
)
ON CONFLICT (org_id) DO UPDATE SET
  clinic_name = EXCLUDED.clinic_name,
  address = EXCLUDED.address,
  timings = EXCLUDED.timings,
  languages = EXCLUDED.languages,
  services = EXCLUDED.services,
  faqs = EXCLUDED.faqs,
  policies = EXCLUDED.policies,
  booking_mode = EXCLUDED.booking_mode,
  updated_at = NOW();
