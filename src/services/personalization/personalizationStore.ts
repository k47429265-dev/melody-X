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
const RECOMMENDATION_HISTORY_KEY_PREFIX = 'melodyx_rec_history_v1:';
const MAX_RECOMMENDATION_HISTORY_ENTRIES = 200;
const RE_DISPLAY_COUNT_WINDOW_MS = 10 * 60 * 1000; // 10 min window avoids double-counting re-renders

export interface RecommendationHistoryEntry {
  readonly canonicalId: string;
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  readonly genre?: string;
  readonly providerId?: string;
  readonly recommendedAt: string;
  readonly timesRecommended: number;
  readonly played: boolean;
  readonly liked: boolean;
  readonly skipped: boolean;
  readonly lastInteractionAt?: string;
}

export function normalizeRecommendationScope(userId?: string | null): string {
  const clean = (userId ?? '').trim();
  if (!clean) return 'guest';
  return clean.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'guest';
}

export function getRecommendationHistoryStorageKey(userId?: string | null): string {
  return `${RECOMMENDATION_HISTORY_KEY_PREFIX}${normalizeRecommendationScope(userId)}`;
}

function normalizeRecommendationHistoryEntry(
  raw: unknown,
): RecommendationHistoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<RecommendationHistoryEntry>;
  const canonicalId = typeof item.canonicalId === 'string' ? item.canonicalId.trim().slice(0, 300) : '';
  const trackId = typeof item.trackId === 'string' ? item.trackId.trim().slice(0, 300) : '';
  const title = typeof item.title === 'string' ? item.title.trim().slice(0, 300) : '';
  if (!canonicalId || !trackId || !title) return null;
  const recommendedAt =
    typeof item.recommendedAt === 'string' && !Number.isNaN(Date.parse(item.recommendedAt))
      ? new Date(item.recommendedAt).toISOString()
      : new Date().toISOString();
  const timesRecommended =
    typeof item.timesRecommended === 'number' && Number.isFinite(item.timesRecommended)
      ? Math.max(1, Math.min(10_000, Math.round(item.timesRecommended)))
      : 1;
  const lastInteractionAt =
    typeof item.lastInteractionAt === 'string' && !Number.isNaN(Date.parse(item.lastInteractionAt))
      ? new Date(item.lastInteractionAt).toISOString()
      : undefined;

  return {
    canonicalId,
    trackId,
    title,
    artist: typeof item.artist === 'string' ? item.artist.trim().slice(0, 300) : '',
    genre: typeof item.genre === 'string' && item.genre.trim() ? item.genre.trim().slice(0, 120) : undefined,
    providerId:
      typeof item.providerId === 'string' && item.providerId.trim()
        ? item.providerId.trim().slice(0, 80)
        : undefined,
    recommendedAt,
    timesRecommended,
    played: Boolean(item.played),
    liked: Boolean(item.liked),
    skipped: Boolean(item.skipped),
    ...(lastInteractionAt ? { lastInteractionAt } : {}),
  };
}

export function mergeRecommendationHistoryEntries(
  primary: readonly RecommendationHistoryEntry[],
  secondary: readonly RecommendationHistoryEntry[],
  maxEntries = MAX_RECOMMENDATION_HISTORY_ENTRIES,
): RecommendationHistoryEntry[] {
  const byCanonical = new Map<string, RecommendationHistoryEntry>();

  const upsert = (entry: RecommendationHistoryEntry) => {
    const existing = byCanonical.get(entry.canonicalId);
    if (!existing) {
      byCanonical.set(entry.canonicalId, entry);
      return;
    }
    const existingRecMs = Date.parse(existing.recommendedAt) || 0;
    const incomingRecMs = Date.parse(entry.recommendedAt) || 0;
    const newerRec = incomingRecMs >= existingRecMs ? entry : existing;

    const existingIntMs = existing.lastInteractionAt ? Date.parse(existing.lastInteractionAt) || 0 : 0;
    const incomingIntMs = entry.lastInteractionAt ? Date.parse(entry.lastInteractionAt) || 0 : 0;
    const lastInteractionAt =
      incomingIntMs > existingIntMs
        ? entry.lastInteractionAt
        : existing.lastInteractionAt ?? entry.lastInteractionAt;

    byCanonical.set(entry.canonicalId, {
      canonicalId: existing.canonicalId,
      trackId: newerRec.trackId || existing.trackId,
      title: newerRec.title || existing.title,
      artist: newerRec.artist || existing.artist,
      genre: newerRec.genre || existing.genre,
      providerId: newerRec.providerId || existing.providerId,
      recommendedAt: newerRec.recommendedAt,
      timesRecommended: Math.max(existing.timesRecommended, entry.timesRecommended),
      played: existing.played || entry.played,
      liked: existing.liked || entry.liked,
      skipped: existing.skipped || entry.skipped,
      ...(lastInteractionAt ? { lastInteractionAt } : {}),
    });
  };

  for (const item of primary) upsert(item);
  for (const item of secondary) upsert(item);

  return Array.from(byCanonical.values())
    .sort((a, b) => Date.parse(b.recommendedAt) - Date.parse(a.recommendedAt))
    .slice(0, maxEntries);
}

export function loadRecommendationHistoryForScope(
  userId?: string | null,
): RecommendationHistoryEntry[] {
  try {
    const raw = getStorageAdapter().getItem(getRecommendationHistoryStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const normalized: RecommendationHistoryEntry[] = [];
    for (const item of parsed) {
      const clean = normalizeRecommendationHistoryEntry(item);
      if (clean) normalized.push(clean);
    }
    return mergeRecommendationHistoryEntries(normalized, []);
  } catch {
    return [];
  }
}

export function saveRecommendationHistoryForScope(
  userId: string | null | undefined,
  entries: readonly RecommendationHistoryEntry[],
): void {
  try {
    const bounded = mergeRecommendationHistoryEntries(entries, []);
    getStorageAdapter().setItem(
      getRecommendationHistoryStorageKey(userId),
      JSON.stringify(bounded),
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}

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
  recommendationHistoryScope: string;
  recommendationHistory: RecommendationHistoryEntry[];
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
  switchRecommendationHistoryScope: (userId?: string | null) => void;
  recordRecommendationsDisplayed: (
    tracks: readonly PlayableTrack[],
    options?: { userId?: string | null; nowIso?: string; forceIncrement?: boolean },
  ) => RecommendationHistoryEntry[];
  markRecommendationInteraction: (
    trackOrCanonicalId: string,
    feedback: { played?: boolean; liked?: boolean; skipped?: boolean },
    options?: { userId?: string | null; nowIso?: string },
  ) => void;
  hydrateRecommendationHistory: (
    entries: readonly RecommendationHistoryEntry[],
    userId?: string | null,
  ) => void;
  hydratePersonalizationFromCloud: (partial: Partial<PersistedPersonalization>) => void;
}

const initialState = loadPersonalization();
const initialHistoryScope = normalizeRecommendationScope(null);
const initialRecommendationHistory = loadRecommendationHistoryForScope(initialHistoryScope);

export const usePersonalizationStore = create<PersonalizationState>((set, get) => ({
  ...initialState,
  recommendationHistoryScope: initialHistoryScope,
  recommendationHistory: initialRecommendationHistory,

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

  switchRecommendationHistoryScope: (userId) => {
    const nextScope = normalizeRecommendationScope(userId);
    if (get().recommendationHistoryScope === nextScope) return;
    const loaded = loadRecommendationHistoryForScope(nextScope);
    set({
      recommendationHistoryScope: nextScope,
      recommendationHistory: loaded,
    });
  },

  recordRecommendationsDisplayed: (tracks, options) => {
    const targetScope = normalizeRecommendationScope(
      options?.userId !== undefined ? options.userId : get().recommendationHistoryScope,
    );
    const nowIso = options?.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso) || Date.now();
    const forceIncrement = Boolean(options?.forceIncrement);

    const state = get();
    const baseEntries =
      state.recommendationHistoryScope === targetScope
        ? state.recommendationHistory
        : loadRecommendationHistoryForScope(targetScope);

    const byCanon = new Map<string, RecommendationHistoryEntry>();
    for (const entry of baseEntries) {
      byCanon.set(entry.canonicalId, entry);
    }

    const updatedEntries: RecommendationHistoryEntry[] = [];
    const seenBatchCanon = new Set<string>();

    for (const track of tracks) {
      if (!track || !track.id || !track.title || track.providerId === 'placeholder') continue;
      const canonicalId = resolveCanonicalTrackId(track);
      if (seenBatchCanon.has(canonicalId)) continue;
      seenBatchCanon.add(canonicalId);

      const existing = byCanon.get(canonicalId);
      const prevMs = existing ? Date.parse(existing.recommendedAt) || 0 : 0;
      const shouldBumpCount =
        !existing || forceIncrement || nowMs - prevMs >= RE_DISPLAY_COUNT_WINDOW_MS;

      const nextEntry: RecommendationHistoryEntry = existing
        ? {
            ...existing,
            trackId: track.id,
            title: track.title.trim().slice(0, 300),
            artist: (track.artist || existing.artist || '').trim().slice(0, 300),
            genre:
              track.genre && track.genre.toLowerCase() !== 'music'
                ? track.genre.trim().slice(0, 120)
                : existing.genre,
            providerId: String(track.providerId || existing.providerId || '').slice(0, 80) || undefined,
            recommendedAt: shouldBumpCount ? nowIso : existing.recommendedAt,
            timesRecommended: shouldBumpCount
              ? existing.timesRecommended + 1
              : existing.timesRecommended,
          }
        : {
            canonicalId,
            trackId: track.id.slice(0, 300),
            title: track.title.trim().slice(0, 300),
            artist: (track.artist || '').trim().slice(0, 300),
            genre:
              track.genre && track.genre.toLowerCase() !== 'music'
                ? track.genre.trim().slice(0, 120)
                : undefined,
            providerId: String(track.providerId || '').slice(0, 80) || undefined,
            recommendedAt: nowIso,
            timesRecommended: 1,
            played: false,
            liked: false,
            skipped: false,
          };

      byCanon.set(canonicalId, nextEntry);
      if (shouldBumpCount) {
        updatedEntries.push(nextEntry);
      }
    }

    if (updatedEntries.length === 0) return [];

    const merged = mergeRecommendationHistoryEntries(Array.from(byCanon.values()), []);
    saveRecommendationHistoryForScope(targetScope, merged);

    if (state.recommendationHistoryScope === targetScope) {
      set({ recommendationHistory: merged });
    }
    return updatedEntries;
  },

  markRecommendationInteraction: (trackOrCanonicalId, feedback, options) => {
    const key = trackOrCanonicalId.trim();
    if (!key) return;
    const targetScope = normalizeRecommendationScope(
      options?.userId !== undefined ? options.userId : get().recommendationHistoryScope,
    );
    const nowIso = options?.nowIso ?? new Date().toISOString();
    const state = get();
    const baseEntries =
      state.recommendationHistoryScope === targetScope
        ? state.recommendationHistory
        : loadRecommendationHistoryForScope(targetScope);

    let changed = false;
    const nextEntries = baseEntries.map((entry) => {
      if (entry.canonicalId !== key && entry.trackId !== key) return entry;
      const nextPlayed = feedback.played !== undefined ? entry.played || feedback.played : entry.played;
      const nextLiked = feedback.liked !== undefined ? feedback.liked : entry.liked;
      const nextSkipped = feedback.skipped !== undefined ? entry.skipped || feedback.skipped : entry.skipped;
      if (
        nextPlayed === entry.played &&
        nextLiked === entry.liked &&
        nextSkipped === entry.skipped
      ) {
        return entry;
      }
      changed = true;
      return {
        ...entry,
        played: nextPlayed,
        liked: nextLiked,
        skipped: nextSkipped,
        lastInteractionAt: nowIso,
      };
    });

    if (!changed) return;
    saveRecommendationHistoryForScope(targetScope, nextEntries);
    if (state.recommendationHistoryScope === targetScope) {
      set({ recommendationHistory: nextEntries });
    }
  },

  hydrateRecommendationHistory: (entries, userId) => {
    const targetScope = normalizeRecommendationScope(
      userId !== undefined ? userId : get().recommendationHistoryScope,
    );
    const state = get();
    const existing =
      state.recommendationHistoryScope === targetScope
        ? state.recommendationHistory
        : loadRecommendationHistoryForScope(targetScope);
    const merged = mergeRecommendationHistoryEntries(entries, existing);
    saveRecommendationHistoryForScope(targetScope, merged);
    set({
      recommendationHistoryScope: targetScope,
      recommendationHistory: merged,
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
