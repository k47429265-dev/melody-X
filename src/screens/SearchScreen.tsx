import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  MUSIC_CATEGORIES,
  type SearchScope,
  useLibraryStore,
  useNavigationStore,
  usePreferencesStore,
} from '../core';
import { PlaylistCard } from '../components/music/PlaylistCard';
import {
  UnifiedAlbumCard,
  UnifiedArtistCard,
  UnifiedTrackRow,
} from '../components/music/UnifiedResultCards';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingState } from '../components/ui/LoadingState';
import { SearchBar } from '../components/ui/SearchBar';
import { SectionHeader } from '../components/ui/SectionHeader';
import { musicApiClient } from '../services/music/client/MusicApiClient';
import {
  deduplicateAlbums,
  deduplicateArtists,
  deduplicateTracks,
} from '../services/music/core/MusicDeduplicator';
import type {
  MusicEntityType,
  MusicProviderId,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedSearchResponse,
  UnifiedSearchSort,
  UnifiedTrack,
} from '../services/music/core/types';

const SCOPES: readonly { id: SearchScope; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'tracks', label: 'Songs' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'playlists', label: 'Playlists' },
];

const SORT_OPTIONS: readonly { id: UnifiedSearchSort; label: string }[] = [
  { id: 'relevance', label: 'Relevance' },
  { id: 'title', label: 'Title A–Z' },
  { id: 'duration-asc', label: 'Shortest' },
  { id: 'duration-desc', label: 'Longest' },
  { id: 'newest', label: 'Newest' },
];

const KNOWN_REAL_PROVIDERS = new Set<MusicProviderId>([
  'archive',
  'audius',
  'openverse',
  'wikimedia',
  'ccmixter',
  'radiobrowser',
  'jiosaavn',
  'spotify',
  'jamendo',
  'youtube',
  'soundcloud',
]);

function mapPreferenceIdsToEngineProviders(
  preferred: readonly string[],
): MusicProviderId[] {
  const mapped: MusicProviderId[] = [];
  for (const raw of preferred) {
    const engineId = (raw === 'internet-archive' ? 'archive' : raw) as MusicProviderId;
    if (KNOWN_REAL_PROVIDERS.has(engineId) && !mapped.includes(engineId)) {
      mapped.push(engineId);
    }
  }
  return mapped;
}

const DISCOVERY_SUGGESTIONS: readonly string[] = [
  'Jazz',
  'Ambient',
  'Beethoven',
  'Electronic',
  'Classical',
  'Acoustic',
  'Indie',
  'Radio',
];

function scopeToEntityTypes(scope: SearchScope): MusicEntityType[] {
  switch (scope) {
    case 'tracks':
      return ['track'];
    case 'albums':
      return ['album'];
    case 'artists':
      return ['artist'];
    case 'playlists':
      return [];
    case 'all':
    default:
      return ['track', 'album', 'artist'];
  }
}

export function SearchScreen() {
  const searchQuery = useNavigationStore((s) => s.searchQuery);
  const setSearchQuery = useNavigationStore((s) => s.setSearchQuery);
  const searchScope = useNavigationStore((s) => s.searchScope);
  const setSearchScope = useNavigationStore((s) => s.setSearchScope);

  const recentSearches = useLibraryStore((s) => s.recentSearches);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const addRecentSearch = useLibraryStore((s) => s.addRecentSearch);
  const removeRecentSearch = useLibraryStore((s) => s.removeRecentSearch);
  const clearRecentSearches = useLibraryStore((s) => s.clearRecentSearches);

  const preferredProviders = usePreferencesStore((s) => s.preferredProviders);

  const [sortBy, setSortBy] = useState<UnifiedSearchSort>('relevance');
  const [genreFilter, setGenreFilter] = useState<string>('All');

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [searchResponse, setSearchResponse] = useState<UnifiedSearchResponse | null>(null);
  const [tracks, setTracks] = useState<UnifiedTrack[]>([]);
  const [albums, setAlbums] = useState<UnifiedAlbum[]>([]);
  const [artists, setArtists] = useState<UnifiedArtist[]>([]);
  const [retryToken, setRetryToken] = useState(0);

  const activeAbortRef = useRef<AbortController | null>(null);

  const effectiveQuery = useMemo(() => {
    const q = searchQuery.trim();
    if (q) return q;
    return genreFilter !== 'All' ? genreFilter : '';
  }, [searchQuery, genreFilter]);

  const matchedPlaylists = useMemo(() => {
    if (!effectiveQuery || (searchScope !== 'all' && searchScope !== 'playlists')) {
      return [];
    }
    const q = effectiveQuery.toLowerCase();
    return userPlaylists.filter(
      (pl) =>
        pl.name.toLowerCase().includes(q) ||
        pl.description.toLowerCase().includes(q),
    );
  }, [effectiveQuery, searchScope, userPlaylists]);

  const executeDiscoverySearch = useCallback(
    async (targetPage: number, append: boolean) => {
      const types = scopeToEntityTypes(searchScope);
      if (!effectiveQuery || types.length === 0) {
        activeAbortRef.current?.abort();
        setLoading(false);
        setLoadingMore(false);
        setErrorMessage(null);
        setSearchResponse(null);
        setTracks([]);
        setAlbums([]);
        setArtists([]);
        return;
      }

      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setErrorMessage(null);
      }

      try {
        const enabledEngineProviders = mapPreferenceIdsToEngineProviders(preferredProviders);
        const providers: MusicProviderId[] | undefined =
          enabledEngineProviders.length > 0 ? enabledEngineProviders : undefined;

        const response = await musicApiClient.search({
          query: effectiveQuery,
          types,
          providers,
          sort: sortBy,
          limit: 12,
          page: targetPage,
          includeMockFallback: false,
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        setSearchResponse(response);
        setPage(targetPage);
        setErrorMessage(null);

        if (append) {
          setTracks((prev) => [...deduplicateTracks([...prev, ...response.tracks]).items]);
          setAlbums((prev) => [...deduplicateAlbums([...prev, ...response.albums]).items]);
          setArtists((prev) => [...deduplicateArtists([...prev, ...response.artists]).items]);
        } else {
          setTracks([...deduplicateTracks(response.tracks).items]);
          setAlbums([...deduplicateAlbums(response.albums).items]);
          setArtists([...deduplicateArtists(response.artists).items]);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : 'Unable to complete search right now. Please try again.';
        setErrorMessage(message);
        if (!append) {
          setSearchResponse(null);
          setTracks([]);
          setAlbums([]);
          setArtists([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [effectiveQuery, searchScope, sortBy, preferredProviders],
  );

  useEffect(() => {
    if (!effectiveQuery) {
      activeAbortRef.current?.abort();
      setLoading(false);
      setLoadingMore(false);
      setErrorMessage(null);
      setSearchResponse(null);
      setTracks([]);
      setAlbums([]);
      setArtists([]);
      setPage(1);
      return;
    }

    const timer = setTimeout(() => {
      void executeDiscoverySearch(1, false);
    }, 300);

    return () => {
      clearTimeout(timer);
    };
  }, [
    effectiveQuery,
    searchScope,
    sortBy,
    preferredProviders,
    retryToken,
    executeDiscoverySearch,
  ]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const handleApplyQuery = (value: string) => {
    setGenreFilter('All');
    setSearchQuery(value);
    if (value.trim().length >= 2) {
      addRecentSearch(value.trim());
    }
  };

  const handleLoadMore = () => {
    if (!loadingMore && searchResponse?.hasMore) {
      void executeDiscoverySearch(page + 1, true);
    }
  };

  const totalResultCount =
    tracks.length + albums.length + artists.length + matchedPlaylists.length;

  return (
    <div className="space-y-8">
      <header className="space-y-5 border-b border-[var(--border-subtle)] pb-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
              Search
            </h1>
            <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
              Discover songs, albums, artists, and playlists in one unified catalog.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
              <span>Sort:</span>
              <select
                aria-label="Sort search results"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as UnifiedSearchSort)}
                className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <SearchBar
          value={searchQuery}
          onChange={(val) => {
            setGenreFilter('All');
            setSearchQuery(val);
          }}
          onSubmit={handleApplyQuery}
          placeholder="Search songs, albums, artists, or playlists..."
        />

        {/* Scope filter bar */}
        <div
          role="tablist"
          aria-label="Filter by result type"
          className="flex flex-wrap items-center gap-1.5"
        >
          {SCOPES.map((scope) => {
            const active = searchScope === scope.id;
            return (
              <button
                key={scope.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSearchScope(scope.id)}
                className={`h-9 rounded-lg px-3.5 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                {scope.label}
              </button>
            );
          })}
        </div>
      </header>

      {/* Initial Empty Search State */}
      {!effectiveQuery ? (
        <div className="space-y-9">
          {recentSearches.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-baseline justify-between">
                <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
                  Recent Searches
                </h2>
                <button
                  type="button"
                  onClick={clearRecentSearches}
                  className="text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Clear history
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {recentSearches.map((term) => (
                  <div
                    key={term}
                    className="inline-flex items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-3 pr-1.5 py-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => handleApplyQuery(term)}
                      className="flex items-center gap-2 text-[13px] text-[var(--text-primary)] hover:text-[var(--accent-text)]"
                    >
                      <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <span>{term}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRecentSearch(term)}
                      aria-label={`Remove ${term} from recent searches`}
                      className="ml-1.5 flex h-6 w-6 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="space-y-3">
            <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
              Suggested Searches
            </h2>
            <div className="flex flex-wrap gap-2">
              {DISCOVERY_SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => handleApplyQuery(suggestion)}
                  className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-4">
            <SectionHeader
              title="Browse by Genre"
              subtitle="Explore tracks, albums, and artists by style"
            />
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {MUSIC_CATEGORIES.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => {
                    setGenreFilter(category.genreKey);
                    setSearchQuery(category.genreKey);
                  }}
                  className="relative overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]"
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -right-5 -top-5 h-16 w-16 rounded-full opacity-20 blur-xl"
                    style={{ backgroundColor: category.accentHex }}
                  />
                  <p className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                    {category.name}
                  </p>
                  <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                    {category.tagline}
                  </p>
                </button>
              ))}
            </div>
          </section>
        </div>
      ) : loading ? (
        /* Loading Skeletons */
        <div className="space-y-6" aria-busy="true">
          <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-text)]" />
            <span>Searching for &ldquo;{effectiveQuery}&rdquo;...</span>
          </div>
          <LoadingState variant="rows" count={5} />
          <LoadingState variant="cards" count={4} />
        </div>
      ) : errorMessage ? (
        /* Fatal Network / API Error State */
        <EmptyState
          icon={<AlertTriangle className="h-5 w-5 text-amber-400" />}
          title="Search could not be completed"
          description={errorMessage}
          actionLabel="Retry Search"
          onAction={() => setRetryToken((t) => t + 1)}
        />
      ) : (
        <div className="space-y-8" aria-live="polite">
          {/* Clean Unified Result Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-[var(--text-secondary)]">
              Showing{' '}
              <span className="font-mono-tabular font-medium text-[var(--text-primary)]">
                {totalResultCount}
              </span>{' '}
              {totalResultCount === 1 ? 'result' : 'results'} for &ldquo;{effectiveQuery}&rdquo;
            </p>

            <button
              type="button"
              onClick={() => setRetryToken((t) => t + 1)}
              className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Refresh</span>
            </button>
          </div>

          {searchResponse?.partialFailure && totalResultCount > 0 && (
            <p className="flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>Some catalog results are temporarily unavailable. Try refreshing shortly.</span>
            </p>
          )}

          {totalResultCount === 0 ? (
            <EmptyState
              icon={<Search className="h-5 w-5" />}
              title={`No results found for "${effectiveQuery}"`}
              description="Try another artist, song title, or genre such as Jazz, Ambient, Beethoven, or Electronic."
              actionLabel="Reset Search"
              onAction={() => {
                setSearchQuery('');
                setGenreFilter('All');
                setSearchScope('all');
              }}
            />
          ) : (
            <div className="space-y-9">
              {tracks.length > 0 && (
                <section className="space-y-3">
                  <SectionHeader
                    title="Songs"
                    rightSlot={
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {tracks.length}
                      </span>
                    }
                  />
                  <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                    {tracks.map((track, idx) => (
                      <UnifiedTrackRow
                        key={`${track.id}-${idx}`}
                        track={track}
                        index={idx}
                        allTracks={tracks}
                        contextLabel={`Search: ${effectiveQuery}`}
                      />
                    ))}
                  </div>
                </section>
              )}

              {albums.length > 0 && (
                <section className="space-y-3">
                  <SectionHeader
                    title="Albums"
                    rightSlot={
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {albums.length}
                      </span>
                    }
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {albums.map((album) => (
                      <UnifiedAlbumCard key={album.id} album={album} />
                    ))}
                  </div>
                </section>
              )}

              {artists.length > 0 && (
                <section className="space-y-3">
                  <SectionHeader
                    title="Artists"
                    rightSlot={
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {artists.length}
                      </span>
                    }
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                    {artists.map((artist) => (
                      <UnifiedArtistCard key={artist.id} artist={artist} />
                    ))}
                  </div>
                </section>
              )}

              {matchedPlaylists.length > 0 && (
                <section className="space-y-3">
                  <SectionHeader
                    title="Playlists"
                    subtitle="Your saved playlists"
                    rightSlot={
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {matchedPlaylists.length}
                      </span>
                    }
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {matchedPlaylists.map((playlist) => (
                      <PlaylistCard key={playlist.id} playlist={playlist} />
                    ))}
                  </div>
                </section>
              )}

              {/* Pagination Load More */}
              {searchResponse?.hasMore && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={loadingMore}
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-5 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
                  >
                    {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
                    <span>{loadingMore ? 'Loading more...' : 'Load More Results'}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
