import { useMemo } from 'react';
import {
  CURATED_PLAYLISTS,
  MOCK_ALBUMS,
  MOCK_ARTISTS,
  MOCK_TRACKS,
} from '../data/mockCatalog';
import { useLibraryStore } from '../store/libraryStore';
import type { ProviderId, SearchResults, SearchScope } from '../types/music';

export interface CatalogSearchOptions {
  query: string;
  scope: SearchScope;
  providerFilter: 'all' | ProviderId;
  genreFilter?: string;
}

export interface CatalogSearchOutput {
  results: SearchResults;
  totalCount: number;
  hasQuery: boolean;
  isExternalProviderOnly: boolean;
}

/**
 * Reusable local search hook structured to mirror the Phase 3 multi-provider
 * search contract (tracks, albums, artists, playlists).
 */
export function useCatalogSearch({
  query,
  scope,
  providerFilter,
  genreFilter = 'All',
}: CatalogSearchOptions): CatalogSearchOutput {
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);

  return useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const hasQuery = normalized.length > 0;
    const isExternalProviderOnly =
      providerFilter !== 'all' && providerFilter !== 'placeholder';

    if (isExternalProviderOnly) {
      return {
        results: { tracks: [], albums: [], artists: [], playlists: [] },
        totalCount: 0,
        hasQuery,
        isExternalProviderOnly: true,
      };
    }

    const matchesGenre = (genre: string) =>
      genreFilter === 'All' || genre.toLowerCase() === genreFilter.toLowerCase();

    const tracks =
      scope === 'all' || scope === 'tracks'
        ? MOCK_TRACKS.filter((track) => {
            if (!matchesGenre(track.genre)) return false;
            if (!hasQuery) return true;
            return (
              track.title.toLowerCase().includes(normalized) ||
              track.artist.toLowerCase().includes(normalized) ||
              track.album.toLowerCase().includes(normalized) ||
              track.genre.toLowerCase().includes(normalized)
            );
          })
        : [];

    const artists =
      scope === 'all' || scope === 'artists'
        ? MOCK_ARTISTS.filter((artist) => {
            if (!matchesGenre(artist.genre)) return false;
            if (!hasQuery) return true;
            return (
              artist.name.toLowerCase().includes(normalized) ||
              artist.genre.toLowerCase().includes(normalized) ||
              artist.bio.toLowerCase().includes(normalized)
            );
          })
        : [];

    const albums =
      scope === 'all' || scope === 'albums'
        ? MOCK_ALBUMS.filter((album) => {
            if (!matchesGenre(album.genre)) return false;
            if (!hasQuery) return true;
            return (
              album.title.toLowerCase().includes(normalized) ||
              album.artist.toLowerCase().includes(normalized) ||
              album.genre.toLowerCase().includes(normalized)
            );
          })
        : [];

    const allPlaylists = [...userPlaylists, ...CURATED_PLAYLISTS];
    const playlists =
      scope === 'all' || scope === 'playlists'
        ? allPlaylists.filter((playlist) => {
            if (!hasQuery) return genreFilter === 'All';
            return (
              playlist.name.toLowerCase().includes(normalized) ||
              playlist.description.toLowerCase().includes(normalized)
            );
          })
        : [];

    return {
      results: { tracks, albums, artists, playlists },
      totalCount: tracks.length + artists.length + albums.length + playlists.length,
      hasQuery,
      isExternalProviderOnly: false,
    };
  }, [genreFilter, providerFilter, query, scope, userPlaylists]);
}
