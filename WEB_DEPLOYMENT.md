# Melody X — Web Production Deployment Guide

> **Release Target:** `v1.0.0` — Review the hosting options, environment variables, and exact commands below before deploying to production.

---

## 1. Hosting Platform Evaluation

Melody X consists of two tightly integrated pieces:
1. **Static React + Vite SPA (`dist/`)** — the web interface.
2. **Express Discovery Proxy (`server.ts`)** — serves `/api/health` and `/api/music/*` while keeping external provider API keys (`YOUTUBE_DATA_API_KEY`, `JAMENDO_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET`, `OPENVERSE_CLIENT_SECRET`) strictly server-side.

| Platform | Best Use Case | Pros | Trade-offs |
| :--- | :--- | :--- | :--- |
| **Vercel (`vercel.json` + `api/index.ts`) (Recommended)** | **Full-stack single deployment** serving static Vite (`dist/`) on Edge CDN and Express `/api/*` via Serverless Function (`api/index.ts`). | Same-origin `/api/*` (no CORS issues), keeps all provider secrets server-side, instant preview URLs, pre-configured SPA rewrites and security headers. | Serverless function default 10s execution budget on Hobby plans; in-memory search cache and rate limiter are per warm function instance. |
| **Google Cloud Run / Render / Fly.io** | **Full-stack container deployment** using the included `Dockerfile` (`server.ts` serves both `dist/` and `/api/*`). | Long-lived Node HTTP server, same-origin `/api/*`, keeps all provider secrets on the server, built-in HTTPS, supports `/api/health` checks. | Cold starts (~1–2s) if min-instances is 0; in-memory search cache and rate limiter are per-instance. |
| **Netlify (`netlify.toml` included)** | **Frontend SPA CDN** paired with a hosted Node API URL (`VITE_API_BASE_URL`). | Simple Git deploy, SPA fallback redirect and security headers pre-configured in `netlify.toml`. | Static hosting requires hosting the `/api/*` backend separately and setting `VITE_API_BASE_URL`. |

---

## 2. Required Production Environment Variables

### Server-Side Variables (Vercel Project Settings / Cloud Run — NEVER prefix with `VITE_`)

```bash
NODE_ENV="production"
# Optional custom domain origin if hosting frontend & API on different domains (never use "*")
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
# Optional: required only if using cloud accounts, playlists, favorites, and cross-device sync
VITE_SUPABASE_URL="https://<project-ref>.supabase.co"
VITE_SUPABASE_PUBLISHABLE_KEY="sb_publishable_..."
# (Or legacy VITE_SUPABASE_ANON_KEY="eyJ...")

# Leave UNSET for same-origin Vercel or Docker/Cloud Run full-stack deployments.
# Set ONLY when deploying a static frontend on a separate host from the Express API.
VITE_API_BASE_URL=""
```

---

## 3. Exact Deployment Commands

### Option A: Single-Project Vercel Deployment (Vite + Serverless Express `api/index.ts`)

1. Ensure `vercel.json` and `api/index.ts` are committed in the repository root.
2. In the Vercel Project Dashboard (**Settings -> Build & Development Settings**), keep Framework Preset as **Vite**, Build Command as `npm run build`, Output Directory as `dist`, and leave **Root Directory** empty.
3. Ensure `VITE_API_BASE_URL` is **unset/empty** so browser requests target same-origin `/api/*`.
4. Add any optional server-side keys (`YOUTUBE_DATA_API_KEY`, `JAMENDO_CLIENT_ID`, etc.) and optional public `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` under **Settings -> Environment Variables**, then deploy:

```bash
npx vercel --prod
```

### Option B: Full-Stack Container Deployment (Google Cloud Run / Docker)

```bash
# 1. Verify TypeScript, tests, and production bundle locally
npm run lint
npm test
npm run build

# 2. Build and deploy to Google Cloud Run (replace PROJECT_ID and REGION)
gcloud run deploy melody-x \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --port 3000 \
  --set-env-vars "NODE_ENV=production,APP_URL=https://YOUR_SERVICE_URL,VITE_SUPABASE_URL=https://YOUR_REF.supabase.co,VITE_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY"
```

Attach private provider credentials via Google Cloud Secret Manager (`--set-secrets`) rather than plaintext flags.

---

## 4. Operational Health Check & Post-Deploy Verification

After deployment, verify:
1. `GET https://<your-domain>/api/health` returns `200 OK` with `status: "ok"` and configured provider count.
2. `GET https://<your-domain>/api/music/providers/health` returns live provider diagnostics.
3. Deep-link SPA reload on `/search`, `/library`, and `/auth/callback` serves `index.html` cleanly without 404.
4. Supabase Dashboard -> **Authentication -> URL Configuration** includes your exact production HTTPS origin for `/auth/callback` and `/auth/reset`.
5. Supabase PostgreSQL migrations (`000100` through `000400`) have been applied via `supabase db push`.
