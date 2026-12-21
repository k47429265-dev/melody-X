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
  bypassCache?: boolean;
  timeoutMs?: number;
  fastSettle?: boolean;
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

// Bounded client-side search cache (60s TTL, max 60 entries, LRU order) plus
// in-flight request deduplication so tab switches and rapid repeats are instant.
const CLIENT_CACHE_TTL_MS = 60_000;
const CLIENT_CACHE_MAX = 60;
const clientSearchCache = new Map<
  string,
  { expiresAt: number; value: UnifiedSearchResponse }
>();
const inFlightSearches = new Map<string, Promise<UnifiedSearchResponse>>();

export function buildClientSearchCacheKey(params: {
  query: string;
  types: readonly MusicEntityType[];
  providers?: readonly MusicProviderId[];
  page: number;
  limit: number;
  sort: UnifiedSearchSort;
  includeMockFallback?: boolean;
}): string {
  const normalizedQuery = params.query
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D"']/g, '')
    .replace(/[\u2013\u2014]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return JSON.stringify({
    q: normalizedQuery,
    t: [...params.types].sort(),
    p: params.providers ? [...params.providers].sort() : [],
    pg: params.page,
    l: params.limit,
    s: params.sort,
    m: Boolean(params.includeMockFallback),
  });
}

export function clearClientSearchCache(): void {
  clientSearchCache.clear();
  inFlightSearches.clear();
}

function createAbortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

const LOCALHOST_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  '0.0.0.0',
]);

function isLocalhostHostname(hostname: string): boolean {
  return LOCALHOST_HOSTNAMES.has(hostname.trim().toLowerCase());
}

export interface ApiBaseUrlResolveOptions {
  readonly env?: Record<string, unknown>;
  readonly browserLocation?: {
    readonly origin?: string;
    readonly hostname?: string;
  } | null;
}

export function resolveApiBaseUrl(options?: ApiBaseUrlResolveOptions): string {
  const metaEnv =
    options?.env ??
    (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, unknown> }).env
      ? (import.meta as unknown as { env: Record<string, unknown> }).env
      : {});

  const raw = String(
    metaEnv.VITE_API_BASE_URL ??
      metaEnv.EXPO_PUBLIC_API_BASE_URL ??
      '',
  ).trim();

  if (!raw) return '';

  const locationObj =
    options?.browserLocation !== undefined
      ? options.browserLocation
      : typeof window !== 'undefined'
        ? window.location
        : null;

  const isNonLocalBrowser =
    Boolean(locationObj?.hostname) && !isLocalhostHostname(locationObj?.hostname ?? '');
  const isProdEnv = metaEnv.PROD === true || metaEnv.NODE_ENV === 'production';

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    // Never allow production builds or non-localhost origins to target visitor localhost
    if ((isNonLocalBrowser || isProdEnv) && isLocalhostHostname(parsed.hostname)) {
      return '';
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    // Fallback to same-origin when malformed or relative
    return '';
  }
}

export function buildApiUrl(
  pathname: string,
  options?: ApiBaseUrlResolveOptions,
): URL {
  const base = resolveApiBaseUrl(options);
  if (base) {
    return new URL(`${base}${pathname}`);
  }
  const locationOrigin =
    options?.browserLocation !== undefined
      ? options.browserLocation?.origin
      : typeof window !== 'undefined'
        ? window.location?.origin
        : undefined;

  const origin =
    locationOrigin && locationOrigin !== 'null'
      ? locationOrigin
      : 'http://localhost:3000';
  return new URL(pathname, origin);
}

async function parseApiJsonResponse<T>(
  response: Response,
  endpointLabel: string,
): Promise<T> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  if (!response.ok) {
    let serverMessage = `${endpointLabel} failed (HTTP ${response.status}).`;
    if (contentType.includes('application/json')) {
      try {
        const body = (await response.json()) as { error?: { message?: string } };
        if (body?.error?.message) {
          serverMessage = body.error.message;
        }
      } catch {
        // Keep HTTP status diagnostic
      }
    } else if (response.status === 404) {
      serverMessage = `${endpointLabel} endpoint was not found (HTTP 404).`;
    } else if (response.status === 504) {
      serverMessage = `${endpointLabel} timed out waiting for music sources (HTTP 504). Please try again.`;
    }
    recordClientEvent('warn', 'search', serverMessage, {
      status: response.status,
    });
    throw new Error(serverMessage);
  }

  if (contentType.includes('text/html')) {
    const diagnostic = `${endpointLabel} returned HTML instead of JSON. Check API route deployment.`;
    recordClientEvent('error', 'search', diagnostic, { status: response.status });
    throw new Error(diagnostic);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new Error(`${endpointLabel} returned unreadable data. Please try again.`);
  }
}

/**
 * Browser- & Expo-safe client for the Melody X Discovery Engine.
 * Communicates with the Express proxy (`/api/music/*`, or configured
 * `VITE_API_BASE_URL` / `EXPO_PUBLIC_API_BASE_URL`) so provider credentials
 * never touch client bundles. Gracefully falls back to local MockProvider only
 * if explicitly requested.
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

      const data = await parseApiJsonResponse<{
        providers?: MusicProviderInfo[];
        unavailableProviders?: UnavailableProviderRecord[];
      }>(response, 'Music providers lookup');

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
    return parseApiJsonResponse<ProviderHealthApiResponse>(
      response,
      'Provider health check',
    );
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
    return parseApiJsonResponse<LatestSongsResponse>(
      response,
      'Latest songs charts',
    );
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
    if (params.bypassCache) {
      url.searchParams.set('bypassCache', 'true');
    }
    if (typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs)) {
      url.searchParams.set('timeoutMs', String(Math.round(params.timeoutMs)));
    }
    if (params.fastSettle) {
      url.searchParams.set('fastSettle', 'true');
    }

    const cacheKey = buildClientSearchCacheKey({
      query,
      types,
      providers: params.providers,
      page,
      limit,
      sort,
      includeMockFallback: params.includeMockFallback,
    });

    if (!params.bypassCache) {
      const cached = clientSearchCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        // Refresh insertion order for LRU behavior
        clientSearchCache.delete(cacheKey);
        clientSearchCache.set(cacheKey, cached);
        return { ...cached.value, fromCache: true };
      }
      if (cached) {
        clientSearchCache.delete(cacheKey);
      }

      const existingInFlight = inFlightSearches.get(cacheKey);
      if (existingInFlight) {
        return raceWithAbort(existingInFlight, params.signal);
      }
    }

    try {
      const fetchPromise = (async (): Promise<UnifiedSearchResponse> => {
        const response = await fetch(url.toString(), {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });

        const payload = await parseApiJsonResponse<UnifiedSearchResponse>(
          response,
          'Music search',
        );
        if (
          !payload ||
          !Array.isArray(payload.tracks) ||
          !Array.isArray(payload.albums) ||
          !Array.isArray(payload.artists)
        ) {
          throw new Error('Music search returned an incomplete response.');
        }

        if (!payload.partialFailure) {
          if (clientSearchCache.has(cacheKey)) {
            clientSearchCache.delete(cacheKey);
          } else if (clientSearchCache.size >= CLIENT_CACHE_MAX) {
            const oldest = clientSearchCache.keys().next().value;
            if (oldest !== undefined) clientSearchCache.delete(oldest);
          }
          clientSearchCache.set(cacheKey, {
            expiresAt: Date.now() + CLIENT_CACHE_TTL_MS,
            value: payload,
          });
        }
        return payload;
      })();

      if (!params.bypassCache) {
        inFlightSearches.set(cacheKey, fetchPromise);
        fetchPromise.finally(() => {
          if (inFlightSearches.get(cacheKey) === fetchPromise) {
            inFlightSearches.delete(cacheKey);
          }
        }).catch(() => {});
      }

      return await raceWithAbort(fetchPromise, params.signal);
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

    const payload = await parseApiJsonResponse<{
      supported?: boolean;
      item?: import('../core/types').UnifiedTrack | null;
    }>(response, 'Track playback lookup');

    return {
      supported: Boolean(payload.supported),
      item: payload.item ?? null,
    };
  },

  async resolveFullSource(params: {
    title: string;
    artist: string;
    durationSec?: number;
    mode?: 'non-youtube' | 'youtube-fallback' | 'auto';
    excludeProviders?: readonly string[];
    fullLengthOnly?: boolean;
    signal?: AbortSignal;
  }): Promise<import('../core/types').UnifiedTrack | null> {
    const title = params.title.trim();
    const artist = params.artist.trim();
    if (!title || !artist) return null;

    const url = buildApiUrl('/api/music/full-source');
    url.searchParams.set('title', title);
    url.searchParams.set('artist', artist);
    if (params.durationSec && params.durationSec > 0) {
      url.searchParams.set('duration', String(Math.round(params.durationSec)));
    }
    if (params.mode) {
      url.searchParams.set('mode', params.mode);
    }
    if (params.excludeProviders && params.excludeProviders.length > 0) {
      url.searchParams.set('exclude', params.excludeProviders.join(','));
    }
    if (params.fullLengthOnly) {
      url.searchParams.set('fullLengthOnly', 'true');
    }

    try {
      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: params.signal,
      });
      if (!response.ok) return null;
      const payload = await parseApiJsonResponse<{
        track?: import('../core/types').UnifiedTrack | null;
      }>(response, 'Full track lookup');
      return payload.track ?? null;
    } catch {
      return null;
    }
  },

  async verifyAudioSource(params: {
    url: string;
    providerId: string;
    signal?: AbortSignal;
  }): Promise<{ playable: boolean; reason?: string }> {
    const cleanUrl = params.url.trim();
    const cleanProvider = params.providerId.trim().toLowerCase();
    if (!cleanUrl || !cleanProvider) {
      return { playable: false, reason: 'Missing stream URL or provider.' };
    }

    const endpoint = buildApiUrl('/api/music/verify-source');
    endpoint.searchParams.set('url', cleanUrl);
    endpoint.searchParams.set('provider', cleanProvider);

    try {
      const response = await fetch(endpoint.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: params.signal,
      });
      if (!response.ok) {
        return { playable: true };
      }
      const payload = (await response.json()) as {
        playable?: boolean;
        reason?: string;
      };
      if (typeof payload.playable === 'boolean') {
        return { playable: payload.playable, reason: payload.reason };
      }
      return { playable: true };
    } catch {
      // Fail open on transient verifier outage so direct <audio> playback can still attempt
      return { playable: true };
    }
  },

  async getSpotifyAuthStatus(signal?: AbortSignal): Promise<{
    readonly connected: boolean;
    readonly configured: boolean;
    readonly callbackUrl: string;
    readonly scopes?: readonly string[];
    readonly user: {
      readonly id: string;
      readonly displayName: string;
      readonly product: string;
      readonly isPremium: boolean;
      readonly country: string | null;
    } | null;
  }> {
    const response = await fetch(buildApiUrl('/api/auth/status').toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal,
    });
    return parseApiJsonResponse(response, 'Spotify auth status');
  },

  async getSpotifyAuthUrl(purpose: 'full' | 'import' = 'full'): Promise<{
    readonly url: string;
    readonly callbackUrl: string;
  }> {
    const endpoint = buildApiUrl('/api/auth/url');
    if (purpose === 'import') {
      endpoint.searchParams.set('purpose', 'import');
    }
    const response = await fetch(endpoint.toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    return parseApiJsonResponse(response, 'Spotify authorization URL');
  },

  async logoutSpotify(): Promise<void> {
    const response = await fetch(buildApiUrl('/api/auth/logout').toString(), {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    await parseApiJsonResponse<{ ok: boolean }>(response, 'Spotify disconnect');
  },

  async getSpotifySdkToken(signal?: AbortSignal): Promise<{
    readonly accessToken: string;
    readonly expiresAtMs: number;
    readonly isPremium: boolean;
  } | null> {
    try {
      const response = await fetch(buildApiUrl('/api/spotify/sdk-token').toString(), {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal,
      });
      if (response.status === 401 || response.status === 403) {
        return null;
      }
      if (!response.ok) return null;
      const data = (await response.json()) as {
        accessToken?: string;
        expiresAtMs?: number;
        isPremium?: boolean;
      };
      if (!data.accessToken) return null;
      return {
        accessToken: data.accessToken,
        expiresAtMs: data.expiresAtMs ?? Date.now() + 300_000,
        isPremium: Boolean(data.isPremium),
      };
    } catch {
      return null;
    }
  },

  async playSpotifyTrack(params: {
    deviceId: string;
    trackUri: string;
    positionMs?: number;
  }): Promise<void> {
    const response = await fetch(buildApiUrl('/api/spotify/play').toString(), {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
    });
    await parseApiJsonResponse<{ ok: boolean }>(response, 'Spotify playback trigger');
  },

  async getSpotifyAudioFeatures(
    trackId: string,
    signal?: AbortSignal,
  ): Promise<
    import('../providers/spotify/spotify.types').SpotifyAudioFeaturesResult
  > {
    const cleanId = trackId.replace(/^spotify:track:/, '').trim();
    const response = await fetch(
      buildApiUrl(`/api/spotify/features/${encodeURIComponent(cleanId)}`).toString(),
      {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal,
      },
    );
    return parseApiJsonResponse(response, 'Spotify audio features');
  },

  async getUserSpotifyPlaylists(signal?: AbortSignal): Promise<{
    readonly playlists: readonly import('../providers/spotify/SpotifyProvider').NormalizedSpotifyPlaylistSummary[];
  }> {
    const response = await fetch(buildApiUrl('/api/spotify/playlists').toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal,
    });
    return parseApiJsonResponse(response, 'Spotify playlists');
  },

  async getSpotifyPlaylistDetail(
    playlistIdOrUrl: string,
    signal?: AbortSignal,
  ): Promise<{
    readonly playlist: import('../providers/spotify/SpotifyProvider').NormalizedSpotifyPlaylistDetail;
  }> {
    const response = await fetch(
      buildApiUrl(
        `/api/spotify/playlists/${encodeURIComponent(playlistIdOrUrl.trim())}`,
      ).toString(),
      {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal,
      },
    );
    return parseApiJsonResponse(response, 'Spotify playlist details');
  },

  async getSpotifyPlaylistTracksPage(
    playlistId: string,
    options?: { offset?: number; limit?: number; signal?: AbortSignal },
  ): Promise<
    import('../providers/spotify/SpotifyProvider').NormalizedSpotifyPlaylistTracksPage
  > {
    const url = buildApiUrl(
      `/api/spotify/playlists/${encodeURIComponent(playlistId.trim())}/tracks`,
    );
    if (options?.offset !== undefined) {
      url.searchParams.set('offset', String(options.offset));
    }
    if (options?.limit !== undefined) {
      url.searchParams.set('limit', String(options.limit));
    }
    const response = await fetch(url.toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal: options?.signal,
    });
    return parseApiJsonResponse(response, 'Spotify playlist tracks');
  },

  async getGoogleAuthStatus(signal?: AbortSignal): Promise<{
    readonly connected: boolean;
    readonly configured: boolean;
    readonly callbackUrl: string;
    readonly scopes?: readonly string[];
    readonly user: {
      readonly id: string;
      readonly displayName: string;
      readonly channelHandle: string | null;
      readonly avatarUrl: string | null;
    } | null;
  }> {
    const response = await fetch(buildApiUrl('/api/auth/google/status').toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal,
    });
    return parseApiJsonResponse(response, 'Google YouTube auth status');
  },

  async getGoogleAuthUrl(): Promise<{
    readonly url: string;
    readonly callbackUrl: string;
  }> {
    const response = await fetch(buildApiUrl('/api/auth/google/url').toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    return parseApiJsonResponse(response, 'Google authorization URL');
  },

  async logoutGoogle(): Promise<void> {
    const response = await fetch(buildApiUrl('/api/auth/google/logout').toString(), {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    await parseApiJsonResponse<{ ok: boolean }>(response, 'Google disconnect');
  },

  async getUserYouTubePlaylistsPage(options?: {
    pageToken?: string;
    maxResults?: number;
    signal?: AbortSignal;
  }): Promise<
    import('../providers/youtube/YouTubePlaylistClient').NormalizedYouTubePlaylistPage & {
      readonly user?: {
        readonly id: string;
        readonly displayName: string;
        readonly channelHandle: string | null;
        readonly avatarUrl: string | null;
      };
    }
  > {
    const url = buildApiUrl('/api/youtube/playlists');
    if (options?.pageToken) {
      url.searchParams.set('pageToken', options.pageToken);
    }
    if (options?.maxResults) {
      url.searchParams.set('maxResults', String(options.maxResults));
    }
    const response = await fetch(url.toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal: options?.signal,
    });
    return parseApiJsonResponse(response, 'YouTube playlists');
  },

  async getYouTubePlaylistItemsPage(
    playlistId: string,
    options?: { pageToken?: string; maxResults?: number; signal?: AbortSignal },
  ): Promise<
    import('../providers/youtube/YouTubePlaylistClient').NormalizedYouTubePlaylistItemsPage
  > {
    const url = buildApiUrl(
      `/api/youtube/playlists/${encodeURIComponent(playlistId.trim())}/items`,
    );
    if (options?.pageToken) {
      url.searchParams.set('pageToken', options.pageToken);
    }
    if (options?.maxResults) {
      url.searchParams.set('maxResults', String(options.maxResults));
    }
    const response = await fetch(url.toString(), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal: options?.signal,
    });
    return parseApiJsonResponse(response, 'YouTube playlist items');
  },

  async matchImportTracks(params: {
    tracks: readonly import('../../import/TrackMatchingEngine').ImportTrackInput[];
    allowYouTubeFallback?: boolean;
    signal?: AbortSignal;
  }): Promise<{
    readonly results: readonly import('../../import/TrackMatchingEngine').ImportTrackMatchResult[];
  }> {
    const response = await fetch(buildApiUrl('/api/import/match').toString(), {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tracks: params.tracks,
        allowYouTubeFallback: params.allowYouTubeFallback !== false,
      }),
      signal: params.signal,
    });
    return parseApiJsonResponse(response, 'Playlist track matching');
  },
};
