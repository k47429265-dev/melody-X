import { useMemo } from 'react';
import { useLibraryStore } from '../store/libraryStore';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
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
 * Local library search hook scoped to user-created playlists and discovered tracks.
 */
export function useCatalogSearch({
  query,
  scope,
  providerFilter,
  genreFilter = 'All',
}: CatalogSearchOptions): CatalogSearchOutput {
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);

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
        ? discoveredTracks.filter((track) => {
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

    const playlists =
      scope === 'all' || scope === 'playlists'
        ? userPlaylists.filter((playlist) => {
            if (!hasQuery) return genreFilter === 'All';
            return (
              playlist.name.toLowerCase().includes(normalized) ||
              playlist.description.toLowerCase().includes(normalized)
            );
          })
        : [];

    return {
      results: { tracks, albums: [], artists: [], playlists },
      totalCount: tracks.length + playlists.length,
      hasQuery,
      isExternalProviderOnly: false,
    };
  }, [discoveredTracks,genreFilter, providerFilter, query, scope, userPlaylists]);
}
