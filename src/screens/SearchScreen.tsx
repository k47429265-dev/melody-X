import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  formatDuration,
  MUSIC_CATEGORIES,
  type SearchScope,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../core';
import { PlaylistCard } from '../components/music/PlaylistCard';
import {
  UnifiedAlbumCard,
  UnifiedArtistCard,
  UnifiedTrackRow,
  unifiedTrackToDemoTrack,
} from '../components/music/UnifiedResultCards';
import { Artwork } from '../components/ui/Artwork';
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
import {
  sortAlbums,
  sortArtists,
  sortTracks,
} from '../services/music/core/MusicEngine';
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

function buildBroaderFallbackQueries(query: string): string[] {
  const words = query
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  if (words.length < 2) return [];

  const seen = new Set<string>([query.toLowerCase().trim()]);
  const candidates: string[] = [];
  const push = (term: string) => {
    const clean = term.trim();
    const key = clean.toLowerCase();
    if (clean.length >= 2 && !seen.has(key)) {
      seen.add(key);
      candidates.push(clean);
    }
  };

  if (words.length >= 3) {
    push(words.slice(0, 2).join(' '));
    push(words.slice(-2).join(' '));
  }
  // Offer longest meaningful individual tokens
  const byLength = [...words].sort((a, b) => b.length - a.length);
  for (const word of byLength) {
    if (candidates.length >= 4) break;
    push(word);
  }

  return candidates.slice(0, 4);
}

export function SearchScreen() {
  const searchQuery = useNavigationStore((s) => s.searchQuery);
  const setSearchQuery = useNavigationStore((s) => s.setSearchQuery);
  const searchScope = useNavigationStore((s) => s.searchScope);
  const setSearchScope = useNavigationStore((s) => s.setSearchScope);

  const recentSearches = useLibraryStore((s) => s.recentSearches);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const addRecentSearch = useLibraryStore((s) => s.addRecentSearch);
  const removeRecentSearch = useLibraryStore((s) => s.removeRecentSearch);
  const clearRecentSearches = useLibraryStore((s) => s.clearRecentSearches);

  const preferredProviders = usePreferencesStore((s) => s.preferredProviders);
  const providerTimeoutMs = usePreferencesStore((s) => s.providerTimeoutMs);

  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const [sortBy, setSortBy] = useState<UnifiedSearchSort>('relevance');
  const [genreFilter, setGenreFilter] = useState<string>('All');

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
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

  const personalizedSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const add = (raw?: string | null) => {
      const clean = (raw ?? '').trim();
      if (!clean || clean.length < 2) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(clean);
    };

    // Blend top artists and genres from recent listening history
    const artistCounts = new Map<string, number>();
    const genreCounts = new Map<string, number>();
    for (const entry of listeningHistory.slice(0, 40)) {
      if (entry.artist && !/unknown/i.test(entry.artist)) {
        artistCounts.set(entry.artist, (artistCounts.get(entry.artist) ?? 0) + 1);
      }
      if (entry.genre && !/^(general|other|unknown|music)$/i.test(entry.genre)) {
        genreCounts.set(entry.genre, (genreCounts.get(entry.genre) ?? 0) + 1);
      }
    }

    const topArtists = [...artistCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name]) => name);
    const topGenres = [...genreCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([name]) => name);

    topArtists.forEach(add);
    topGenres.forEach(add);
    DISCOVERY_SUGGESTIONS.forEach(add);

    return list.slice(0, 10);
  }, [listeningHistory]);

  // Client-side instant re-sorting using the exact MusicEngine ranking rules.
  const sortedTracks = useMemo(
    () => sortTracks(tracks, sortBy, effectiveQuery),
    [tracks, sortBy, effectiveQuery],
  );
  const sortedAlbums = useMemo(
    () => sortAlbums(albums, sortBy, effectiveQuery),
    [albums, sortBy, effectiveQuery],
  );
  const sortedArtists = useMemo(
    () => sortArtists(artists, sortBy, effectiveQuery),
    [artists, sortBy, effectiveQuery],
  );

  const topResultTrack = useMemo(() => {
    if (searchScope !== 'all' || sortBy !== 'relevance' || sortedTracks.length === 0) {
      return null;
    }
    return sortedTracks[0];
  }, [searchScope, sortBy, sortedTracks]);

  const remainingTracks = useMemo(() => {
    if (!topResultTrack) return sortedTracks;
    return sortedTracks.slice(1);
  }, [topResultTrack, sortedTracks]);

  const fallbackQueries = useMemo(
    () => buildBroaderFallbackQueries(effectiveQuery),
    [effectiveQuery],
  );

  const executeDiscoverySearch = useCallback(
    async (targetPage: number, append: boolean, bypassCache = false) => {
      const types = scopeToEntityTypes(searchScope);
      if (!effectiveQuery || types.length === 0) {
        activeAbortRef.current?.abort();
        setLoading(false);
        setRefreshing(false);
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
      } else if (bypassCache && (tracks.length > 0 || albums.length > 0 || artists.length > 0)) {
        setRefreshing(true);
        setErrorMessage(null);
      } else {
        setLoading(true);
        setErrorMessage(null);
      }

      try {
        const enabledEngineProviders = mapPreferenceIdsToEngineProviders(preferredProviders);
        // When all real catalog providers are enabled, omit explicit provider list so
        // MusicEngine applies Non-YouTube-First discovery and avoids unnecessary YouTube calls.
        const hasAllProvidersEnabled =
          enabledEngineProviders.length >= KNOWN_REAL_PROVIDERS.size &&
          [...KNOWN_REAL_PROVIDERS].every((id) => enabledEngineProviders.includes(id));
        const providers: MusicProviderId[] | undefined =
          hasAllProvidersEnabled || enabledEngineProviders.length === 0
            ? undefined
            : enabledEngineProviders;

        const response = await musicApiClient.search({
          query: effectiveQuery,
          types,
          providers,
          sort: 'relevance',
          limit: 12,
          page: targetPage,
          includeMockFallback: false,
          bypassCache,
          timeoutMs: providerTimeoutMs,
          fastSettle: true,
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
        if (!append && !bypassCache) {
          setSearchResponse(null);
          setTracks([]);
          setAlbums([]);
          setArtists([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    // Intentionally exclude tracks/albums/artists lengths so refresh toggling stays stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effectiveQuery, searchScope, preferredProviders, providerTimeoutMs],
  );

  useEffect(() => {
    if (!effectiveQuery) {
      activeAbortRef.current?.abort();
      setLoading(false);
      setRefreshing(false);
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
      void executeDiscoverySearch(1, false, false);
    }, 200);

    return () => {
      clearTimeout(timer);
    };
  }, [
    effectiveQuery,
    searchScope,
    preferredProviders,
    providerTimeoutMs,
    retryToken,
    executeDiscoverySearch,
  ]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const persistCurrentSearch = useCallback(() => {
    const clean = effectiveQuery.trim();
    if (clean.length >= 2) {
      addRecentSearch(clean);
    }
  }, [effectiveQuery, addRecentSearch]);

  const handleApplyQuery = (value: string) => {
    setGenreFilter('All');
    setSearchQuery(value);
    if (value.trim().length >= 2) {
      addRecentSearch(value.trim());
    }
  };

  const handleRefresh = () => {
    if (!effectiveQuery || refreshing) return;
    void executeDiscoverySearch(1, false, true);
  };

  const handleLoadMore = () => {
    if (!loadingMore && searchResponse?.hasMore) {
      void executeDiscoverySearch(page + 1, true, false);
    }
  };

  const handlePlayTopResult = () => {
    if (!topResultTrack) return;
    persistCurrentSearch();
    const playableQueue = sortedTracks.map(unifiedTrackToDemoTrack);
    const topPlayable = playableQueue[0];
    if (!topPlayable) return;
    const isSame =
      currentTrack?.id === topPlayable.id ||
      (currentTrack?.canonicalId &&
        topPlayable.canonicalId &&
        currentTrack.canonicalId === topPlayable.canonicalId);
    if (isSame) {
      togglePlayPause();
    } else {
      playQueue(playableQueue, 0, { contextLabel: `Search: ${effectiveQuery}` });
    }
  };

  const topResultPlayable = useMemo(
    () => (topResultTrack ? unifiedTrackToDemoTrack(topResultTrack) : null),
    [topResultTrack],
  );
  const isTopResultActive = Boolean(
    topResultPlayable &&
      (currentTrack?.id === topResultPlayable.id ||
        (currentTrack?.canonicalId &&
          topResultPlayable.canonicalId &&
          currentTrack.canonicalId === topResultPlayable.canonicalId)),
  );
  const isTopResultPlaying = isTopResultActive && isPlaying;

  const totalResultCount =
    sortedTracks.length + sortedAlbums.length + sortedArtists.length + matchedPlaylists.length;

  const scopeCounts: Record<SearchScope, number | null> = {
    all: effectiveQuery && !loading ? totalResultCount : null,
    tracks: effectiveQuery && !loading && sortedTracks.length > 0 ? sortedTracks.length : null,
    albums: effectiveQuery && !loading && sortedAlbums.length > 0 ? sortedAlbums.length : null,
    artists: effectiveQuery && !loading && sortedArtists.length > 0 ? sortedArtists.length : null,
    playlists:
      effectiveQuery && matchedPlaylists.length > 0 ? matchedPlaylists.length : null,
  };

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
          loading={loading || refreshing}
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
            const count = scopeCounts[scope.id];
            return (
              <button
                key={scope.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSearchScope(scope.id)}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span>{scope.label}</span>
                {count !== null && count > 0 && (
                  <span
                    className={`font-mono-tabular text-[11px] ${
                      active ? 'opacity-80' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {count}
                  </span>
                )}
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
              {personalizedSuggestions.map((suggestion) => (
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
        /* Loading Skeletons + Instant Local Playlist Matches */
        <div className="space-y-8" aria-busy="true">
          <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-text)]" />
            <span>Searching for &ldquo;{effectiveQuery}&rdquo;...</span>
          </div>
          {matchedPlaylists.length > 0 && (
            <section className="space-y-3">
              <SectionHeader
                title="Matching Playlists"
                subtitle="From your library"
              />
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {matchedPlaylists.map((playlist) => (
                  <PlaylistCard key={playlist.id} playlist={playlist} />
                ))}
              </div>
            </section>
          )}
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
              onClick={handleRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          </div>

          {searchResponse?.partialFailure && totalResultCount > 0 && (
            <p className="flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>Some catalog results are temporarily unavailable. Try refreshing shortly.</span>
            </p>
          )}

          {totalResultCount === 0 ? (
            <div className="space-y-4">
              <EmptyState
                icon={<Search className="h-5 w-5" />}
                title={`No results found for "${effectiveQuery}"`}
                description="Try checking the spelling, searching a shorter phrase, or exploring a genre."
                actionLabel="Reset Search"
                onAction={() => {
                  setSearchQuery('');
                  setGenreFilter('All');
                  setSearchScope('all');
                }}
              />
              {fallbackQueries.length > 0 && (
                <div className="flex flex-col items-center gap-2.5">
                  <p className="text-[12px] font-medium text-[var(--text-muted)]">
                    Try a broader search:
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    {fallbackQueries.map((term) => (
                      <button
                        key={term}
                        type="button"
                        onClick={() => handleApplyQuery(term)}
                        className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                      >
                        {term}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-9">
              {/* Top Result Hero Card (All scope, relevance sort) */}
              {topResultTrack && (
                <section className="space-y-3">
                  <SectionHeader
                    title="Top Result"
                    rightSlot={
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-text)]">
                        <Sparkles className="h-3 w-3" />
                        Best match
                      </span>
                    }
                  />
                  <div className="group flex items-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]">
                    <div className="h-16 w-16 sm:h-20 sm:w-20 shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)]">
                      <Artwork
                        src={topResultTrack.artworkUrl}
                        alt={topResultTrack.title}
                        size="md"
                        className="h-full w-full"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-display text-[19px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                        {topResultTrack.title}
                      </p>
                      <p className="mt-0.5 truncate text-[13px] sm:text-[14px] text-[var(--text-secondary)]">
                        {topResultTrack.artist}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--text-muted)]">
                        <span>Song</span>
                        {topResultTrack.album && topResultTrack.album !== topResultTrack.title && (
                          <>
                            <span aria-hidden="true">•</span>
                            <span className="truncate max-w-[200px]">{topResultTrack.album}</span>
                          </>
                        )}
                        {topResultTrack.duration !== null && topResultTrack.duration > 0 && (
                          <>
                            <span aria-hidden="true">•</span>
                            <span className="font-mono-tabular">
                              {formatDuration(topResultTrack.duration)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handlePlayTopResult}
                      aria-label={
                        isTopResultPlaying
                          ? `Pause ${topResultTrack.title}`
                          : `Play ${topResultTrack.title}`
                      }
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-transform hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
                    >
                      {isTopResultPlaying ? (
                        <Pause className="h-5 w-5 fill-current" />
                      ) : (
                        <Play className="h-5 w-5 fill-current translate-x-[1px]" />
                      )}
                    </button>
                  </div>
                </section>
              )}

              {remainingTracks.length > 0 && (
                <section className="space-y-3" onClickCapture={persistCurrentSearch}>
                  <SectionHeader
                    title={topResultTrack ? 'More Songs' : 'Songs'}
                    rightSlot={
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {sortedTracks.length}
                      </span>
                    }
                  />
                  <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                    {remainingTracks.map((track, idx) => {
                      const queueIndex = topResultTrack ? idx + 1 : idx;
                      return (
                        <UnifiedTrackRow
                          key={`${track.id}-${queueIndex}`}
                          track={track}
                          index={queueIndex}
                          allTracks={sortedTracks}
                          contextLabel={`Search: ${effectiveQuery}`}
                        />
                      );
                    })}
                  </div>
                </section>
              )}

              {sortedAlbums.length > 0 && (
                <section className="space-y-3" onClickCapture={persistCurrentSearch}>
                  <SectionHeader
                    title="Albums"
                    rightSlot={
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {sortedAlbums.length}
                      </span>
                    }
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {sortedAlbums.map((album) => (
                      <UnifiedAlbumCard key={album.id} album={album} />
                    ))}
                  </div>
                </section>
              )}

              {sortedArtists.length > 0 && (
                <section className="space-y-3" onClickCapture={persistCurrentSearch}>
                  <SectionHeader
                    title="Artists"
                    rightSlot={
                      <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                        {sortedArtists.length}
                      </span>
                    }
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                    {sortedArtists.map((artist) => (
                      <UnifiedArtistCard key={artist.id} artist={artist} />
                    ))}
                  </div>
                </section>
              )}

              {matchedPlaylists.length > 0 && (
                <section className="space-y-3" onClickCapture={persistCurrentSearch}>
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
