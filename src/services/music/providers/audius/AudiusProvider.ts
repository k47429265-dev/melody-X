import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  cleanText,
  normalizeAlbum,
  normalizeArtist,
  normalizeTrack,
  parseFlexibleDuration,
} from '../../core/MusicNormalizer.ts';
import type { MusicProvider } from '../../core/MusicProvider.ts';
import {
  buildProviderRestrictedRights,
  parseCreativeCommonsOrPdRights,
  type TrackRightsMetadata,
} from '../../core/RightsMetadata.ts';
import type {
  MusicAvailability,
  MusicPlaybackType,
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
  AudiusArtwork,
  AudiusDataResponse,
  AudiusPlaylistRaw,
  AudiusTrackRaw,
  AudiusUserRaw,
} from './audius.types.ts';

const AUDIUS_API_BASE = 'https://api.audius.co/v1';
const AUDIUS_WEB_BASE = 'https://audius.co';

export interface AudiusProviderOptions {
  appName?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

function pickAudiusArtwork(artwork?: AudiusArtwork | null): string | null {
  return artwork?.['480x480'] ?? artwork?.['1000x1000'] ?? artwork?.['150x150'] ?? null;
}

function buildAudiusPermalink(permalink?: string | null): string | null {
  if (!permalink) return null;
  const trimmed = permalink.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${AUDIUS_WEB_BASE}${normalizedPath}`;
}

export class AudiusProvider implements MusicProvider {
  public readonly id = 'audius' as const;
  private readonly appName: string;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: AudiusProviderOptions = {}) {
    this.appName = options.appName?.trim() || 'UnifiedMusic';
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
    return {
      id: this.id,
      displayName: 'Audius',
      description:
        'Open independent artist streaming catalog via the official Audius REST API v1 (no API key required).',
      officialDocsUrl: 'https://docs.audius.org/developers/api/',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Artist-published streams authorized via the official Audius API; gated/paid tracks are respected and never bypassed.',
      attributionPolicy:
        'Displays artist name, track title, and canonical Audius permalink; redistribution depends on artist license.',
      rateLimitSummary:
        'Public REST endpoints identified by app_name; subject to standard fair-use throttling.',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ['AUDIUS_APP_NAME'],
      limitations: [
        'Stream-gated tracks (collectible/USDC/follow-gated) are marked requires-auth and never bypassed.',
        'Direct stream playback redirects through Audius discovery nodes using the official /v1/tracks/{id}/stream endpoint.',
        'Artist-uploaded tracks default to free-to-listen streaming terms unless an explicit Creative Commons license is declared.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request<AudiusTrackRaw[]>(
      '/tracks/search',
      {
        query: params.query,
        limit: String(params.limit),
        offset: String(offset),
      },
      params.signal,
    );

    const items = (Array.isArray(data) ? data : [])
      .filter((raw) => Boolean(raw?.id))
      .map((raw) => this.mapTrack(raw));

    return {
      supported: true,
      items,
      hasMore: items.length === params.limit,
    };
  }

  async searchAlbums(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedAlbum>> {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request<AudiusPlaylistRaw[]>(
      '/playlists/search',
      {
        query: params.query,
        type: 'album',
        limit: String(params.limit),
        offset: String(offset),
      },
      params.signal,
    );

    const items = (Array.isArray(data) ? data : [])
      .filter((raw) => Boolean(raw?.id))
      .map((raw) => this.mapAlbum(raw, []));

    return {
      supported: true,
      items,
      hasMore: items.length === params.limit,
    };
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request<AudiusUserRaw[]>(
      '/users/search',
      {
        query: params.query,
        limit: String(params.limit),
        offset: String(offset),
      },
      params.signal,
    );

    const items = (Array.isArray(data) ? data : [])
      .filter((raw) => Boolean(raw?.id))
      .map((raw) => this.mapArtist(raw));

    return {
      supported: true,
      items,
      hasMore: items.length === params.limit,
    };
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request<AudiusTrackRaw>(
      `/tracks/${encodeURIComponent(cleanId)}`,
      {},
      signal,
    );
    if (!data?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapTrack(data) };
  }

  async getAlbum(
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const cleanId = providerAlbumId.trim();
    if (!cleanId) return { supported: true, item: null };

    const [playlistData, tracksData] = await Promise.all([
      this.request<AudiusPlaylistRaw[] | AudiusPlaylistRaw>(
        `/playlists/${encodeURIComponent(cleanId)}`,
        {},
        signal,
      ),
      this.request<AudiusTrackRaw[]>(
        `/playlists/${encodeURIComponent(cleanId)}/tracks`,
        {},
        signal,
      ).catch(() => [] as AudiusTrackRaw[]),
    ]);

    const playlist = Array.isArray(playlistData) ? playlistData[0] : playlistData;
    if (!playlist?.id) {
      return { supported: true, item: null };
    }

    const mappedTracks = (Array.isArray(tracksData) ? tracksData : [])
      .filter((t) => Boolean(t?.id))
      .map((t) => this.mapTrack(t));

    return {
      supported: true,
      item: this.mapAlbum(playlist, mappedTracks),
    };
  }

  async getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const cleanId = providerArtistId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request<AudiusUserRaw>(
      `/users/${encodeURIComponent(cleanId)}`,
      {},
      signal,
    );
    if (!data?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapArtist(data) };
  }

  private async request<T>(
    path: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    const url = new URL(`${AUDIUS_API_BASE}${path}`);
    url.searchParams.set('app_name', this.appName);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UnifiedMusic/0.6.0 (Open Audio Discovery)',
      },
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Audius',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as AudiusDataResponse<T> | null;
    if (!payload || typeof payload !== 'object' || !('data' in payload)) {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Audius returned an unexpected response payload.',
        providerId: this.id,
      });
    }

    return payload.data as T;
  }

  private buildTrackRights(
    raw: AudiusTrackRaw,
    artistName: string,
    title: string,
    isStreamable: boolean,
    isGated: boolean,
  ): TrackRightsMetadata {
    const playbackPermission = isGated
      ? 'requires-auth'
      : isStreamable
        ? 'direct-stream-allowed'
        : 'external-link-only';

    const parsedCc = parseCreativeCommonsOrPdRights({
      licenseCode: raw.license,
      creator: artistName,
      title,
      playbackPermission,
      verificationStatus: 'unverified',
      sourceNotice:
        'License declared by artist on Audius. Verify reuse permissions on the Audius track page.',
    });
    if (parsedCc) {
      return parsedCc;
    }

    return buildProviderRestrictedRights({
      providerName: 'Audius',
      playbackPermission,
      licenseName: isGated
        ? 'Audius Gated Release (Artist Access Required)'
        : 'Audius Free-to-Listen Artist Stream',
      licenseUrl: 'https://audius.co/legal/terms-of-use',
      attributionText: `"${title}" by ${artistName} on Audius`,
      notice: isGated
        ? 'This track has artist stream gating enabled on Audius and cannot be streamed anonymously.'
        : 'Authorized for direct streaming via the official Audius REST API. Redistribution is not granted unless the artist specifies an open license.',
    });
  }

  private mapTrack(raw: AudiusTrackRaw): UnifiedTrack {
    const isGated = Boolean(raw.is_stream_gated || raw.stream_conditions);
    const isStreamable = !isGated && raw.is_streamable !== false;
    const title = cleanText(raw.title, 'Untitled Audius Track');
    const artist = cleanText(raw.user?.name ?? raw.user?.handle, 'Audius Artist');
    const sourceUrl = buildAudiusPermalink(raw.permalink);

    const directAudioUrl = isStreamable
      ? `${AUDIUS_API_BASE}/tracks/${encodeURIComponent(raw.id)}/stream?app_name=${encodeURIComponent(this.appName)}`
      : null;

    const playbackType: MusicPlaybackType = directAudioUrl
      ? 'direct-audio'
      : sourceUrl
        ? 'external-link'
        : 'unsupported';

    const availability: MusicAvailability = isGated
      ? 'requires-auth'
      : isStreamable
        ? 'available'
        : 'unavailable';

    const rights = this.buildTrackRights(raw, artist, title, isStreamable, isGated);

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: String(raw.id),
      title,
      artist,
      artistId: raw.user?.id ? String(raw.user.id) : null,
      album: null,
      albumId: null,
      artworkUrl: pickAudiusArtwork(raw.artwork ?? raw.user?.profile_picture),
      duration: parseFlexibleDuration(raw.duration),
      releaseDate: raw.release_date ? raw.release_date.slice(0, 10) : null,
      genre: raw.genre ? cleanText(raw.genre) : null,
      sourceUrl,
      playbackType,
      availability,
      explicit: false,
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        isStreamGated: isGated,
        isDownloadable: Boolean(raw.is_downloadable),
        playCount: raw.play_count ?? 0,
        mood: raw.mood ?? null,
        artistHandle: raw.user?.handle ?? null,
      },
    });
  }

  private mapAlbum(
    raw: AudiusPlaylistRaw,
    tracks: readonly UnifiedTrack[],
  ): UnifiedAlbum {
    const title = cleanText(raw.playlist_name, 'Untitled Audius Album');
    const artist = cleanText(raw.user?.name ?? raw.user?.handle, 'Audius Artist');
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: String(raw.id),
      title,
      artist,
      artistId: raw.user?.id ? String(raw.user.id) : null,
      artworkUrl: pickAudiusArtwork(raw.artwork ?? raw.user?.profile_picture),
      releaseDate: raw.release_date ? raw.release_date.slice(0, 10) : null,
      trackCount: raw.track_count ?? (tracks.length > 0 ? tracks.length : null),
      tracks,
      sourceUrl: buildAudiusPermalink(raw.permalink),
      metadata: {
        isAlbum: Boolean(raw.is_album),
        description: raw.description ?? null,
      },
    });
  }

  private mapArtist(raw: AudiusUserRaw): UnifiedArtist {
    const handle = raw.handle?.trim();
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: String(raw.id),
      name: cleanText(raw.name ?? raw.handle, 'Audius Artist'),
      artworkUrl: pickAudiusArtwork(raw.profile_picture),
      biography: raw.bio ? cleanText(raw.bio) : null,
      genres: [],
      albums: [],
      sourceUrl: handle ? `${AUDIUS_WEB_BASE}/${encodeURIComponent(handle)}` : null,
      metadata: {
        handle: handle ?? null,
        isVerified: Boolean(raw.is_verified),
        followerCount: raw.follower_count ?? 0,
        trackCount: raw.track_count ?? 0,
        location: raw.location ?? null,
      },
    });
  }
}
