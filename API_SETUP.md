# Unified Music — API & Provider Setup Guide

All music provider credentials are read **exclusively on the server** (`server.ts` via `process.env`). Never prefix private provider API keys with `VITE_` and never commit `.env` files to source control.

---

## 1. Zero-Key Open Providers (Work Out of the Box)

These four official providers require **no API keys** and work immediately once the Express server is running:

1. **Internet Archive (`archive`)** — Official `archive.org/advancedsearch.php` & `archive.org/metadata/` APIs.
2. **Audius (`audius`)** — Official `api.audius.co/v1` REST API. Optionally set `AUDIUS_APP_NAME` (defaults to `UnifiedMusic`).
3. **Openverse Audio (`openverse`)** — Official `api.openverse.org/v1/audio/` API. Works anonymously (~20 req/min, 200 req/day). Optional OAuth credentials increase rate limits.
4. **Wikimedia Commons (`wikimedia`)** — Official `commons.wikimedia.org/w/api.php` MediaWiki Action API with a polite `User-Agent` header.

---

## 2. Optional & Credentialed Provider Setup

Add any of the following variables to your local `.env` file (or deployment secrets panel) and restart the server.

### Jamendo (`JAMENDO_CLIENT_ID`)
1. Register a developer application at [developer.jamendo.com](https://developer.jamendo.com/v3.0).
2. Copy your application `client_id`.
3. Set `JAMENDO_CLIENT_ID="your_client_id"` in `.env`.
4. Unlocks live search for Creative Commons tracks, albums, artists, and authorized direct MP3 streaming.

### YouTube Data API v3 (`YOUTUBE_DATA_API_KEY`)
1. Open [Google Cloud Console](https://console.cloud.google.com/) and enable **YouTube Data API v3**.
2. Create an API key restricted to YouTube Data API v3.
3. Set `YOUTUBE_DATA_API_KEY="your_api_key"` in `.env`.
4. Default Google Cloud quota is 10,000 units/day (100 units per search). Playback uses the official YouTube IFrame Player embed only.

### SoundCloud OAuth 2.1 (`SOUNDCLOUD_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET`)
1. If you hold an approved SoundCloud developer app ([developers.soundcloud.com](https://developers.soundcloud.com/docs/api/guide)), copy its OAuth 2.1 `client_id` and `client_secret`. *(Note: SoundCloud periodically restricts new developer app registrations.)*
2. Set both `SOUNDCLOUD_CLIENT_ID` and `SOUNDCLOUD_CLIENT_SECRET` in `.env`.
3. Server-side token caching automatically respects SoundCloud's strict OAuth token rate limits (50 tokens / 12 hours). Playback uses the official SoundCloud Widget embed only.

### Openverse Higher Quota (Optional: `OPENVERSE_CLIENT_ID`, `OPENVERSE_CLIENT_SECRET`)
1. Register a client via `POST https://api.openverse.org/v1/auth_tokens/register/` per [Openverse API Auth docs](https://api.openverse.org/v1/#tag/auth).
2. Set `OPENVERSE_CLIENT_ID` and `OPENVERSE_CLIENT_SECRET` in `.env`.
3. Unified Music automatically exchanges and caches the bearer token in server memory.

---

## 3. Verifying Provider Configuration

- Open **Settings → Music Sources & Provider Ecosystem** in the app, or query:
  - `GET /api/music/providers` — returns capability matrix, credential status (never secret values), licensing summaries, and evaluated unavailable platforms.
  - `GET /api/music/providers/health` — returns live latency, success/failure timestamps, and rate-limit cooldown state.
