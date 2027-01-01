# Rasayani Desk — Production Deployment Guide (Cloudflare Workers + 24/7 Gateway)

Zero-cost, production-hardened deployment runbook for **Rasayani Desk** (`apps/web` on **Cloudflare Workers** via `@opennextjs/cloudflare` + `apps/gateway` running 24/7 via **Docker** or **PM2**).

---

## 1. Apply Database Migration `018` in Supabase
1. Open the **Supabase SQL Editor** for your project.
2. Run [`supabase/migrations/018_update13_production_hardening.sql`](supabase/migrations/018_update13_production_hardening.sql) (idempotent).
   - Creates `gateway_heartbeats` for live online/offline status.
   - Enables **Row Level Security (RLS)** on all clinic tables (`001`–`018`), blocking accidental public `anon` access while allowing server-side `SUPABASE_SERVICE_ROLE_KEY`.
3. *(If not yet applied, also run `013`–`017` in order first.)*

---

## 2. Authenticate Wrangler & Push Cloudflare Secrets
From the monorepo root:

```bash
cd apps/web
npx wrangler login

# Required Secrets (paste values when prompted; never commit to Git)
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put DASHBOARD_ACCESS_PIN
npx wrangler secret put DASHBOARD_SESSION_SECRET
npx wrangler secret put INTEGRATION_VAULT_SECRET

# Optional fallbacks (can also be managed in Setup -> Connect WhatsApp & AI)
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put META_WA_PHONE_NUMBER_ID
npx wrangler secret put META_WA_ACCESS_TOKEN
npx wrangler secret put META_WA_VERIFY_TOKEN
npx wrangler secret put META_APP_SECRET
npx wrangler secret put CLINIC_WEBHOOK_SECRET
```

---

## 3. Deploy `apps/web` to Cloudflare Workers
### Option A — GitHub Actions (Recommended on Windows/macOS/Linux)
1. In GitHub → **Settings → Secrets and variables → Actions**, add:
   - `CLOUDFLARE_API_TOKEN` (Edit Cloudflare Workers permission)
   - `CLOUDFLARE_ACCOUNT_ID`
2. Trigger **Deploy Rasayani Desk to Cloudflare Workers** from the **Actions** tab (or push to `main`).

### Option B — Direct Wrangler CLI (Linux/macOS/WSL)
```bash
cd apps/web
npm run cf:build
npm run cf:deploy
```

---

## 4. Run `apps/gateway` 24/7 (Baileys WhatsApp Bot)
Baileys requires a persistent Node.js process with a writable auth directory (it cannot run inside serverless Workers).

### Option A — Docker Compose (Recommended)
```bash
docker compose -f docker-compose.gateway.yml up -d --build
docker logs -f rasayani-gateway   # Scan QR code once
```

### Option B — PM2 on a Linux VPS / Always-On Clinic PC
```bash
npm run build
pm2 start ecosystem.config.cjs
pm2 save
```

Health check endpoint: `http://127.0.0.1:8080/healthz`

---

## 5. Point Meta Cloud API Webhook to Cloudflare
In Meta Developers → **WhatsApp → Configuration**:
- **Callback URL:** `https://<your-worker>.workers.dev/api/whatsapp/cloud`
- **Verify Token:** Same value as `META_WA_VERIFY_TOKEN`
- Subscribe to **`messages`**.

---

## 6. Post-Deploy 5-Point Live Smoke Test
1. **Liveness Probe:** `GET https://<your-worker>.workers.dev/api/health/live` → `200 { ok: true }`
2. **Login Gate:** Open `/` in an incognito browser → redirects cleanly to `/login`; enter `DASHBOARD_ACCESS_PIN` → opens **Today**.
3. **System Self-Check:** Open **Setup → Check System Health** → verify `Clinic Database`, `WhatsApp Bot Status` (`Online • Last seen ...`), and migrations are green.
4. **Security Header Check:** Confirm `X-Frame-Options: DENY` and `Strict-Transport-Security` appear on responses.
5. **WhatsApp End-to-End Test:** Send `#notes smoke test` in your staff WhatsApp group and verify the reply + entry inside **Clinic Tools → Hashtag Rules → Recent Desk Logs**.
