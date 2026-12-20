import { create } from 'zustand';
import type { AppTheme, UiDesignMode } from '../types/music';
import { configureStorageAdapter, getStorageAdapter, type StorageAdapter } from './storage';
import { syncUserPreferences } from '../../features/favorites/libraryCloudBridge';
import type { UserPreferencesRow } from '../../services/supabase/types';

export type LayoutDensity = 'comfortable' | 'compact';

const STORAGE_KEY = 'unified_music_guest_prefs_v2';
const PROVIDER_DEFAULTS_V4_KEY = 'melodyx_provider_defaults_v4';

export const DEFAULT_PROVIDER_TIMEOUT_MS = 5000;
export const MIN_PROVIDER_TIMEOUT_MS = 1500;
export const MAX_PROVIDER_TIMEOUT_MS = 15_000;

/**
 * Primary fast default providers enabled out of the box.
 */
export const ACTIVE_DEFAULT_PROVIDER_IDS: readonly string[] = [
  'audius',
  'jiosaavn',
];

/**
 * Optional providers kept connected in the registry but disabled by default
 * to keep search fast until a user opts in.
 */
export const OPTIONAL_PROVIDER_IDS: readonly string[] = [
  'internet-archive',
  'openverse',
  'wikimedia',
  'ccmixter',
  'radiobrowser',
  'jamendo',
  'youtube',
  'spotify',
];

export const DEFAULT_PREFERRED_PROVIDERS: readonly string[] = [
  ...ACTIVE_DEFAULT_PROVIDER_IDS,
];

// Previous automatic "everything enabled" defaults used before the v4 optimization.
// Used solely to migrate uncustomized existing users without touching manual selections.
const LEGACY_AUTO_ALL_PROVIDER_IDS = new Set<string>([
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
]);

function clampProviderTimeoutMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_PROVIDER_TIMEOUT_MS;
  }
  return Math.min(Math.max(Math.round(value), MIN_PROVIDER_TIMEOUT_MS), MAX_PROVIDER_TIMEOUT_MS);
}

function isLikelyLegacyAutoDefault(providers: readonly string[]): boolean {
  if (providers.length < 6) return false;
  return providers.every((id) => LEGACY_AUTO_ALL_PROVIDER_IDS.has(id)) &&
    ['audius', 'openverse', 'wikimedia', 'ccmixter', 'radiobrowser'].every((id) =>
      providers.includes(id),
    );
}

function migrateProvidersToV4(
  existing: readonly string[],
  hasCustomProviders?: boolean,
): {
  providers: string[];
  hasCustomProviders: boolean;
  changed: boolean;
} {
  const storage = getStorageAdapter();
  const alreadyMigrated = storage.getItem(PROVIDER_DEFAULTS_V4_KEY) === '1';
  const cleaned = existing.filter(
    (item): item is string =>
      typeof item === 'string' && item !== 'itunes' && item !== 'soundcloud',
  );

  if (alreadyMigrated) {
    return {
      providers: cleaned.length > 0 ? cleaned : [...DEFAULT_PREFERRED_PROVIDERS],
      hasCustomProviders: Boolean(hasCustomProviders),
      changed: cleaned.length !== existing.length,
    };
  }

  storage.setItem(PROVIDER_DEFAULTS_V4_KEY, '1');

  // Preserve explicitly customized selections untouched
  if (hasCustomProviders === true && cleaned.length > 0) {
    return {
      providers: cleaned,
      hasCustomProviders: true,
      changed: cleaned.length !== existing.length,
    };
  }

  // Upgrade uncustomized legacy "all enabled" lists to the fast 2-provider default
  if (cleaned.length === 0 || isLikelyLegacyAutoDefault(cleaned)) {
    return {
      providers: [...DEFAULT_PREFERRED_PROVIDERS],
      hasCustomProviders: false,
      changed: true,
    };
  }

  // Existing user appears to have narrowed/customized their list manually — keep it!
  return {
    providers: cleaned,
    hasCustomProviders: true,
    changed: true,
  };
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
  providerTimeoutMs: number;
  preferredProviders: string[];
  hasCustomProviders: boolean;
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
  providerTimeoutMs: DEFAULT_PROVIDER_TIMEOUT_MS,
  preferredProviders: [...DEFAULT_PREFERRED_PROVIDERS],
  hasCustomProviders: false,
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
        ? parsed.preferredProviders
        : [...DEFAULT_PREFERRED_PROVIDERS];
    const migrated = migrateProvidersToV4(rawProviders, parsed.hasCustomProviders);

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
      providerTimeoutMs: clampProviderTimeoutMs(parsed.providerTimeoutMs),
      preferredProviders: migrated.providers,
      hasCustomProviders: migrated.hasCustomProviders,
    };
    if (migrated.changed) {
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
  setProviderTimeoutMs: (timeoutMs: number) => void;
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
    providerTimeoutMs: state.providerTimeoutMs,
    preferredProviders: state.preferredProviders,
    hasCustomProviders: state.hasCustomProviders,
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

  setProviderTimeoutMs: (timeoutMs) =>
    set((state) => {
      const clamped = clampProviderTimeoutMs(timeoutMs);
      const next = { ...state, providerTimeoutMs: clamped };
      savePreferences(extractPersisted(next));
      return { providerTimeoutMs: clamped };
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
      const next = { ...state, preferredProviders, hasCustomProviders: true };
      const persisted = extractPersisted(next);
      savePreferences(persisted);
      pushCloudPrefs(persisted);
      return { preferredProviders, hasCustomProviders: true };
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
          ? row.preferred_providers.filter(
              (id) => typeof id === 'string' && id !== 'itunes' && id !== 'soundcloud',
            )
          : state.preferredProviders;

      // Respect user's cloud choices directly; only migrate uncustomized legacy auto-all sets
      // if the user hasn't explicitly customized providers locally.
      const preferredProviders =
        !state.hasCustomProviders && isLikelyLegacyAutoDefault(rawCloudProviders)
          ? [...DEFAULT_PREFERRED_PROVIDERS]
          : rawCloudProviders.length > 0
            ? rawCloudProviders
            : [...DEFAULT_PREFERRED_PROVIDERS];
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
