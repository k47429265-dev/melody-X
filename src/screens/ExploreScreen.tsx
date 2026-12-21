import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  MUSIC_CATEGORIES,
  type SearchScope,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../core';
import { LatestChartsSection } from '../components/music/LatestChartsSection';
import { PlaylistCard } from '../components/music/PlaylistCard';
import { TopResultCard } from '../components/music/TopResultCard';
import {
  UnifiedAlbumCard,
  UnifiedArtistCard,
  UnifiedTrackRow,
  unifiedTrackToDemoTrack,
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
import {
  computeTopSearchResult,
  type SearchPersonalizationContext,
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

interface ExploreScreenProps {
  focusSearch?: boolean;
}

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

const TRENDING_SEARCHES: readonly string[] = [
  'Arijit Singh',
  'Ambient',
  'Jazz',
  'Lo-fi',
  'Electronic',
  'Indie',
  'Acoustic',
  'Classical',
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
  const byLength = [...words].sort((a, b) => b.length - a.length);
  for (const word of byLength) {
    if (candidates.length >= 4) break;
    push(word);
  }
  return candidates.slice(0, 4);
}

export function ExploreScreen({ focusSearch = false }: ExploreScreenProps) {
  const searchQuery = useNavigationStore((s) => s.searchQuery);
  const setSearchQuery = useNavigationStore((s) => s.setSearchQuery);
  const searchScope = useNavigationStore((s) => s.searchScope);
  const setSearchScope = useNavigationStore((s) => s.setSearchScope);
  const selectedGenre = useNavigationStore((s) => s.exploreMood);
  const setSelectedGenre = useNavigationStore((s) => s.setExploreMood);

  const openArtist = useNavigationStore((s) => s.openArtist);
  const openAlbum = useNavigationStore((s) => s.openAlbum);

  const recentSearches = useLibraryStore((s) => s.recentSearches);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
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
    return selectedGenre !== 'All' ? selectedGenre : '';
  }, [searchQuery, selectedGenre]);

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
    TRENDING_SEARCHES.forEach(add);

    return list.slice(0, 10);
  }, [listeningHistory]);

  const searchPersonalization = useMemo<SearchPersonalizationContext>(() => {
    const artistCounts = new Map<string, number>();
    const genreCounts = new Map<string, number>();
    const recentIds: string[] = [];
    for (const entry of listeningHistory.slice(0, 60)) {
      if (entry.trackId) recentIds.push(entry.trackId);
      if (entry.artist && !/unknown/i.test(entry.artist)) {
        artistCounts.set(entry.artist, (artistCounts.get(entry.artist) ?? 0) + 1);
      }
      if (entry.genre && !/^(general|other|unknown|music)$/i.test(entry.genre)) {
        genreCounts.set(entry.genre, (genreCounts.get(entry.genre) ?? 0) + 1);
      }
    }
    return {
      topArtistNames: [...artistCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([name]) => name),
      preferredGenres: [...genreCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name]) => name),
      favoriteTrackIds,
      recentTrackIds: recentIds,
      recentSearches,
    };
  }, [listeningHistory, favoriteTrackIds, recentSearches]);

  // Client-side instant re-sorting using the exact MusicEngine ranking rules.
  const sortedTracks = useMemo(
    () => sortTracks(tracks, sortBy, effectiveQuery, undefined, searchPersonalization),
    [tracks, sortBy, effectiveQuery, searchPersonalization],
  );
  const sortedAlbums = useMemo(
    () => sortAlbums(albums, sortBy, effectiveQuery, undefined, searchPersonalization),
    [albums, sortBy, effectiveQuery, searchPersonalization],
  );
  const sortedArtists = useMemo(
    () => sortArtists(artists, sortBy, effectiveQuery, undefined, searchPersonalization),
    [artists, sortBy, effectiveQuery, searchPersonalization],
  );

  const topResult = useMemo(() => {
    if (searchScope !== 'all' || sortBy !== 'relevance' || !effectiveQuery) {
      return null;
    }
    return computeTopSearchResult({
      query: effectiveQuery,
      tracks: sortedTracks,
      albums: sortedAlbums,
      artists: sortedArtists,
      personalization: searchPersonalization,
    });
  }, [searchScope, sortBy, effectiveQuery, sortedTracks, sortedAlbums, sortedArtists, searchPersonalization]);

  const topResultTrack = topResult?.kind === 'track' ? topResult.item : null;

  const remainingTracks = useMemo(() => {
    if (!topResultTrack) return sortedTracks;
    return sortedTracks.filter((t) => t.id !== topResultTrack.id);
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

    return () => clearTimeout(timer);
  }, [
    effectiveQuery,
    searchScope,
    preferredProviders,
    providerTimeoutMs,
    retryToken,
    executeDiscoverySearch,
  ]);

  useEffect(() => {
    return () => activeAbortRef.current?.abort();
  }, []);

  const persistCurrentSearch = useCallback(() => {
    const clean = effectiveQuery.trim();
    if (clean.length >= 2) {
      addRecentSearch(clean);
    }
  }, [effectiveQuery, addRecentSearch]);

  const handleApplyQuery = (value: string) => {
    setSelectedGenre('All');
    setSearchQuery(value);
    if (value.trim().length >= 2) {
      addRecentSearch(value.trim());
    }
  };

  const handleSelectGenre = (genreKey: string) => {
    if (selectedGenre === genreKey && !searchQuery.trim()) {
      setSelectedGenre('All');
    } else {
      setSearchQuery('');
      setSelectedGenre(genreKey);
    }
  };

  const handleReset = () => {
    setSearchQuery('');
    setSelectedGenre('All');
    setSearchScope('all');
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

  const topResultQueueTrack = useMemo(() => {
    if (!topResult) return null;
    if (topResult.kind === 'track') return topResult.item;
    if (topResult.kind === 'artist') {
      const target = topResult.item.name.toLowerCase();
      return (
        sortedTracks.find((t) => t.artist.toLowerCase().includes(target)) ??
        sortedTracks[0] ??
        null
      );
    }
    const albumTarget = topResult.item.title.toLowerCase();
    return (
      sortedTracks.find((t) => (t.album ?? '').toLowerCase().includes(albumTarget)) ??
      sortedTracks[0] ??
      null
    );
  }, [topResult, sortedTracks]);

  const topResultPlayable = useMemo(
    () => (topResultQueueTrack ? unifiedTrackToDemoTrack(topResultQueueTrack) : null),
    [topResultQueueTrack],
  );
  const isTopResultActive = Boolean(
    topResultPlayable &&
      (currentTrack?.id === topResultPlayable.id ||
        (currentTrack?.canonicalId &&
          topResultPlayable.canonicalId &&
          currentTrack.canonicalId === topResultPlayable.canonicalId)),
  );
  const isTopResultPlaying = isTopResultActive && isPlaying;

  const handlePlayTopResult = () => {
    if (!topResultQueueTrack) return;
    persistCurrentSearch();
    const playableQueue = sortedTracks.map(unifiedTrackToDemoTrack);
    const startIdx = Math.max(
      0,
      sortedTracks.findIndex((t) => t.id === topResultQueueTrack.id),
    );
    if (isTopResultActive) {
      togglePlayPause();
    } else {
      playQueue(playableQueue, startIdx, { contextLabel: `Discover: ${effectiveQuery}` });
    }
  };

  const handleSelectTopResultEntity = () => {
    if (!topResult) return;
    persistCurrentSearch();
    if (topResult.kind === 'artist') {
      const localArtistId =
        topResult.item.providerId === 'mock' &&
        typeof topResult.item.metadata.localArtistId === 'string'
          ? topResult.item.metadata.localArtistId
          : null;
      if (localArtistId) {
        openArtist(localArtistId);
      } else {
        setSearchScope('all');
        setSearchQuery(topResult.item.name);
      }
    } else if (topResult.kind === 'album') {
      const localAlbumId =
        topResult.item.providerId === 'mock' &&
        typeof topResult.item.metadata.localAlbumId === 'string'
          ? topResult.item.metadata.localAlbumId
          : null;
      if (localAlbumId) {
        openAlbum(localAlbumId);
      } else {
        setSearchScope('all');
        setSearchQuery(`${topResult.item.title} ${topResult.item.artist}`.trim());
      }
    }
  };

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
      <header className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display font-display-tight greeting-gradient text-[34px] sm:text-[40px] font-semibold leading-[1.08] tracking-[-0.025em]">
              Discover
            </h1>
            <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
              Search live music, global charts, new releases, and genres.
            </p>
          </div>

          {effectiveQuery && (
            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] shrink-0">
              <span>Sort</span>
              <select
                aria-label="Sort search results"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as UnifiedSearchSort)}
                className="h-9 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <SearchBar
          value={searchQuery}
          loading={loading || refreshing}
          onChange={(val) => {
            setSelectedGenre('All');
            setSearchQuery(val);
          }}
          onSubmit={handleApplyQuery}
          autoFocus={focusSearch}
          placeholder="Search songs, artists, albums, or playlists..."
          ariaLabel="Search music in Discover"
        />

        {/* Scope filter bar when searching or browsing a genre */}
        {effectiveQuery && (
          <div
            role="tablist"
            aria-label="Filter by result type"
            className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5"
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
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                    active
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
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

            <button
              type="button"
              onClick={handleReset}
              className="min-h-[38px] rounded-full px-3 text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              Clear
            </button>
          </div>
        )}
      </header>

      {/* Empty Query: Unified Discover Home */}
      {!effectiveQuery ? (
        <div className="space-y-9">
          {/* Recent Searches */}
          {recentSearches.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[17px] font-semibold text-[var(--text-primary)]">
                  <Clock className="h-4 w-4 text-[var(--accent)]" />
                  <span>Recent searches</span>
                </h2>
                <button
                  type="button"
                  onClick={clearRecentSearches}
                  className="text-[12px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Clear
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {recentSearches.map((term) => (
                  <div
                    key={term}
                    className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-3.5 pr-1.5 py-1"
                  >
                    <button
                      type="button"
                      onClick={() => handleApplyQuery(term)}
                      className="text-[13px] text-[var(--text-primary)] hover:text-[var(--accent)]"
                    >
                      {term}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRecentSearch(term)}
                      aria-label={`Remove ${term} from recent searches`}
                      className="ml-1 flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Trending & Personalized Searches */}
          <section className="space-y-3">
            <h2 className="flex items-center gap-2 text-[17px] font-semibold text-[var(--text-primary)]">
              <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
              <span>Trending searches</span>
            </h2>
            <div className="flex gap-2 overflow-x-auto no-scrollbar pb-0.5 sm:flex-wrap">
              {personalizedSuggestions.map((term) => (
                <button
                  key={term}
                  type="button"
                  onClick={() => handleApplyQuery(term)}
                  className="min-h-[40px] rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
                >
                  {term}
                </button>
              ))}
            </div>
          </section>

          {/* Browse by Genre */}
          <section aria-labelledby="discover-genres-heading" className="space-y-4">
            <SectionHeader
              headingId="discover-genres-heading"
              title="Browse by genre"
              subtitle="Jump straight into live tracks, albums, and artists"
            />

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {MUSIC_CATEGORIES.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => handleSelectGenre(category.genreKey)}
                  className="relative overflow-hidden rounded-[18px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -right-6 -top-6 h-20 w-20 rounded-full opacity-20 blur-xl"
                    style={{ backgroundColor: category.accentHex }}
                  />
                  <p className="relative text-[15px] font-semibold text-[var(--text-primary)]">
                    {category.name}
                  </p>
                  <p className="relative mt-1 text-[12px] text-[var(--text-secondary)] line-clamp-1">
                    {category.tagline}
                  </p>
                </button>
              ))}
            </div>
          </section>

          {/* Trending Songs, New Releases, Global Charts, Artists & Albums */}
          <LatestChartsSection showAlbumsAndArtists maxTracks={12} />
        </div>
      ) : loading ? (
        <div className="space-y-8" aria-busy="true">
          <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            <span>Searching for &ldquo;{effectiveQuery}&rdquo;...</span>
          </div>
          {matchedPlaylists.length > 0 && (
            <section className="space-y-3">
              <SectionHeader title="Matching Playlists" subtitle="From your library" />
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4">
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
        <EmptyState
          icon={<AlertTriangle className="h-5 w-5 text-amber-400" />}
          title="Search could not be completed"
          description={errorMessage}
          actionLabel="Retry Search"
          onAction={() => setRetryToken((t) => t + 1)}
        />
      ) : (
        <div className="space-y-8" aria-live="polite">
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
              className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          </div>

          {searchResponse?.partialFailure && totalResultCount > 0 && (
            <p className="flex items-center gap-2 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-[12px] text-amber-200">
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
                actionLabel="Back to Discover"
                onAction={handleReset}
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
                        className="min-h-[38px] rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)]/50 hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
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
              {topResult && (
                <TopResultCard
                  result={topResult}
                  isPlaying={isTopResultPlaying}
                  canPlay={Boolean(topResultQueueTrack)}
                  onPlay={handlePlayTopResult}
                  onSelectEntity={handleSelectTopResultEntity}
                  accentClassName="text-[var(--accent)]"
                  cardRoundedClassName="rounded-[22px]"
                />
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
                  <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                    {remainingTracks.map((track, idx) => {
                      const queueIndex = topResultTrack ? idx + 1 : idx;
                      return (
                        <UnifiedTrackRow
                          key={`${track.id}-${queueIndex}`}
                          track={track}
                          index={queueIndex}
                          allTracks={sortedTracks}
                          contextLabel={`Discover: ${effectiveQuery}`}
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
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4">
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
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 sm:gap-4">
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
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4">
                    {matchedPlaylists.map((playlist) => (
                      <PlaylistCard key={playlist.id} playlist={playlist} />
                    ))}
                  </div>
                </section>
              )}

              {searchResponse?.hasMore && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={loadingMore}
                    className="inline-flex h-11 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-6 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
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
