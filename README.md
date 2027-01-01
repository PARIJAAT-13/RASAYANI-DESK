# Rasayani Desk — Modules 0–4 (Complete Clinic Operations, AI Brain, Digests, Cross-Group Workflows & ERP Bus)

WhatsApp-first clinic operations & ledger platform built for Indian SMBs (pilot client: **Rasayani Ayurveda, Hyderabad**).

- **Module 0 (Core Engine):** 100% deterministic, ₹0-cost router for slash commands, hashtags, emoji reactions, DLQ retries (`5s / 15s / 45s`), role/privacy guards, and `audit_logs`.
- **Module 1 (AI Hinglish & Media Brain):** Optional `@google/genai` (`gemini-2.5-flash`) brain invoked ONLY on unmatched messages when `organizations.modules.ai_brain = true` and `GEMINI_API_KEY` is configured. Handles EN/HI/Hinglish text, `<90s` WhatsApp voice notes, and UPI/bill screenshots or PDFs with UTR duplicate protection, 5-minute clarifications, and an AI Review Queue.
- **Module 2 (Automated Digests & Recall):** IST (`Asia/Kolkata`) scheduled Morning Roster (`08:30`), Pending Dues & Follow-Up Recall (`10:00`), Nightly Owner Digest (`21:00`), idempotent `digest_runs` tracking, on-demand `/digest`, `/roster`, `/recall` commands, and live WhatsApp previewer in the web dashboard.
- **Module 3 (Cross-Group State Machine & SLA):** Event-driven cross-group workflows (`booking.confirmed` → privacy-safe Therapy checklist, `session.completed` → auto pharmacy consumables deduction + low-stock alert, `payment.logged` → silent batch for 9 PM Owner Digest, `task.sla_breached` → idempotent 30-min SLA watchdog) and **Workflows, Stock & SLA** web dashboard tab.
- **Module 4 (Developer & ERP Bus):** Scoped REST APIs (`/api/v1/records`, `/api/v1/messages/send`, `/api/v1/webhooks`), HMAC-SHA256 signed outbound webhooks (`X-Rasayani-Signature`) with 3× retries, 1-click Google Sheets CSV & Tally Prime XML exports, and **Developer & ERP** dashboard tab.

---

## 1. Prerequisites

- **Node.js 20+** and **npm 10+**
- A **Supabase** project (`SUPABASE_URL` & `SUPABASE_SERVICE_ROLE_KEY`)
- A WhatsApp number to pair via Baileys QR code
- *(Optional)* `GEMINI_API_KEY` for Module 1 AI Brain

---

## 2. Install & Build

```bash
npm install
npm run build
```

---

## 3. Supabase Migrations (`001`–`005`)

Run these migrations in order in your Supabase **SQL Editor**:

1. `supabase/migrations/001_module0_core.sql`
2. `supabase/migrations/002_module1_ai_brain.sql`
3. `supabase/migrations/003_module2_digests.sql`
4. `supabase/migrations/004_module3_cross_group.sql`
5. `supabase/migrations/005_module4_erp_bus.sql`

After migrating, update `staff_members` with real clinic phone numbers and set `ops_group_jids`, `owner_group_jid`, `patient_group_jids`, and `admin_alert_jid` for `org_rasayani_hyd`.

---

## 4. Environment Configuration

```bash
cp .env.example .env
```

Set at minimum:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `NEXT_PUBLIC_SUPABASE_URL`
- `ORG_ID=org_rasayani_hyd`
- `TZ=Asia/Kolkata`
- `GEMINI_API_KEY` *(optional — leave blank to run safely without Module 1 LLM calls)*
- `GEMINI_MODEL=gemini-2.5-flash`

---

## 5. Run Gateway & Web Dashboard

Terminal 1 (WhatsApp Baileys Gateway — scan the QR code under **WhatsApp → Linked Devices**):

```bash
npm run dev:gateway
```

Terminal 2 (Next.js 15 Dashboard & `/api/v1/*` REST API on `http://localhost:3000`):

```bash
npm run dev:web
```

---

## 6. Deterministic Commands (Module 0 & Module 2)

- `/paid 1500 Ramesh - panchakarma`, `/due 800 Anita kal`, `/undo [RD-1001]`, `/edit RD-1001 1800 note=...`, `/today`
- `/digest` (Owner/Manager only), `/roster`, `/recall`
- Hashtags: `#paid`, `#due`, `#book`, `#stock`, `#followup`, `#ignore`
- Emoji reactions: `🧾`, `⏰`, `✅`, `🚨`, `❌`

---

## 7. Public REST API Quickstart (`/api/v1/*`)

Create a scoped API key in the **Developer & ERP** dashboard tab (`rd_live_...`), then:

```bash
# 1. Read ledger records as JSON, CSV, or Tally Prime XML
curl -H "Authorization: Bearer rd_live_YOUR_KEY" \
  "http://localhost:3000/api/v1/records?type=payment&status=paid&limit=50&format=json"

curl -H "Authorization: Bearer rd_live_YOUR_KEY" \
  "http://localhost:3000/api/v1/records?format=csv" -o ledger.csv

curl -H "Authorization: Bearer rd_live_YOUR_KEY" \
  "http://localhost:3000/api/v1/records?format=tally_xml" -o tally.xml

# 2. Queue an outbound WhatsApp message to an authorized org group (202 Accepted)
curl -X POST -H "Authorization: Bearer rd_live_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"group_jid":"120363000000000001@g.us","message":"Appointment confirmed for 5:00 PM IST"}' \
  "http://localhost:3000/api/v1/messages/send"

# 3. Register an outbound webhook endpoint
curl -X POST -H "Authorization: Bearer rd_live_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"n8n Sync","target_url":"https://n8n.example.com/webhook/rasayani","event_filters":["payment.*","stock.*"]}' \
  "http://localhost:3000/api/v1/webhooks"
```

---

## 8. Run Full Verification

```bash
npm run build
npm run typecheck
npm run test
```
