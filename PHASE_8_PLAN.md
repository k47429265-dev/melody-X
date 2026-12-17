# Phase 8 Implementation Plan — Advanced Features & Personalization

## 1. Pre-Implementation Audit Summary (Phases 1–7)

An audit of the Unified Music repository confirms a modular, cleanly separated architecture ready for Phase 8 personalization and advanced playback capabilities without rewriting Phases 1–7:

- **Core Architecture & State (`src/core/`)**:
  - `libraryStore.ts` persists favorites, saved albums, followed artists, recently played IDs, user playlists, and listening history (`localStorage` + Supabase cloud sync bridge).
  - `navigationStore.ts` & `src/core/types/navigation.ts` handle desktop sidebar routes (`home`, `explore`, `search`, `library`, `playlists`, `settings`), mobile bottom navigation, and detail views (`album`, `artist`, `playlist`, `profile`, `history`).
  - `preferencesStore.ts` stores audio quality, gapless playback, autoplay, explicit filter, and UI state.
- **Discovery & Provider Ecosystem (`src/services/music/`)**:
  - `MusicEngine.ts` + `ProviderRegistry.ts` orchestrate normalized search across Audius, Internet Archive, Jamendo, YouTube (API-key gated), and SoundCloud (OAuth-gated), with deduplication, retry/backoff, rate limiting, and `MediaUrlValidator.ts` (`validateAuthorizedDirectAudioUrl`) SSRF/host allowlisting.
  - Every `UnifiedTrack` carries `rights` (`category`, `licenseName`, `redistributionPermission`, `commercialUse`) and `playback` (`method`, `streamUrl`, `embedUrl`, `externalUrl`).
- **Unified Playback Engine (`src/services/playback/`)**:
  - `PlaybackManager.ts` + `PlaybackController.ts` + `DirectAudioAdapter.ts` (`HTMLAudioElement`) + embed adapters (`YouTubePlaybackAdapter`, `SoundCloudPlaybackAdapter`, `ArchiveEmbedAdapter`) + `ExternalLinkAdapter`.
  - `ListeningHistoryTracker` (`src/features/history/listeningTracker.ts`) enforces a 30-second meaningful-listen threshold and batches history writes to Supabase.
- **Backend & Security (`server.ts`, `supabase/migrations/`)**:
  - Express proxy server (`server.ts`) enforces Helmet CSP, rate limiting, input validation, and `/api/health`.
  - Supabase schema includes `profiles`, `playlists`, `playlist_tracks`, `favorites`, `listening_history`, `user_preferences`, and `provider_accounts`, all protected by strict `auth.uid()` Row Level Security.

### Identified Gaps & Constraints Addressed in Phase 8
1. No transparent recommendation engine or dismiss/refresh preference loop.
2. No authorized lyrics lookup or synced LRC playback panel.
3. No Web Audio equalizer or capability honesty indicator for embed/restricted players.
4. No cross-device playback session synchronization or manual restoration flow.
5. Playlists lack sorting, in-playlist search filtering, bulk track selection/removal, user playlist duplication, custom artwork editing, dynamic rule-based Smart Playlists, and JSON/M3U import/export.
6. No authorized offline download storage or strict rights/provider gating.
7. Listening history does not record explicit `completed` / `skipped` / `failed` playback outcomes or aggregate them into a truthful Listening Statistics Dashboard.
8. Settings lacks granular privacy/personalization toggles and full personal data export.

---

## 2. Phase 8 Architectural Design

### 2.1 Smart Music Recommendations (`src/services/recommendations/RecommendationEngine.ts`)
- Deterministic, transparent metadata & activity scoring engine (zero paid external AI APIs required).
- Inputs: recorded listening history, playback completion signals, favorites, saved albums, followed artists, playlist contents, user-selected preferred genres, recently played tracks, and dismissed recommendation IDs.
- Outputs:
  - **Recommended for You** — scored tracks with explicit human-readable `reason` explanations (e.g., *"Because you favorited Soren Vale"*, *"Matches your Ambient listening"*, *"From artists in your Late Studio Focus playlist"*).
  - **Discover New Artists** — unfollowed artists matching preferred genres/tags with explanation.
  - **Similar Tracks & Albums** — metadata/tag/genre/artist similarity relative to the user's recent or active track.
  - **Recently Discovered** — tracks discovered via recent search/provider sessions or fresh catalog matches.
  - **Trending & Popular** — popularity-ranked tracks excluding dismissed items.
- Interactive controls: **Explain Why** tag on every card, **Dismiss** button (persisted locally + synced to Supabase), **Refresh** seed rotation, and full deactivation when `recommendationsEnabled` is off.

### 2.2 Authorized Lyrics Integration (`src/services/lyrics/LyricsService.ts` + `/api/lyrics`)
- Uses **LRCLIB** (`https://lrclib.net/api/get` & `/api/search`), an open, free, community-maintained lyrics API requiring no scraping and no paid keys.
- Proxied via Express `GET /api/lyrics` with strict query parameter validation, rate limiting, polite `User-Agent`, and bounded in-memory caching.
- Supports both **synced LRC** (`[mm:ss.xx]` active-line highlighting + auto-scroll synced to `currentTime`) and **plain text** scrolling view.
- Clearly displays source attribution (`LRCLIB`) and an honest unavailable state when no authorized lyrics exist. Never scrapes third-party copyrighted lyrics sites or fabricates lyrics.

### 2.3 Audio Equalizer (`src/services/playback/WebAudioEqualizer.ts`)
- Real Web Audio API 5-band `BiquadFilterNode` chain (`60 Hz`, `230 Hz`, `910 Hz`, `3.6 kHz`, `14 kHz`) attached to `DirectAudioAdapter`'s `HTMLAudioElement` when enabled and technically supported.
- Presets: **Flat**, **Bass Boost**, **Treble Boost**, **Vocal**, **Classical**, and **Custom** (`-12 dB` to `+12 dB` per band), plus enable/disable toggle and reset.
- **Strict Technical Honesty**:
  - Active only on CORS-permissive `direct-audio` playback on Web (automatically falls back cleanly without muting playback if a remote stream lacks CORS headers or Web Audio is unavailable).
  - Explicitly displays **Unsupported for Current Source** on `youtube`, `soundcloud`, `archive-embed`, `external-link`, and `mock-demo` modes—never pretends audio DSP is active on embedded iframes.
  - Documents Android (`expo-audio`) limitation honestly in UI and `PROVIDER_CAPABILITIES.md`.

### 2.4 Cross-Device Playback Continuity (`src/services/continuity/PlaybackSessionSync.ts`)
- Captures normalized playback session snapshots: `deviceId`, `deviceName`, `platform` (`web` | `android`), active track metadata & provider, `positionSec`, bounded queue snapshot, `volume`, `repeatMode`, `isShuffled`, and `updatedAt`.
- Persists locally and syncs to Supabase `playback_sessions` when authenticated and `playbackSyncEnabled` is on.
- **Safety & Conflict Handling**:
  - Detects active sessions from other devices and presents a clean **Devices & Sessions** panel inside `ExpandedPlayer` plus a non-intrusive restoration option.
  - **Never auto-starts audio** on a device without explicit user interaction (`Resume Position & Queue` button).
  - Allows disconnecting/removing stale device sessions.
  - Explicitly notes that remote playback transport control across embedded third-party players is not supported.

### 2.5 Advanced Playlist Management (`src/services/playlists/`)
- **Playlist Detail Enhancements**: Sort (`custom`, `title`, `artist`, `duration`, `recently-added`), real-time in-playlist search filter, multi-select checkboxes with **Bulk Remove**, **Duplicate Playlist** (for both user and curated playlists), and validated custom cover artwork URL editing.
- **Smart Playlists (`SmartPlaylistEngine.ts`)**: Dynamic rule-evaluated playlists (`Recently Added`, `Recently Played`, `Most Played`, `Favorites by Genre`, `Open-License Tracks`, plus a custom rule builder) synced locally and to Supabase `smart_playlists`.
- **Import & Export (`PlaylistPortability.ts`)**: Export any playlist as structured **JSON** or standard **M3U8**; import JSON playlists with strict schema validation, item/size caps, and safe URL validation.

### 2.6 Authorized Offline Playback (`src/services/offline/OfflineDownloadManager.ts`)
- Strict `checkOfflineEligibility(track)` policy:
  - **Permitted ONLY when**: `playback.method === 'direct-audio'`, `rights.category` is `'public-domain'` or `'creative-commons'`, `rights.redistributionPermission !== 'prohibited'`, and URL passes `validateAuthorizedDirectAudioUrl`.
  - **Blocked with clear explanation**: YouTube, SoundCloud, embedded players, gated/authenticated streams, `provider-restricted` / `unknown` rights, and simulated demo tracks.
- Stores authorized audio blobs and license attribution in browser **IndexedDB** (`unified_music_offline_v1`) with real download progress tracking, storage quota/usage readout, offline Blob URL playback via `DirectAudioAdapter`, individual removal, and Clear All.
- Hardened Express endpoint `GET /api/music/offline-stream` strictly validates URL + provider through `validateAuthorizedDirectAudioUrl` (allowlisted hosts only, private-IP blocked, `audio/*` Content-Type check, 25 MB cap) to support open-license direct streams whose origin omits CORS headers.

### 2.7 Listening Statistics Dashboard (`src/services/stats/ListeningStatsEngine.ts`)
- Built strictly from **actual recorded playback events** (`completed`, `meaningful`, `skipped`, `failed`) captured by `ListeningHistoryTracker`—never fabricates durations or synthetic counts.
- Displays Most Played Tracks, Most Played Artists, Most Played Albums, Favorite Genres, Monthly Listening Summaries, Listening Activity Bar Chart, Completion vs. Skip Breakdown, and Playlist Activity.
- Includes privacy toggle link, Clear History action, and JSON/CSV export.

### 2.8 Privacy, Personalization & Database Migration
- **Store (`src/services/personalization/personalizationStore.ts`)**: Centralized toggles for `recommendationsEnabled`, `listeningHistoryEnabled`, `playbackSyncEnabled`, `preferredGenres`, `dismissedTrackIds`, `equalizer`, `smartPlaylists`, and `exportPersonalData()`.
- **Database Migration (`supabase/migrations/20261215000500_phase8_personalization.sql`)**: Non-destructive migration adding `user_personalization_settings`, `dismissed_recommendations`, `playback_sessions`, and `smart_playlists`, each with `ENABLE ROW LEVEL SECURITY` and strict `auth.uid() = user_id` policies.

---

## 3. Provider Capability & Limitation Matrix (Summary)

| Provider | Recommendations | Authorized Lyrics (LRCLIB) | Web Equalizer | Continuity Metadata Sync | Authorized Offline Download |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Internet Archive** | Full | When matched | Direct Audio only (CORS permitting) | Full (manual restore) | **Allowed** (Public Domain / CC direct audio) |
| **Jamendo** | Full | When matched | Direct Audio only (CORS permitting) | Full (manual restore) | **Allowed** (Creative Commons direct audio) |
| **Audius** | Full | When matched | Direct Audio only (CORS permitting) | Full (manual restore) | **Conditional** (only if CC/open & non-gated) |
| **YouTube** | Metadata only | When matched | **Unsupported** (iframe) | Metadata/position only (manual restore) | **Prohibited** (ToS & embed-only) |
| **SoundCloud** | Metadata only | When matched | **Unsupported** (embed widget) | Metadata/position only (manual restore) | **Prohibited** (ToS & embed-only) |
| **Mock / Demo** | Local demo only | When matched | **Unsupported** (simulated clock) | Local preview only | **Unsupported** (no real stream) |

---

## 4. Verification & Documentation Plan
- Add automated test suite `src/services/personalization/__tests__/phase8Personalization.test.ts` covering every Phase 8 pillar and RLS migration validation.
- Produce `PHASE_8_IMPLEMENTATION.md`, `ADVANCED_FEATURES.md`, `PRIVACY.md`, `PROVIDER_CAPABILITIES.md`, and update `TESTING.md` & `DEVELOPMENT.md`.
- Verify `compile_applet`, `lint_applet`, full `npm test` suite, live `/api/lyrics` & `/api/health` checks, and `dist/` secret scan.
