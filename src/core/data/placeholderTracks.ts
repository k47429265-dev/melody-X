import type { ProviderInfo, Track } from '../types/music';
import { MOCK_TRACKS } from './mockCatalog';

/**
 * Preserved Phase 1 export mapped onto the expanded Phase 2 local mock catalog.
 */
export const PHASE1_PLACEHOLDER_TRACKS: readonly Track[] = MOCK_TRACKS.slice(0, 4);

export const PLANNED_PROVIDERS: readonly ProviderInfo[] = [
  {
    id: 'jamendo',
    name: 'Jamendo',
    integrationPhase: 'Phase 6',
    status: 'scheduled',
    playbackStrategy: 'Official API · Authorized direct audio URLs',
    policySummary: 'Creative Commons independent catalog via official Jamendo API client ID.',
    capabilities: {
      supportsSearch: true,
      supportsDirectAudio: true,
      supportsOfficialEmbed: false,
      supportsSeek: true,
      supportsVolumeControl: true,
      requiresApiKey: true,
    },
  },
  {
    id: 'internet-archive',
    name: 'Internet Archive',
    integrationPhase: 'Phase 6',
    status: 'scheduled',
    playbackStrategy: 'Official metadata API · Public domain & open live audio',
    policySummary: 'Open-access audio collections and live recordings under permitted archive licenses.',
    capabilities: {
      supportsSearch: true,
      supportsDirectAudio: true,
      supportsOfficialEmbed: true,
      supportsSeek: true,
      supportsVolumeControl: true,
      requiresApiKey: false,
    },
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    integrationPhase: 'Phase 6',
    status: 'scheduled',
    playbackStrategy: 'Official API & authorized Widget embed',
    policySummary: 'Respects artist stream permissions, regional rules, and SoundCloud API terms.',
    capabilities: {
      supportsSearch: true,
      supportsDirectAudio: false,
      supportsOfficialEmbed: true,
      supportsSeek: true,
      supportsVolumeControl: true,
      requiresApiKey: true,
    },
  },
  {
    id: 'youtube',
    name: 'YouTube / YouTube Music',
    integrationPhase: 'Phase 6',
    status: 'scheduled',
    playbackStrategy: 'YouTube Data API · Official IFrame Player embed',
    policySummary: 'Strict adherence to YouTube Terms of Service using official player playback only.',
    capabilities: {
      supportsSearch: true,
      supportsDirectAudio: false,
      supportsOfficialEmbed: true,
      supportsSeek: true,
      supportsVolumeControl: true,
      requiresApiKey: true,
    },
  },
] as const;

export interface PhaseMilestone {
  readonly phase: number;
  readonly title: string;
  readonly status: 'completed' | 'pending';
  readonly summary: string;
}

export const DEVELOPMENT_ROADMAP: readonly PhaseMilestone[] = [
  {
    phase: 1,
    title: 'Foundation',
    status: 'completed',
    summary: 'Shared TypeScript architecture, Zustand stores, responsive navigation shell, placeholder player.',
  },
  {
    phase: 2,
    title: 'Complete UI Implementation',
    status: 'completed',
    summary: 'Full Home, Explore, Search, Library, Playlists, Album, Artist, Player, and Settings interfaces with local mock catalog and persistence.',
  },
  {
    phase: 3,
    title: 'Central Music Discovery Engine',
    status: 'completed',
    summary: 'Modular provider adapters (Internet Archive, Jamendo, YouTube, SoundCloud, Mock), normalized models, conservative deduplication, and server-side discovery proxy.',
  },
  {
    phase: 4,
    title: 'Unified Audio Playback Engine',
    status: 'completed',
    summary: 'Centralized PlaybackManager, PlaybackQueue, HTML5 direct audio (Archive & Jamendo), official YouTube/SoundCloud/Archive embeds, capability-aware UI, and Expo expo-audio bridge.',
  },
  {
    phase: 5,
    title: 'Database & Accounts',
    status: 'completed',
    summary: 'Supabase PostgreSQL migrations, RLS policies, Auth + Guest mode, cloud playlists, favorites, listening history, and guest migration.',
  },
  {
    phase: 6,
    title: 'Advanced Provider Integrations',
    status: 'completed',
    summary:
      'Expanded modular provider ecosystem (Internet Archive, Audius, Openverse Audio, Wikimedia Commons, Jamendo, YouTube, SoundCloud), normalized licensing/rights metadata, health monitoring, TTL search caching, sorting, and Source Management UI.',
  },
  {
    phase: 7,
    title: 'Production Readiness & Deployment Prep',
    status: 'completed',
    summary:
      'Production audit, security hardening (CORS, rate limiting, RLS verification), lazy loading, playback exclusivity, monitoring, Web deployment & Android EAS configurations.',
  },
  {
    phase: 8,
    title: 'Advanced Features & Personalization',
    status: 'completed',
    summary:
      'Transparent metadata recommendations, authorized LRCLIB lyrics, 5-band Web Audio equalizer, cross-device playback continuity, smart playlists & portability, authorized open-license offline downloads, truthful listening stats, and privacy controls.',
  },
] as const;
