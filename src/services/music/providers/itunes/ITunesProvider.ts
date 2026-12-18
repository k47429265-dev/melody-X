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
  MusicProviderCapabilities,
  MusicProviderInfo,
  ProviderListResult,
  ProviderSearchParams,
  ProviderSingleResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from '../../core/types.ts';
import { validateAuthorizedDirectAudioUrl } from '../../../playback/MediaUrlValidator.ts';
import type { ITunesResultItemRaw, ITunesSearchResponse } from './itunes.types.ts';

const ITUNES_SEARCH_URL = 'https://itunes.apple.com/search';
const ITUNES_LOOKUP_URL = 'https://itunes.apple.com/lookup';

export interface ITunesProviderOptions {
  country?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

export function upgradeITunesArtwork(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  return trimmed
    .replace(/\/(?:30|60|100)x(?:30|60|100)bb(?=\.[a-z]+$)/i, '/600x600bb')
    .replace(/^http:\/\//i, 'https://');
}

export class ITunesProvider implements MusicProvider {
  public readonly id = 'itunes' as const;
  private readonly country: string;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: ITunesProviderOptions = {}) {
    this.country = options.country?.trim().toUpperCase() || 'US';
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
      pagination: false,
      directAudioMetadata: true,
      officialEmbed: false,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    return {
      id: this.id,
      displayName: 'Apple Previews',
      description:
        'Commercial & indie music catalog with high-resolution artwork and official 30-second AAC audio previews via the public iTunes Search API (no API key required).',
      officialDocsUrl:
        'https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Official 30-second M4A/AAC stream previews authorized strictly for playback preview via Apple CDN.',
      attributionPolicy:
        'Includes track, album, artist metadata and canonical Apple store link.',
      rateLimitSummary: 'Public iTunes Search API (~20 requests/min guidance per IP).',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: [],
      limitations: [
        'Direct audio playback streams official 30-second promotional previews hosted by Apple.',
        'iTunes Search API does not support cursor/page offsets directly.',
        'Offline downloading is disabled under promotional preview terms.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    // Request slightly extra items only for page 1 since iTunes Search lacks offset
    if (params.page > 1) {
      return { supported: true, items: [], hasMore: false };
    }
    const data = await this.request(
      ITUNES_SEARCH_URL,
      {
        term: params.query,
        media: 'music',
        entity: 'song',
        country: this.country,
        limit: String(Math.min(Math.max(params.limit, 25), 25)),
      },
      params.signal,
    );

    const items = (data.results ?? [])
      .filter((raw) => Boolean(raw.trackId) && (raw.wrapperType === 'track' || raw.kind === 'song'))
      .map((raw) => this.mapTrack(raw));

    return {
      supported: true,
      items,
      total: items.length,
      hasMore: false,
    };
  }

  async searchAlbums(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedAlbum>> {
    if (params.page > 1) {
      return { supported: true, items: [], hasMore: false };
    }
    const data = await this.request(
      ITUNES_SEARCH_URL,
      {
        term: params.query,
        media: 'music',
        entity: 'album',
        country: this.country,
        limit: String(Math.min(Math.max(params.limit, 25), 25)),
      },
      params.signal,
    );

    const items = (data.results ?? [])
      .filter((raw) => Boolean(raw.collectionId) && raw.wrapperType === 'collection')
      .map((raw) => this.mapAlbum(raw, []));

    return {
      supported: true,
      items,
      total: items.length,
      hasMore: false,
    };
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    if (params.page > 1) {
      return { supported: true, items: [], hasMore: false };
    }
    const data = await this.request(
      ITUNES_SEARCH_URL,
      {
        term: params.query,
        media: 'music',
        entity: 'musicArtist',
        country: this.country,
        limit: String(Math.min(Math.max(1, params.limit), 25)),
      },
      params.signal,
    );

    const items = (data.results ?? [])
      .filter((raw) => Boolean(raw.artistId) && raw.wrapperType === 'artist')
      .map((raw) => this.mapArtist(raw, []));

    return {
      supported: true,
      items,
      total: items.length,
      hasMore: false,
    };
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request(
      ITUNES_LOOKUP_URL,
      { id: cleanId, entity: 'song', country: this.country },
      signal,
    );
    const hit = (data.results ?? []).find(
      (r) => Boolean(r.trackId) && (r.wrapperType === 'track' || r.kind === 'song'),
    );
    return {
      supported: true,
      item: hit ? this.mapTrack(hit) : null,
    };
  }

  async getAlbum(
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const cleanId = providerAlbumId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request(
      ITUNES_LOOKUP_URL,
      { id: cleanId, entity: 'song', country: this.country },
      signal,
    );
    const results = data.results ?? [];
    const collection = results.find((r) => r.wrapperType === 'collection' && r.collectionId);
    if (!collection) return { supported: true, item: null };

    const tracks = results
      .filter((r) => Boolean(r.trackId) && (r.wrapperType === 'track' || r.kind === 'song'))
      .map((r) => this.mapTrack(r));

    return {
      supported: true,
      item: this.mapAlbum(collection, tracks),
    };
  }

  async getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const cleanId = providerArtistId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request(
      ITUNES_LOOKUP_URL,
      { id: cleanId, entity: 'album', country: this.country },
      signal,
    );
    const results = data.results ?? [];
    const artist = results.find((r) => r.wrapperType === 'artist' && r.artistId);
    if (!artist) return { supported: true, item: null };

    const albums = results
      .filter((r) => r.wrapperType === 'collection' && r.collectionId)
      .map((r) => this.mapAlbum(r, []));

    return {
      supported: true,
      item: this.mapArtist(artist, albums),
    };
  }

  private async request(
    endpoint: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<ITunesSearchResponse> {
    const url = new URL(endpoint);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UnifiedMusic/1.1 (Music Discovery)',
      },
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Apple Previews',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as ITunesSearchResponse | null;
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.results)) {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Apple Previews returned an unexpected response payload.',
        providerId: this.id,
      });
    }

    return payload;
  }

  private mapTrack(raw: ITunesResultItemRaw): UnifiedTrack {
    const title = cleanText(raw.trackName, 'Untitled Track');
    const artist = cleanText(raw.artistName, 'Unknown Artist');
    const previewUrl = validateAuthorizedDirectAudioUrl(raw.previewUrl, 'itunes');
    const sourceUrl = raw.trackViewUrl?.trim() || raw.collectionViewUrl?.trim() || null;

    const durationSec =
      typeof raw.trackTimeMillis === 'number' &&
      Number.isFinite(raw.trackTimeMillis) &&
      raw.trackTimeMillis > 0
        ? Math.max(1, Math.round(raw.trackTimeMillis / 1000))
        : null;

    const rights = buildProviderRestrictedRights({
      providerName: 'Apple Previews',
      playbackPermission: previewUrl ? 'direct-stream-allowed' : 'external-link-only',
      licenseName: 'Apple iTunes Preview (30s Official Preview)',
      licenseUrl: 'https://www.apple.com/legal/internet-services/itunes/',
      attributionText: `"${title}" by ${artist}`,
      notice:
        '30-second promotional preview streamed from official Apple servers. Offline downloading is prohibited.',
    });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: String(raw.trackId ?? ''),
      title,
      artist,
      artistId: raw.artistId ? String(raw.artistId) : null,
      album: raw.collectionName ? cleanText(raw.collectionName) : null,
      albumId: raw.collectionId ? String(raw.collectionId) : null,
      artworkUrl: upgradeITunesArtwork(raw.artworkUrl100 ?? raw.artworkUrl60),
      duration: durationSec,
      releaseDate: raw.releaseDate ? raw.releaseDate.slice(0, 10) : null,
      genre: raw.primaryGenreName ? cleanText(raw.primaryGenreName) : null,
      sourceUrl,
      playbackType: previewUrl ? 'direct-audio' : sourceUrl ? 'external-link' : 'unsupported',
      availability: previewUrl || sourceUrl ? 'available' : 'unavailable',
      explicit: raw.trackExplicitness === 'explicit',
      rights,
      metadata: {
        directAudioUrl: previewUrl,
        audioStreamUrl: previewUrl,
        isPreviewStream: true,
        previewDurationSec: previewUrl ? 30 : null,
      },
    });
  }

  private mapAlbum(
    raw: ITunesResultItemRaw,
    tracks: readonly UnifiedTrack[],
  ): UnifiedAlbum {
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: String(raw.collectionId ?? ''),
      title: cleanText(raw.collectionName, 'Untitled Album'),
      artist: cleanText(raw.artistName, 'Unknown Artist'),
      artistId: raw.artistId ? String(raw.artistId) : null,
      artworkUrl: upgradeITunesArtwork(raw.artworkUrl100 ?? raw.artworkUrl60),
      releaseDate: raw.releaseDate ? raw.releaseDate.slice(0, 10) : null,
      trackCount: raw.trackCount ?? (tracks.length > 0 ? tracks.length : null),
      tracks,
      sourceUrl: raw.collectionViewUrl ?? null,
      metadata: {
        genre: raw.primaryGenreName ?? null,
      },
    });
  }

  private mapArtist(
    raw: ITunesResultItemRaw,
    albums: readonly UnifiedAlbum[],
  ): UnifiedArtist {
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: String(raw.artistId ?? ''),
      name: cleanText(raw.artistName, 'Unknown Artist'),
      artworkUrl: albums[0]?.artworkUrl ?? null,
      biography: null,
      genres: raw.primaryGenreName ? [cleanText(raw.primaryGenreName)] : [],
      albums,
      sourceUrl: raw.artistLinkUrl ?? raw.artistViewUrl ?? null,
    });
  }
}
