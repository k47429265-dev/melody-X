import { create } from 'zustand';
import { getStorageAdapter } from '../../core/store/storage';
import {
  areTrackRecordsSameRecording,
  resolveCanonicalTrackId,
} from '../music/core/CanonicalTrackIdentity';
import type { PlayableTrack } from '../playback/PlaybackState';
import type { EqualizerPresetId, EqualizerSettings } from '../playback/WebAudioEqualizer';
import { DEFAULT_EQUALIZER_SETTINGS, EQUALIZER_PRESETS, clampBandGain } from '../playback/WebAudioEqualizer';

const PERSONALIZATION_STORAGE_KEY = 'unified_music_personalization_v1';

export type SmartPlaylistRuleType =
  | 'recently-added'
  | 'recently-played'
  | 'most-played'
  | 'favorites-by-genre'
  | 'provider-match'
  | 'open-license';

export interface SmartPlaylistDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly ruleType: SmartPlaylistRuleType;
  readonly genreFilter?: string;
  readonly providerFilter?: string;
  readonly maxTracks: number;
  readonly isBuiltIn?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PlaybackDeviceSession {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly platform: 'web' | 'android';
  readonly currentTrack: PlayableTrack | null;
  readonly positionSec: number;
  readonly durationSec: number;
  readonly queue: readonly PlayableTrack[];
  readonly currentIndex: number;
  readonly contextLabel: string;
  readonly volume: number;
  readonly repeatMode: 'off' | 'all' | 'one';
  readonly isShuffled: boolean;
  readonly isActive: boolean;
  readonly updatedAt: string;
}

export interface PersistedPersonalization {
  recommendationsEnabled: boolean;
  listeningHistoryEnabled: boolean;
  playbackSyncEnabled: boolean;
  preferredGenres: string[];
  dismissedTrackIds: string[];
  equalizer: EqualizerSettings;
  smartPlaylists: SmartPlaylistDefinition[];
  deviceId: string;
  deviceName: string;
  deviceSessions: PlaybackDeviceSession[];
  discoveredTracks: PlayableTrack[];
}

export const DEFAULT_SMART_PLAYLISTS: SmartPlaylistDefinition[] = [
  {
    id: 'smart-recently-played',
    name: 'Recently Played Mix',
    description: 'Automatically updates with your most recently played tracks.',
    ruleType: 'recently-played',
    maxTracks: 20,
    isBuiltIn: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'smart-most-played',
    name: 'Most Played Rotation',
    description: 'Ranked strictly by your actual recorded playback history.',
    ruleType: 'most-played',
    maxTracks: 20,
    isBuiltIn: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'smart-recently-added',
    name: 'Recently Added',
    description: 'Newest releases and freshly added tracks across your catalog.',
    ruleType: 'recently-added',
    maxTracks: 15,
    isBuiltIn: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'smart-favorites-electronic',
    name: 'Favorite Electronic & Ambient',
    description: 'Saved favorite tracks matching Electronic and Ambient genres.',
    ruleType: 'favorites-by-genre',
    genreFilter: 'Electronic',
    maxTracks: 25,
    isBuiltIn: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

function createDefaultDeviceId(): string {
  return `web-${Math.random().toString(36).slice(2, 10)}`;
}

function inferDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android Web Browser';
  if (/Mac/i.test(ua)) return 'macOS Web Player';
  if (/Windows/i.test(ua)) return 'Windows Web Player';
  if (/Linux/i.test(ua)) return 'Linux Web Player';
  return 'Web Browser';
}

function buildDefaultPersonalization(): PersistedPersonalization {
  return {
    recommendationsEnabled: true,
    listeningHistoryEnabled: true,
    playbackSyncEnabled: true,
    preferredGenres: ['Electronic', 'Ambient', 'Lo-Fi'],
    dismissedTrackIds: [],
    equalizer: { ...DEFAULT_EQUALIZER_SETTINGS, bands: [...DEFAULT_EQUALIZER_SETTINGS.bands] },
    smartPlaylists: DEFAULT_SMART_PLAYLISTS,
    deviceId: createDefaultDeviceId(),
    deviceName: inferDefaultDeviceName(),
    deviceSessions: [],
    discoveredTracks: [],
  };
}

function loadPersonalization(): PersistedPersonalization {
  const defaults = buildDefaultPersonalization();
  const raw = getStorageAdapter().getItem(PERSONALIZATION_STORAGE_KEY);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedPersonalization>;
    const eq = parsed.equalizer;
    const validBands =
      eq && Array.isArray(eq.bands) && eq.bands.length === 5
        ? eq.bands.map((g) => clampBandGain(Number(g)))
        : [...DEFAULT_EQUALIZER_SETTINGS.bands];

    return {
      recommendationsEnabled:
        typeof parsed.recommendationsEnabled === 'boolean'
          ? parsed.recommendationsEnabled
          : defaults.recommendationsEnabled,
      listeningHistoryEnabled:
        typeof parsed.listeningHistoryEnabled === 'boolean'
          ? parsed.listeningHistoryEnabled
          : defaults.listeningHistoryEnabled,
      playbackSyncEnabled:
        typeof parsed.playbackSyncEnabled === 'boolean'
          ? parsed.playbackSyncEnabled
          : defaults.playbackSyncEnabled,
      preferredGenres: Array.isArray(parsed.preferredGenres)
        ? parsed.preferredGenres.filter((g): g is string => typeof g === 'string')
        : defaults.preferredGenres,
      dismissedTrackIds: Array.isArray(parsed.dismissedTrackIds)
        ? parsed.dismissedTrackIds.filter((id): id is string => typeof id === 'string')
        : defaults.dismissedTrackIds,
      equalizer: {
        enabled: typeof eq?.enabled === 'boolean' ? eq.enabled : false,
        preset:
          eq?.preset && eq.preset in EQUALIZER_PRESETS
            ? (eq.preset as EqualizerPresetId)
            : 'flat',
        bands: validBands,
      },
      smartPlaylists:
        Array.isArray(parsed.smartPlaylists) && parsed.smartPlaylists.length > 0
          ? parsed.smartPlaylists
          : defaults.smartPlaylists,
      deviceId:
        typeof parsed.deviceId === 'string' && parsed.deviceId.trim()
          ? parsed.deviceId
          : defaults.deviceId,
      deviceName:
        typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
          ? parsed.deviceName
          : defaults.deviceName,
      deviceSessions: Array.isArray(parsed.deviceSessions)
        ? parsed.deviceSessions
        : defaults.deviceSessions,
      discoveredTracks: Array.isArray(parsed.discoveredTracks)
        ? parsed.discoveredTracks.slice(0, 40)
        : defaults.discoveredTracks,
    };
  } catch {
    return defaults;
  }
}

function persistPersonalization(state: PersistedPersonalization): void {
  getStorageAdapter().setItem(PERSONALIZATION_STORAGE_KEY, JSON.stringify(state));
}

function extractPersisted(state: PersonalizationState): PersistedPersonalization {
  return {
    recommendationsEnabled: state.recommendationsEnabled,
    listeningHistoryEnabled: state.listeningHistoryEnabled,
    playbackSyncEnabled: state.playbackSyncEnabled,
    preferredGenres: state.preferredGenres,
    dismissedTrackIds: state.dismissedTrackIds,
    equalizer: state.equalizer,
    smartPlaylists: state.smartPlaylists,
    deviceId: state.deviceId,
    deviceName: state.deviceName,
    deviceSessions: state.deviceSessions,
    discoveredTracks: state.discoveredTracks,
  };
}

export interface PersonalizationState extends PersistedPersonalization {
  setRecommendationsEnabled: (enabled: boolean) => void;
  setListeningHistoryEnabled: (enabled: boolean) => void;
  setPlaybackSyncEnabled: (enabled: boolean) => void;
  togglePreferredGenre: (genre: string) => void;
  setPreferredGenres: (genres: string[]) => void;
  dismissRecommendation: (trackId: string) => void;
  restoreDismissedRecommendation: (trackId: string) => void;
  resetDismissedRecommendations: () => void;
  setEqualizerEnabled: (enabled: boolean) => void;
  setEqualizerPreset: (preset: EqualizerPresetId) => void;
  setEqualizerBand: (bandIndex: number, gainDb: number) => void;
  resetEqualizer: () => void;
  addSmartPlaylist: (
    input: Omit<SmartPlaylistDefinition, 'id' | 'createdAt' | 'updatedAt' | 'isBuiltIn'>,
  ) => SmartPlaylistDefinition;
  deleteSmartPlaylist: (id: string) => void;
  setDeviceName: (name: string) => void;
  upsertDeviceSession: (session: PlaybackDeviceSession) => void;
  setDeviceSessions: (sessions: PlaybackDeviceSession[]) => void;
  removeDeviceSession: (deviceId: string) => void;
  recordDiscoveredTrack: (track: PlayableTrack) => void;
  hydratePersonalizationFromCloud: (partial: Partial<PersistedPersonalization>) => void;
}

const initialState = loadPersonalization();

export const usePersonalizationStore = create<PersonalizationState>((set) => ({
  ...initialState,

  setRecommendationsEnabled: (recommendationsEnabled) => {
    set((state) => {
      const next = { ...state, recommendationsEnabled };
      persistPersonalization(extractPersisted(next));
      return { recommendationsEnabled };
    });
  },

  setListeningHistoryEnabled: (listeningHistoryEnabled) => {
    set((state) => {
      const next = { ...state, listeningHistoryEnabled };
      persistPersonalization(extractPersisted(next));
      return { listeningHistoryEnabled };
    });
  },

  setPlaybackSyncEnabled: (playbackSyncEnabled) => {
    set((state) => {
      const next = { ...state, playbackSyncEnabled };
      persistPersonalization(extractPersisted(next));
      return { playbackSyncEnabled };
    });
  },

  togglePreferredGenre: (genre) => {
    const clean = genre.trim();
    if (!clean) return;
    set((state) => {
      const exists = state.preferredGenres.some(
        (g) => g.toLowerCase() === clean.toLowerCase(),
      );
      const preferredGenres = exists
        ? state.preferredGenres.filter((g) => g.toLowerCase() !== clean.toLowerCase())
        : [...state.preferredGenres, clean];
      const next = { ...state, preferredGenres };
      persistPersonalization(extractPersisted(next));
      return { preferredGenres };
    });
  },

  setPreferredGenres: (genres) => {
    set((state) => {
      const preferredGenres = Array.from(
        new Set(genres.map((g) => g.trim()).filter(Boolean)),
      );
      const next = { ...state, preferredGenres };
      persistPersonalization(extractPersisted(next));
      return { preferredGenres };
    });
  },

  dismissRecommendation: (trackId) => {
    set((state) => {
      if (state.dismissedTrackIds.includes(trackId)) return state;
      const dismissedTrackIds = [trackId, ...state.dismissedTrackIds].slice(0, 200);
      const next = { ...state, dismissedTrackIds };
      persistPersonalization(extractPersisted(next));
      return { dismissedTrackIds };
    });
  },

  restoreDismissedRecommendation: (trackId) => {
    set((state) => {
      const dismissedTrackIds = state.dismissedTrackIds.filter((id) => id !== trackId);
      const next = { ...state, dismissedTrackIds };
      persistPersonalization(extractPersisted(next));
      return { dismissedTrackIds };
    });
  },

  resetDismissedRecommendations: () => {
    set((state) => {
      const next = { ...state, dismissedTrackIds: [] };
      persistPersonalization(extractPersisted(next));
      return { dismissedTrackIds: [] };
    });
  },

  setEqualizerEnabled: (enabled) => {
    set((state) => {
      const equalizer: EqualizerSettings = { ...state.equalizer, enabled };
      const next = { ...state, equalizer };
      persistPersonalization(extractPersisted(next));
      return { equalizer };
    });
  },

  setEqualizerPreset: (preset) => {
    const presetConfig = EQUALIZER_PRESETS[preset];
    if (!presetConfig) return;
    set((state) => {
      const equalizer: EqualizerSettings = {
        ...state.equalizer,
        preset,
        bands:
          preset === 'custom'
            ? [...state.equalizer.bands]
            : [...presetConfig.bands],
      };
      const next = { ...state, equalizer };
      persistPersonalization(extractPersisted(next));
      return { equalizer };
    });
  },

  setEqualizerBand: (bandIndex, gainDb) => {
    if (bandIndex < 0 || bandIndex >= 5) return;
    set((state) => {
      const bands = [...state.equalizer.bands];
      bands[bandIndex] = clampBandGain(gainDb);
      const equalizer: EqualizerSettings = {
        ...state.equalizer,
        preset: 'custom',
        bands,
      };
      const next = { ...state, equalizer };
      persistPersonalization(extractPersisted(next));
      return { equalizer };
    });
  },

  resetEqualizer: () => {
    set((state) => {
      const equalizer: EqualizerSettings = {
        enabled: state.equalizer.enabled,
        preset: 'flat',
        bands: [...EQUALIZER_PRESETS.flat.bands],
      };
      const next = { ...state, equalizer };
      persistPersonalization(extractPersisted(next));
      return { equalizer };
    });
  },

  addSmartPlaylist: (input) => {
    const now = new Date().toISOString();
    const created: SmartPlaylistDefinition = {
      ...input,
      id: `smart-user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: input.name.trim() || 'Smart Mix',
      description: input.description.trim() || 'Automatically updated dynamic playlist.',
      maxTracks: Math.min(Math.max(input.maxTracks || 20, 5), 100),
      isBuiltIn: false,
      createdAt: now,
      updatedAt: now,
    };
    set((state) => {
      const smartPlaylists = [created, ...state.smartPlaylists];
      const next = { ...state, smartPlaylists };
      persistPersonalization(extractPersisted(next));
      return { smartPlaylists };
    });
    return created;
  },

  deleteSmartPlaylist: (id) => {
    set((state) => {
      const smartPlaylists = state.smartPlaylists.filter((sp) => sp.id !== id);
      const next = { ...state, smartPlaylists };
      persistPersonalization(extractPersisted(next));
      return { smartPlaylists };
    });
  },

  setDeviceName: (name) => {
    const clean = name.trim().slice(0, 60) || 'Web Browser';
    set((state) => {
      const next = { ...state, deviceName: clean };
      persistPersonalization(extractPersisted(next));
      return { deviceName: clean };
    });
  },

  upsertDeviceSession: (session) => {
    set((state) => {
      const filtered = state.deviceSessions.filter(
        (item) => item.deviceId !== session.deviceId,
      );
      const deviceSessions = [session, ...filtered].slice(0, 8);
      const next = { ...state, deviceSessions };
      persistPersonalization(extractPersisted(next));
      return { deviceSessions };
    });
  },

  setDeviceSessions: (deviceSessions) => {
    set((state) => {
      const bounded = deviceSessions.slice(0, 8);
      const next = { ...state, deviceSessions: bounded };
      persistPersonalization(extractPersisted(next));
      return { deviceSessions: bounded };
    });
  },

  removeDeviceSession: (deviceId) => {
    set((state) => {
      const deviceSessions = state.deviceSessions.filter(
        (item) => item.deviceId !== deviceId,
      );
      const next = { ...state, deviceSessions };
      persistPersonalization(extractPersisted(next));
      return { deviceSessions };
    });
  },

  recordDiscoveredTrack: (track) => {
    if (track.providerId === 'placeholder') return;
    const normalizedTrack: PlayableTrack = {
      ...track,
      canonicalId: resolveCanonicalTrackId(track),
    };
    set((state) => {
      const discoveredTracks = [
        normalizedTrack,
        ...state.discoveredTracks.filter(
          (item) =>
            item.id !== normalizedTrack.id &&
            !areTrackRecordsSameRecording(item, normalizedTrack, {
              allowSameProvider: true,
            }),
        ),
      ].slice(0, 40);
      const next = { ...state, discoveredTracks };
      persistPersonalization(extractPersisted(next));
      return { discoveredTracks };
    });
  },

  hydratePersonalizationFromCloud: (partial) => {
    set((state) => {
      const merged: PersonalizationState = {
        ...state,
        ...(partial.recommendationsEnabled !== undefined
          ? { recommendationsEnabled: partial.recommendationsEnabled }
          : {}),
        ...(partial.listeningHistoryEnabled !== undefined
          ? { listeningHistoryEnabled: partial.listeningHistoryEnabled }
          : {}),
        ...(partial.playbackSyncEnabled !== undefined
          ? { playbackSyncEnabled: partial.playbackSyncEnabled }
          : {}),
        ...(partial.preferredGenres ? { preferredGenres: partial.preferredGenres } : {}),
        ...(partial.dismissedTrackIds
          ? {
              dismissedTrackIds: Array.from(
                new Set([...state.dismissedTrackIds, ...partial.dismissedTrackIds]),
              ),
            }
          : {}),
        ...(partial.equalizer ? { equalizer: partial.equalizer } : {}),
        ...(partial.smartPlaylists && partial.smartPlaylists.length > 0
          ? { smartPlaylists: partial.smartPlaylists }
          : {}),
        ...(partial.deviceSessions ? { deviceSessions: partial.deviceSessions } : {}),
      };
      persistPersonalization(extractPersisted(merged));
      return merged;
    });
  },
}));
