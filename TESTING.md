# Unified Music — Production Testing & Verification Guide

This document records the automated test suites, live verifications, and manual QA procedures for **Unified Music** (`v1.1.0` — Phase 8).

---

## 1. Running the Automated Suite

```bash
# Full automated test suite (Phases 3, 4, 5, 6, 7 & 8)
npm test

# TypeScript strict check
npm run lint

# Production Vite Web build
npm run build

# Dependency security audit (uses bun.lock)
bun audit
```

---

## 2. Automated Test Coverage Breakdown

| Test File | Scope Covered |
| :--- | :--- |
| `src/services/music/__tests__/musicEngine.test.ts` | Discovery engine normalization, conservative deduplication, partial provider failure isolation, timeout handling, pagination, and mock fallback. |
| `src/services/music/__tests__/phase6Providers.test.ts` | Audius (including gated-track block), Openverse Audio (ms-to-sec + OAuth cache), Wikimedia Commons (MIME filter + HTML stripping), normalized rights/licensing, `ProviderHealthMonitor`, `SearchCache`, sorting, playback URL allowlists, and Phase 6 SQL migration checks. |
| `src/services/playback/__tests__/playbackEngine.test.ts` | Direct audio lifecycle, MediaUrlValidator host allowlists, autoplay-block & expired-stream classification, queue CRUD/shuffle/repeat/unavailable skip, official YouTube/SoundCloud/Archive embeds, external-only tracks, and alternate source switching. |
| `src/services/supabase/__tests__/supabaseIntegration.test.ts` | Publishable-key enforcement (rejecting `service_role`/`sb_secret_`), Android SecureStore chunking, email auth/verification/PKCE callback/reset, profile validation, cloud playlists CRUD/dedup/reorder, optimistic rollback on RLS errors, listening history 30s threshold + batching, guest-to-account migration, offline queue coalescing, and two-user RLS isolation. |
| `src/services/monitoring/__tests__/phase7Production.test.ts` | HTTP rate limiting + cardinality bounds, structured logger PII/secret redaction + latency p95 metrics, strict CORS origin checks, entity-parameter traversal rejection, RFC1918/IPv6 avatar URL hardening, multi-provider playback exclusivity + audio focus interruptions (`interruption-began`, `becoming-noisy`, `duck`/`unduck`), Phase 7 SQL migration checks, Expo/EAS config + asset verification, and shared Web/Android navigation back-stack unwinding. |
| `src/services/personalization/__tests__/phase8Personalization.test.ts` | Explainable recommendations (reasons, dismissals, refresh seed, privacy opt-out), LRCLIB lyrics & multi-timestamp LRC parser, Web Audio EQ clamping & honest capability gating (blocking embeds/demo/Android/CORS-blocked), cross-device continuity conflict detection & strict `autoPlay: false` restore, Smart Playlists & JSON/M3U8 portability validation, authorized offline download eligibility (blocking YouTube/SoundCloud/prohibited/unverified/private hosts) & blob storage, truthful listening stats & privacy-respecting tracker, personal data export, and Phase 8 SQL migration `auth.uid()` RLS checks. |

---

## 3. Honest Verification Matrix (What Was Verified vs. Requires External Environment)

| Capability | Verification Method | Status |
| :--- | :--- | :--- |
| TypeScript (`tsc --noEmit`) & Production Web Build (`vite build`) | Executed locally | **Verified Passing** |
| Dependency Security (`bun audit`) | Executed locally | **Verified Clean** |
| Client Bundle Secret Scan (`dist/`) | Automated grep scan of built JS assets | **Verified Clean (0 exposed secrets)** |
| Live Discovery: Internet Archive, Audius, Openverse, Wikimedia | Live HTTP calls against official public APIs + `/api/health` & `/api/music/providers` | **Verified Live** |
| Live Lyrics Proxy (`/api/lyrics`) & Offline Proxy Allowlist (`/api/music/offline-stream`) | Live HTTP checks against local Express server | **Verified Live** |
| Live Discovery: Jamendo, YouTube, SoundCloud | Unit-tested with mocked HTTP & policy enforcement | **Awaiting Server API Keys (`API_SETUP.md`)** |
| Supabase Migrations (`000100`–`000500`) & Two-User RLS | Automated SQL verification + mocked multi-user RLS tests | **Awaiting Live Supabase Project (`SUPABASE_SETUP.md`)** |
| Android Native Binary (`.apk` / `.aab`) & Hardware Audio Focus | Unit-tested `AudioInterruptionHandler`, `app.config.ts`, `eas.json`, and `SecureStore` chunker | **Not Built/Tested on Physical Android Device** (requires Expo EAS build environment; see `ANDROID_BUILD.md`) |

---

## 4. Operational Monitoring & Low-Cost Alternatives

- **Built-in (Free, Included):** `GET /api/health` exposes uptime, configured/degraded provider counts, request totals, error totals, and average/p95 latency without PII or secrets. `serverLogger` emits structured JSON logs compatible with Google Cloud Logging, Render Logs, or Datadog log drains out of the box.
- **Optional External Error Tracking (Not Bundled):** If desired later, **Sentry** (free Developer tier up to 5k errors/month; paid plans from ~$26/month) or **GlitchTip** (open-source self-hosted alternative) can be plugged into `src/services/monitoring/clientMonitor.ts` and `serverLogger` without changing application screens.
