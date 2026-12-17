# Unified Music — Advanced Features Guide

This guide describes how each Phase 8 feature works for end users and developers in **Unified Music**.

---

## 1. Smart Music Recommendations
- **Where to find it:** `Home` screen (`Recommended for You`, `Discover New Artists`, `Similar to ...`) and `Settings -> Privacy & Personalization`.
- **How it works:** Combines weighted signals from your listening history, favorite tracks, followed artists, saved albums, playlist contents, and preferred genres.
- **Transparency & Control:** Every recommended track displays a plain-English reason (e.g., *"Because you favorited ..."*, *"Matches your selected Ambient preference"*). You can dismiss individual tracks, click **Refresh** to rotate picks, customize preferred genres, or disable personalized recommendations entirely in Settings.

## 2. Authorized Lyrics
- **Where to find it:** Open the **Expanded Player** and select the **Lyrics** tab.
- **How it works:** Queries Unified Music's `/api/lyrics` endpoint, which fetches authorized open lyrics from **LRCLIB** (`https://lrclib.net`).
- **Sync & Fallback:** When synced LRC timestamps exist, the active line highlights automatically as the track plays and lines can be clicked to seek on seekable tracks. When only plain lyrics exist, formatted text is shown. Instrumental tracks and tracks without authorized lyrics display an honest notice with source attribution.

## 3. 5-Band Web Audio Equalizer
- **Where to find it:** Open the **Expanded Player** and select the **EQ** tab.
- **Bands & Presets:** `60 Hz` (lowshelf), `230 Hz`, `910 Hz`, `3.6 kHz` (peaking), and `14 kHz` (highshelf), adjustable from `-12 dB` to `+12 dB`, with **Flat**, **Bass Boost**, **Treble Boost**, **Vocal**, **Classical**, and **Custom** presets.
- **Compatibility:** Active on Web direct-audio streams whose hosts allow CORS. Clearly reports unsupported status on embedded iframes (YouTube/SoundCloud), demo placeholders, and Android Expo Audio.

## 4. Cross-Device Playback Continuity
- **Where to find it:** Banner on the **Home** screen (when another device session exists) and **Expanded Player -> Devices** tab.
- **Safety Guarantee:** Clicking **Resume Position & Queue** loads the other device's queue, track, position, volume, repeat, and shuffle settings in a **paused** state (`autoPlay: false`). Audio never starts unexpectedly without your explicit click on Play.
- **Sync Scope:** Works locally across saved sessions and syncs across devices when signed into a configured Supabase project.

## 5. Advanced Playlist Management & Smart Playlists
- **Playlist Detail Enhancements:** Sort tracks (custom order, title, artist, duration, recently added), filter tracks in-place, toggle **Select** mode to bulk-remove tracks, duplicate user playlists, edit validated cover art URLs, and export playlists as **JSON** (`unified-music-playlist-v1`) or **M3U8**.
- **Import:** On the **Playlists** screen, click **Import JSON** to import a previously exported Unified Music playlist with strict size/schema/URL validation.
- **Smart Playlists:** Dynamic rule-based collections (`Recently Played`, `Most Played`, `Recently Added`, `Open-License Audio`, plus custom rules by genre or provider) that update automatically from your library and listening history.

## 6. Authorized Offline Playback (Downloads)
- **Where to find it:** **Downloads** screen in the sidebar, plus the **Save Offline** button in the **Expanded Player** when playing an eligible open-license track.
- **Eligibility:** Strictly restricted to verified open-license direct-audio recordings (Public Domain / Creative Commons from Internet Archive, Jamendo, Openverse, Wikimedia Commons, or explicitly CC/PD-tagged Audius tracks).
- **Storage Management:** Tracks are stored in local browser IndexedDB with visible file sizes, total storage usage, offline playback, single-track removal, and one-click clear all.

## 7. Listening Statistics Dashboard
- **Where to find it:** **Listening Stats** in the sidebar.
- **Truthful Metrics:** Shows total recorded listens, total listening time, completed vs. meaningful vs. skipped vs. failed playback events, a 14-day activity chart, top tracks/artists/albums/genres, monthly summaries, and playlist stats. Skipped and failed plays are never inflated into completed listens.
- **Export:** Download your statistics as **JSON** or **CSV**.
