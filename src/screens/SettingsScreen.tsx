import { useEffect, useState } from 'react';
import {
  BarChart3,
  Check,
  Cloud,
  Columns2,
  Download,
  KeyRound,
  LogIn,
  LogOut,
  RefreshCw,
  Shield,
  Trash2,
  User as UserIcon,
  UserPlus,
} from 'lucide-react';
import {
  type AppTheme,
  CLASSIC_STAGE_IDS,
  DESIGN_DIRECTION_IDS,
  DEVELOPMENT_ROADMAP,
  type LayoutDensity,
  THEME_PALETTES,
  UI_DESIGNS,
  useLibraryStore,
  useNavigationStore,
  usePreferencesStore,
} from '../core';
import { useAuthStore } from '../features/authentication/authStore';
import { SourceManagementSection } from '../features/sources/SourceManagementSection';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';
import {
  buildPersonalDataExportJson,
  syncPersonalizationSettingsToCloud,
} from '../services/supabase/personalizationDb';

const THEME_KEYS: readonly AppTheme[] = ['dark-violet', 'dark-obsidian', 'light'];
const GENRE_OPTIONS = [
  'Electronic',
  'Ambient',
  'Lo-Fi',
  'Jazz',
  'Synthwave',
  'Indie',
  'Classical',
  'Acoustic',
] as const;

export function SettingsScreen() {
  const uiDesign = usePreferencesStore((s) => s.uiDesign);
  const theme = usePreferencesStore((s) => s.theme);
  const density = usePreferencesStore((s) => s.density);
  const reducedMotion = usePreferencesStore((s) => s.reducedMotion);
  const crossfadeSec = usePreferencesStore((s) => s.crossfadeSec);
  const gaplessPlayback = usePreferencesStore((s) => s.gaplessPlayback);
  const autoplaySimilar = usePreferencesStore((s) => s.autoplaySimilar);
  const normalizeVolume = usePreferencesStore((s) => s.normalizeVolume);

  const [isCompareAllOpen, setIsCompareAllOpen] = useState(false);

  const setUiDesign = usePreferencesStore((s) => s.setUiDesign);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const setDensity = usePreferencesStore((s) => s.setDensity);
  const setReducedMotion = usePreferencesStore((s) => s.setReducedMotion);
  const setCrossfadeSec = usePreferencesStore((s) => s.setCrossfadeSec);
  const setGaplessPlayback = usePreferencesStore((s) => s.setGaplessPlayback);
  const setAutoplaySimilar = usePreferencesStore((s) => s.setAutoplaySimilar);
  const setNormalizeVolume = usePreferencesStore((s) => s.setNormalizeVolume);
  const resetPreferences = usePreferencesStore((s) => s.resetPreferences);

  // Keyboard shortcuts 1–6 while viewing Settings to quickly preview the 6 Design Directions
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const idx = Number.parseInt(event.key, 10) - 1;
      if (idx >= 0 && idx < DESIGN_DIRECTION_IDS.length) {
        setUiDesign(DESIGN_DIRECTION_IDS[idx]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setUiDesign]);

  const navigate = useNavigationStore((s) => s.navigate);
  const openProfile = useNavigationStore((s) => s.openProfile);
  const authMode = useAuthStore((s) => s.mode);
  const isSupabaseConfigured = useAuthStore((s) => s.isConfigured);
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const lastSyncedAt = useAuthStore((s) => s.lastSyncedAt);
  const pendingSyncCount = useAuthStore((s) => s.pendingSyncCount);
  const syncError = useAuthStore((s) => s.syncError);
  const authBusy = useAuthStore((s) => s.isBusy);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const syncNow = useAuthStore((s) => s.syncNow);
  const logout = useAuthStore((s) => s.logout);

  const recommendationsEnabled = usePersonalizationStore((s) => s.recommendationsEnabled);
  const listeningHistoryEnabled = usePersonalizationStore((s) => s.listeningHistoryEnabled);
  const playbackSyncEnabled = usePersonalizationStore((s) => s.playbackSyncEnabled);
  const preferredGenres = usePersonalizationStore((s) => s.preferredGenres);
  const dismissedTrackIds = usePersonalizationStore((s) => s.dismissedTrackIds);
  const setRecommendationsEnabled = usePersonalizationStore((s) => s.setRecommendationsEnabled);
  const setListeningHistoryEnabled = usePersonalizationStore((s) => s.setListeningHistoryEnabled);
  const setPlaybackSyncEnabled = usePersonalizationStore((s) => s.setPlaybackSyncEnabled);
  const togglePreferredGenre = usePersonalizationStore((s) => s.togglePreferredGenre);
  const resetDismissedRecommendations = usePersonalizationStore(
    (s) => s.resetDismissedRecommendations,
  );
  const clearListeningHistory = useLibraryStore((s) => s.clearListeningHistory);

  const syncPersonalizationIfSignedIn = () => {
    if (!user?.id) return;
    const p = usePersonalizationStore.getState();
    void syncPersonalizationSettingsToCloud(user.id, {
      recommendationsEnabled: p.recommendationsEnabled,
      listeningHistoryEnabled: p.listeningHistoryEnabled,
      playbackSyncEnabled: p.playbackSyncEnabled,
      preferredGenres: p.preferredGenres,
      equalizer: p.equalizer,
    });
  };

  const handleExportPersonalData = () => {
    const p = usePersonalizationStore.getState();
    const lib = useLibraryStore.getState();
    const json = buildPersonalDataExportJson({
      personalization: {
        recommendationsEnabled: p.recommendationsEnabled,
        listeningHistoryEnabled: p.listeningHistoryEnabled,
        playbackSyncEnabled: p.playbackSyncEnabled,
        preferredGenres: p.preferredGenres,
        dismissedTrackIds: p.dismissedTrackIds,
        equalizer: p.equalizer,
        smartPlaylists: p.smartPlaylists,
        deviceId: p.deviceId,
        deviceName: p.deviceName,
        deviceSessions: p.deviceSessions,
        discoveredTracks: p.discoveredTracks,
      },
      library: {
        favoriteTrackIds: lib.favoriteTrackIds,
        savedAlbumIds: lib.savedAlbumIds,
        followedArtistIds: lib.followedArtistIds,
        userPlaylists: lib.userPlaylists,
        listeningHistory: lib.listeningHistory,
        playbackEvents: lib.playbackEvents,
        recentSearches: lib.recentSearches,
      },
    });
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'unified-music-personal-data.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const densityOptions: readonly { id: LayoutDensity; label: string }[] = [
    { id: 'comfortable', label: 'Comfortable' },
    { id: 'compact', label: 'Compact' },
  ];

  const renderToggle = (
    checked: boolean,
    onToggle: () => void,
    label: string,
  ) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
        checked
          ? 'border-[var(--accent)] bg-[var(--accent)]'
          : 'border-[var(--border-strong)] bg-[var(--bg-surface-elevated)]'
      }`}
    >
      <span
        className={`inline-block h-5 w-5 rounded-full transition-transform ${
          checked
            ? 'translate-x-6 bg-[var(--accent-ink)]'
            : 'translate-x-1 bg-[var(--text-muted)]'
        }`}
      />
    </button>
  );

  return (
    <div className="space-y-10 max-w-4xl">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-subtle)] pb-6">
        <div>
          <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
            Settings
          </h1>
          <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
            Customize appearance, playback behavior, and inspect connected music discovery sources.
          </p>
        </div>
        <button
          type="button"
          onClick={resetPreferences}
          className="text-[13px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors whitespace-nowrap"
        >
          Reset Defaults
        </button>
      </header>

      {/* Design Directions Explorer (6 Themes + Side-by-Side Comparison + Classic Stage Presets) */}
      <section aria-labelledby="settings-appearance-heading" className="space-y-6">
        <div className="space-y-3.5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2
                id="settings-appearance-heading"
                className="font-display text-[18px] sm:text-[20px] font-semibold text-[var(--text-primary)]"
              >
                Design Directions
              </h2>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Choose from six complete typographic and visual systems, or press keys 1–6 to switch live.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-[12px] font-medium text-[var(--accent-text)]">
                Active: {UI_DESIGNS[uiDesign].label}
              </span>
              <button
                type="button"
                onClick={() => setIsCompareAllOpen((open) => !open)}
                aria-pressed={isCompareAllOpen}
                className="design-control inline-flex h-9 items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] whitespace-nowrap shrink-0"
              >
                <Columns2 className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                <span>{isCompareAllOpen ? 'Single Grid View' : 'Compare All 6 Side-by-Side'}</span>
              </button>
            </div>
          </div>

          {/* Interactive 6-Design Grid OR Expanded Side-by-Side Comparison Matrix */}
          {isCompareAllOpen ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {DESIGN_DIRECTION_IDS.map((key) => {
                const design = UI_DESIGNS[key];
                const selected = uiDesign === key;
                return (
                  <button
                    key={key}
                    type="button"
                    data-design={key}
                    onClick={() => setUiDesign(key)}
                    aria-pressed={selected}
                    className={`design-preview-scope group flex flex-col justify-between gap-4 border p-4 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                      selected
                        ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/40'
                        : 'border-[var(--border-subtle)] hover:border-[var(--accent)]'
                    }`}
                    style={{ borderRadius: `${Math.max(4, design.cardRadiusPx)}px` }}
                  >
                    {key === 'lucidbloom' && (
                      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                        <div className="absolute -left-6 -top-6 h-24 w-24 rounded-full bg-fuchsia-600/30 blur-xl" />
                        <div className="absolute -bottom-6 -right-6 h-24 w-24 rounded-full bg-cyan-500/25 blur-xl" />
                      </div>
                    )}

                    <div className="relative z-10 space-y-3 w-full">
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                        <div className="min-w-0">
                          <span className="block text-[10px] tracking-[0.06em] text-[var(--text-muted)]">
                            Option 0{design.number}
                          </span>
                          <p className="font-display text-[17px] leading-tight text-[var(--text-primary)] truncate">
                            {design.label} — {design.tagline}
                          </p>
                        </div>
                        <span className="design-btn-primary px-2.5 py-1 text-[11px] shrink-0">
                          {selected ? 'Active' : 'Apply'}
                        </span>
                      </div>

                      <div
                        className="design-card p-3 space-y-2"
                        style={{
                          backgroundImage:
                            key === 'aether'
                              ? 'conic-gradient(from 140deg at 75% 30%, rgba(240,171,252,0.22), rgba(56,189,248,0.22), rgba(250,204,21,0.14))'
                              : key === 'lucidbloom'
                                ? 'radial-gradient(circle at 20% 20%, rgba(236,72,153,0.28), transparent 55%)'
                                : undefined,
                        }}
                      >
                        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                          <span>Featured Release</span>
                          <span className="font-mono-tabular">3:42</span>
                        </div>
                        <p className="font-display text-[16px] leading-snug text-[var(--text-primary)]">
                          Midnight Horizon
                        </p>
                        <p className="text-[11px] leading-snug text-[var(--text-secondary)] line-clamp-2">
                          {design.description}
                        </p>
                        <div className="pt-1 flex items-center gap-2">
                          <span className="design-btn-primary px-2.5 py-1 text-[10px] inline-block">
                            Play Now
                          </span>
                          <span className="design-control border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1 text-[10px] text-[var(--text-primary)]">
                            Library
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div className="design-card p-2">
                          <p className="text-[11px] font-medium text-[var(--text-primary)] truncate">
                            Solar Drift
                          </p>
                          <p className="text-[10px] text-[var(--text-muted)] truncate">
                            Ambient · 4:10
                          </p>
                        </div>
                        <div className="design-card p-2">
                          <p className="text-[11px] font-medium text-[var(--text-primary)] truncate">
                            Velvet Pulse
                          </p>
                          <p className="text-[10px] text-[var(--text-muted)] truncate">
                            Electronic · 3:28
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="relative z-10 flex w-full items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[10px] text-[var(--text-muted)]">
                      <span className="truncate">{design.fontsLabel}</span>
                      <span className="shrink-0 ml-2">{design.radiusLabel}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {DESIGN_DIRECTION_IDS.map((key) => {
                const design = UI_DESIGNS[key];
                const selected = uiDesign === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setUiDesign(key)}
                    aria-pressed={selected}
                    className={`design-card group flex flex-col justify-between p-3.5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/40'
                        : 'hover:border-[var(--border-strong)] hover:bg-[var(--surface-card-elevated)]'
                    }`}
                  >
                    <div className="w-full">
                      {/* Live Scoped Mini Preview Stage using each Design's real CSS tokens */}
                      <div
                        aria-hidden="true"
                        data-design={key}
                        className="design-preview-scope relative h-24 w-full border border-[var(--border-subtle)] p-2.5 flex flex-col justify-between"
                        style={{ borderRadius: `${Math.max(2, Math.min(14, design.cardRadiusPx))}px` }}
                      >
                        {key === 'lucidbloom' && (
                          <div className="pointer-events-none absolute inset-0 overflow-hidden">
                            <div className="absolute -left-3 -top-3 h-14 w-14 rounded-full bg-fuchsia-500/35 blur-md" />
                            <div className="absolute -bottom-3 -right-3 h-14 w-14 rounded-full bg-cyan-400/30 blur-md" />
                          </div>
                        )}

                        <div className="relative z-10 flex items-center justify-between gap-2">
                          <span className="font-mono-tabular text-[10px] text-[var(--text-muted)]">
                            0{design.number}
                          </span>
                          <div className="flex items-center gap-1">
                            {design.swatches.map((hex) => (
                              <span
                                key={hex}
                                className="h-2.5 w-2.5 rounded-full border border-white/20"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                        </div>

                        <div className="relative z-10 design-card px-2.5 py-1.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-display text-[13px] leading-tight text-[var(--text-primary)] truncate">
                              {design.label}
                            </p>
                            <p className="text-[10px] text-[var(--text-secondary)] truncate">
                              {design.tagline}
                            </p>
                          </div>
                          <span className="design-btn-primary px-2 py-0.5 text-[10px] shrink-0">
                            Play
                          </span>
                        </div>
                      </div>

                      <div className="mt-3 flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-display text-[15px] text-[var(--text-primary)] truncate">
                            {design.number}. {design.label}
                          </p>
                          <p className="text-[11px] text-[var(--accent-text)]">
                            {design.tagline}
                            {design.badge ? ` · ${design.badge}` : ''}
                          </p>
                        </div>
                        {selected && (
                          <Check className="h-4 w-4 shrink-0 text-[var(--accent-text)] mt-0.5" />
                        )}
                      </div>

                      <p className="mt-2 text-[12px] leading-snug text-[var(--text-secondary)]">
                        {design.description}
                      </p>
                    </div>

                    <div className="mt-3 flex w-full items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[11px] text-[var(--text-muted)]">
                      <span className="truncate">{design.fontsLabel}</span>
                      <span className="shrink-0 ml-2">{design.radiusLabel}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Classic Studio Stage Modes & Color Palettes */}
        <div className="space-y-3 pt-2">
          <div>
            <h3 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
              Studio Stage Layouts &amp; Custom Color Palettes
            </h3>
            <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
              Pair one of the three Studio Stage layouts with any Color Palette below.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {CLASSIC_STAGE_IDS.map((key) => {
              const design = UI_DESIGNS[key];
              const selected = uiDesign === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setUiDesign(key)}
                  aria-pressed={selected}
                  className={`design-card flex items-start justify-between gap-2 p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'hover:border-[var(--border-strong)] hover:bg-[var(--surface-card-elevated)]'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="font-display text-[14px] font-semibold text-[var(--text-primary)]">
                      {design.label}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--accent-text)]">
                      {design.tagline}
                    </p>
                    <p className="mt-1.5 text-[12px] leading-snug text-[var(--text-secondary)]">
                      {design.description}
                    </p>
                  </div>
                  {selected && <Check className="h-4 w-4 shrink-0 text-[var(--accent-text)] mt-0.5" />}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {THEME_KEYS.map((key) => {
              const palette = THEME_PALETTES[key];
              const usesCustomPalette = !UI_DESIGNS[uiDesign].usesCuratedPalette;
              const selected = usesCustomPalette && theme === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setTheme(key);
                    if (UI_DESIGNS[uiDesign].usesCuratedPalette) {
                      setUiDesign('studio-stage');
                    }
                  }}
                  aria-pressed={selected}
                  className={`design-card flex flex-col justify-between p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'hover:border-[var(--border-strong)] hover:bg-[var(--surface-card-elevated)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-5 w-5 rounded-full border border-white/15"
                        style={{ backgroundColor: palette.canvas }}
                      />
                      <span
                        className="h-5 w-5 rounded-full border border-white/15"
                        style={{ backgroundColor: palette.surface }}
                      />
                      <span
                        className="h-5 w-5 rounded-full border border-white/15"
                        style={{ backgroundColor: palette.accent }}
                      />
                    </div>
                    {selected && <Check className="h-4 w-4 text-[var(--accent-text)]" />}
                  </div>
                  <div className="mt-3.5">
                    <p className="font-display text-[14px] font-semibold text-[var(--text-primary)]">
                      {palette.label}
                    </p>
                    <p className="mt-1 text-[12px] leading-snug text-[var(--text-secondary)]">
                      {palette.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="design-card divide-y divide-[var(--border-subtle)]">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Layout Density
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Control card and track-list spacing across screens.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1 self-start sm:self-auto">
              {densityOptions.map((opt) => {
                const active = density === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDensity(opt.id)}
                    aria-pressed={active}
                    className={`h-8 rounded-lg px-3 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Reduced Motion
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Minimize transitions and scroll animations.
              </p>
            </div>
            {renderToggle(
              reducedMotion,
              () => setReducedMotion(!reducedMotion),
              'Toggle reduced motion',
            )}
          </div>
        </div>
      </section>

      {/* Playback Preferences */}
      <section aria-labelledby="settings-playback-heading" className="space-y-4">
        <h2
          id="settings-playback-heading"
          className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
        >
          Playback Preferences
        </h2>
        <div className="design-card divide-y divide-[var(--border-subtle)]">
          <div className="p-5 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-[14px] font-medium text-[var(--text-primary)]">
                  Crossfade Duration
                </p>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  Smoothly blend consecutive tracks where supported by the audio engine.
                </p>
              </div>
              <span className="font-mono-tabular text-[13px] font-medium text-[var(--accent-text)]">
                {crossfadeSec === 0 ? 'Off' : `${crossfadeSec}s`}
              </span>
            </div>
            <input
              type="range"
              aria-label="Crossfade duration in seconds"
              min={0}
              max={12}
              step={1}
              value={crossfadeSec}
              onChange={(e) => setCrossfadeSec(Number(e.target.value))}
              className="obsidian-slider h-4 w-full"
              style={{
                backgroundImage: `linear-gradient(to right, var(--slider-fill) ${(crossfadeSec / 12) * 100}%, var(--slider-track) ${(crossfadeSec / 12) * 100}%)`,
                backgroundSize: '100% 4px',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Gapless Playback
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Eliminate silence between consecutive tracks where supported by the provider.
              </p>
            </div>
            {renderToggle(
              gaplessPlayback,
              () => setGaplessPlayback(!gaplessPlayback),
              'Toggle gapless playback',
            )}
          </div>

          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Normalize Volume
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Keep loudness consistent when switching between different music sources.
              </p>
            </div>
            {renderToggle(
              normalizeVolume,
              () => setNormalizeVolume(!normalizeVolume),
              'Toggle volume normalization',
            )}
          </div>

          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Autoplay Similar Tracks
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Continue playing related music after your queue ends.
              </p>
            </div>
            {renderToggle(
              autoplaySimilar,
              () => setAutoplaySimilar(!autoplaySimilar),
              'Toggle autoplay similar tracks',
            )}
          </div>
        </div>
      </section>

      {/* Account & Cloud Sync (Phase 5 Supabase Auth) */}
      <section aria-labelledby="settings-account-heading" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2
            id="settings-account-heading"
            className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
          >
            Account &amp; Cloud Sync
          </h2>
          <span className="text-[12px] text-[var(--text-muted)]">
            {authMode === 'authenticated'
              ? `Cloud sync: ${syncStatus}`
              : isSupabaseConfigured
                ? 'Supabase Ready · Guest Mode'
                : 'Guest Mode · Local Storage'}
          </span>
        </div>

        <div className="design-card p-5 space-y-4">
          {authMode === 'authenticated' && user ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)]">
                    {profile?.avatar_url ? (
                      <img
                        src={profile.avatar_url}
                        alt={profile.display_name || 'User avatar'}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <UserIcon className="h-5 w-5 text-[var(--text-muted)]" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                      {profile?.display_name || user.email?.split('@')[0] || 'Account'}
                    </p>
                    <p className="truncate text-[12px] text-[var(--text-secondary)]">
                      {profile?.username ? `@${profile.username} · ` : ''}
                      {user.email}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={openProfile}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-[12px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    <UserIcon className="h-3.5 w-3.5" />
                    <span>Edit Profile</span>
                  </button>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void syncNow()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                    />
                    <span>Sync Now</span>
                  </button>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void logout()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EF4444]/30 bg-[#DC2626]/10 px-3.5 text-[12px] font-medium text-[#FCA5A5] hover:bg-[#DC2626]/20 disabled:opacity-50"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-[12px] text-[var(--text-secondary)]">
                <div className="flex items-center gap-2">
                  <Cloud className="h-4 w-4 text-[var(--accent-text)]" />
                  <span>
                    Playlists, favorites, saved albums, followed artists, history, and theme sync
                    with Supabase.
                    {pendingSyncCount > 0 ? ` (${pendingSyncCount} pending offline)` : ''}
                  </span>
                </div>
                {lastSyncedAt && (
                  <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    Last synced{' '}
                    {new Date(lastSyncedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                )}
              </div>

              {syncError && (
                <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">
                  {syncError}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-[15px] font-medium text-[var(--text-primary)]">
                  Guest Mode · Local Persistence Active
                </p>
                <span className="text-[12px] text-[var(--text-muted)]">
                  {isSupabaseConfigured
                    ? 'Sign in to enable cloud sync'
                    : 'Configure Supabase in .env for cloud accounts'}
                </span>
              </div>
              <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                You can browse, stream, and manage playlists locally without an account. Create a
                Supabase account anytime to sync your library across Web and Android — your local
                playlists and favorites can be imported safely without overwriting cloud data.
              </p>
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => openAuthModal('login')}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                >
                  <LogIn className="h-4 w-4" />
                  <span>Sign In</span>
                </button>
                <button
                  type="button"
                  onClick={() => openAuthModal('register')}
                  className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>Create Account</span>
                </button>
                <button
                  type="button"
                  onClick={() => openAuthModal('reset')}
                  className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Reset Password</span>
                </button>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Privacy & Personalization Controls (Phase 8) */}
      <section aria-labelledby="settings-privacy-heading" className="space-y-4">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-[var(--accent-text)]" />
          <h2
            id="settings-privacy-heading"
            className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
          >
            Privacy &amp; Personalization
          </h2>
        </div>

        <div className="design-card divide-y divide-[var(--border-subtle)]">
          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Personalized Recommendations
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Use your local favorites, playlists, and listening history to explain and surface tailored music. Never shared with third parties.
              </p>
            </div>
            {renderToggle(
              recommendationsEnabled,
              () => {
                setRecommendationsEnabled(!recommendationsEnabled);
                syncPersonalizationIfSignedIn();
              },
              'Toggle personalized recommendations',
            )}
          </div>

          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Listening History Tracking
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Record genuine plays (≥30s) for Recently Played, Smart Playlists, and Listening Statistics.
              </p>
            </div>
            {renderToggle(
              listeningHistoryEnabled,
              () => {
                setListeningHistoryEnabled(!listeningHistoryEnabled);
                syncPersonalizationIfSignedIn();
              },
              'Toggle listening history tracking',
            )}
          </div>

          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Cross-Device Playback Continuity
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Sync active track timestamp and queue snapshot across your devices (restores manually without auto-playing).
              </p>
            </div>
            {renderToggle(
              playbackSyncEnabled,
              () => {
                setPlaybackSyncEnabled(!playbackSyncEnabled);
                syncPersonalizationIfSignedIn();
              },
              'Toggle cross-device playback continuity',
            )}
          </div>

          <div className="p-5 space-y-3">
            <div>
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                Preferred Genres
              </p>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Select genres you want prioritized in recommendations.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {GENRE_OPTIONS.map((genre) => {
                const active = preferredGenres.includes(genre);
                return (
                  <button
                    key={genre}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      togglePreferredGenre(genre);
                      syncPersonalizationIfSignedIn();
                    }}
                    className={`rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {genre}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-5 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleExportPersonalData}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              <Download className="h-4 w-4" />
              <span>Export Personal Data (JSON)</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('stats')}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            >
              <BarChart3 className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              <span>Listening Stats</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('downloads')}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            >
              <Download className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              <span>Manage Downloads</span>
            </button>
            {dismissedTrackIds.length > 0 && (
              <button
                type="button"
                onClick={resetDismissedRecommendations}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Reset Dismissed ({dismissedTrackIds.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={clearListeningHistory}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 text-[12px] font-medium text-rose-200 hover:bg-rose-500/20"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear Listening History</span>
            </button>
          </div>
        </div>
      </section>

      {/* Phase 6 Dedicated Music Sources Management Section */}
      <SourceManagementSection />

      {/* About & Version Info */}
      <section aria-labelledby="settings-about-heading" className="space-y-4">
        <h2
          id="settings-about-heading"
          className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
        >
          About Unified Music
        </h2>
        <div className="design-card p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-b border-[var(--border-subtle)] pb-4">
            <div>
              <p className="text-[12px] text-[var(--text-muted)]">Version</p>
              <p className="mt-0.5 font-mono-tabular text-[14px] font-medium text-[var(--text-primary)]">
                1.1.1 (Phase 8.1)
              </p>
            </div>
            <div>
              <p className="text-[12px] text-[var(--text-muted)]">Architecture</p>
              <p className="mt-0.5 text-[14px] font-medium text-[var(--text-primary)]">
                React + Express + Supabase
              </p>
            </div>
            <div>
              <p className="text-[12px] text-[var(--text-muted)]">Library Storage</p>
              <p className="mt-0.5 text-[14px] font-medium text-[var(--text-primary)]">
                {authMode === 'authenticated' ? 'Supabase Cloud + Local Cache' : 'Guest Mode (Local)'}
              </p>
            </div>
          </div>

          <ol className="divide-y divide-[var(--border-subtle)]">
            {DEVELOPMENT_ROADMAP.map((item) => (
              <li
                key={item.phase}
                className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between py-2.5"
              >
                <p className="text-[13px] font-medium text-[var(--text-primary)]">
                  <span className="font-mono-tabular text-[var(--text-muted)] mr-2">
                    0{item.phase}.
                  </span>
                  {item.title}
                </p>
                <span
                  className={`text-[12px] font-medium whitespace-nowrap shrink-0 ${
                    item.status === 'completed'
                      ? 'text-[var(--accent-text)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {item.status === 'completed' ? 'Completed' : 'Pending'}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </div>
  );
}
