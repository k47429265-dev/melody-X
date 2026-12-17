# Unified Music — Environment Variables

Never commit real credentials or `.env` files to source control. Copy `.env.example` to `.env` for local development.

---

## 1. Client-Safe Supabase Variables (Web & Expo Android)

Vite is configured with `envPrefix: ['VITE_', 'EXPO_PUBLIC_']`, so `EXPO_PUBLIC_SUPABASE_*` variables work across both the Vite Web app and the Expo Android companion app.

| Variable | Required For | Scope | Description |
| :--- | :--- | :--- | :--- |
| `EXPO_PUBLIC_SUPABASE_URL` | Phase 5 Cloud Auth & Sync | Public client | Supabase project URL (`https://<ref>.supabase.co`). Falls back to `VITE_SUPABASE_URL`. |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Phase 5 Cloud Auth & Sync (Recommended) | Public client | Modern Supabase publishable key (`sb_publishable_...`). Falls back to `VITE_SUPABASE_PUBLISHABLE_KEY`. |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Phase 5 Cloud Auth & Sync (Legacy fallback) | Public client | Supabase anon public key (`eyJ...`) if publishable key is not set. Falls back to `VITE_SUPABASE_ANON_KEY`. |

> **Never expose private keys in the client:** `SUPABASE_SERVICE_ROLE_KEY`, `sb_secret_*`, and PostgreSQL database passwords must never be placed in `EXPO_PUBLIC_*` or `VITE_*` variables.

---

## 2. Server-Side Application & Music Provider Variables

These variables are read exclusively by the Express proxy (`server.ts`) via `process.env` and are never bundled into browser code.

| Variable | Required For | Scope | Description |
| :--- | :--- | :--- | :--- |
| `APP_URL` | Server metadata / OAuth links | Server | Hosted origin URL (defaults to `http://localhost:3000`). |
| `JAMENDO_CLIENT_ID` | Jamendo discovery & streaming | Server | Official Jamendo API v3.0 client ID. |
| `YOUTUBE_DATA_API_KEY` | YouTube discovery | Server | Google YouTube Data API v3 key (playback uses official IFrame API). |
| `SOUNDCLOUD_CLIENT_ID` | SoundCloud discovery | Server | Official SoundCloud OAuth 2.1 client ID. |
| `SOUNDCLOUD_CLIENT_SECRET` | SoundCloud discovery | Server | Official SoundCloud OAuth 2.1 client secret. |

> **Zero-config operation:** Without any `.env` credentials configured, Unified Music still runs fully in **Guest Mode** with local persistence, the Phase 2 local mock catalog, and live **Internet Archive** discovery & audio streaming.
