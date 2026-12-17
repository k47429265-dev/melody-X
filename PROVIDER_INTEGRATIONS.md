# Unified Music — Provider Integrations Guide (Phase 6)

Unified Music uses a strictly modular, provider-agnostic discovery and playback architecture. Every provider lives in its own adapter under `src/services/music/providers/<provider>/` and implements the `MusicProvider` contract without leaking provider-specific logic into `MusicEngine` or UI screens.

---

## 1. Integrated Music Providers

| Provider ID | Display Name | Credentials Required | Search Scopes | Playback Strategy | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `archive` | **Internet Archive** | None | Tracks, Albums | Direct Audio (`*.archive.org`) + Official Embed | Configured & Live-Capable |
| `audius` | **Audius** | None (`AUDIUS_APP_NAME` optional) | Tracks, Albums, Artists | Authorized Direct Audio (`api.audius.co/v1/tracks/{id}/stream`) | Configured & Live-Capable |
| `openverse` | **Openverse Audio** | None (Optional OAuth for higher quota) | Tracks | Authorized Direct Audio (allowlisted open hosts) + External Link | Configured & Live-Capable |
| `wikimedia` | **Wikimedia Commons** | None | Tracks | Authorized Direct Audio (`upload.wikimedia.org`) | Configured & Live-Capable |
| `ccmixter` | **ccMixter** | None | Tracks | Authorized Direct Audio (`ccmixter.org`, CC-licensed MP3/OGG/FLAC) | Configured & Live-Capable |
| `itunes` | **Apple Previews** | None | Tracks, Albums, Artists | Official 30s Direct Audio Previews (`audio-ssl.itunes.apple.com`) | Configured & Live-Capable |
| `radiobrowser` | **Radio Browser** | None | Live Stations | Safe HTTPS Live Radio Broadcast Streams | Configured & Live-Capable |
| `jamendo` | **Jamendo** | `JAMENDO_CLIENT_ID` | Tracks, Albums, Artists | Authorized Direct Audio (`*.jamendo.com`) | Implemented (Requires Credentials) |
| `youtube` | **YouTube** | `YOUTUBE_DATA_API_KEY` | Tracks, Artists | Official IFrame Player Embed Only | Implemented (Requires Credentials) |
| `soundcloud` | **SoundCloud** | `SOUNDCLOUD_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET` | Tracks, Artists | Official SoundCloud Widget Embed Only | Implemented (Requires Credentials) |
| `mock` | **Local Mock Catalog** | None | Tracks, Albums, Artists | Simulated Local Demo Player | Operational (Offline Fallback) |

### Latest & Trending Songs Reference Engine (`GET /api/music/latest`)
- Queries public **Spotify Charts** (`charts-spotify-com-service.spotify.com/public/v0/charts`), **YouTube Music** public Atom playlist feeds (`RELEASED`, `Top Songs Global`, `Top Songs US`), and **Apple Music Most-Played RSS**.
- Deduplicates cross-platform entries via `CanonicalTrackIdentity` and enriches chart tracks with official YouTube embeds or 30s Apple iTunes audio previews so every trending entry plays directly in-app.

---

## 2. Evaluated Platforms Intentionally Not Integrated

Unified Music **never scrapes websites or bypasses platform restrictions**. The following services were evaluated during Phase 6 and explicitly excluded:

| Platform | Status | Reason |
| :--- | :--- | :--- |
| **Bandcamp** | `not-implemented` | Bandcamp APIs are limited to registered labels/merch/sales partners and do not provide an open public search or streaming API. |
| **Free Music Archive (FMA)** | `not-implemented` | The legacy public REST API was discontinued/made unreliable after its ownership transition. Archived FMA CC works remain legally discoverable via Internet Archive and Openverse. |
| **Musopen** | `not-implemented` | No official public REST discovery or streaming API is published. Public Domain classical recordings are legally discoverable via Wikimedia Commons and Internet Archive. |

---

## 3. Provider Architecture Highlights

### Centralized Health Monitoring (`ProviderHealthMonitor`)
- Tracks per-provider `lastSuccessAt`, `lastFailureAt`, `lastLatencyMs`, `avgLatencyMs`, `consecutiveFailures`, `rateLimitedUntil`, and sanitized error messages.
- Automatically enforces rate-limit cooldown windows when an upstream provider returns `HTTP 429` with or without a `Retry-After` header.
- Exposed safely via `GET /api/music/providers/health` without leaking API keys, raw headers, or stack traces.

### Response Caching (`SearchCache`)
- Bounded in-memory TTL cache (60 seconds default, max 100 entries) keyed by query, entity types, enabled providers, page, limit, and sort mode.
- Reduces redundant calls against rate-limited open APIs (such as Openverse's 200 req/day anonymous quota).
- Never caches total outage responses so recovery is immediate.

### Playback Integration (`PlaybackController` & `MediaUrlValidator`)
- Every direct audio provider (`archive`, `audius`, `openverse`, `wikimedia`, `jamendo`) validates stream URLs against strict per-provider domain allowlists and blocks loopback/private network addresses.
- Audius tracks with `is_stream_gated` or `stream_conditions` are marked `requires-auth` and never bypassed.
- YouTube and SoundCloud play strictly through official embedded players with zero audio extraction.
