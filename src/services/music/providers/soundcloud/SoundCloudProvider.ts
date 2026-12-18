import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  normalizeArtist,
  normalizeTrack,
} from '../../core/MusicNormalizer.ts';
import {
  type MusicProvider,
  unsupportedListResult,
  unsupportedSingleResult,
} from '../../core/MusicProvider.ts';
import {
  buildProviderRestrictedRights,
  parseCreativeCommonsOrPdRights,
} from '../../core/RightsMetadata.ts';
import type {
  MusicAvailability,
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
  SoundCloudCollectionResponse,
  SoundCloudTokenResponse,
  SoundCloudTrackRaw,
  SoundCloudUserRaw,
} from './soundcloud.types.ts';

const SOUNDCLOUD_TOKEN_URL = 'https://secure.soundcloud.com/oauth/token';
const SOUNDCLOUD_API_BASE = 'https://api.soundcloud.com';

export interface SoundCloudProviderOptions {
  clientId?: string;
  clientSecret?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

function encodeBasicCredentials(clientId: string, clientSecret: string): string {
  const raw = `${clientId}:${clientSecret}`;
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(raw, 'utf8').toString('base64');
  }
  return btoa(raw);
}

function upgradeSoundCloudArtwork(url?: string | null): string | null {
  if (!url) return null;
  return url.replace('-large.', '-t500x500.');
}

export class SoundCloudProvider implements MusicProvider {
  public readonly id = 'soundcloud' as const;
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;
  private tokenCache: CachedToken | null = null;

  constructor(options: SoundCloudProviderOptions = {}) {
    this.clientId = options.clientId?.trim() || undefined;
    this.clientSecret = options.clientSecret?.trim() || undefined;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  getCapabilities(): MusicProviderCapabilities {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: true,
      getTrack: true,
      getAlbum: false,
      getArtist: true,
      pagination: true,
      directAudioMetadata: false,
      officialEmbed: true,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    const configured = Boolean(this.clientId && this.clientSecret);
    return {
      id: this.id,
      displayName: 'SoundCloud',
      description: 'Official SoundCloud OAuth 2.1 API track & creator discovery (official embed / permitted playback only).',
      officialDocsUrl: 'https://developers.soundcloud.com/docs/api/guide',
      integrationStatus: configured
        ? 'configured-and-tested'
        : 'implemented-not-configured',
      lifecycleStatus: configured ? 'configured' : 'requires-credentials',
      licensingSummary:
        'Respects per-track SoundCloud license metadata; playback strictly uses the official SoundCloud Widget embed (no stream scraping).',
      attributionPolicy:
        'Displays creator username, track title, and canonical SoundCloud permalink.',
      rateLimitSummary:
        'Strict OAuth token limits (50/12h per app, 30/hr per IP); tokens are cached in server memory.',
      enabled: this.enabled,
      configured,
      requiresCredentials: true,
      requiredEnvVars: ['SOUNDCLOUD_CLIENT_ID', 'SOUNDCLOUD_CLIENT_SECRET'],
      limitations: [
        'Requires registered SoundCloud OAuth 2.1 Client Credentials (SOUNDCLOUD_CLIENT_ID & SOUNDCLOUD_CLIENT_SECRET); new developer app registration is restricted by SoundCloud.',
        'OAuth tokens are cached in server memory to respect SoundCloud strict token rate limits.',
        'No scraping or unauthorized stream extraction; playback uses the official SoundCloud embed widget only.',
        'SoundCloud does not provide a canonical album catalog endpoint (searchAlbums/getAlbum return unsupported).',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest<
      SoundCloudTrackRaw[] | SoundCloudCollectionResponse<SoundCloudTrackRaw>
    >(
      '/tracks',
      {
        q: params.query,
        limit: String(params.limit),
        offset: String(offset),
        linked_partitioning: 'true',
        access: 'playable,preview',
      },
      params.signal,
    );

    const list = Array.isArray(raw) ? raw : raw.collection ?? [];
    const hasMore = Array.isArray(raw)
      ? list.length === params.limit
      : Boolean(raw.next_href);

    return {
      supported: true,
      items: list.map((item) => this.mapTrack(item)),
      hasMore,
    };
  }

  async searchAlbums(): Promise<ProviderListResult<UnifiedAlbum>> {
    return unsupportedListResult(
      'SoundCloud exposes playlists/sets rather than a canonical album catalog; album search is unsupported.',
    );
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest<
      SoundCloudUserRaw[] | SoundCloudCollectionResponse<SoundCloudUserRaw>
    >(
      '/users',
      {
        q: params.query,
        limit: String(params.limit),
        offset: String(offset),
        linked_partitioning: 'true',
      },
      params.signal,
    );

    const list = Array.isArray(raw) ? raw : raw.collection ?? [];
    const hasMore = Array.isArray(raw)
      ? list.length === params.limit
      : Boolean(raw.next_href);

    return {
      supported: true,
      items: list.map((user) => this.mapArtist(user)),
      hasMore,
    };
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const raw = await this.apiRequest<SoundCloudTrackRaw>(
      `/tracks/${encodeURIComponent(providerTrackId)}`,
      {},
      signal,
    );
    return { supported: true, item: raw?.id ? this.mapTrack(raw) : null };
  }

  async getAlbum(): Promise<ProviderSingleResult<UnifiedAlbum>> {
    return unsupportedSingleResult(
      'SoundCloud does not provide a canonical album catalog endpoint.',
    );
  }

  async getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const raw = await this.apiRequest<SoundCloudUserRaw>(
      `/users/${encodeURIComponent(providerArtistId)}`,
      {},
      signal,
    );
    return { supported: true, item: raw?.id ? this.mapArtist(raw) : null };
  }

  private async getAccessToken(signal?: AbortSignal): Promise<string> {
    if (!this.clientId || !this.clientSecret) {
      throw new MusicEngineError({
        code: 'PROVIDER_NOT_CONFIGURED',
        message:
          'SoundCloud requires SOUNDCLOUD_CLIENT_ID and SOUNDCLOUD_CLIENT_SECRET on the server.',
        providerId: this.id,
      });
    }

    if (this.tokenCache && Date.now() < this.tokenCache.expiresAtMs) {
      return this.tokenCache.accessToken;
    }

    const basic = encodeBasicCredentials(this.clientId, this.clientSecret);
    const response = await this.fetchFn(SOUNDCLOUD_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json; charset=utf-8',
      },
      body: 'grant_type=client_credentials',
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(response.status, this.id, 'SoundCloud');
    }

    const tokenPayload = (await response.json()) as Partial<SoundCloudTokenResponse>;
    if (!tokenPayload?.access_token) {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'SoundCloud OAuth token response did not contain an access token.',
        providerId: this.id,
      });
    }

    const ttlSec = Math.max(60, (tokenPayload.expires_in ?? 3600) - 60);
    this.tokenCache = {
      accessToken: tokenPayload.access_token,
      expiresAtMs: Date.now() + ttlSec * 1000,
    };

    return this.tokenCache.accessToken;
  }

  private async apiRequest<T>(
    path: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    const token = await this.getAccessToken(signal);
    const url = new URL(`${SOUNDCLOUD_API_BASE}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json; charset=utf-8',
      },
      signal,
    });

    if (response.status === 401) {
      // Invalidate stale cached token so next attempt refreshes cleanly
      this.tokenCache = null;
    }

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'SoundCloud',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as T | null;
    if (!payload || typeof payload !== 'object') {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'SoundCloud API returned an unreadable payload.',
        providerId: this.id,
      });
    }

    return payload;
  }

  private mapTrack(raw: SoundCloudTrackRaw): UnifiedTrack {
    const durationSec =
      typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0
        ? Math.round(raw.duration / 1000)
        : null;

    let availability: MusicAvailability = 'available';
    if (raw.access === 'blocked') {
      availability = 'region-restricted';
    } else if (raw.streamable === false && raw.access !== 'playable') {
      availability = 'unavailable';
    }

    const title = raw.title ?? 'Untitled SoundCloud Track';
    const artist = raw.user?.username ?? raw.user?.full_name ?? 'SoundCloud Creator';
    const playbackPermission = raw.permalink_url ? 'official-embed-only' : 'external-link-only';

    const rights =
      parseCreativeCommonsOrPdRights({
        licenseCode: raw.license,
        creator: artist,
        title,
        playbackPermission,
        verificationStatus: 'unverified',
        sourceNotice:
          'License reported by SoundCloud creator; playback runs through the official SoundCloud Widget.',
      }) ??
      buildProviderRestrictedRights({
        providerName: 'SoundCloud',
        playbackPermission,
        licenseName: 'SoundCloud All Rights Reserved (Official Embed Only)',
        licenseUrl: 'https://soundcloud.com/terms-of-use',
        attributionText: `"${title}" by ${artist} on SoundCloud`,
      });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: String(raw.id),
      title,
      artist,
      artistId: raw.user?.id != null ? String(raw.user.id) : null,
      album: null,
      albumId: null,
      artworkUrl: upgradeSoundCloudArtwork(raw.artwork_url ?? raw.user?.avatar_url),
      duration: durationSec,
      releaseDate: raw.created_at ? raw.created_at.slice(0, 10) : null,
      genre: raw.genre ?? null,
      sourceUrl: raw.permalink_url ?? null,
      playbackType: raw.permalink_url ? 'official-embed' : 'external-link',
      availability,
      explicit: false,
      rights,
      metadata: {
        urn: raw.urn ?? null,
        access: raw.access ?? null,
        license: raw.license ?? null,
        widgetEmbedUrl: raw.permalink_url
          ? `https://w.soundcloud.com/player/?url=${encodeURIComponent(raw.permalink_url)}`
          : null,
      },
    });
  }

  private mapArtist(raw: SoundCloudUserRaw): UnifiedArtist {
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: String(raw.id),
      name: raw.username ?? raw.full_name ?? 'SoundCloud Creator',
      artworkUrl: upgradeSoundCloudArtwork(raw.avatar_url),
      biography: raw.description ?? null,
      genres: [],
      albums: [],
      sourceUrl: raw.permalink_url ?? null,
      metadata: {
        urn: raw.urn ?? null,
        city: raw.city ?? null,
        country: raw.country ?? null,
      },
    });
  }
}
