import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  KeyRound,
  RefreshCw,
  Scale,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  ACTIVE_DEFAULT_PROVIDER_IDS,
  usePreferencesStore,
} from '../../core';
import {
  formatIntegrationStatusLabel,
  formatLifecycleStatusLabel,
  ProviderBadge,
} from '../../components/music/ProviderBadge';
import { useAuthStore } from '../authentication/authStore';
import { SpotifyConnectCard } from '../spotify/SpotifyConnectCard';
import {
  clearClientSearchCache,
  musicApiClient,
} from '../../services/music/client/MusicApiClient';
import type {
  MusicProviderId,
  MusicProviderInfo,
  ProviderHealthSnapshot,
  UnavailableProviderRecord,
} from '../../services/music/core/types';

const ACTIVE_PROVIDER_SET = new Set<string>(ACTIVE_DEFAULT_PROVIDER_IDS);

const ACTIVE_ORDER: Record<string, number> = {
  audius: 0,
  jiosaavn: 1,
  soundcloud: 2,
};

const OPTIONAL_ORDER: Record<string, number> = {
  'internet-archive': 0,
  openverse: 1,
  wikimedia: 2,
  ccmixter: 3,
  radiobrowser: 4,
  jamendo: 5,
  youtube: 6,
  spotify: 7,
};

const OPTIONAL_PROVIDER_SUMMARIES: Record<string, string> = {
  'internet-archive': 'Vast public-domain library of live concerts, vintage records, and open audio.',
  openverse: 'Searchable catalog of Creative Commons music and openly licensed audio files.',
  wikimedia: 'Free classical performances, historical recordings, and public-domain audio.',
  ccmixter: 'Independent remixes, loops, and vocals shared under Creative Commons licenses.',
  radiobrowser: 'Live internet radio stations from around the world across every genre.',
  jamendo: 'Independent artists offering full-length free streaming tracks.',
  youtube: 'Broad video-music catalog played via the official YouTube embedded player.',
  spotify: 'Catalog metadata, audio features, and playlist import integration.',
};

const TIMEOUT_OPTIONS: readonly { label: string; value: number }[] = [
  { label: 'Fast (3s)', value: 3000 },
  { label: 'Balanced (5s)', value: 5000 },
  { label: 'Patient (8s)', value: 8000 },
  { label: 'Extended (12s)', value: 12000 },
];

function toPreferenceProviderKey(providerId: MusicProviderId): string {
  return providerId === 'archive' ? 'internet-archive' : providerId;
}

function formatHealthBadge(
  provider: MusicProviderInfo,
  health?: ProviderHealthSnapshot,
): { label: string; className: string } {
  if (provider.isMock) {
    return {
      label: 'Local Demo',
      className: 'text-[var(--text-secondary)]',
    };
  }
  if (!provider.configured) {
    return {
      label: 'Requires API Credentials',
      className: 'text-amber-300',
    };
  }

  const status = health?.availabilityStatus ?? provider.health?.availabilityStatus ?? 'unknown';
  const lastMs = health?.lastLatencyMs ?? provider.health?.lastLatencyMs ?? null;
  const avgMs = health?.avgLatencyMs ?? provider.health?.avgLatencyMs ?? null;
  const latencySuffix =
    lastMs != null
      ? avgMs != null && avgMs !== lastMs
        ? ` · ${lastMs}ms (avg ${avgMs}ms)`
        : ` · ${lastMs}ms`
      : '';

  switch (status) {
    case 'healthy':
      return {
        label: `Healthy${latencySuffix}`,
        className: 'text-emerald-400',
      };
    case 'rate-limited':
      return {
        label: `Rate-Limited (Cooling Down)${latencySuffix}`,
        className: 'text-amber-300',
      };
    case 'degraded':
      return {
        label: `Degraded${latencySuffix}`,
        className: 'text-amber-300',
      };
    case 'unavailable':
      return {
        label: `Temporarily Unavailable${latencySuffix}`,
        className: 'text-rose-300',
      };
    default: {
      const baseLabel = provider.lifecycleStatus
        ? formatLifecycleStatusLabel(provider.lifecycleStatus)
        : formatIntegrationStatusLabel(provider.integrationStatus);
      return {
        label: lastMs != null ? `${baseLabel}${latencySuffix}` : `${baseLabel} · Not yet measured`,
        className: 'text-[var(--text-secondary)]',
      };
    }
  }
}

interface ProviderCardProps {
  provider: MusicProviderInfo;
  prefKey: string;
  userEnabled: boolean;
  isOnlyEnabled: boolean;
  liveHealth?: ProviderHealthSnapshot;
  shortDescription?: string;
  onToggle: (prefKey: string) => void;
}

function ProviderCard({
  provider,
  prefKey,
  userEnabled,
  isOnlyEnabled,
  liveHealth,
  shortDescription,
  onToggle,
}: ProviderCardProps) {
  const healthUi = formatHealthBadge(provider, liveHealth);

  const supportedScopes = [
    provider.capabilities.searchTracks ? 'Tracks' : null,
    provider.capabilities.searchAlbums ? 'Albums' : null,
    provider.capabilities.searchArtists ? 'Artists' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const playbackModeLabel = provider.isMock
    ? 'Simulated Demo'
    : provider.capabilities.directAudioMetadata && provider.capabilities.officialEmbed
      ? 'Direct Audio + Official Embed'
      : provider.capabilities.directAudioMetadata
        ? 'Authorized Direct Audio'
        : provider.capabilities.officialEmbed
          ? 'Official Embed Only'
          : 'External Link';

  const descriptionText = shortDescription ?? provider.description;

  return (
    <div className="p-5 space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[15px] font-semibold text-[var(--text-primary)]">
              {provider.displayName}
            </p>
            <ProviderBadge providerId={provider.id} compact />
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-medium ${healthUi.className}`}
            >
              {provider.configured && !provider.isMock ? (
                <CheckCircle2 className="h-3 w-3 shrink-0" />
              ) : provider.isMock ? (
                <Info className="h-3 w-3 shrink-0" />
              ) : (
                <KeyRound className="h-3 w-3 shrink-0" />
              )}
              <span>{healthUi.label}</span>
            </span>
          </div>
          <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
            {descriptionText}
          </p>
        </div>

        {!provider.isMock && (
          <div className="flex items-center gap-2.5 shrink-0">
            <span className="text-[11px] text-[var(--text-muted)]">
              {userEnabled ? 'ON' : 'OFF'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={userEnabled}
              aria-label={`Toggle ${provider.displayName} in unified search`}
              disabled={userEnabled && isOnlyEnabled}
              title={
                userEnabled && isOnlyEnabled
                  ? 'At least one provider must stay enabled'
                  : undefined
              }
              onClick={() => onToggle(prefKey)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 disabled:opacity-60 disabled:cursor-not-allowed ${
                userEnabled
                  ? 'border-[var(--accent)] bg-[var(--accent)]'
                  : 'border-[var(--border-strong)] bg-[var(--bg-surface-elevated)]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full transition-transform ${
                  userEnabled
                    ? 'translate-x-5 bg-[var(--accent-ink)]'
                    : 'translate-x-1 bg-[var(--text-muted)]'
                }`}
              />
            </button>
          </div>
        )}
      </div>

      {/* Capabilities, Auth & Docs */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--text-muted)]">
        {supportedScopes && <span>Search: {supportedScopes}</span>}
        <span>Playback: {playbackModeLabel}</span>
        {provider.requiredEnvVars.length > 0 ? (
          <span className="font-mono-tabular text-amber-300/90">
            Required env: {provider.requiredEnvVars.join(', ')}
          </span>
        ) : (
          <span className="text-emerald-400/90">No API key required</span>
        )}
        {provider.optionalEnvVars && provider.optionalEnvVars.length > 0 && (
          <span className="font-mono-tabular">
            Optional env: {provider.optionalEnvVars.join(', ')}
          </span>
        )}
        {provider.officialDocsUrl && (
          <a
            href={provider.officialDocsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
          >
            <span>Official Docs</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      {/* Licensing & Attribution Details */}
      {provider.licensingSummary && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 space-y-1 text-[12px]">
          <div className="flex items-start gap-2 text-[var(--text-secondary)]">
            <Scale className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--accent-text)]" />
            <span>{provider.licensingSummary}</span>
          </div>
          {provider.rateLimitSummary && (
            <div className="flex items-start gap-2 text-[11px] text-[var(--text-muted)]">
              <Activity className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              <span>{provider.rateLimitSummary}</span>
            </div>
          )}
          {liveHealth?.lastErrorMessage && (
            <div className="flex items-start gap-2 text-[11px] text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              <span>Last notice: {liveHealth.lastErrorMessage}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SourceManagementSection() {
  const preferredProviders = usePreferencesStore((s) => s.preferredProviders);
  const togglePreferredProvider = usePreferencesStore((s) => s.togglePreferredProvider);
  const providerTimeoutMs = usePreferencesStore((s) => s.providerTimeoutMs);
  const setProviderTimeoutMs = usePreferencesStore((s) => s.setProviderTimeoutMs);
  const authMode = useAuthStore((s) => s.mode);

  const [providers, setProviders] = useState<readonly MusicProviderInfo[]>([]);
  const [unavailableProviders, setUnavailableProviders] = useState<
    readonly UnavailableProviderRecord[]
  >([]);
  const [healthMap, setHealthMap] = useState<Record<string, ProviderHealthSnapshot>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadSources = useCallback(async (signal?: AbortSignal) => {
    try {
      const [providersRes, healthRes] = await Promise.all([
        musicApiClient.getProviders(signal),
        musicApiClient.getProviderHealth(signal).catch(() => null),
      ]);
      if (signal?.aborted) return;

      setProviders(providersRes.providers);
      setUnavailableProviders(providersRes.unavailableProviders);

      if (healthRes?.health) {
        const nextMap: Record<string, ProviderHealthSnapshot> = {};
        for (const item of healthRes.health) {
          nextMap[item.providerId] = item;
        }
        setHealthMap(nextMap);
      }
    } catch {
      // Ignore abort / network errors on initial load
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadSources(controller.signal);
    return () => controller.abort();
  }, [loadSources]);

  const handleRefresh = () => {
    setRefreshing(true);
    void loadSources();
  };

  const handleToggleProvider = (prefKey: string) => {
    togglePreferredProvider(prefKey);
    // Clear cached client searches so enabling/disabling immediately changes search results
    clearClientSearchCache();
  };

  const realProviders = useMemo(
    () => providers.filter((provider) => !provider.isMock),
    [providers],
  );

  const activeProviders = useMemo(
    () =>
      realProviders
        .filter((provider) => ACTIVE_PROVIDER_SET.has(toPreferenceProviderKey(provider.id)))
        .sort(
          (a, b) =>
            (ACTIVE_ORDER[toPreferenceProviderKey(a.id)] ?? 99) -
            (ACTIVE_ORDER[toPreferenceProviderKey(b.id)] ?? 99),
        ),
    [realProviders],
  );

  const optionalProviders = useMemo(
    () =>
      realProviders
        .filter((provider) => !ACTIVE_PROVIDER_SET.has(toPreferenceProviderKey(provider.id)))
        .sort(
          (a, b) =>
            (OPTIONAL_ORDER[toPreferenceProviderKey(a.id)] ?? 99) -
            (OPTIONAL_ORDER[toPreferenceProviderKey(b.id)] ?? 99),
        ),
    [realProviders],
  );

  return (
    <section aria-labelledby="settings-source-management-heading" className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id="settings-source-management-heading"
            className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
          >
            Music Providers
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            Manage active streaming sources, enable optional catalogs, and monitor real measured response times.{' '}
            {authMode === 'authenticated'
              ? 'Enabled providers sync to your cloud preferences.'
              : 'Enabled providers are saved locally.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)]">
            <Clock className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            <span>Timeout</span>
            <select
              aria-label="Provider search timeout"
              value={providerTimeoutMs}
              onChange={(e) => setProviderTimeoutMs(Number(e.target.value))}
              className="bg-transparent text-[11px] font-medium text-[var(--text-primary)] focus:outline-none"
            >
              {TIMEOUT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-[var(--bg-surface)]">
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh Health</span>
          </button>
        </div>
      </div>

      {/* Section 1: Active Default Providers */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Active Providers
            </h3>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Primary fast streaming providers enabled by default. API response times reflect live search and metadata requests, and may differ from audio playback startup speed.
            </p>
          </div>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            {activeProviders.filter((p) =>
              preferredProviders.includes(toPreferenceProviderKey(p.id)),
            ).length}{' '}
            / {activeProviders.length} enabled
          </span>
        </div>

        <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {loading ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Loading provider registry and health metrics...
            </div>
          ) : (
            activeProviders.map((provider) => {
              const prefKey = toPreferenceProviderKey(provider.id);
              const userEnabled = preferredProviders.includes(prefKey);
              return (
                <ProviderCard
                  key={provider.id}
                  provider={provider}
                  prefKey={prefKey}
                  userEnabled={userEnabled}
                  isOnlyEnabled={preferredProviders.length <= 1}
                  liveHealth={healthMap[provider.id] ?? provider.health}
                  onToggle={handleToggleProvider}
                />
              );
            })
          )}
        </div>
      </div>

      <SpotifyConnectCard />

      {/* Section 2: Optional Providers */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                Optional Providers
              </h3>
              <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                <Sparkles className="h-3 w-3 text-[var(--accent-text)]" />
                Expands music discovery
              </span>
            </div>
            <p className="text-[12px] text-[var(--text-secondary)]">
              Disabled by default to keep searches fast. Turn on any optional provider below whenever you want to expand your catalog.
            </p>
          </div>
          <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
            {optionalProviders.filter((p) =>
              preferredProviders.includes(toPreferenceProviderKey(p.id)),
            ).length}{' '}
            / {optionalProviders.length} enabled
          </span>
        </div>

        <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {loading ? (
            <div className="p-5 text-[13px] text-[var(--text-secondary)]">
              Loading optional providers...
            </div>
          ) : (
            optionalProviders.map((provider) => {
              const prefKey = toPreferenceProviderKey(provider.id);
              const userEnabled = preferredProviders.includes(prefKey);
              return (
                <ProviderCard
                  key={provider.id}
                  provider={provider}
                  prefKey={prefKey}
                  userEnabled={userEnabled}
                  isOnlyEnabled={preferredProviders.length <= 1}
                  liveHealth={healthMap[provider.id] ?? provider.health}
                  shortDescription={OPTIONAL_PROVIDER_SUMMARIES[prefKey]}
                  onToggle={handleToggleProvider}
                />
              );
            })
          )}
        </div>
      </div>

      {/* Researched Platforms Explicitly Excluded (No Scraping Policy) */}
      {unavailableProviders.length > 0 && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[var(--text-muted)]" />
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Evaluated Platforms Not Integrated (No Open Public API)
            </h3>
          </div>
          <p className="text-[12px] text-[var(--text-secondary)]">
            Melody X strictly avoids unauthorized scraping and audio extraction. The platforms below were evaluated and intentionally excluded until an official public API is available.
          </p>
          <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            {unavailableProviders.map((item) => (
              <div key={item.id} className="px-4 py-3 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[13px] font-medium text-[var(--text-primary)]">
                    {item.displayName}
                  </p>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    Not Implemented · Policy Compliant
                  </span>
                </div>
                <p className="text-[12px] text-[var(--text-secondary)]">{item.reason}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
