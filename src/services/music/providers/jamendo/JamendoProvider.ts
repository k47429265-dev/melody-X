import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  normalizeAlbum,
  normalizeArtist,
  normalizeTrack,
  parseFlexibleDuration,
} from '../../core/MusicNormalizer.ts';
import type { MusicProvider } from '../../core/MusicProvider.ts';
import {
  buildUnknownRights,
  parseCreativeCommonsOrPdRights,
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
  JamendoAlbumRaw,
  JamendoApiResponse,
  JamendoArtistRaw,
  JamendoTrackRaw,
} from './jamendo.types.ts';

const JAMENDO_API_BASE = 'https://api.jamendo.com/v3.0';

export interface JamendoProviderOptions {
  clientId?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

export class JamendoProvider implements MusicProvider {
  public readonly id = 'jamendo' as const;
  private readonly clientId?: string;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: JamendoProviderOptions = {}) {
    this.clientId = options.clientId?.trim() || undefined;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  getCapabilities(): MusicProviderCapabilities {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: true,
      getTrack: true,
      getAlbum: true,
      getArtist: true,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    const configured = Boolean(this.clientId);
    return {
      id: this.id,
      displayName: 'Jamendo',
      description: 'Creative Commons independent music catalog via Jamendo API v3.0.',
      officialDocsUrl: 'https://developer.jamendo.com/v3.0',
      integrationStatus: configured
        ? 'configured-and-tested'
        : 'implemented-not-configured',
      lifecycleStatus: configured ? 'configured' : 'requires-credentials',
      licensingSummary:
        'Independent Creative Commons catalog (per-track license_ccurl); commercial usage requires separate Jamendo Licensing.',
      attributionPolicy:
        'Displays artist credit, Creative Commons license URL, and Jamendo share link.',
      rateLimitSummary:
        'Requires registered JAMENDO_CLIENT_ID; free tier allows non-commercial API usage.',
      enabled: this.enabled,
      configured,
      requiresCredentials: true,
      requiredEnvVars: ['JAMENDO_CLIENT_ID'],
      limitations: [
        'Requires a registered Jamendo API client_id configured in server environment.',
        'Non-commercial streaming subject to Creative Commons license per track.',
        'Direct audio playback uses authorized Jamendo MP3 stream URLs validated via host allowlist.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request<JamendoTrackRaw>(
      '/tracks/',
      {
        search: params.query,
        limit: String(params.limit),
        offset: String(offset),
        include: 'musicinfo+licenses',
        imagesize: '400',
        audioformat: 'mp32',
      },
      params.signal,
    );

    const items = data.results.map((raw) => this.mapTrack(raw));
    return {
      supported: true,
      items,
      total: data.headers.results_count,
      hasMore: Boolean(data.headers.next) || items.length === params.limit,
    };
  }

  async searchAlbums(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedAlbum>> {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request<JamendoAlbumRaw>(
      '/albums/',
      {
        namesearch: params.query,
        limit: String(params.limit),
        offset: String(offset),
        imagesize: '400',
      },
      params.signal,
    );

    const items = data.results.map((raw) => this.mapAlbum(raw));
    return {
      supported: true,
      items,
      total: data.headers.results_count,
      hasMore: Boolean(data.headers.next) || items.length === params.limit,
    };
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request<JamendoArtistRaw>(
      '/artists/',
      {
        namesearch: params.query,
        limit: String(params.limit),
        offset: String(offset),
      },
      params.signal,
    );

    const items = data.results.map((raw) => this.mapArtist(raw));
    return {
      supported: true,
      items,
      total: data.headers.results_count,
      hasMore: Boolean(data.headers.next) || items.length === params.limit,
    };
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const data = await this.request<JamendoTrackRaw>(
      '/tracks/',
      {
        id: providerTrackId,
        include: 'musicinfo+licenses',
        imagesize: '500',
      },
      signal,
    );
    const raw = data.results[0];
    return { supported: true, item: raw ? this.mapTrack(raw) : null };
  }

  async getAlbum(
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const data = await this.request<JamendoAlbumRaw>(
      '/albums/tracks/',
      {
        id: providerAlbumId,
        imagesize: '500',
      },
      signal,
    );
    const raw = data.results[0];
    return { supported: true, item: raw ? this.mapAlbum(raw) : null };
  }

  async getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const data = await this.request<JamendoArtistRaw>(
      '/artists/albums/',
      {
        id: providerArtistId,
      },
      signal,
    );
    const raw = data.results[0];
    return { supported: true, item: raw ? this.mapArtist(raw) : null };
  }

  private async request<T>(
    path: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<JamendoApiResponse<T>> {
    if (!this.clientId) {
      throw new MusicEngineError({
        code: 'PROVIDER_NOT_CONFIGURED',
        message: 'Jamendo requires JAMENDO_CLIENT_ID to be configured on the server.',
        providerId: this.id,
      });
    }

    const url = new URL(`${JAMENDO_API_BASE}${path}`);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('format', 'json');
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Jamendo',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as Partial<JamendoApiResponse<T>>;
    if (!payload || !payload.headers || !Array.isArray(payload.results)) {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Jamendo returned an unexpected payload structure.',
        providerId: this.id,
      });
    }

    if (payload.headers.status === 'failed') {
      const code = payload.headers.code === 5 ? 'INVALID_CREDENTIALS' : 'NETWORK_ERROR';
      throw new MusicEngineError({
        code,
        message:
          code === 'INVALID_CREDENTIALS'
            ? 'Jamendo rejected the configured client_id.'
            : 'Jamendo API reported an upstream request failure.',
        providerId: this.id,
      });
    }

    return payload as JamendoApiResponse<T>;
  }

  private mapTrack(raw: JamendoTrackRaw): UnifiedTrack {
    const primaryGenre = raw.musicinfo?.tags?.genres?.[0] ?? null;
    const playbackPermission = raw.audio ? 'direct-stream-allowed' : 'external-link-only';
    const rights =
      parseCreativeCommonsOrPdRights({
        licenseUrl: raw.license_ccurl,
        creator: raw.artist_name,
        title: raw.name,
        playbackPermission,
        verificationStatus: 'verified',
      }) ??
      buildUnknownRights({
        playbackPermission,
        attributionText: `"${raw.name}" by ${raw.artist_name} (Jamendo)`,
        licenseUrl: raw.license_ccurl,
      });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: raw.id,
      title: raw.name,
      artist: raw.artist_name,
      artistId: raw.artist_id,
      album: raw.album_name ?? null,
      albumId: raw.album_id ?? null,
      artworkUrl: raw.album_image ?? raw.image ?? null,
      duration: parseFlexibleDuration(raw.duration),
      releaseDate: raw.releasedate ?? null,
      genre: primaryGenre,
      sourceUrl: raw.shareurl ?? null,
      playbackType: raw.audio ? 'direct-audio' : 'external-link',
      availability: raw.audio ? 'available' : 'unavailable',
      explicit: false,
      rights,
      metadata: {
        audioStreamUrl: raw.audio ?? null,
        downloadAllowed: Boolean(raw.audiodownload_allowed),
        licenseUrl: raw.license_ccurl ?? null,
        genres: raw.musicinfo?.tags?.genres ?? [],
      },
    });
  }

  private mapAlbum(raw: JamendoAlbumRaw): UnifiedAlbum {
    const tracks = (raw.tracks ?? []).map((t) =>
      normalizeTrack({
        providerId: this.id,
        providerTrackId: t.id,
        title: t.name,
        artist: raw.artist_name,
        artistId: raw.artist_id,
        album: raw.name,
        albumId: raw.id,
        artworkUrl: raw.image ?? null,
        duration: parseFlexibleDuration(t.duration),
        releaseDate: raw.releasedate ?? null,
        sourceUrl: raw.shareurl ?? null,
        playbackType: t.audio ? 'direct-audio' : 'external-link',
        availability: t.audio ? 'available' : 'unavailable',
        metadata: {
          audioStreamUrl: t.audio ?? null,
          licenseUrl: t.license_ccurl ?? null,
          position: t.position ?? null,
        },
      }),
    );

    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: raw.id,
      title: raw.name,
      artist: raw.artist_name,
      artistId: raw.artist_id,
      artworkUrl: raw.image ?? null,
      releaseDate: raw.releasedate ?? null,
      trackCount: tracks.length > 0 ? tracks.length : null,
      tracks,
      sourceUrl: raw.shareurl ?? null,
      metadata: {
        zipAllowed: Boolean(raw.zip_allowed),
      },
    });
  }

  private mapArtist(raw: JamendoArtistRaw): UnifiedArtist {
    const albums = (raw.albums ?? []).map((a) =>
      normalizeAlbum({
        providerId: this.id,
        providerAlbumId: a.id,
        title: a.name,
        artist: raw.name,
        artistId: raw.id,
        artworkUrl: a.image ?? null,
        releaseDate: a.releasedate ?? null,
        sourceUrl: raw.shareurl ?? null,
      }),
    );

    return normalizeArtist({
      providerId: this.id,
      providerArtistId: raw.id,
      name: raw.name,
      artworkUrl: raw.image ?? null,
      biography: null,
      genres: [],
      albums,
      sourceUrl: raw.shareurl ?? raw.website ?? null,
      metadata: {
        joinDate: raw.joindate ?? null,
        website: raw.website ?? null,
      },
    });
  }
}
