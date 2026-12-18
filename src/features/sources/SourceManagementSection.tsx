import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  KeyRound,
  RefreshCw,
  Scale,
  ShieldAlert,
} from 'lucide-react';
import { usePreferencesStore } from '../../core';
import {
  formatIntegrationStatusLabel,
  formatLifecycleStatusLabel,
  ProviderBadge,
} from '../../components/music/ProviderBadge';
import { useAuthStore } from '../authentication/authStore';
import { SpotifyConnectCard } from '../spotify/SpotifyConnectCard';
import { musicApiClient } from '../../services/music/client/MusicApiClient';
import type {
  MusicProviderId,
  MusicProviderInfo,
  ProviderHealthSnapshot,
  UnavailableProviderRecord,
} from '../../services/music/core/types';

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
  switch (status) {
    case 'healthy':
      return {
        label:
          health?.lastLatencyMs != null
            ? `Healthy · ${health.lastLatencyMs}ms`
            : 'Healthy',
        className: 'text-emerald-400',
      };
    case 'rate-limited':
      return {
        label: 'Rate-Limited (Cooling Down)',
        className: 'text-amber-300',
      };
    case 'degraded':
      return {
        label: 'Degraded',
        className: 'text-amber-300',
      };
    case 'unavailable':
      return {
        label: 'Temporarily Unavailable',
        className: 'text-rose-300',
      };
    default:
      return {
        label: provider.lifecycleStatus
          ? formatLifecycleStatusLabel(provider.lifecycleStatus)
          : formatIntegrationStatusLabel(provider.integrationStatus),
        className: 'text-emerald-400',
      };
  }
}

export function SourceManagementSection() {
  const preferredProviders = usePreferencesStore((s) => s.preferredProviders);
  const togglePreferredProvider = usePreferencesStore((s) => s.togglePreferredProvider);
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

  return (
    <section aria-labelledby="settings-source-management-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2
            id="settings-source-management-heading"
            className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
          >
            Music Sources &amp; Provider Ecosystem
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            Enable or disable legal music discovery adapters, review licensing terms, and monitor provider health.
            {' '}
            {authMode === 'authenticated'
              ? 'Enabled sources sync to your cloud preferences.'
              : 'Enabled sources are saved locally.'}
          </p>
        </div>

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

      <SpotifyConnectCard />

      {/* Active & Implemented Provider Adapters */}
      <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        {loading ? (
          <div className="p-5 text-[13px] text-[var(--text-secondary)]">
            Loading provider registry and health metrics...
          </div>
        ) : (
          providers
            .filter((provider) => !provider.isMock)
            .map((provider) => {
            const prefKey = toPreferenceProviderKey(provider.id);
            const userEnabled = preferredProviders.includes(prefKey);
            const liveHealth = healthMap[provider.id] ?? provider.health;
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

            return (
              <div key={provider.id} className="p-5 space-y-3">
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
                      {provider.description}
                    </p>
                  </div>

                  {!provider.isMock && (
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {userEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={userEnabled}
                        aria-label={`Toggle ${provider.displayName} in unified search`}
                        onClick={() => togglePreferredProvider(prefKey)}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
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

                {/* Capabilities, Auth & Rate Limits */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--text-muted)]">
                  <span>Search: {supportedScopes}</span>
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
          })
        )}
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
