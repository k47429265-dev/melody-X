import { useMemo, useState } from 'react';
import { Clock, Heart, Plus, Trash2 } from 'lucide-react';
import {
  type LibrarySortOption,
  type LibraryTab,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { AlbumCard } from '../components/music/AlbumCard';
import { ArtistCard } from '../components/music/ArtistCard';
import { PlaylistCard } from '../components/music/PlaylistCard';
import { TrackRow } from '../components/music/TrackRow';
import { EmptyState } from '../components/ui/EmptyState';
import { SearchBar } from '../components/ui/SearchBar';
import { useAuthStore } from '../features/authentication/authStore';
import {
  buildLiveTrackMap,
  collectLiveAlbums,
  collectLiveArtists,
  resolveLiveTracksByIds,
} from '../services/music/charts/catalogLookup';
import { useLatestCharts } from '../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';

interface LibraryScreenProps {
  onCreatePlaylist: () => void;
}

const TABS: readonly { id: LibraryTab; label: string }[] = [
  { id: 'favorites', label: 'Favorite Songs' },
  { id: 'albums', label: 'Saved Albums' },
  { id: 'artists', label: 'Followed Artists' },
  { id: 'playlists', label: 'Created Playlists' },
  { id: 'recent', label: 'Recently Played' },
];

const SORT_OPTIONS: readonly { id: LibrarySortOption; label: string }[] = [
  { id: 'recent', label: 'Recent' },
  { id: 'title', label: 'Title A–Z' },
  { id: 'artist', label: 'Artist A–Z' },
];

export function LibraryScreen({ onCreatePlaylist }: LibraryScreenProps) {
  const libraryTab = useNavigationStore((s) => s.libraryTab);
  const setLibraryTab = useNavigationStore((s) => s.setLibraryTab);
  const navigate = useNavigationStore((s) => s.navigate);
  const openHistory = useNavigationStore((s) => s.openHistory);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const savedAlbumIds = useLibraryStore((s) => s.savedAlbumIds);
  const followedArtistIds = useLibraryStore((s) => s.followedArtistIds);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const recentlyPlayedTrackIds = useLibraryStore((s) => s.recentlyPlayedTrackIds);
  const clearListeningHistory = useLibraryStore((s) => s.clearListeningHistory);

  const authMode = useAuthStore((s) => s.mode);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const syncError = useAuthStore((s) => s.syncError);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const queue = usePlayerStore((s) => s.queue);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const { data: latestCharts } = useLatestCharts();

  const [filterText, setFilterText] = useState('');
  const [sortBy, setSortBy] = useState<LibrarySortOption>('recent');

  const query = filterText.trim().toLowerCase();

  const liveTrackMap = useMemo(
    () => buildLiveTrackMap(discoveredTracks, queue, latestCharts),
    [discoveredTracks, queue, latestCharts],
  );

  const liveAlbumsById = useMemo(
    () => new Map(collectLiveAlbums(discoveredTracks, latestCharts).map((a) => [a.id, a])),
    [discoveredTracks, latestCharts],
  );

  const liveArtistsById = useMemo(
    () => new Map(collectLiveArtists(discoveredTracks, latestCharts).map((a) => [a.id, a])),
    [discoveredTracks, latestCharts],
  );

  const favoriteTracks = useMemo(() => {
    const resolved = resolveLiveTracksByIds(favoriteTrackIds, liveTrackMap).filter(
      (t) =>
        !query ||
        t.title.toLowerCase().includes(query) ||
        t.artist.toLowerCase().includes(query) ||
        t.album.toLowerCase().includes(query),
    );
    if (sortBy === 'title') {
      return [...resolved].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortBy === 'artist') {
      return [...resolved].sort((a, b) => a.artist.localeCompare(b.artist));
    }
    return resolved;
  }, [favoriteTrackIds, liveTrackMap, query, sortBy]);

  const savedAlbums = useMemo(() => {
    const resolved = Array.from(new Set(savedAlbumIds))
      .map((id) => liveAlbumsById.get(id))
      .filter((a): a is NonNullable<typeof a> => Boolean(a))
      .filter(
        (a) =>
          !query ||
          a.title.toLowerCase().includes(query) ||
          a.artist.toLowerCase().includes(query),
      );
    if (sortBy === 'title') {
      return [...resolved].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortBy === 'artist') {
      return [...resolved].sort((a, b) => a.artist.localeCompare(b.artist));
    }
    return resolved;
  }, [liveAlbumsById, query, savedAlbumIds, sortBy]);

  const followedArtists = useMemo(() => {
    const resolved = Array.from(new Set(followedArtistIds))
      .map((id) => liveArtistsById.get(id))
      .filter((a): a is NonNullable<typeof a> => Boolean(a))
      .filter(
        (a) =>
          !query ||
          a.name.toLowerCase().includes(query) ||
          a.genre.toLowerCase().includes(query),
      );
    if (sortBy === 'title' || sortBy === 'artist') {
      return [...resolved].sort((a, b) => a.name.localeCompare(b.name));
    }
    return resolved;
  }, [followedArtistIds, liveArtistsById, query, sortBy]);

  const filteredPlaylists = useMemo(() => {
    const resolved = userPlaylists.filter(
      (p) =>
        !query ||
        p.name.toLowerCase().includes(query) ||
        p.description.toLowerCase().includes(query),
    );
    if (sortBy === 'title') {
      return [...resolved].sort((a, b) => a.name.localeCompare(b.name));
    }
    return resolved;
  }, [query, sortBy, userPlaylists]);

  const recentTracks = useMemo(() => {
    const resolved = resolveLiveTracksByIds(recentlyPlayedTrackIds, liveTrackMap).filter(
      (t) =>
        !query ||
        t.title.toLowerCase().includes(query) ||
        t.artist.toLowerCase().includes(query),
    );
    if (sortBy === 'title') {
      return [...resolved].sort((a, b) => a.title.localeCompare(b.title));
    }
    if (sortBy === 'artist') {
      return [...resolved].sort((a, b) => a.artist.localeCompare(b.artist));
    }
    return resolved;
  }, [liveTrackMap, query, recentlyPlayedTrackIds, sortBy]);

  const counts: Record<LibraryTab, number> = {
    favorites: favoriteTrackIds.length,
    albums: savedAlbumIds.length,
    artists: followedArtistIds.length,
    playlists: userPlaylists.length,
    recent: recentlyPlayedTrackIds.length,
  };

  return (
    <div className="space-y-8">
      <header className="space-y-5 border-b border-[var(--border-subtle)] pb-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
              Your Library
            </h1>
            <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
              {authMode === 'authenticated' ? (
                <>Cloud synced via Supabase · Status: {syncStatus}</>
              ) : (
                <>
                  Saved locally in Guest Mode ·{' '}
                  <button
                    type="button"
                    onClick={() => openAuthModal('login')}
                    className="font-medium text-[var(--accent-text)] hover:underline"
                  >
                    Sign in to sync across devices
                  </button>
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onCreatePlaylist}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>New Playlist</span>
          </button>
        </div>

        {syncError && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-200">
            {syncError}
          </div>
        )}

        {/* Category Tabs */}
        <div
          role="tablist"
          aria-label="Library sections"
          className="flex flex-wrap items-center gap-1.5"
        >
          {TABS.map((tab) => {
            const selected = tab.id === libraryTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setLibraryTab(tab.id)}
                className={`h-9 rounded-lg px-3.5 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                  selected
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}{' '}
                <span className="font-mono-tabular ml-1 opacity-75">
                  {counts[tab.id]}
                </span>
              </button>
            );
          })}
        </div>

        {/* Filter & Sort Row */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex-1 max-w-md">
            <SearchBar
              value={filterText}
              onChange={setFilterText}
              placeholder="Filter your library..."
              ariaLabel="Filter library"
            />
          </div>

          <div className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 self-start sm:self-auto">
            {SORT_OPTIONS.map((opt) => {
              const active = sortBy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSortBy(opt.id)}
                  aria-pressed={active}
                  className={`h-8 rounded-lg px-3 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Active Tab Content */}
      {libraryTab === 'favorites' && (
        <section className="space-y-4">
          {favoriteTracks.length > 0 && (
            <div className="flex items-center justify-between">
              <p className="text-[13px] text-[var(--text-secondary)]">
                {favoriteTracks.length} favorite{' '}
                {favoriteTracks.length === 1 ? 'song' : 'songs'}
              </p>
              <button
                type="button"
                onClick={() =>
                  playQueue(favoriteTracks, 0, { contextLabel: 'Favorite Songs' })
                }
                className="text-[13px] font-medium text-[var(--accent-text)] hover:underline"
              >
                Play all favorites
              </button>
            </div>
          )}

          {favoriteTracks.length === 0 ? (
            <EmptyState
              icon={<Heart className="h-5 w-5" />}
              title={query ? 'No matching favorite songs' : 'No favorite songs yet'}
              description={
                query
                  ? 'Try clearing your library filter.'
                  : 'Tap the heart icon on any track across Home, Search, or Albums to save it here.'
              }
              actionLabel={query ? 'Clear Filter' : 'Explore Music'}
              onAction={() => (query ? setFilterText('') : navigate('explore'))}
            />
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {favoriteTracks.map((track, idx) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={idx}
                  contextQueue={favoriteTracks}
                  contextLabel="Favorite Songs"
                />
              ))}
            </div>
          )}
        </section>
      )}

      {libraryTab === 'albums' && (
        <section>
          {savedAlbums.length === 0 ? (
            <EmptyState
              title={query ? 'No matching saved albums' : 'No saved albums yet'}
              description="Open any album and tap Save to Library to keep it in your collection."
              actionLabel={query ? 'Clear Filter' : 'Browse Albums'}
              onAction={() => (query ? setFilterText('') : navigate('explore'))}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {savedAlbums.map((album) => (
                <AlbumCard key={album.id} album={album} />
              ))}
            </div>
          )}
        </section>
      )}

      {libraryTab === 'artists' && (
        <section>
          {followedArtists.length === 0 ? (
            <EmptyState
              title={query ? 'No matching followed artists' : 'No followed artists yet'}
              description="Follow artists from their artist pages to keep track of their albums and singles."
              actionLabel={query ? 'Clear Filter' : 'Discover Artists'}
              onAction={() => (query ? setFilterText('') : navigate('explore'))}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
              {followedArtists.map((artist) => (
                <ArtistCard key={artist.id} artist={artist} />
              ))}
            </div>
          )}
        </section>
      )}

      {libraryTab === 'playlists' && (
        <section>
          {filteredPlaylists.length === 0 ? (
            <EmptyState
              title={query ? 'No matching playlists' : 'No created playlists yet'}
              description="Create a playlist to group tracks from any album or artist in your custom order."
              actionLabel={query ? 'Clear Filter' : 'Create Playlist'}
              onAction={() => (query ? setFilterText('') : onCreatePlaylist())}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {filteredPlaylists.map((playlist) => (
                <PlaylistCard key={playlist.id} playlist={playlist} />
              ))}
            </div>
          )}
        </section>
      )}

      {libraryTab === 'recent' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={openHistory}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--accent-text)] hover:underline"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Open Full Listening History</span>
            </button>
            {recentTracks.length > 0 && (
              <button
                type="button"
                onClick={clearListeningHistory}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#FCA5A5] hover:underline"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear History</span>
              </button>
            )}
          </div>

          {recentTracks.length === 0 ? (
            <EmptyState
              title="No recently played tracks yet"
              description="Play any track for at least 30 seconds and your listening history will appear here automatically."
              actionLabel="Go to Home"
              onAction={() => navigate('home')}
            />
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {recentTracks.map((track, idx) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={idx}
                  contextQueue={recentTracks}
                  contextLabel="Recently Played"
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
