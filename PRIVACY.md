# Unified Music — Privacy & Personalization Policy

Unified Music is designed around **user control, transparency, and zero third-party ad tracking**.

---

## 1. What Data Is Stored

| Data Category | Local Storage (Guest & Web) | Cloud Storage (Optional Supabase Account) |
| :--- | :--- | :--- |
| Favorites, Saved Albums, Followed Artists, Playlists | Browser `localStorage` | Supabase PostgreSQL (`auth.uid()` RLS) |
| Listening History & Playback Outcomes | Browser `localStorage` (only when enabled) | Supabase `listening_history` (only when enabled & signed in) |
| Personalization Settings, Preferred Genres, Equalizer | Browser `localStorage` | Supabase `user_personalization_settings` (`auth.uid()` RLS) |
| Dismissed Recommendations | Browser `localStorage` | Supabase `dismissed_recommendations` (`auth.uid()` RLS) |
| Cross-Device Playback Sessions | Browser `localStorage` (only when enabled) | Supabase `playback_sessions` (`auth.uid()` RLS) |
| Custom Smart Playlists | Browser `localStorage` | Supabase `smart_playlists` (`auth.uid()` RLS) |
| Authorized Offline Audio Downloads | Browser `IndexedDB` (device-local only) | **Never uploaded to cloud** |

---

## 2. User Controls (`Settings -> Privacy & Personalization`)

Users can adjust or revoke personalization at any time:

1. **Personalized Recommendations Toggle:** Turning this off immediately hides and disables recommendation scoring on the Home screen.
2. **Listening History Tracking Toggle:** Turning this off stops `ListeningHistoryTracker` from recording new listens, skips, or playback outcomes locally and in the cloud.
3. **Cross-Device Playback Continuity Toggle:** Turning this off stops capturing or syncing playback session snapshots.
4. **Reset Dismissed Suggestions:** Clears all dismissed recommendation IDs.
5. **Clear Listening History:** Deletes all recorded local listening history and playback outcome events.
6. **Export Personal Data (JSON):** Generates a local `unified-music-personal-data-v1` JSON file containing your preferences, playlists, favorites, history, smart playlists, and sessions—without transmitting it to any external analytics service.

---

## 3. What Unified Music Never Does

- **No third-party behavioral ad trackers or telemetry SDKs.**
- **No external LLM / paid AI calls** with your listening history.
- **No scraping of copyrighted lyrics sites** (lyrics are fetched only from the open LRCLIB API on explicit user request).
- **No unauthorized audio downloading** from YouTube, SoundCloud, or restricted providers.
- **Strict Row Level Security:** Every cloud personalization table introduced in `20261215000500_phase8_personalization.sql` enforces `auth.uid() = user_id` for `SELECT`, `INSERT`, `UPDATE`, and `DELETE`.
