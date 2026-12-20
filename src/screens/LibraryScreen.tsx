import { useEffect, useMemo, useState } from 'react';
import { Clock, Download, Heart, Import, Play, Plus, Trash2 } from 'lucide-react';
import {
  formatDuration,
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
import { Artwork } from '../components/ui/Artwork';
import { EmptyState } from '../components/ui/EmptyState';
import { SearchBar } from '../components/ui/SearchBar';
import { useAuthStore } from '../features/authentication/authStore';
import { ImportPlaylistsSection } from '../features/import/ImportPlaylistsSection';
import {
  buildLiveTrackMap,
  collectLiveAlbums,
  collectLiveArtists,
  resolveLiveTracksByIds,
} from '../services/music/charts/catalogLookup';
import { useLatestCharts } from '../services/music/charts/useLatestCharts';
import {
  offlineDownloadManager,
  type OfflineDownloadedRecord,
} from '../services/offline/OfflineDownloadManager';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';

interface LibraryScreenProps {
  onCreatePlaylist: () => void;
}

type LibraryViewTab = LibraryTab | 'downloads' | 'import';

const TABS: readonly { id: LibraryViewTab; label: string }[] = [
  { id: 'favorites', label: 'Liked Songs' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'import', label: 'Import Playlists' },
  { id: 'albums', label: 'Saved Albums' },
  { id: 'artists', label: 'Artists' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'recent', label: 'Recent' },
];

const SORT_OPTIONS: readonly { id: LibrarySortOption; label: string }[] = [
  { id: 'recent', label: 'Recent' },
  { id: 'title', label: 'A–Z' },
  { id: 'artist', label: 'Artist' },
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
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const { data: latestCharts } = useLatestCharts();

  const [activeTab, setActiveTab] = useState<LibraryViewTab>(libraryTab);
  const [filterText, setFilterText] = useState('');
  const [sortBy, setSortBy] = useState<LibrarySortOption>('recent');
  const [downloads, setDownloads] = useState<OfflineDownloadedRecord[]>([]);

  useEffect(() => {
    setActiveTab((prev) =>
      prev === 'downloads' || prev === 'import' ? prev : libraryTab,
    );
  }, [libraryTab]);

  useEffect(() => {
    const load = () => {
      void offlineDownloadManager.listDownloads().then(setDownloads).catch(() => {});
    };
    load();
    return offlineDownloadManager.subscribe(load);
  }, []);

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
    if (sortBy === 'title') return [...resolved].sort((a, b) => a.title.localeCompare(b.title));
    if (sortBy === 'artist') return [...resolved].sort((a, b) => a.artist.localeCompare(b.artist));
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
    if (sortBy === 'title') return [...resolved].sort((a, b) => a.title.localeCompare(b.title));
    if (sortBy === 'artist') return [...resolved].sort((a, b) => a.artist.localeCompare(b.artist));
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
    if (sortBy === 'title') return [...resolved].sort((a, b) => a.name.localeCompare(b.name));
    return resolved;
  }, [query, sortBy, userPlaylists]);

  const recentTracks = useMemo(() => {
    const resolved = resolveLiveTracksByIds(recentlyPlayedTrackIds, liveTrackMap).filter(
      (t) =>
        !query ||
        t.title.toLowerCase().includes(query) ||
        t.artist.toLowerCase().includes(query),
    );
    if (sortBy === 'title') return [...resolved].sort((a, b) => a.title.localeCompare(b.title));
    if (sortBy === 'artist') return [...resolved].sort((a, b) => a.artist.localeCompare(b.artist));
    return resolved;
  }, [liveTrackMap, query, recentlyPlayedTrackIds, sortBy]);

  const filteredDownloads = useMemo(
    () =>
      downloads.filter(
        (d) =>
          !query ||
          d.track.title.toLowerCase().includes(query) ||
          d.track.artist.toLowerCase().includes(query),
      ),
    [downloads, query],
  );

  const counts: Partial<Record<LibraryViewTab, number>> = {
    favorites: favoriteTrackIds.length,
    playlists: userPlaylists.length,
    albums: savedAlbumIds.length,
    artists: followedArtistIds.length,
    downloads: downloads.length,
    recent: recentlyPlayedTrackIds.length,
  };

  const handleSelectTab = (tab: LibraryViewTab) => {
    setActiveTab(tab);
    if (tab !== 'downloads' && tab !== 'import') {
      setLibraryTab(tab);
    }
  };

  const handlePlayOffline = async (record: OfflineDownloadedRecord) => {
    const playable = await offlineDownloadManager.getOfflinePlayableTrack(record.trackId);
    if (playable) {
      playTrack(playable, [playable], 'Offline Downloads');
    }
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <header className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display font-display-tight greeting-gradient text-[34px] sm:text-[40px] font-semibold leading-[1.08] tracking-[-0.025em]">
              Library
            </h1>
            <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
              {authMode === 'authenticated' ? (
                <>Synced with your account · {syncStatus}</>
              ) : (
                <>
                  Saved locally ·{' '}
                  <button
                    type="button"
                    onClick={() => openAuthModal('login')}
                    className="font-medium text-[var(--accent)] hover:underline"
                  >
                    Sign in to sync
                  </button>
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onCreatePlaylist}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] active:scale-95 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" strokeWidth={2.2} />
            <span>New Playlist</span>
          </button>
        </div>

        {syncError && (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-[12px] text-amber-200">
            {syncError}
          </div>
        )}

        {/* Horizontally scrollable single-row Category Tabs */}
        <div
          role="tablist"
          aria-label="Library sections"
          className="flex items-center gap-2 overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 pb-0.5"
        >
          {TABS.map((tab) => {
            const selected = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => handleSelectTab(tab.id)}
                className={`min-h-[40px] rounded-full px-4 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                  selected
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
                {counts[tab.id] !== undefined && (
                  <span className="font-mono-tabular ml-1.5 opacity-75">{counts[tab.id]}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* Filter & Sort Row */}
        {activeTab !== 'import' && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex-1 max-w-md">
              <SearchBar
                value={filterText}
                onChange={setFilterText}
                placeholder="Filter your library..."
                ariaLabel="Filter library"
              />
            </div>

            {activeTab !== 'downloads' && (
              <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 self-start sm:self-auto">
                {SORT_OPTIONS.map((opt) => {
                  const active = sortBy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSortBy(opt.id)}
                      aria-pressed={active}
                      className={`min-h-[34px] rounded-full px-3.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </header>

      {/* Active Tab Content */}
      {activeTab === 'favorites' && (
        <section className="space-y-4">
          {favoriteTracks.length > 0 && (
            <div className="flex items-center justify-between">
              <p className="font-mono-tabular text-[13px] text-[var(--text-secondary)]">
                {favoriteTracks.length} liked {favoriteTracks.length === 1 ? 'song' : 'songs'}
              </p>
              <button
                type="button"
                onClick={() =>
                  playQueue(favoriteTracks, 0, { contextLabel: 'Liked Songs' })
                }
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--accent)] hover:underline"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Play all</span>
              </button>
            </div>
          )}

          {favoriteTracks.length === 0 ? (
            <EmptyState
              icon={<Heart className="h-5 w-5" />}
              title={query ? 'No matching liked songs' : 'No liked songs yet'}
              description={
                query
                  ? 'Try clearing your library filter.'
                  : 'Tap the heart icon on any track across Flow or Discover to save it here.'
              }
              actionLabel={query ? 'Clear Filter' : 'Discover Music'}
              onAction={() => (query ? setFilterText('') : navigate('explore'))}
            />
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {favoriteTracks.map((track, idx) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={idx}
                  contextQueue={favoriteTracks}
                  contextLabel="Liked Songs"
                />
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'playlists' && (
        <section className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => handleSelectTab('import')}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--bg-surface-elevated)]"
            >
              <Import className="h-3.5 w-3.5" />
              <span>Import from Spotify or YouTube</span>
            </button>
          </div>
          {filteredPlaylists.length === 0 ? (
            <EmptyState
              title={query ? 'No matching playlists' : 'No created playlists yet'}
              description="Create a playlist or import your existing playlists from Spotify or YouTube."
              actionLabel={query ? 'Clear Filter' : 'Create Playlist'}
              onAction={() => (query ? setFilterText('') : onCreatePlaylist())}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4">
              {filteredPlaylists.map((playlist) => (
                <PlaylistCard key={playlist.id} playlist={playlist} />
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'import' && <ImportPlaylistsSection />}

      {activeTab === 'albums' && (
        <section>
          {savedAlbums.length === 0 ? (
            <EmptyState
              title={query ? 'No matching saved albums' : 'No saved albums yet'}
              description="Open any album and tap Save to Library to keep it here."
              actionLabel={query ? 'Clear Filter' : 'Discover Albums'}
              onAction={() => (query ? setFilterText('') : navigate('explore'))}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4">
              {savedAlbums.map((album) => (
                <AlbumCard key={album.id} album={album} />
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'artists' && (
        <section>
          {followedArtists.length === 0 ? (
            <EmptyState
              title={query ? 'No matching artists' : 'No followed artists yet'}
              description="Follow artists from their profile pages to keep track of their releases."
              actionLabel={query ? 'Clear Filter' : 'Discover Artists'}
              onAction={() => (query ? setFilterText('') : navigate('explore'))}
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5 sm:gap-4">
              {followedArtists.map((artist) => (
                <ArtistCard key={artist.id} artist={artist} />
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'downloads' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-[var(--text-secondary)]">
              Authorized offline audio stored on this device
            </p>
            <button
              type="button"
              onClick={() => navigate('downloads')}
              className="text-[13px] font-medium text-[var(--accent)] hover:underline"
            >
              Manage storage
            </button>
          </div>

          {filteredDownloads.length === 0 ? (
            <EmptyState
              icon={<Download className="h-5 w-5" />}
              title={query ? 'No matching downloads' : 'No downloaded music yet'}
              description="Open-license and public domain tracks you save for offline listening will appear here."
              actionLabel={query ? 'Clear Filter' : 'Open Downloads'}
              onAction={() => (query ? setFilterText('') : navigate('downloads'))}
            />
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {filteredDownloads.map((record) => (
                <div
                  key={record.trackId}
                  className="flex items-center justify-between gap-3 px-3.5 py-3 hover:bg-[var(--bg-surface-elevated)]"
                >
                  <button
                    type="button"
                    onClick={() => void handlePlayOffline(record)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <Artwork src={record.track.artworkUrl} alt={record.track.title} size="sm" />
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                        {record.track.title}
                      </p>
                      <p className="truncate text-[12px] text-[var(--text-secondary)]">
                        {record.track.artist}
                        {record.track.durationSec > 0
                          ? ` · ${formatDuration(record.track.durationSec)}`
                          : ''}
                      </p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => void offlineDownloadManager.removeDownload(record.trackId)}
                    aria-label={`Remove ${record.track.title} from downloads`}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'recent' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={openHistory}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--accent)] hover:underline"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Full listening history</span>
            </button>
            {recentTracks.length > 0 && (
              <button
                type="button"
                onClick={clearListeningHistory}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-rose-300 hover:underline"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear history</span>
              </button>
            )}
          </div>

          {recentTracks.length === 0 ? (
            <EmptyState
              title="No recently played tracks yet"
              description="Play any song and your listening history will appear here automatically."
              actionLabel="Go to Flow"
              onAction={() => navigate('home')}
            />
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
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
