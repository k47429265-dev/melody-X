# Unified Music — Security Architecture & Hardening Guide

This document describes the security controls verified and enforced in **Unified Music** (`v1.0.0-rc.1`).

---

## 1. Secret & Credential Boundaries

| Credential Class | Where It Lives | Exposed to Browser? | Safeguard |
| :--- | :--- | :--- | :--- |
| Provider API Keys (`YOUTUBE_DATA_API_KEY`, `JAMENDO_CLIENT_ID`, `SOUNDCLOUD_CLIENT_ID/SECRET`, `OPENVERSE_CLIENT_ID/SECRET`) | Server-side `process.env` (`server.ts`) | **Never** | No `VITE_` or `EXPO_PUBLIC_` prefix; discovery requests proxy through `/api/music/*`. |
| Supabase Service Role Key (`sb_secret_...` / `service_role` JWT) | Admin/CI migrations only | **Never** | `src/services/supabase/config.ts` actively detects and rejects service-role keys at runtime if accidentally configured in client env vars. |
| Supabase Publishable / Anon Key | `VITE_SUPABASE_*` / `EXPO_PUBLIC_SUPABASE_*` | Public by design | Protected strictly by PostgreSQL Row Level Security (`auth.uid()`) on every table. |
| User Session Tokens | Web storage / Android Keystore (`expo-secure-store` chunked adapter) | Client session only | Never logged; redacted automatically by structured logger. |

---

## 2. Database & Row Level Security (Supabase PostgreSQL)

All 10 application tables enforce `ENABLE ROW LEVEL SECURITY`:
- **Strictly owner-only (`auth.uid() = user_id` or `auth.uid() = id`)**: `profiles`, `favorites`, `saved_albums`, `followed_artists`, `listening_history`, `user_preferences`, `provider_preferences`.
- **Owner full CRUD + read-only public sharing**: `playlists` and `playlist_tracks` (non-owners can read rows only when `is_public = TRUE`; writes always require parent playlist ownership).
- **Read-only reference cache**: `track_rights_metadata` (clients have `SELECT` only; writes require server-side ingestion).
- **Atomic RPC Hardening**: `public.reorder_playlist_tracks` uses `SECURITY INVOKER` + `SET search_path = public` + explicit `auth.uid()` ownership check, preventing privilege escalation or cross-user tampering.
- **Storage (`avatars` bucket)**: 2 MB size cap, strict MIME allowlist (`image/jpeg`, `image/png`, `image/webp`), and folder-prefix RLS requiring `(storage.foldername(name))[1] = auth.uid()::text`.

---

## 3. API & Network Hardening (`server.ts`)

- **Per-IP Rate Limiting**: `/api/music/search` defaults to 60 requests/minute per IP; detail routes default to 120 requests/minute per IP (configurable via `API_SEARCH_RATE_LIMIT` and `API_DETAIL_RATE_LIMIT`). Bounded key storage prevents memory exhaustion.
- **Explicit CORS Policy**: Cross-origin API calls are blocked unless the `Origin` matches the server host or appears explicitly in `ALLOWED_ORIGINS`. Wildcard `*` entries are ignored.
- **Input Validation**:
  - Query length bounded to 120 characters; `limit` bounded `1..30`; `page` bounded `1..20`.
  - Providers, entity types, and sort orders validated against strict allowlists.
  - Route entity IDs validated via `validateSafeEntityParams` (rejects control bytes, null bytes, backslashes, and `..` traversal segments).
- **Security Headers**: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `Cache-Control: no-store` on `/api/*`, and `Strict-Transport-Security` in production.
- **Safe Error Responses**: Upstream errors and unexpected exceptions are mapped to sanitized JSON error objects without stack traces, raw headers, or internal URLs.

---

## 4. Media Playback & Client Rendering Safeguards

- **Host Allowlists (`MediaUrlValidator.ts`)**: Every direct audio stream URL is validated against per-provider official domains (`*.archive.org`, `*.audius.co`, `upload.wikimedia.org`, `*.jamendo.com`, and allowlisted Openverse audio hosts) while rejecting private/loopback/link-local IP addresses.
- **No Unsanitized HTML Injection**: All React views use standard text rendering; external metadata (such as Wikimedia Commons `extmetadata` HTML) is stripped to plain text before normalization.
- **Origin-Verified `postMessage`**: `SoundCloudPlaybackAdapter` accepts widget events strictly from `https://w.soundcloud.com`.
- **Avatar URL Validation**: `validateSafeAvatarUrl` enforces `http(s)` schemes and blocks loopback, link-local, RFC1918 (`10/8`, `172.16/12`, `192.168/16`), `0.0.0.0`, `.local`, and private IPv6 addresses.

---

## 5. Logging & Privacy

- `src/services/monitoring/logger.ts` and `clientMonitor.ts` automatically redact any field or inline string matching passwords, access tokens, Bearer headers, JWTs, API keys, client secrets, or email addresses before emitting structured JSON logs.
- No paid third-party telemetry SDKs or analytics trackers are bundled by default.

---

## 6. Production Security Checklist (Before Go-Live)

- [ ] Set `NODE_ENV=production` and explicit `ALLOWED_ORIGINS` (exact HTTPS domains, no `*`).
- [ ] Run `supabase db push` so all 4 migrations (including RLS policies and `000400` hardening) are active.
- [ ] Enable **Confirm email** and configure exact production redirect URLs in Supabase Auth settings.
- [ ] Store all provider API keys exclusively in your cloud host's Secret Manager (never in Git or `VITE_*`).
- [ ] Enable automated daily PostgreSQL backups in Supabase (Pro plan includes Point-in-Time Recovery).
