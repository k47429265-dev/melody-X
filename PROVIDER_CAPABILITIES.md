# Unified Music — Provider Capabilities & Compliance Matrix

This matrix documents exact, honest feature support for every provider integrated in **Unified Music (`v1.1.0`)**.

| Provider | Search | Playback Mode | Web 5-Band EQ | Synced/Plain Lyrics (LRCLIB) | Authorized Offline Download | Continuity Restore | Key Required? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Internet Archive** (`archive`) | Yes (Live) | Direct Audio (`audio/*`) + Official Embed fallback | Yes (when host allows CORS) | Yes (when LRCLIB has match) | **Yes** (Public Domain / CC direct audio on allowlisted `archive.org` hosts) | Yes (manual, paused) | No |
| **Openverse Audio** (`openverse`) | Yes (Live) | Direct Audio (`audio/*`) | Yes (when host allows CORS) | Yes (when LRCLIB has match) | **Yes** (Creative Commons direct audio on allowlisted hosts) | Yes (manual, paused) | Optional (higher rate limit) |
| **Wikimedia Commons** (`wikimedia`) | Yes (Live) | Direct Audio (`audio/*`) | Yes (when host allows CORS) | Yes (when LRCLIB has match) | **Yes** (`upload.wikimedia.org` CC / Public Domain audio) | Yes (manual, paused) | No |
| **Jamendo** (`jamendo`) | Yes (requires `JAMENDO_CLIENT_ID`) | Direct Audio (`audio/*`) | Yes (when host allows CORS) | Yes (when LRCLIB has match) | **Yes** (Creative Commons direct audio on allowlisted Jamendo hosts) | Yes (manual, paused) | Yes (`JAMENDO_CLIENT_ID`) |
| **Audius** (`audius`) | Yes (Live, non-gated only) | Direct Audio (`audio/*`) | Yes (when host allows CORS) | Yes (when LRCLIB has match) | **Conditional** (Blocked unless explicit CC/PD rights metadata is present; streaming-only by default) | Yes (manual, paused) | Optional |
| **YouTube** (`youtube`) | Yes (requires `YOUTUBE_API_KEY`) | Official IFrame Embed only | **No** (cross-origin iframe audio isolated by browser) | Yes (via LRCLIB metadata lookup) | **Strictly Prohibited** (YouTube Terms of Service) | Metadata/queue only (manual, paused) | Yes (`YOUTUBE_API_KEY`) |
| **SoundCloud** (`soundcloud`) | Yes (requires SoundCloud credentials) | Official Widget Embed only | **No** (cross-origin iframe audio isolated by browser) | Yes (via LRCLIB metadata lookup) | **Strictly Prohibited** (SoundCloud Terms of Service) | Metadata/queue only (manual, paused) | Yes (`SOUNDCLOUD_CLIENT_ID` / `SECRET`) |
| **Demo Catalog** (`placeholder`) | Local fallback | Simulated timer (`mock-demo`) | **No** (no real audio stream) | Yes (LRCLIB lookup by title/artist) | **No** (metadata placeholder only) | Yes (manual, paused) | No |

---

## Platform-Specific Capability Notes

- **Web Browser (Chrome, Firefox, Safari, Edge):** Full support for Web Audio 5-band EQ on CORS-enabled direct audio, IndexedDB offline audio storage, JSON/M3U8/CSV downloads, and keyboard shortcuts.
- **Android (Expo / React Native shared architecture):** Core TypeScript services (`RecommendationEngine`, `LyricsService`, `PlaybackSessionSync`, `SmartPlaylistEngine`, `PlaylistPortability`, `ListeningStatsEngine`) are platform-agnostic. Native multi-band EQ DSP is honestly marked unsupported on standard Expo Audio, and native `.apk`/`.aab` builds have not yet been compiled or tested on physical Android hardware.
