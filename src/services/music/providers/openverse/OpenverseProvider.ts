import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import { cleanText, normalizeTrack } from '../../core/MusicNormalizer.ts';
import {
  type MusicProvider,
  unsupportedListResult,
  unsupportedSingleResult,
} from '../../core/MusicProvider.ts';
import {
  buildUnknownRights,
  parseCreativeCommonsOrPdRights,
  type TrackRightsMetadata,
} from '../../core/RightsMetadata.ts';
import type {
  MusicProviderCapabilities,
  MusicProviderInfo,
  ProviderListResult,
  ProviderSearchParams,
  ProviderSingleResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from '../../core/types.ts';
import type {
  OpenverseAudioRaw,
  OpenverseSearchResponse,
  OpenverseTokenResponse,
} from './openverse.types.ts';

const OPENVERSE_API_BASE = 'https://api.openverse.org/v1';
const OPENVERSE_TOKEN_URL = `${OPENVERSE_API_BASE}/auth_tokens/token/`;

export interface OpenverseProviderOptions {
  clientId?: string;
  clientSecret?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

export class OpenverseProvider implements MusicProvider {
  public readonly id = 'openverse' as const;
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;
  private tokenCache: CachedToken | null = null;

  constructor(options: OpenverseProviderOptions = {}) {
    this.clientId = options.clientId?.trim() || undefined;
    this.clientSecret = options.clientSecret?.trim() || undefined;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  getCapabilities(): MusicProviderCapabilities {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: true,
      getAlbum: false,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    const hasOAuth = Boolean(this.clientId && this.clientSecret);
    return {
      id: this.id,
      displayName: 'Openverse Audio',
      description:
        'Open-licensed Creative Commons & Public Domain music catalog powered by the official Openverse API v1.',
      officialDocsUrl: 'https://api.openverse.org/v1/',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Every result includes explicit Creative Commons (CC BY, CC BY-SA, etc.) or CC0 / Public Domain licensing and attribution text.',
      attributionPolicy:
        'Preserves and displays Openverse-provided attribution text, creator credit, and license URL.',
      rateLimitSummary: hasOAuth
        ? 'Authenticated OAuth client active (higher Openverse rate quota).'
        : 'Anonymous read-only access (~20 req/min, 200 req/day, max page_size 20). Optional OAuth keys increase limits.',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ['OPENVERSE_CLIENT_ID', 'OPENVERSE_CLIENT_SECRET'],
      limitations: [
        'Anonymous searches are limited to 20 results per page and 200 requests/day; optional Openverse OAuth credentials unlock higher quotas.',
        'Openverse indexes audio works rather than standalone artist or album catalogs (searchAlbums/searchArtists return unsupported).',
        'Audio files are hosted by upstream open sources (Jamendo, Wikimedia, Freesound, etc.); direct playback is validated against approved audio hosts.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    // Openverse enforces a maximum page_size of 20 for anonymous requests
    const safePageSize = Math.min(Math.max(1, params.limit), 20);
    const data = await this.request<OpenverseSearchResponse>(
      '/audio/',
      {
        q: params.query,
        category: 'music',
        page: String(params.page),
        page_size: String(safePageSize),
      },
      params.signal,
    );

    const rawResults = Array.isArray(data.results) ? data.results : [];
    const items = rawResults
      .filter((raw) => Boolean(raw?.id))
      .map((raw) => this.mapAudioToTrack(raw));

    const pageCount = data.page_count ?? 0;
    return {
      supported: true,
      items,
      total: data.result_count ?? items.length,
      hasMore: pageCount > 0 ? params.page < pageCount : items.length === safePageSize,
    };
  }

  async searchAlbums(): Promise<ProviderListResult<UnifiedAlbum>> {
    return unsupportedListResult(
      'Openverse indexes individual Creative Commons audio tracks rather than structured albums.',
    );
  }

  async searchArtists(): Promise<ProviderListResult<UnifiedArtist>> {
    return unsupportedListResult(
      'Openverse does not provide a standalone artist directory endpoint.',
    );
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request<OpenverseAudioRaw>(
      `/audio/${encodeURIComponent(cleanId)}/`,
      {},
      signal,
    );
    if (!data?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapAudioToTrack(data) };
  }

  async getAlbum(): Promise<ProviderSingleResult<UnifiedAlbum>> {
    return unsupportedSingleResult(
      'Openverse does not expose a standalone album endpoint.',
    );
  }

  async getArtist(): Promise<ProviderSingleResult<UnifiedArtist>> {
    return unsupportedSingleResult(
      'Openverse does not expose a standalone artist endpoint.',
    );
  }

  private async getOptionalBearerToken(signal?: AbortSignal): Promise<string | null> {
    if (!this.clientId || !this.clientSecret) {
      return null;
    }

    if (this.tokenCache && Date.now() < this.tokenCache.expiresAtMs) {
      return this.tokenCache.accessToken;
    }

    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    const response = await this.fetchFn(OPENVERSE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'MelodyX/1.0 (Open Audio Discovery)',
      },
      body: body.toString(),
      signal,
    });

    if (!response.ok) {
      return null;
    }

    const tokenData = (await response.json()) as OpenverseTokenResponse | null;
    if (!tokenData?.access_token) {
      return null;
    }

    const ttlSec = Math.max(60, (tokenData.expires_in ?? 3600) - 60);
    this.tokenCache = {
      accessToken: tokenData.access_token,
      expiresAtMs: Date.now() + ttlSec * 1000,
    };
    return this.tokenCache.accessToken;
  }

  private async request<T>(
    path: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    const url = new URL(`${OPENVERSE_API_BASE}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'MelodyX/1.0 (Open Audio Discovery)',
    };

    const bearer = await this.getOptionalBearerToken(signal);
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers,
      signal,
    });

    if (response.status === 401 && bearer) {
      this.tokenCache = null;
    }

    if (!response.ok) {
      const classified = classifyHttpStatus(
        response.status,
        this.id,
        'Openverse Audio',
        response.headers.get('Retry-After'),
      );
      if (response.status === 429 && !bearer) {
        throw new MusicEngineError({
          code: classified.code,
          message: classified.message,
          providerId: this.id,
          retryable: true,
          httpStatus: 429,
          retryAfterSec: Math.max(classified.retryAfterSec ?? 0, 180),
        });
      }
      throw classified;
    }

    const payload = (await response.json()) as T | null;
    if (!payload || typeof payload !== 'object') {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Openverse returned an unreadable response payload.',
        providerId: this.id,
      });
    }

    return payload;
  }

  private mapAudioToTrack(raw: OpenverseAudioRaw): UnifiedTrack {
    const title = cleanText(raw.title, 'Untitled Openverse Audio');
    const artist = cleanText(raw.creator, 'Openverse Creator');
    const durationSec =
      typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0
        ? Math.max(1, Math.round(raw.duration / 1000))
        : null;

    const directAudioUrl = raw.url?.trim() || null;
    const sourceUrl = raw.foreign_landing_url?.trim() || directAudioUrl;

    const playbackPermission = directAudioUrl
      ? 'direct-stream-allowed'
      : sourceUrl
        ? 'external-link-only'
        : 'unavailable';

    const rights: TrackRightsMetadata =
      parseCreativeCommonsOrPdRights({
        licenseUrl: raw.license_url,
        licenseCode: raw.license,
        licenseVersion: raw.license_version,
        creator: artist,
        title,
        attributionText: raw.attribution,
        playbackPermission,
        verificationStatus: 'verified',
      }) ??
      buildUnknownRights({
        playbackPermission,
        attributionText: raw.attribution ?? `"${title}" by ${artist}`,
        licenseUrl: raw.license_url,
      });

    const primaryGenre =
      raw.genres?.[0] ??
      raw.tags?.find((t) => Boolean(t?.name))?.name ??
      raw.category ??
      null;

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: raw.id,
      title,
      artist,
      artistId: null,
      album: raw.audio_set?.title ? cleanText(raw.audio_set.title) : null,
      albumId: null,
      artworkUrl: raw.thumbnail ?? raw.audio_set?.thumbnail ?? null,
      duration: durationSec,
      releaseDate: null,
      genre: primaryGenre ? cleanText(primaryGenre) : null,
      sourceUrl,
      playbackType: directAudioUrl ? 'direct-audio' : 'external-link',
      availability: directAudioUrl || sourceUrl ? 'available' : 'unavailable',
      explicit: false,
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        upstreamSource: raw.source ?? raw.provider ?? null,
        filetype: raw.filetype ?? null,
        license: raw.license ?? null,
        licenseVersion: raw.license_version ?? null,
        licenseUrl: raw.license_url ?? null,
        attribution: raw.attribution ?? null,
        creatorUrl: raw.creator_url ?? null,
      },
    });
  }
}
