import {
  getAlbumById,
  getAlbumsByArtist,
  getArtistById,
  getTrackById,
  getTracksByAlbum,
  MOCK_ALBUMS,
  MOCK_ARTISTS,
  MOCK_TRACKS,
} from '../../../../core/data/mockCatalog.ts';
import type { Album, Artist, Track } from '../../../../core/types/music.ts';
import {
  normalizeAlbum,
  normalizeArtist,
  normalizeTrack,
} from '../../core/MusicNormalizer.ts';
import type { MusicProvider } from '../../core/MusicProvider.ts';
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

export interface MockProviderOptions {
  enabled?: boolean;
}

function paginate<T>(
  items: readonly T[],
  page: number,
  limit: number,
): { slice: T[]; total: number; hasMore: boolean } {
  const start = (page - 1) * limit;
  const slice = items.slice(start, start + limit);
  return {
    slice,
    total: items.length,
    hasMore: start + limit < items.length,
  };
}

/**
 * Local Mock Discovery Provider.
 * Clearly distinguished from live providers (`isMock: true`) and used strictly
 * for offline development, UI demonstration, or explicit user selection.
 */
export class MockProvider implements MusicProvider {
  public readonly id = 'mock' as const;
  private readonly enabled: boolean;

  constructor(options: MockProviderOptions = {}) {
    this.enabled = options.enabled ?? true;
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
      officialEmbed: false,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    return {
      id: this.id,
      displayName: 'Local Mock Catalog',
      description: 'Built-in Phase 2 demo dataset for offline development and fallback discovery.',
      officialDocsUrl: null,
      integrationStatus: 'fully-operational',
      lifecycleStatus: 'operational',
      licensingSummary: 'Built-in local demonstration metadata (no external audio streaming).',
      attributionPolicy: 'Clearly tagged as Local Mock in all search results.',
      rateLimitSummary: 'Local in-memory dataset (no network calls).',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      limitations: [
        'Contains local demonstration metadata only — clearly marked as Mock in all search results.',
        'Uses simulated timer playback for offline UI previews.',
      ],
      isMock: true,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const q = params.query.trim().toLowerCase();
    const matched = MOCK_TRACKS.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q) ||
        t.genre.toLowerCase().includes(q),
    );
    const { slice, total, hasMore } = paginate(matched, params.page, params.limit);
    return {
      supported: true,
      items: slice.map((track) => this.mapTrack(track)),
      total,
      hasMore,
    };
  }

  async searchAlbums(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedAlbum>> {
    const q = params.query.trim().toLowerCase();
    const matched = MOCK_ALBUMS.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.artist.toLowerCase().includes(q) ||
        a.genre.toLowerCase().includes(q),
    );
    const { slice, total, hasMore } = paginate(matched, params.page, params.limit);
    return {
      supported: true,
      items: slice.map((album) => this.mapAlbum(album, false)),
      total,
      hasMore,
    };
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    const q = params.query.trim().toLowerCase();
    const matched = MOCK_ARTISTS.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.genre.toLowerCase().includes(q) ||
        a.bio.toLowerCase().includes(q),
    );
    const { slice, total, hasMore } = paginate(matched, params.page, params.limit);
    return {
      supported: true,
      items: slice.map((artist) => this.mapArtist(artist, false)),
      total,
      hasMore,
    };
  }

  async getTrack(providerTrackId: string): Promise<ProviderSingleResult<UnifiedTrack>> {
    const found = getTrackById(providerTrackId);
    return { supported: true, item: found ? this.mapTrack(found) : null };
  }

  async getAlbum(providerAlbumId: string): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const found = getAlbumById(providerAlbumId);
    return { supported: true, item: found ? this.mapAlbum(found, true) : null };
  }

  async getArtist(providerArtistId: string): Promise<ProviderSingleResult<UnifiedArtist>> {
    const found = getArtistById(providerArtistId);
    return { supported: true, item: found ? this.mapArtist(found, true) : null };
  }

  private mapTrack(track: Track): UnifiedTrack {
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: track.id,
      title: track.title,
      artist: track.artist,
      artistId: track.artistId,
      album: track.album,
      albumId: track.albumId,
      artworkUrl: track.artworkUrl,
      duration: track.durationSec,
      releaseDate: `${track.releaseYear}-01-01`,
      genre: track.genre,
      sourceUrl: null,
      playbackType: 'mock-demo',
      availability: 'mock',
      explicit: false,
      metadata: {
        isMock: true,
        localTrackId: track.id,
        localAlbumId: track.albumId,
        localArtistId: track.artistId,
        plays: track.plays,
        addedAt: track.addedAt,
      },
    });
  }

  private mapAlbum(album: Album, includeTracks: boolean): UnifiedAlbum {
    const tracks = includeTracks
      ? getTracksByAlbum(album.id).map((t) => this.mapTrack(t))
      : [];
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: album.id,
      title: album.title,
      artist: album.artist,
      artistId: album.artistId,
      artworkUrl: album.artworkUrl,
      releaseDate: `${album.releaseYear}-01-01`,
      trackCount: album.trackCount,
      tracks,
      sourceUrl: null,
      metadata: {
        isMock: true,
        localAlbumId: album.id,
        localArtistId: album.artistId,
        genre: album.genre,
        description: album.description,
        isSingle: Boolean(album.isSingle),
      },
    });
  }

  private mapArtist(artist: Artist, includeAlbums: boolean): UnifiedArtist {
    const albums = includeAlbums
      ? getAlbumsByArtist(artist.id).map((a) => this.mapAlbum(a, false))
      : [];
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: artist.id,
      name: artist.name,
      artworkUrl: artist.artworkUrl,
      biography: artist.bio,
      genres: [artist.genre],
      albums,
      sourceUrl: null,
      metadata: {
        isMock: true,
        localArtistId: artist.id,
        monthlyListeners: artist.monthlyListeners,
      },
    });
  }
}
