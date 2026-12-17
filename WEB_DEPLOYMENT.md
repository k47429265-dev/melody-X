# Unified Music — Web Production Deployment Guide

> **Deployment Hold:** No public deployment has been executed automatically. Review the hosting options, environment variables, and exact commands below before authorizing deployment.

---

## 1. Hosting Platform Evaluation

Unified Music consists of two tightly integrated pieces:
1. **Static React + Vite SPA (`dist/`)** — the web interface.
2. **Express Discovery Proxy (`server.ts`)** — serves `/api/health` and `/api/music/*` while keeping external provider API keys (`YOUTUBE_DATA_API_KEY`, `JAMENDO_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET`, `OPENVERSE_CLIENT_SECRET`) strictly server-side.

| Platform | Best Use Case | Pros | Trade-offs |
| :--- | :--- | :--- | :--- |
| **Google Cloud Run / Render / Fly.io (Recommended)** | **Full-stack single deployment** using the included `Dockerfile` (`server.ts` serves both `dist/` and `/api/*`). | Zero CORS complexity (same-origin `/api/*`), keeps all provider secrets on the server, built-in HTTPS, supports `/api/health` checks, scale-to-zero on Cloud Run. | Cold starts (~1–2s) if min-instances is 0; in-memory search cache and rate limiter are per-instance. |
| **Vercel (`vercel.json` included)** | **Frontend SPA CDN** paired with a hosted Node API URL (`VITE_API_BASE_URL`). | Global edge CDN, instant previews, clean SPA rewrites and security headers pre-configured in `vercel.json`. | Static hosting does not run the long-lived `server.ts` Express server directly unless `/api/*` is deployed to Cloud Run/Render or ported to serverless functions. |
| **Netlify (`netlify.toml` included)** | **Frontend SPA CDN** paired with a hosted Node API URL (`VITE_API_BASE_URL`). | Simple Git deploy, SPA fallback redirect and security headers pre-configured in `netlify.toml`. | Same as Vercel: requires hosting the `/api/*` backend separately or setting `VITE_API_BASE_URL`. |

---

## 2. Required Production Environment Variables

### Server-Side Variables (Cloud Run / Render / Fly.io — NEVER prefix with `VITE_`)

```bash
NODE_ENV="production"
PORT="3000"
APP_URL="https://your-domain.example.com"

# Comma-separated explicit origins if frontend is hosted on a separate domain (e.g. Vercel/Netlify)
# Leave blank for same-origin Cloud Run/Render deployments. Never use "*".
ALLOWED_ORIGINS=""

# Optional rate limit overrides (requests per minute per IP)
API_SEARCH_RATE_LIMIT="60"
API_DETAIL_RATE_LIMIT="120"

# Open provider tuning (zero-key providers work without setting these)
AUDIUS_APP_NAME="UnifiedMusic"

# Optional keyed provider credentials (add only the services you want enabled)
OPENVERSE_CLIENT_ID=""
OPENVERSE_CLIENT_SECRET=""
JAMENDO_CLIENT_ID=""
YOUTUBE_DATA_API_KEY=""
SOUNDCLOUD_CLIENT_ID=""
SOUNDCLOUD_CLIENT_SECRET=""
```

### Client-Side Public Variables (Build-time Vite / Vercel / Netlify)

```bash
# Required for cloud accounts, playlists, favorites, and cross-device sync
VITE_SUPABASE_URL="https://<project-ref>.supabase.co"
VITE_SUPABASE_PUBLISHABLE_KEY="sb_publishable_..."
# (Or legacy VITE_SUPABASE_ANON_KEY="eyJ...")

# Set ONLY when deploying the frontend separately (Vercel/Netlify) from the Express API
VITE_API_BASE_URL=""
```

---

## 3. Exact Deployment Commands

### Option A: Full-Stack Container Deployment (Google Cloud Run — Recommended)

```bash
# 1. Verify TypeScript, tests, and production bundle locally
npm run lint
npm test
npm run build

# 2. Build and deploy to Google Cloud Run (replace PROJECT_ID and REGION)
gcloud run deploy unified-music \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --port 3000 \
  --set-env-vars "NODE_ENV=production,APP_URL=https://YOUR_SERVICE_URL,VITE_SUPABASE_URL=https://YOUR_REF.supabase.co,VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY"
```

Attach private provider credentials via Google Cloud Secret Manager (`--set-secrets`) rather than plaintext flags.

### Option B: Split Deployment — Vercel or Netlify Frontend + Hosted API

1. Deploy the Express backend (`Dockerfile`) to Cloud Run, Render, or Fly.io with `ALLOWED_ORIGINS="https://your-frontend.vercel.app"`.
2. Deploy the frontend:

```bash
# Vercel (uses vercel.json)
npx vercel --prod

# OR Netlify (uses netlify.toml)
npx netlify deploy --prod --dir=dist
```

Set `VITE_API_BASE_URL="https://your-api-host.run.app"`, `VITE_SUPABASE_URL`, and `VITE_SUPABASE_PUBLISHABLE_KEY` in the Vercel/Netlify project dashboard before building.

---

## 4. Operational Health Check & Post-Deploy Verification

After deployment, verify:
1. `GET https://<your-domain>/api/health` returns `200 OK` with `status: "ok"` and configured provider count.
2. `GET https://<your-domain>/api/music/providers/health` returns live provider diagnostics.
3. Deep-link SPA reload on `/search`, `/library`, and `/auth/callback` serves `index.html` cleanly without 404.
4. Supabase Dashboard -> **Authentication -> URL Configuration** includes your exact production HTTPS origin for `/auth/callback` and `/auth/reset`.
5. Supabase PostgreSQL migrations (`000100` through `000400`) have been applied via `supabase db push`.
