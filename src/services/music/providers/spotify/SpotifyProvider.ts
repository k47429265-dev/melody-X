import {
  buildOfficialSpotifyEmbedUrl,
  isValidSpotifyBase62Id,
  sanitizeSafeImageUrl,
  validateSafeExternalPlaybackUrl,
} from '../../../playback/MediaUrlValidator.ts';
import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  cleanText,
  normalizeAlbum,
  normalizeArtist,
  normalizeTrack,
} from '../../core/MusicNormalizer.ts';
import type { MusicProvider } from '../../core/MusicProvider.ts';
import { buildProviderRestrictedRights } from '../../core/RightsMetadata.ts';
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
  SpotifyAlbumFullRaw,
  SpotifyAlbumMiniRaw,
  SpotifyArtistFullRaw,
  SpotifyAudioFeaturesRaw,
  SpotifyAudioFeaturesResult,
  SpotifyImageRaw,
  SpotifyPaging,
  SpotifyPlaylistFullRaw,
  SpotifyPlaylistSummaryRaw,
  SpotifySearchResponse,
  SpotifyTokenResponse,
  SpotifyTrackRaw,
} from './spotify.types.ts';

const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';

export interface SpotifyProviderOptions {
  clientId?: string;
  clientSecret?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

export interface NormalizedSpotifyPlaylistSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly artworkUrl: string | null;
  readonly ownerName: string;
  readonly trackCount: number;
  readonly isPublic: boolean | null;
  readonly uri: string;
  readonly externalUrl: string | null;
}

export interface NormalizedSpotifyPlaylistDetail extends NormalizedSpotifyPlaylistSummary {
  readonly tracks: readonly UnifiedTrack[];
}

export interface NormalizedSpotifyPlaylistTrackItem {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSec: number | null;
  readonly isrc: string | null;
  readonly artworkUrl: string | null;
}

export interface NormalizedSpotifyPlaylistTracksPage {
  readonly playlistId: string;
  readonly items: readonly NormalizedSpotifyPlaylistTrackItem[];
  readonly offset: number;
  readonly limit: number;
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextOffset: number | null;
  readonly skippedUnavailableCount: number;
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

function pickBestSpotifyImage(images?: SpotifyImageRaw[] | null): string | null {
  if (!Array.isArray(images) || images.length === 0) return null;
  const sorted = [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  for (const img of sorted) {
    const safe = sanitizeSafeImageUrl(img?.url);
    if (safe) return safe;
  }
  return null;
}

function joinArtistNames(
  artists?: Array<{ name?: string | null }> | null,
  fallback = 'Spotify Artist',
): string {
  if (!Array.isArray(artists) || artists.length === 0) return fallback;
  const names = artists.map((a) => a?.name?.trim()).filter(Boolean) as string[];
  return names.length > 0 ? cleanText(names.join(', '), fallback) : fallback;
}

export class SpotifyProvider implements MusicProvider {
  public readonly id = 'spotify' as const;
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;
  private tokenCache: CachedToken | null = null;

  constructor(options: SpotifyProviderOptions = {}) {
    this.clientId = options.clientId?.trim() || undefined;
    this.clientSecret = options.clientSecret?.trim() || undefined;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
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
      directAudioMetadata: false,
      officialEmbed: true,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    const configured = this.isConfigured();
    return {
      id: this.id,
      displayName: 'Spotify',
      description:
        'Official Spotify Web API catalog IDs, ISRCs, audio features, user playlists, and Spotify Web Playback SDK / official embeds.',
      officialDocsUrl: 'https://developer.spotify.com/documentation/web-api',
      integrationStatus: configured
        ? 'configured-and-tested'
        : 'implemented-not-configured',
      lifecycleStatus: configured ? 'configured' : 'requires-credentials',
      licensingSummary:
        'Official Spotify Web API metadata, audio features, playlists, and Web Playback SDK / embed playback only. 30-second preview clips and stream ripping are never used.',
      attributionPolicy:
        'Displays canonical Spotify Track ID, URI, ISRC, artist credits, and official Spotify links.',
      rateLimitSummary:
        'Uses Spotify OAuth 2.0 Client Credentials (catalog/public playlists) and User Authorization Code OAuth (Web Playback SDK & private playlists).',
      enabled: this.enabled,
      configured,
      requiresCredentials: true,
      requiredEnvVars: ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET'],
      limitations: [
        'Requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET on the server.',
        'Interactive full-track Web Playback SDK requires a connected Spotify Premium account; non-Premium / guest sessions use official Spotify Embeds or non-YouTube/YouTube full-length resolution.',
        'Spotify may restrict /audio-features on newly registered Developer apps depending on Spotify quota policies.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest<SpotifySearchResponse>(
      '/search',
      {
        q: params.query,
        type: 'track',
        limit: String(Math.min(params.limit, 50)),
        offset: String(offset),
      },
      { signal: params.signal },
    );

    const items = (raw.tracks?.items ?? [])
      .filter((item) => isValidSpotifyBase62Id(item?.id))
      .map((item) => this.mapTrack(item));

    return {
      supported: true,
      items,
      total: raw.tracks?.total,
      hasMore: Boolean(raw.tracks?.next),
    };
  }

  async searchAlbums(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedAlbum>> {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest<SpotifySearchResponse>(
      '/search',
      {
        q: params.query,
        type: 'album',
        limit: String(Math.min(params.limit, 50)),
        offset: String(offset),
      },
      { signal: params.signal },
    );

    const items = (raw.albums?.items ?? [])
      .filter((item) => isValidSpotifyBase62Id(item?.id))
      .map((item) => this.mapAlbum(item));

    return {
      supported: true,
      items,
      total: raw.albums?.total,
      hasMore: Boolean(raw.albums?.next),
    };
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest<SpotifySearchResponse>(
      '/search',
      {
        q: params.query,
        type: 'artist',
        limit: String(Math.min(params.limit, 50)),
        offset: String(offset),
      },
      { signal: params.signal },
    );

    const items = (raw.artists?.items ?? [])
      .filter((item) => isValidSpotifyBase62Id(item?.id))
      .map((item) => this.mapArtist(item));

    return {
      supported: true,
      items,
      total: raw.artists?.total,
      hasMore: Boolean(raw.artists?.next),
    };
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.replace(/^spotify:track:/, '').trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return { supported: true, item: null };
    }

    const raw = await this.apiRequest<SpotifyTrackRaw>(
      `/tracks/${encodeURIComponent(cleanId)}`,
      {},
      { signal },
    );
    return {
      supported: true,
      item: raw && isValidSpotifyBase62Id(raw.id) ? this.mapTrack(raw) : null,
    };
  }

  async getAlbum(
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const cleanId = providerAlbumId.replace(/^spotify:album:/, '').trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return { supported: true, item: null };
    }

    const raw = await this.apiRequest<SpotifyAlbumFullRaw>(
      `/albums/${encodeURIComponent(cleanId)}`,
      {},
      { signal },
    );
    return {
      supported: true,
      item: raw && isValidSpotifyBase62Id(raw.id) ? this.mapAlbum(raw) : null,
    };
  }

  async getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const cleanId = providerArtistId.replace(/^spotify:artist:/, '').trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return { supported: true, item: null };
    }

    const raw = await this.apiRequest<SpotifyArtistFullRaw>(
      `/artists/${encodeURIComponent(cleanId)}`,
      {},
      { signal },
    );
    return {
      supported: true,
      item: raw && isValidSpotifyBase62Id(raw.id) ? this.mapArtist(raw) : null,
    };
  }

  async getAudioFeatures(
    trackId: string,
    options?: { accessToken?: string; signal?: AbortSignal },
  ): Promise<SpotifyAudioFeaturesResult> {
    const cleanId = trackId.replace(/^spotify:track:/, '').trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return {
        available: false,
        trackId: cleanId,
        features: null,
        reason: 'Invalid Spotify Track ID.',
      };
    }

    try {
      const token = options?.accessToken || (await this.getClientCredentialsToken(options?.signal));
      const url = `${SPOTIFY_API_BASE}/audio-features/${encodeURIComponent(cleanId)}`;
      const response = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: options?.signal,
      });

      if (response.status === 403 || response.status === 404) {
        return {
          available: false,
          trackId: cleanId,
          features: null,
          reason:
            response.status === 403
              ? 'Spotify Audio Features access is restricted for this Spotify Developer app quota.'
              : 'Audio features are not available for this Spotify track.',
        };
      }

      if (response.status === 401 && !options?.accessToken) {
        this.tokenCache = null;
      }

      if (!response.ok) {
        throw classifyHttpStatus(
          response.status,
          this.id,
          'Spotify',
          response.headers.get('Retry-After'),
        );
      }

      const raw = (await response.json()) as SpotifyAudioFeaturesRaw | null;
      if (!raw || typeof raw !== 'object') {
        return {
          available: false,
          trackId: cleanId,
          features: null,
          reason: 'Malformed Spotify audio features response.',
        };
      }

      return {
        available: true,
        trackId: cleanId,
        features: {
          tempo: typeof raw.tempo === 'number' ? Math.round(raw.tempo * 10) / 10 : null,
          energy: typeof raw.energy === 'number' ? raw.energy : null,
          danceability: typeof raw.danceability === 'number' ? raw.danceability : null,
          valence: typeof raw.valence === 'number' ? raw.valence : null,
          acousticness: typeof raw.acousticness === 'number' ? raw.acousticness : null,
          instrumentalness:
            typeof raw.instrumentalness === 'number' ? raw.instrumentalness : null,
          liveness: typeof raw.liveness === 'number' ? raw.liveness : null,
          speechiness: typeof raw.speechiness === 'number' ? raw.speechiness : null,
          loudness: typeof raw.loudness === 'number' ? raw.loudness : null,
          key: typeof raw.key === 'number' ? raw.key : null,
          mode: typeof raw.mode === 'number' ? raw.mode : null,
          timeSignature:
            typeof raw.time_signature === 'number' ? raw.time_signature : null,
        },
      };
    } catch (error) {
      if (error instanceof MusicEngineError) throw error;
      return {
        available: false,
        trackId: cleanId,
        features: null,
        reason: 'Unable to fetch Spotify audio features right now.',
      };
    }
  }

  async getUserPlaylists(
    accessToken: string,
    limit = 50,
    signal?: AbortSignal,
    options?: { fetchAll?: boolean; offset?: number; maxItems?: number },
  ): Promise<NormalizedSpotifyPlaylistSummary[]> {
    const pageLimit = Math.min(Math.max(limit, 1), 50);
    const maxItems = Math.min(Math.max(options?.maxItems ?? 200, 1), 500);
    const collected: NormalizedSpotifyPlaylistSummary[] = [];
    let currentOffset = Math.max(0, Math.floor(options?.offset ?? 0));
    const fetchAll = options?.fetchAll ?? true;

    while (collected.length < maxItems) {
      const raw = await this.apiRequest<SpotifyPaging<SpotifyPlaylistSummaryRaw>>(
        '/me/playlists',
        {
          limit: String(pageLimit),
          offset: String(currentOffset),
        },
        { accessToken, signal },
      );

      const pageItems = (raw.items ?? [])
        .filter((item) => isValidSpotifyBase62Id(item?.id))
        .map((item) => ({
          id: item.id,
          name: cleanText(item.name, 'Untitled Spotify Playlist'),
          description: item.description ? cleanText(item.description) : null,
          artworkUrl: pickBestSpotifyImage(item.images),
          ownerName: cleanText(item.owner?.display_name, 'Spotify User'),
          trackCount: item.tracks?.total ?? item.items?.total ?? 0,
          isPublic: item.public ?? null,
          uri: item.uri || `spotify:playlist:${item.id}`,
          externalUrl: validateSafeExternalPlaybackUrl(item.external_urls?.spotify),
        }));

      collected.push(...pageItems);

      if (!fetchAll || !raw.next || (raw.items?.length ?? 0) === 0) {
        break;
      }
      currentOffset += raw.items?.length ?? pageLimit;
    }

    return collected.slice(0, maxItems);
  }

  async getPlaylistTracksPage(
    playlistId: string,
    options: {
      accessToken?: string;
      offset?: number;
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<NormalizedSpotifyPlaylistTracksPage> {
    const cleanId = playlistId.replace(/^spotify:playlist:/, '').trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      throw new MusicEngineError({
        code: 'INVALID_QUERY',
        message: 'Invalid Spotify Playlist ID.',
        providerId: this.id,
      });
    }

    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = Math.min(Math.max(Math.floor(options.limit ?? 100), 1), 100);

    const raw = await this.apiRequest<
      SpotifyPaging<{ track?: SpotifyTrackRaw | null; item?: SpotifyTrackRaw | null }>
    >(
      `/playlists/${encodeURIComponent(cleanId)}/tracks`,
      {
        offset: String(offset),
        limit: String(limit),
        additional_types: 'track',
      },
      { accessToken: options.accessToken, signal: options.signal },
    );

    const items: NormalizedSpotifyPlaylistTrackItem[] = [];
    let skippedUnavailableCount = 0;

    for (const entry of raw.items ?? []) {
      const candidate = entry?.track ?? entry?.item;
      if (!candidate || !isValidSpotifyBase62Id(candidate.id)) {
        skippedUnavailableCount += 1;
        continue;
      }
      const mapped = this.mapTrack(candidate);
      items.push({
        id: candidate.id,
        title: mapped.title,
        artist: mapped.artist,
        album: mapped.album,
        durationSec: mapped.duration,
        isrc: mapped.isrc ?? null,
        artworkUrl: mapped.artworkUrl,
      });
    }

    const total = typeof raw.total === 'number' ? raw.total : offset + items.length;
    const rawCount = (raw.items ?? []).length;
    const hasMore = Boolean(raw.next) && rawCount > 0 && offset + rawCount < total;

    return {
      playlistId: cleanId,
      items,
      offset,
      limit,
      total,
      hasMore,
      nextOffset: hasMore ? offset + rawCount : null,
      skippedUnavailableCount,
    };
  }

  async getPlaylist(
    playlistId: string,
    options?: { accessToken?: string; signal?: AbortSignal },
  ): Promise<NormalizedSpotifyPlaylistDetail | null> {
    const cleanId = playlistId.replace(/^spotify:playlist:/, '').trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      throw new MusicEngineError({
        code: 'INVALID_QUERY',
        message: 'Invalid Spotify Playlist ID.',
        providerId: this.id,
      });
    }

    const raw = await this.apiRequest<SpotifyPlaylistFullRaw>(
      `/playlists/${encodeURIComponent(cleanId)}`,
      { additional_types: 'track' },
      { accessToken: options?.accessToken, signal: options?.signal },
    );
    if (!raw || !isValidSpotifyBase62Id(raw.id)) {
      return null;
    }

    const rawItems = raw.tracks?.items ?? [];
    const tracks: UnifiedTrack[] = [];
    for (const entry of rawItems) {
      const candidate = entry?.track ?? entry?.item;
      if (candidate && isValidSpotifyBase62Id(candidate.id)) {
        tracks.push(this.mapTrack(candidate));
      }
    }

    return {
      id: raw.id,
      name: cleanText(raw.name, 'Untitled Spotify Playlist'),
      description: raw.description ? cleanText(raw.description) : null,
      artworkUrl: pickBestSpotifyImage(raw.images),
      ownerName: cleanText(raw.owner?.display_name, 'Spotify User'),
      trackCount: raw.tracks?.total ?? tracks.length,
      isPublic: raw.public ?? null,
      uri: raw.uri || `spotify:playlist:${raw.id}`,
      externalUrl: validateSafeExternalPlaybackUrl(raw.external_urls?.spotify),
      tracks,
    };
  }

  private async getClientCredentialsToken(signal?: AbortSignal): Promise<string> {
    if (!this.clientId || !this.clientSecret) {
      throw new MusicEngineError({
        code: 'PROVIDER_NOT_CONFIGURED',
        message: 'Spotify requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET on the server.',
        providerId: this.id,
      });
    }

    if (this.tokenCache && Date.now() < this.tokenCache.expiresAtMs) {
      return this.tokenCache.accessToken;
    }

    const basic = encodeBasicCredentials(this.clientId, this.clientSecret);
    const response = await this.fetchFn(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: 'grant_type=client_credentials',
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Spotify',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as Partial<SpotifyTokenResponse> | null;
    if (!payload?.access_token) {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Spotify token response did not include an access token.',
        providerId: this.id,
      });
    }

    const ttlSec = Math.max(60, (payload.expires_in ?? 3600) - 60);
    this.tokenCache = {
      accessToken: payload.access_token,
      expiresAtMs: Date.now() + ttlSec * 1000,
    };
    return this.tokenCache.accessToken;
  }

  private async apiRequest<T>(
    path: string,
    queryParams: Record<string, string>,
    options: { accessToken?: string; signal?: AbortSignal } = {},
  ): Promise<T> {
    const token =
      options.accessToken || (await this.getClientCredentialsToken(options.signal));
    const url = new URL(`${SPOTIFY_API_BASE}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: options.signal,
    });

    if (response.status === 401 && !options.accessToken) {
      this.tokenCache = null;
    }

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Spotify',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as T | null;
    if (!payload || typeof payload !== 'object') {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Spotify Web API returned an unreadable payload.',
        providerId: this.id,
      });
    }
    return payload;
  }

  public mapTrack(raw: SpotifyTrackRaw, fallbackAlbum?: SpotifyAlbumMiniRaw): UnifiedTrack {
    const album = raw.album ?? fallbackAlbum;
    const title = cleanText(raw.name, 'Untitled Spotify Track');
    const artist = joinArtistNames(raw.artists, 'Spotify Artist');
    const primaryArtistId = raw.artists?.[0]?.id ?? null;
    const durationSec =
      typeof raw.duration_ms === 'number' && Number.isFinite(raw.duration_ms) && raw.duration_ms > 0
        ? Math.round(raw.duration_ms / 1000)
        : null;
    const spotifyId = raw.id;
    const spotifyUri = raw.uri || `spotify:track:${spotifyId}`;
    const sourceUrl =
      validateSafeExternalPlaybackUrl(raw.external_urls?.spotify) ??
      `https://open.spotify.com/track/${encodeURIComponent(spotifyId)}`;
    const embedUrl = buildOfficialSpotifyEmbedUrl(spotifyId);
    const availability: MusicAvailability =
      raw.is_playable === false ? 'region-restricted' : 'available';

    const rights = buildProviderRestrictedRights({
      providerName: 'Spotify',
      playbackPermission: 'official-embed-only',
      licenseName: 'Spotify Official Web Playback SDK / Embed',
      licenseUrl: 'https://www.spotify.com/legal/end-user-agreement/',
      attributionText: `"${title}" by ${artist} on Spotify`,
      notice:
        'Full interactive playback uses Spotify Web Playback SDK (Premium) or the official Spotify Embed player; 30-second preview clips and stream extraction are never used.',
    });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: spotifyId,
      isrc: raw.external_ids?.isrc ?? null,
      title,
      artist,
      artistId: primaryArtistId,
      album: album?.name ? cleanText(album.name) : null,
      albumId: album?.id ?? null,
      artworkUrl: pickBestSpotifyImage(album?.images),
      duration: durationSec,
      releaseDate: album?.release_date ? album.release_date.slice(0, 10) : null,
      genre: null,
      sourceUrl,
      playbackType: embedUrl ? 'official-embed' : 'external-link',
      availability,
      explicit: Boolean(raw.explicit),
      rights,
      metadata: {
        spotifyId,
        spotifyUri,
        popularity: typeof raw.popularity === 'number' ? raw.popularity : null,
        trackNumber: typeof raw.track_number === 'number' ? raw.track_number : null,
        discNumber: typeof raw.disc_number === 'number' ? raw.disc_number : null,
        embedUrl,
      },
    });
  }

  private mapAlbum(raw: SpotifyAlbumFullRaw): UnifiedAlbum {
    const title = cleanText(raw.name, 'Untitled Spotify Album');
    const artist = joinArtistNames(raw.artists, 'Spotify Artist');
    const tracks = (raw.tracks?.items ?? [])
      .filter((t) => isValidSpotifyBase62Id(t?.id))
      .map((t) => this.mapTrack(t, raw));

    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: raw.id,
      title,
      artist,
      artistId: raw.artists?.[0]?.id ?? null,
      artworkUrl: pickBestSpotifyImage(raw.images),
      releaseDate: raw.release_date ? raw.release_date.slice(0, 10) : null,
      trackCount: raw.total_tracks ?? raw.tracks?.total ?? (tracks.length > 0 ? tracks.length : null),
      tracks,
      sourceUrl:
        validateSafeExternalPlaybackUrl(raw.external_urls?.spotify) ??
        `https://open.spotify.com/album/${encodeURIComponent(raw.id)}`,
      metadata: {
        spotifyId: raw.id,
        spotifyUri: raw.uri || `spotify:album:${raw.id}`,
        albumType: raw.album_type ?? null,
        label: raw.label ?? null,
      },
    });
  }

  private mapArtist(raw: SpotifyArtistFullRaw): UnifiedArtist {
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: raw.id,
      name: cleanText(raw.name, 'Spotify Artist'),
      artworkUrl: pickBestSpotifyImage(raw.images),
      biography: null,
      genres: Array.isArray(raw.genres) ? raw.genres.slice(0, 6) : [],
      albums: [],
      sourceUrl:
        validateSafeExternalPlaybackUrl(raw.external_urls?.spotify) ??
        `https://open.spotify.com/artist/${encodeURIComponent(raw.id)}`,
      metadata: {
        spotifyId: raw.id,
        spotifyUri: raw.uri || `spotify:artist:${raw.id}`,
        followerCount: raw.followers?.total ?? null,
        popularity: raw.popularity ?? null,
      },
    });
  }
}
