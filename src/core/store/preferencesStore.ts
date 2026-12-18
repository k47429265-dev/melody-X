import { create } from 'zustand';
import type { AppTheme, UiDesignMode } from '../types/music';
import { configureStorageAdapter, getStorageAdapter, type StorageAdapter } from './storage';
import { syncUserPreferences } from '../../features/favorites/libraryCloudBridge';
import type { UserPreferencesRow } from '../../services/supabase/types';

export type LayoutDensity = 'comfortable' | 'compact';

const STORAGE_KEY = 'unified_music_guest_prefs_v2';
const FREE_SOURCES_MIGRATED_KEY = 'unified_music_free_sources_migrated_v3';

const FREE_ZERO_KEY_PROVIDERS: readonly string[] = [
  'jiosaavn',
  'audius',
  'openverse',
  'wikimedia',
  'ccmixter',
  'radiobrowser',
];

export const DEFAULT_PREFERRED_PROVIDERS: readonly string[] = [
  'jiosaavn',
  'spotify',
  'internet-archive',
  'audius',
  'openverse',
  'wikimedia',
  'ccmixter',
  'radiobrowser',
  'jamendo',
  'youtube',
  'soundcloud',
];

function mergeFreeDiscoveryProviders(existing: readonly string[]): {
  providers: string[];
  changed: boolean;
} {
  const storage = getStorageAdapter();
  const alreadyMigrated = storage.getItem(FREE_SOURCES_MIGRATED_KEY) === '1';
  if (alreadyMigrated) {
    return { providers: [...existing], changed: false };
  }

  const next = [...existing];
  let changed = false;
  for (const id of FREE_ZERO_KEY_PROVIDERS) {
    if (!next.includes(id)) {
      next.push(id);
      changed = true;
    }
  }
  storage.setItem(FREE_SOURCES_MIGRATED_KEY, '1');
  return { providers: next, changed };
}

interface PersistedPreferences {
  theme: AppTheme;
  uiDesign: UiDesignMode;
  density: LayoutDensity;
  reducedMotion: boolean;
  crossfadeSec: number;
  gaplessPlayback: boolean;
  autoplaySimilar: boolean;
  normalizeVolume: boolean;
  defaultVolume: number;
  preferredProviders: string[];
}

const DEFAULT_PREFS: PersistedPreferences = {
  theme: 'dark-violet',
  uiDesign: 'penumbra',
  density: 'comfortable',
  reducedMotion: false,
  crossfadeSec: 4,
  gaplessPlayback: true,
  autoplaySimilar: true,
  normalizeVolume: true,
  defaultVolume: 0.78,
  preferredProviders: [...DEFAULT_PREFERRED_PROVIDERS],
};

/**
 * Preserved Phase 1 export for Expo AsyncStorage wiring.
 */
export function configurePreferencesStorage(adapter: StorageAdapter): void {
  configureStorageAdapter(adapter);
}

function readInitialPreferences(): PersistedPreferences {
  const raw = getStorageAdapter().getItem(STORAGE_KEY);
  if (!raw) return DEFAULT_PREFS;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedPreferences>;
    const validTheme: AppTheme =
      parsed.theme === 'dark-obsidian' || parsed.theme === 'light' || parsed.theme === 'dark-violet'
        ? parsed.theme
        : DEFAULT_PREFS.theme;
    const validUiDesigns: readonly UiDesignMode[] = [
      'penumbra',
      'marque',
      'cairn',
      'aether',
      'lucidbloom',
      'cirrus',
      'studio-stage',
      'editorial-vinyl',
      'liquid-glass',
    ];
    const validUiDesign: UiDesignMode =
      parsed.uiDesign && validUiDesigns.includes(parsed.uiDesign)
        ? parsed.uiDesign
        : DEFAULT_PREFS.uiDesign;

    const rawProviders =
      Array.isArray(parsed.preferredProviders) && parsed.preferredProviders.length > 0
        ? parsed.preferredProviders.filter(
            (item): item is string => typeof item === 'string' && item !== 'itunes',
          )
        : [...DEFAULT_PREFERRED_PROVIDERS];
    const mergedProviders = mergeFreeDiscoveryProviders(
      rawProviders.length > 0 ? rawProviders : [...DEFAULT_PREFERRED_PROVIDERS],
    );

    const hydrated: PersistedPreferences = {
      theme: validTheme,
      uiDesign: validUiDesign,
      density: parsed.density === 'compact' ? 'compact' : 'comfortable',
      reducedMotion: Boolean(parsed.reducedMotion),
      crossfadeSec:
        typeof parsed.crossfadeSec === 'number' && parsed.crossfadeSec >= 0 && parsed.crossfadeSec <= 12
          ? parsed.crossfadeSec
          : DEFAULT_PREFS.crossfadeSec,
      gaplessPlayback:
        typeof parsed.gaplessPlayback === 'boolean'
          ? parsed.gaplessPlayback
          : DEFAULT_PREFS.gaplessPlayback,
      autoplaySimilar:
        typeof parsed.autoplaySimilar === 'boolean'
          ? parsed.autoplaySimilar
          : DEFAULT_PREFS.autoplaySimilar,
      normalizeVolume:
        typeof parsed.normalizeVolume === 'boolean'
          ? parsed.normalizeVolume
          : DEFAULT_PREFS.normalizeVolume,
      defaultVolume:
        typeof parsed.defaultVolume === 'number' &&
        parsed.defaultVolume >= 0 &&
        parsed.defaultVolume <= 1
          ? parsed.defaultVolume
          : DEFAULT_PREFS.defaultVolume,
      preferredProviders: mergedProviders.providers,
    };
    if (mergedProviders.changed) {
      savePreferences(hydrated);
    }
    return hydrated;
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePreferences(prefs: PersistedPreferences): void {
  getStorageAdapter().setItem(STORAGE_KEY, JSON.stringify(prefs));
}

export interface PreferencesState extends PersistedPreferences {
  sessionMode: 'guest' | 'authenticated';
  setSessionMode: (mode: 'guest' | 'authenticated') => void;
  setTheme: (theme: AppTheme) => void;
  setUiDesign: (uiDesign: UiDesignMode) => void;
  setDensity: (density: LayoutDensity) => void;
  setReducedMotion: (reduced: boolean) => void;
  setCrossfadeSec: (seconds: number) => void;
  setGaplessPlayback: (enabled: boolean) => void;
  setAutoplaySimilar: (enabled: boolean) => void;
  setNormalizeVolume: (enabled: boolean) => void;
  setDefaultVolume: (volume: number) => void;
  togglePreferredProvider: (providerId: string) => void;
  hydrateCloudPreferences: (row: UserPreferencesRow | null) => void;
  resetPreferences: () => void;
}

const initial = readInitialPreferences();

function extractPersisted(state: PreferencesState): PersistedPreferences {
  return {
    theme: state.theme,
    uiDesign: state.uiDesign,
    density: state.density,
    reducedMotion: state.reducedMotion,
    crossfadeSec: state.crossfadeSec,
    gaplessPlayback: state.gaplessPlayback,
    autoplaySimilar: state.autoplaySimilar,
    normalizeVolume: state.normalizeVolume,
    defaultVolume: state.defaultVolume,
    preferredProviders: state.preferredProviders,
  };
}

function pushCloudPrefs(state: PersistedPreferences): void {
  void syncUserPreferences({
    theme: state.theme,
    autoplay: state.autoplaySimilar,
    defaultVolume: state.defaultVolume,
    preferredProviders: state.preferredProviders,
  });
}

export const usePreferencesStore = create<PreferencesState>((set) => ({
  sessionMode: 'guest',
  ...initial,

  setSessionMode: (sessionMode) => set({ sessionMode }),

  setTheme: (theme) =>
    set((state) => {
      const next = { ...state, theme };
      const persisted = extractPersisted(next);
      savePreferences(persisted);
      pushCloudPrefs(persisted);
      return { theme };
    }),

  setUiDesign: (uiDesign) =>
    set((state) => {
      const next = { ...state, uiDesign };
      savePreferences(extractPersisted(next));
      return { uiDesign };
    }),

  setDensity: (density) =>
    set((state) => {
      const next = { ...state, density };
      savePreferences(extractPersisted(next));
      return { density };
    }),

  setReducedMotion: (reducedMotion) =>
    set((state) => {
      const next = { ...state, reducedMotion };
      savePreferences(extractPersisted(next));
      return { reducedMotion };
    }),

  setCrossfadeSec: (crossfadeSec) =>
    set((state) => {
      const next = { ...state, crossfadeSec };
      savePreferences(extractPersisted(next));
      return { crossfadeSec };
    }),

  setGaplessPlayback: (gaplessPlayback) =>
    set((state) => {
      const next = { ...state, gaplessPlayback };
      savePreferences(extractPersisted(next));
      return { gaplessPlayback };
    }),

  setAutoplaySimilar: (autoplaySimilar) =>
    set((state) => {
      const next = { ...state, autoplaySimilar };
      const persisted = extractPersisted(next);
      savePreferences(persisted);
      pushCloudPrefs(persisted);
      return { autoplaySimilar };
    }),

  setNormalizeVolume: (normalizeVolume) =>
    set((state) => {
      const next = { ...state, normalizeVolume };
      savePreferences(extractPersisted(next));
      return { normalizeVolume };
    }),

  setDefaultVolume: (volume) =>
    set((state) => {
      const clamped = Math.min(1, Math.max(0, volume));
      const next = { ...state, defaultVolume: clamped };
      const persisted = extractPersisted(next);
      savePreferences(persisted);
      pushCloudPrefs(persisted);
      return { defaultVolume: clamped };
    }),

  togglePreferredProvider: (providerId) =>
    set((state) => {
      const exists = state.preferredProviders.includes(providerId);
      // Keep at least one provider enabled
      if (exists && state.preferredProviders.length <= 1) {
        return {};
      }
      const preferredProviders = exists
        ? state.preferredProviders.filter((id) => id !== providerId)
        : [...state.preferredProviders, providerId];
      const next = { ...state, preferredProviders };
      const persisted = extractPersisted(next);
      savePreferences(persisted);
      pushCloudPrefs(persisted);
      return { preferredProviders };
    }),

  hydrateCloudPreferences: (row) => {
    if (!row) return;
    set((state) => {
      const validTheme: AppTheme =
        row.theme === 'dark-obsidian' || row.theme === 'light' || row.theme === 'dark-violet'
          ? row.theme
          : state.theme;
      const rawCloudProviders =
        Array.isArray(row.preferred_providers) && row.preferred_providers.length > 0
          ? row.preferred_providers.filter((id) => id !== 'itunes')
          : state.preferredProviders;
      const hasAnyZeroKeyDiscovery = rawCloudProviders.some(
        (id) => id === 'audius' || id === 'ccmixter' || id === 'internet-archive',
      );
      const preferredProviders = hasAnyZeroKeyDiscovery
        ? rawCloudProviders
        : Array.from(new Set([...rawCloudProviders, ...FREE_ZERO_KEY_PROVIDERS]));
      const defaultVolume =
        typeof row.default_volume === 'number' &&
        row.default_volume >= 0 &&
        row.default_volume <= 1
          ? row.default_volume
          : state.defaultVolume;

      const next: PreferencesState = {
        ...state,
        theme: validTheme,
        autoplaySimilar: Boolean(row.autoplay),
        defaultVolume,
        preferredProviders,
      };
      savePreferences(extractPersisted(next));
      return {
        theme: validTheme,
        autoplaySimilar: Boolean(row.autoplay),
        defaultVolume,
        preferredProviders,
      };
    });
  },

  resetPreferences: () => {
    set(DEFAULT_PREFS);
    savePreferences(DEFAULT_PREFS);
    pushCloudPrefs(DEFAULT_PREFS);
  },
}));
