# Unified Music

Unified Music is a monochrome obsidian music streaming and discovery platform designed to bring multiple legally accessible free music sources into a single interface across **Web** and **Android**.

## Current Status

- **Phase 1 (Foundation)**: Complete.
- **Phase 2 (Complete UI Implementation)**: Complete (full screens, local mock catalog, local persistence for library & playlists, working themes).
- **Phase 3 (Central Music Discovery Engine)**: Complete (modular provider adapters for Internet Archive, Jamendo, YouTube, SoundCloud, and Local Mock; normalized models; conservative deduplication; Express server discovery proxy; connected Search & Settings UI).
- **Phase 4 (Unified Audio Playback Engine)**: Complete (centralized `PlaybackManager`, `PlaybackQueue`, HTML5 direct audio for Internet Archive & Jamendo, official YouTube/SoundCloud/Archive embeds, capability-aware player UI, alternate source switcher, Web Media Session support, and Expo `expo-audio` companion bridge).
- **Supabase PostgreSQL & Auth**: Deferred to Phase 5.

See [`DEVELOPMENT.md`](./DEVELOPMENT.md) for full phase tracking, provider setup, and accurate discovery & playback status.

## Architecture Overview

Unified Music uses a **React + TypeScript + Tailwind CSS + Zustand** web shell backed by an **Express discovery proxy (`server.ts`)**, paired with a **platform-agnostic shared core (`src/core`, `src/services/music`, and `src/services/playback`)** designed for reuse across **Web** and **Expo / React Native (Android)**:

- `src/services/playback/` and `src/services/playback-adapters/` implement the centralized Phase 4 playback architecture (`PlaybackManager`, `PlaybackQueue`, `PlaybackRegistry`, `MediaUrlValidator`, direct audio, and official provider embed adapters).
- `src/services/music/` implements the modular Phase 3 Central Music Discovery Engine.
- `server.ts` runs the Express API proxy (`/api/music/*`) so provider credentials stay strictly in server `process.env` and never enter client bundles.
- `src/core/` contains zero DOM-specific dependencies: shared domain types, route definitions (including `expoPath` mappings), theme tokens, and Zustand stores (`navigationStore`, `libraryStore`, `playerStore`, `preferencesStore`).
- `src/components/` and `src/screens/` render the responsive Web UI across desktop and mobile viewports.

## Environment Configuration

Copy `.env.example` to `.env` to configure optional provider API keys (Internet Archive works out of the box with no API key):

```bash
cp .env.example .env
```

Never commit secrets or real provider API keys. Server-side provider variables (`JAMENDO_CLIENT_ID`, `YOUTUBE_DATA_API_KEY`, `SOUNDCLOUD_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET`) are read exclusively by `server.ts`.

## Running the Web Version

```bash
npm install
npm run dev
```

The Express + Vite server runs on `http://localhost:3000`.

### Tests, Typecheck & Production Build

```bash
npm test
npm run lint
npm run build
```

## Running on Android (Mobile Web & Expo Shared Core)

1. **Immediate Android Browser Preview**: Open the hosted URL or local network Vite URL (`http://<your-local-ip>:3000`) on an Android device. The responsive layout automatically switches to the mobile top bar (with in-app back navigation), thumb-zone bottom navigation bar, and full-screen expanded player.
2. **Pairing with an Expo Router Android Client**:
   - Create an Expo Router workspace (e.g., `npx create-expo-app@latest unified-music-mobile --template tabs`) with `zustand` and `@react-native-async-storage/async-storage`.
   - Import the platform-agnostic core directly from `src/core/` (types, `OBSIDIAN_TOKENS`, `APP_ROUTES` with `expoPath`, `useNavigationStore`, `usePlayerStore`, and `usePreferencesStore`).
   - Register AsyncStorage on app startup via `configurePreferencesStorage(...)` from `src/core/store/preferencesStore`.
   - Launch on an Android emulator or physical device via `npx expo start --android`.

## Music Provider Compliance

When provider adapters are implemented in Phase 6, Unified Music will exclusively use official APIs, authorized embeds, and permitted streaming URLs (Jamendo, Internet Archive, SoundCloud, and YouTube official embeds). No DRM bypass, unauthorized scraping, or fake streaming is permitted.
