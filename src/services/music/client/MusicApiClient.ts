import { recordClientEvent } from '../../monitoring/clientMonitor';
import { MusicEngine } from '../core/MusicEngine';
import { MusicRegistry } from '../core/MusicRegistry';
import { UNAVAILABLE_RESEARCHED_PROVIDERS } from '../core/ProviderConfig';
import type { LatestSongsResponse } from '../charts/LatestSongsReferenceService';
import type {
  MusicEntityType,
  MusicProviderId,
  MusicProviderInfo,
  ProviderHealthSnapshot,
  UnavailableProviderRecord,
  UnifiedSearchResponse,
  UnifiedSearchSort,
} from '../core/types';
import { MockProvider } from '../providers/mock/MockProvider';

export interface SearchApiParams {
  query: string;
  types?: readonly MusicEntityType[];
  providers?: readonly MusicProviderId[];
  sort?: UnifiedSearchSort;
  limit?: number;
  page?: number;
  includeMockFallback?: boolean;
  signal?: AbortSignal;
}

export interface ProvidersApiResponse {
  readonly providers: readonly MusicProviderInfo[];
  readonly unavailableProviders: readonly UnavailableProviderRecord[];
  readonly source: 'server' | 'offline-fallback';
}

export interface ProviderHealthApiResponse {
  readonly checkedAt: string;
  readonly health: readonly ProviderHealthSnapshot[];
}

function createOfflineMockEngine(): MusicEngine {
  const registry = new MusicRegistry();
  registry.register(new MockProvider({ enabled: true }), true);
  return new MusicEngine(registry, { defaultTimeoutMs: 3000 });
}

const offlineFallbackEngine = createOfflineMockEngine();

// Lightweight bounded client-side search cache (15s TTL, max 25 entries) to avoid
// redundant API calls when switching tabs or revisiting a recent query.
const CLIENT_CACHE_TTL_MS = 15_000;
const CLIENT_CACHE_MAX = 25;
const clientSearchCache = new Map<
  string,
  { expiresAt: number; value: UnifiedSearchResponse }
>();

function resolveApiBaseUrl(): string {
  const metaEnv =
    typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ? (import.meta as unknown as { env: Record<string, string | undefined> }).env
      : {};
  const raw = (
    metaEnv.VITE_API_BASE_URL ??
    metaEnv.EXPO_PUBLIC_API_BASE_URL ??
    ''
  ).trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin + parsed.pathname.replace(/\/+$/, '');
    }
  } catch {
    // Fallback to same-origin when malformed
  }
  return '';
}

function buildApiUrl(pathname: string): URL {
  const base = resolveApiBaseUrl();
  if (base) {
    return new URL(`${base}${pathname}`);
  }
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost:3000';
  return new URL(pathname, origin);
}

/**
 * Browser- & Expo-safe client for the Unified Music Discovery Engine.
 * Communicates with the Express proxy (`/api/music/*`, or configured
 * `VITE_API_BASE_URL` / `EXPO_PUBLIC_API_BASE_URL`) so provider credentials
 * never touch client bundles. Gracefully falls back to local MockProvider only
 * if the backend API is unreachable (e.g. offline mode).
 */
export const musicApiClient = {
  clearCache(): void {
    clientSearchCache.clear();
  },

  async getProviders(signal?: AbortSignal): Promise<ProvidersApiResponse> {
    try {
      const response = await fetch(buildApiUrl('/api/music/providers').toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = (await response.json()) as {
        providers?: MusicProviderInfo[];
        unavailableProviders?: UnavailableProviderRecord[];
      };

      if (!Array.isArray(data.providers)) {
        throw new Error('Malformed providers payload');
      }

      return {
        providers: data.providers,
        unavailableProviders: Array.isArray(data.unavailableProviders)
          ? data.unavailableProviders
          : UNAVAILABLE_RESEARCHED_PROVIDERS,
        source: 'server',
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }
      return {
        providers: offlineFallbackEngine.getProviders(),
        unavailableProviders: UNAVAILABLE_RESEARCHED_PROVIDERS,
        source: 'offline-fallback',
      };
    }
  },

  async getProviderHealth(signal?: AbortSignal): Promise<ProviderHealthApiResponse> {
    const response = await fetch(buildApiUrl('/api/music/providers/health').toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!response.ok) {
      throw new Error(`Unable to fetch provider health (HTTP ${response.status}).`);
    }
    return (await response.json()) as ProviderHealthApiResponse;
  },

  async getLatestSongs(options?: {
    refresh?: boolean;
    signal?: AbortSignal;
  }): Promise<LatestSongsResponse> {
    const url = buildApiUrl('/api/music/latest');
    if (options?.refresh) {
      url.searchParams.set('refresh', 'true');
    }
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: options?.signal,
    });
    if (!response.ok) {
      throw new Error(`Unable to load latest songs charts (HTTP ${response.status}).`);
    }
    return (await response.json()) as LatestSongsResponse;
  },

  async search(params: SearchApiParams): Promise<UnifiedSearchResponse> {
    const query = params.query.trim();
    const types: readonly MusicEntityType[] =
      params.types && params.types.length > 0 ? params.types : ['track', 'album', 'artist'];
    const limit = params.limit ?? 12;
    const page = params.page ?? 1;
    const sort: UnifiedSearchSort = params.sort ?? 'relevance';

    if (!query) {
      return {
        query: '',
        types,
        page,
        limit,
        sort,
        fromCache: false,
        durationMs: 0,
        tracks: [],
        albums: [],
        artists: [],
        deduplicatedTracks: 0,
        deduplicatedAlbums: 0,
        deduplicatedArtists: 0,
        partialFailure: false,
        hasMore: false,
        usedMockFallback: false,
        providerStatuses: [],
      };
    }

    const url = buildApiUrl('/api/music/search');
    url.searchParams.set('q', query);
    url.searchParams.set('types', types.join(','));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('page', String(page));
    url.searchParams.set('sort', sort);

    if (params.providers && params.providers.length > 0) {
      url.searchParams.set('providers', params.providers.join(','));
    }
    if (params.includeMockFallback) {
      url.searchParams.set('includeMockFallback', 'true');
    }

    const cacheKey = url.toString();
    const cached = clientSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.value, fromCache: true };
    }

    try {
      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: params.signal,
      });

      if (!response.ok) {
        let serverMessage = 'Unable to complete music discovery search right now.';
        try {
          const body = (await response.json()) as { error?: { message?: string } };
          if (body?.error?.message) {
            serverMessage = body.error.message;
          }
        } catch {
          // Ignore non-JSON error body
        }
        recordClientEvent('warn', 'search', serverMessage, {
          status: response.status,
        });
        throw new Error(serverMessage);
      }

      const payload = (await response.json()) as UnifiedSearchResponse;
      if (!payload.partialFailure) {
        if (clientSearchCache.size >= CLIENT_CACHE_MAX) {
          const oldest = clientSearchCache.keys().next().value;
          if (oldest !== undefined) clientSearchCache.delete(oldest);
        }
        clientSearchCache.set(cacheKey, {
          expiresAt: Date.now() + CLIENT_CACHE_TTL_MS,
          value: payload,
        });
      }
      return payload;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }

      const onlyMockRequested =
        params.providers?.length === 1 && params.providers[0] === 'mock';
      if (onlyMockRequested || params.includeMockFallback) {
        const mockResponse = await offlineFallbackEngine.search({
          query,
          types,
          providers: ['mock'],
          sort,
          limit,
          page,
          signal: params.signal,
        });
        return {
          ...mockResponse,
          partialFailure: !onlyMockRequested,
          usedMockFallback: true,
        };
      }

      throw error;
    }
  },

  async getTrack(
    providerId: MusicProviderId,
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<{ supported: boolean; item: import('../core/types').UnifiedTrack | null }> {
    const cleanProvider = encodeURIComponent(providerId);
    const cleanId = encodeURIComponent(providerTrackId);
    const response = await fetch(
      buildApiUrl(`/api/music/track/${cleanProvider}/${cleanId}`).toString(),
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      },
    );

    if (!response.ok) {
      throw new Error(`Unable to resolve track playback metadata (HTTP ${response.status}).`);
    }

    const payload = (await response.json()) as {
      supported?: boolean;
      item?: import('../core/types').UnifiedTrack | null;
    };

    return {
      supported: Boolean(payload.supported),
      item: payload.item ?? null,
    };
  },
};
