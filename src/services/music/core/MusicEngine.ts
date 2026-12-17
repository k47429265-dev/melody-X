import { MusicEngineError, toSafeMusicError } from './errors';
import {
  deduplicateAlbums,
  deduplicateArtists,
  deduplicateTracks,
} from './MusicDeduplicator';
import type { MusicProvider } from './MusicProvider';
import type { MusicRegistry } from './MusicRegistry';
import { ProviderHealthMonitor } from './ProviderHealthMonitor';
import { SearchCache } from './SearchCache';
import type {
  MusicEntityType,
  MusicProviderId,
  MusicProviderInfo,
  ProviderHealthSnapshot,
  ProviderListResult,
  ProviderSearchStatus,
  ProviderSingleResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedSearchRequest,
  UnifiedSearchResponse,
  UnifiedSearchSort,
  UnifiedTrack,
} from './types';

const DEFAULT_TYPES: readonly MusicEntityType[] = ['track', 'album', 'artist'];
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 30;
const DEFAULT_TIMEOUT_MS = 7500;

interface SingleProviderExecution {
  readonly status: ProviderSearchStatus;
  readonly tracks: readonly UnifiedTrack[];
  readonly albums: readonly UnifiedAlbum[];
  readonly artists: readonly UnifiedArtist[];
}

function createTimeoutController(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();

  const onParentAbort = () => {
    controller.abort(new DOMException('Cancelled by caller', 'AbortError'));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new DOMException('Provider request timeout', 'AbortError'));
  }, timeoutMs);

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

function parseReleaseTimestamp(dateStr: string | null | undefined): number {
  if (!dateStr) return 0;
  const trimmed = dateStr.trim();
  if (/^\d{4}$/.test(trimmed)) {
    return Date.UTC(Number(trimmed), 0, 1);
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sortTracks(
  items: readonly UnifiedTrack[],
  sort: UnifiedSearchSort,
): readonly UnifiedTrack[] {
  if (sort === 'relevance') return items;
  const copy = [...items];
  if (sort === 'title') {
    return copy.sort((a, b) => a.title.localeCompare(b.title));
  }
  if (sort === 'duration-asc') {
    return copy.sort(
      (a, b) =>
        (a.duration ?? Number.MAX_SAFE_INTEGER) - (b.duration ?? Number.MAX_SAFE_INTEGER),
    );
  }
  if (sort === 'duration-desc') {
    return copy.sort((a, b) => (b.duration ?? -1) - (a.duration ?? -1));
  }
  if (sort === 'newest') {
    return copy.sort(
      (a, b) => parseReleaseTimestamp(b.releaseDate) - parseReleaseTimestamp(a.releaseDate),
    );
  }
  return items;
}

function sortAlbums(
  items: readonly UnifiedAlbum[],
  sort: UnifiedSearchSort,
): readonly UnifiedAlbum[] {
  if (sort === 'relevance') return items;
  const copy = [...items];
  if (sort === 'title') {
    return copy.sort((a, b) => a.title.localeCompare(b.title));
  }
  if (sort === 'newest') {
    return copy.sort(
      (a, b) => parseReleaseTimestamp(b.releaseDate) - parseReleaseTimestamp(a.releaseDate),
    );
  }
  return items;
}

function sortArtists(
  items: readonly UnifiedArtist[],
  sort: UnifiedSearchSort,
): readonly UnifiedArtist[] {
  if (sort === 'title') {
    return [...items].sort((a, b) => a.name.localeCompare(b.name));
  }
  return items;
}

export interface MusicEngineOptions {
  readonly defaultTimeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  readonly enableCache?: boolean;
  readonly healthMonitor?: ProviderHealthMonitor;
}

export class MusicEngine {
  private readonly registry: MusicRegistry;
  private readonly defaultTimeoutMs: number;
  private readonly healthMonitor: ProviderHealthMonitor;
  private readonly searchCache: SearchCache | null;

  constructor(registry: MusicRegistry, options?: MusicEngineOptions) {
    this.registry = registry;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.healthMonitor = options?.healthMonitor ?? new ProviderHealthMonitor();
    this.searchCache =
      options?.enableCache === false
        ? null
        : new SearchCache({
            ttlMs: options?.cacheTtlMs ?? 60_000,
            maxEntries: options?.cacheMaxEntries ?? 100,
          });
  }

  getProviders(): MusicProviderInfo[] {
    return this.registry.getProviderInfos().map((info) => {
      const health = this.healthMonitor.getSnapshot(info.id, {
        configured: info.configured,
        enabled: info.enabled,
      });

      const lifecycleStatus =
        health.availabilityStatus === 'unavailable' ||
        health.availabilityStatus === 'rate-limited'
          ? 'temporarily-unavailable'
          : info.lifecycleStatus;

      return {
        ...info,
        lifecycleStatus,
        health,
      };
    });
  }

  getProviderHealth(): readonly ProviderHealthSnapshot[] {
    return this.registry.getProviderInfos().map((info) =>
      this.healthMonitor.getSnapshot(info.id, {
        configured: info.configured,
        enabled: info.enabled,
      }),
    );
  }

  clearSearchCache(): void {
    this.searchCache?.clear();
  }

  async search(request: UnifiedSearchRequest): Promise<UnifiedSearchResponse> {
    const startedAt = Date.now();
    const query = request.query.trim();
    const types: readonly MusicEntityType[] =
      request.types && request.types.length > 0 ? request.types : DEFAULT_TYPES;
    const limit = Math.min(Math.max(1, Math.floor(request.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
    const page = Math.max(1, Math.floor(request.page ?? 1));
    const sort: UnifiedSearchSort = request.sort ?? 'relevance';
    const timeoutMs = Math.max(500, request.timeoutMs ?? this.defaultTimeoutMs);

    if (!query) {
      return {
        query: '',
        types,
        page,
        limit,
        sort,
        fromCache: false,
        durationMs: Date.now() - startedAt,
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

    // Resolve target providers
    const explicitProviders = request.providers && request.providers.length > 0;
    let targetProviders: MusicProvider[];

    if (explicitProviders && request.providers) {
      targetProviders = request.providers
        .map((id) => this.registry.get(id))
        .filter((p): p is MusicProvider => p !== undefined && this.registry.isEnabled(p.id));
    } else {
      targetProviders = this.registry.getEnabledProviders({
        includeMock: Boolean(request.includeMockFallback),
      });
    }

    const cacheKey = SearchCache.buildKey({
      query,
      types,
      providers: targetProviders.map((p) => p.id),
      page,
      limit,
      sort,
      includeMockFallback: Boolean(request.includeMockFallback),
    });

    if (this.searchCache && !request.bypassCache) {
      const cached = this.searchCache.get(cacheKey);
      if (cached) {
        return {
          ...cached,
          fromCache: true,
          durationMs: Date.now() - startedAt,
        };
      }
    }

    const executions = await Promise.all(
      targetProviders.map((provider) =>
        this.executeProviderSearch(provider, {
          query,
          types,
          limit,
          page,
          timeoutMs,
          parentSignal: request.signal,
        }),
      ),
    );

    const allTracks: UnifiedTrack[] = [];
    const allAlbums: UnifiedAlbum[] = [];
    const allArtists: UnifiedArtist[] = [];
    const providerStatuses: ProviderSearchStatus[] = [];

    for (const exec of executions) {
      providerStatuses.push(exec.status);
      allTracks.push(...exec.tracks);
      allAlbums.push(...exec.albums);
      allArtists.push(...exec.artists);
    }

    // Optional fallback to Mock provider when all real providers failed or were unconfigured
    let usedMockFallback = false;
    const hasAnyRealResults =
      allTracks.length > 0 || allAlbums.length > 0 || allArtists.length > 0;

    if (
      request.includeMockFallback &&
      !explicitProviders &&
      !hasAnyRealResults &&
      !providerStatuses.some((s) => s.providerId === 'mock')
    ) {
      const mockProvider = this.registry.get('mock');
      if (mockProvider && this.registry.isEnabled('mock')) {
        const mockExec = await this.executeProviderSearch(mockProvider, {
          query,
          types,
          limit,
          page,
          timeoutMs,
          parentSignal: request.signal,
        });
        providerStatuses.push(mockExec.status);
        allTracks.push(...mockExec.tracks);
        allAlbums.push(...mockExec.albums);
        allArtists.push(...mockExec.artists);
        usedMockFallback = mockExec.status.resultCount > 0;
      }
    } else if (
      providerStatuses.some((s) => s.providerId === 'mock' && s.resultCount > 0)
    ) {
      usedMockFallback = true;
    }

    const dedupTracks = deduplicateTracks(allTracks);
    const dedupAlbums = deduplicateAlbums(allAlbums);
    const dedupArtists = deduplicateArtists(allArtists);

    const sortedTracks = sortTracks(dedupTracks.items, sort);
    const sortedAlbums = sortAlbums(dedupAlbums.items, sort);
    const sortedArtists = sortArtists(dedupArtists.items, sort);

    const hadError = providerStatuses.some(
      (s) => s.status === 'error' || s.status === 'timeout' || s.status === 'rate-limited',
    );
    const hadSuccess = providerStatuses.some(
      (s) => s.status === 'success' || s.status === 'partial',
    );

    const response: UnifiedSearchResponse = {
      query,
      types,
      page,
      limit,
      sort,
      fromCache: false,
      durationMs: Date.now() - startedAt,
      tracks: sortedTracks,
      albums: sortedAlbums,
      artists: sortedArtists,
      deduplicatedTracks: dedupTracks.removedCount,
      deduplicatedAlbums: dedupAlbums.removedCount,
      deduplicatedArtists: dedupArtists.removedCount,
      partialFailure: hadError && hadSuccess,
      hasMore: providerStatuses.some((s) => s.hasMore),
      usedMockFallback,
      providerStatuses,
    };

    // Only cache responses where at least one provider succeeded cleanly (avoid caching total outages)
    if (this.searchCache && hadSuccess && !request.signal?.aborted) {
      this.searchCache.set(cacheKey, response);
    }

    return response;
  }

  async getTrack(
    providerId: MusicProviderId,
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: 'UNKNOWN_ERROR',
        message: `Provider "${providerId}" is not registered.`,
        providerId,
      });
    }
    const start = Date.now();
    try {
      const result = await provider.getTrack(providerTrackId, signal);
      this.healthMonitor.recordSuccess(providerId, Date.now() - start);
      return result;
    } catch (error) {
      const info = provider.getProviderInfo();
      const safeErr = toSafeMusicError(error, providerId, info.displayName);
      this.healthMonitor.recordFailure(providerId, {
        latencyMs: Date.now() - start,
        errorCode: safeErr.code,
        errorMessage: safeErr.message,
        retryAfterSec: safeErr.retryAfterSec,
      });
      throw safeErr;
    }
  }

  async getAlbum(
    providerId: MusicProviderId,
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: 'UNKNOWN_ERROR',
        message: `Provider "${providerId}" is not registered.`,
        providerId,
      });
    }
    return provider.getAlbum(providerAlbumId, signal);
  }

  async getArtist(
    providerId: MusicProviderId,
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: 'UNKNOWN_ERROR',
        message: `Provider "${providerId}" is not registered.`,
        providerId,
      });
    }
    return provider.getArtist(providerArtistId, signal);
  }

  private async executeProviderSearch(
    provider: MusicProvider,
    params: {
      query: string;
      types: readonly MusicEntityType[];
      limit: number;
      page: number;
      timeoutMs: number;
      parentSignal?: AbortSignal;
    },
  ): Promise<SingleProviderExecution> {
    const info = provider.getProviderInfo();
    const start = Date.now();

    if (!info.configured) {
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: 'unconfigured',
          durationMs: Date.now() - start,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: 'PROVIDER_NOT_CONFIGURED',
          errorMessage: `${info.displayName} requires API credentials (${info.requiredEnvVars.join(', ')}) to search live results.`,
        },
      };
    }

    if (this.healthMonitor.isRateLimited(info.id)) {
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: 'rate-limited',
          durationMs: Date.now() - start,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: 'RATE_LIMITED',
          errorMessage: `${info.displayName} is temporarily cooling down after a rate limit response.`,
        },
      };
    }

    const { controller, cleanup } = createTimeoutController(
      params.timeoutMs,
      params.parentSignal,
    );

    try {
      const searchParams = {
        query: params.query,
        limit: params.limit,
        page: params.page,
        signal: controller.signal,
      };

      const wantTracks = params.types.includes('track');
      const wantAlbums = params.types.includes('album');
      const wantArtists = params.types.includes('artist');

      const [tracksOutcome, albumsOutcome, artistsOutcome] = await Promise.allSettled([
        wantTracks
          ? provider.searchTracks(searchParams)
          : Promise.resolve<ProviderListResult<UnifiedTrack>>({
              supported: true,
              items: [],
            }),
        wantAlbums
          ? provider.searchAlbums(searchParams)
          : Promise.resolve<ProviderListResult<UnifiedAlbum>>({
              supported: true,
              items: [],
            }),
        wantArtists
          ? provider.searchArtists(searchParams)
          : Promise.resolve<ProviderListResult<UnifiedArtist>>({
              supported: true,
              items: [],
            }),
      ]);

      const tracks: UnifiedTrack[] = [];
      const albums: UnifiedAlbum[] = [];
      const artists: UnifiedArtist[] = [];
      const errors: MusicEngineError[] = [];
      let supportedCalls = 0;
      let unsupportedCalls = 0;
      let hasMore = false;

      const processOutcome = <T,>(
        wanted: boolean,
        outcome: PromiseSettledResult<ProviderListResult<T>>,
        target: T[],
      ) => {
        if (!wanted) return;
        if (outcome.status === 'rejected') {
          errors.push(toSafeMusicError(outcome.reason, info.id, info.displayName));
          return;
        }
        const value = outcome.value;
        if (!value.supported) {
          unsupportedCalls += 1;
          return;
        }
        supportedCalls += 1;
        target.push(...value.items);
        if (value.hasMore) hasMore = true;
      };

      processOutcome(wantTracks, tracksOutcome, tracks);
      processOutcome(wantAlbums, albumsOutcome, albums);
      processOutcome(wantArtists, artistsOutcome, artists);

      const totalFound = tracks.length + albums.length + artists.length;
      const durationMs = Date.now() - start;

      if (errors.length > 0 && supportedCalls === 0) {
        const primaryError = errors[0];
        const status =
          primaryError.code === 'TIMEOUT'
            ? 'timeout'
            : primaryError.code === 'CANCELLED'
              ? 'cancelled'
              : primaryError.code === 'RATE_LIMITED'
                ? 'rate-limited'
                : 'error';

        if (primaryError.code !== 'CANCELLED') {
          this.healthMonitor.recordFailure(info.id, {
            latencyMs: durationMs,
            errorCode: primaryError.code,
            errorMessage: primaryError.message,
            retryAfterSec: primaryError.retryAfterSec,
          });
        }

        return {
          tracks: [],
          albums: [],
          artists: [],
          status: {
            providerId: info.id,
            displayName: info.displayName,
            status,
            durationMs,
            resultCount: 0,
            hasMore: false,
            isMock: info.isMock,
            errorCode: primaryError.code,
            errorMessage: primaryError.message,
          },
        };
      }

      if (supportedCalls === 0 && unsupportedCalls > 0) {
        return {
          tracks: [],
          albums: [],
          artists: [],
          status: {
            providerId: info.id,
            displayName: info.displayName,
            status: 'unsupported',
            durationMs,
            resultCount: 0,
            hasMore: false,
            isMock: info.isMock,
            errorCode: 'UNSUPPORTED_OPERATION',
            errorMessage: `${info.displayName} does not support the selected search type(s).`,
          },
        };
      }

      this.healthMonitor.recordSuccess(info.id, durationMs);

      return {
        tracks,
        albums,
        artists,
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: errors.length > 0 ? 'partial' : 'success',
          durationMs,
          resultCount: totalFound,
          hasMore,
          isMock: info.isMock,
          errorCode: errors[0]?.code,
          errorMessage: errors[0]?.message,
        },
      };
    } catch (error) {
      const safeErr = toSafeMusicError(error, info.id, info.displayName);
      const durationMs = Date.now() - start;
      if (safeErr.code !== 'CANCELLED') {
        this.healthMonitor.recordFailure(info.id, {
          latencyMs: durationMs,
          errorCode: safeErr.code,
          errorMessage: safeErr.message,
          retryAfterSec: safeErr.retryAfterSec,
        });
      }
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status:
            safeErr.code === 'TIMEOUT'
              ? 'timeout'
              : safeErr.code === 'CANCELLED'
                ? 'cancelled'
                : safeErr.code === 'RATE_LIMITED'
                  ? 'rate-limited'
                  : 'error',
          durationMs,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: safeErr.code,
          errorMessage: safeErr.message,
        },
      };
    } finally {
      cleanup();
    }
  }
}
