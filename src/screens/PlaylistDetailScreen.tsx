import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckSquare,
  Copy,
  Download,
  Globe,
  Image as ImageIcon,
  ListMusic,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Shuffle,
  Square,
  Trash2,
} from 'lucide-react';
import {
  formatDuration,
  formatTotalDuration,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { PlaylistModal } from '../components/music/PlaylistModal';
import { TrackRow } from '../components/music/TrackRow';
import { Artwork } from '../components/ui/Artwork';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState } from '../components/ui/EmptyState';
import { SearchBar } from '../components/ui/SearchBar';
import { SectionHeader } from '../components/ui/SectionHeader';
import { formatPlaylistSyncLabel } from '../features/playlists/playlistSync';
import {
  buildLiveTrackMap,
  resolveLiveTracksByIds,
} from '../services/music/charts/catalogLookup';
import { useLatestCharts } from '../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';
import {
  exportPlaylistToJson,
  exportPlaylistToM3u,
} from '../services/playlists/PlaylistPortability';
import {
  approveNeedsReviewTrack,
  retryImportedTrackMatch,
} from '../services/import/PlaylistImportService';
import type { ImportedTrackRecord } from '../core/types/music';

interface PlaylistDetailScreenProps {
  playlistId: string;
}

type PlaylistSortOption = 'custom' | 'title' | 'artist' | 'duration' | 'recently-added';

function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function PlaylistDetailScreen({ playlistId }: PlaylistDetailScreenProps) {
  const goBack = useNavigationStore((s) => s.goBack);
  const navigate = useNavigationStore((s) => s.navigate);
  const openPlaylist = useNavigationStore((s) => s.openPlaylist);

  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const updatePlaylist = useLibraryStore((s) => s.updatePlaylist);
  const updatePlaylistArtwork = useLibraryStore((s) => s.updatePlaylistArtwork);
  const duplicatePlaylist = useLibraryStore((s) => s.duplicatePlaylist);
  const togglePlaylistVisibility = useLibraryStore((s) => s.togglePlaylistVisibility);
  const deletePlaylist = useLibraryStore((s) => s.deletePlaylist);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const removeTrackFromPlaylist = useLibraryStore((s) => s.removeTrackFromPlaylist);
  const bulkRemoveTracksFromPlaylist = useLibraryStore(
    (s) => s.bulkRemoveTracksFromPlaylist,
  );
  const reorderPlaylistTrack = useLibraryStore((s) => s.reorderPlaylistTrack);

  const queue = usePlayerStore((s) => s.queue);
  const contextLabel = usePlayerStore((s) => s.contextLabel);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const recordDiscoveredTrack = usePersonalizationStore((s) => s.recordDiscoveredTrack);
  const { data: latestCharts } = useLatestCharts();

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [showAddTracks, setShowAddTracks] = useState(false);
  const [showArtworkEditor, setShowArtworkEditor] = useState(false);
  const [artworkInput, setArtworkInput] = useState('');
  const [artworkError, setArtworkError] = useState<string | null>(null);
  const [trackFilter, setTrackFilter] = useState('');
  const [inPlaylistQuery, setInPlaylistQuery] = useState('');
  const [sortBy, setSortBy] = useState<PlaylistSortOption>('custom');
  const [bulkSelectMode, setBulkSelectMode] = useState(false);
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>([]);
  const [retryingPositions, setRetryingPositions] = useState<Set<number>>(new Set());

  const playlist = userPlaylists.find((p) => p.id === playlistId);

  const liveTrackMap = useMemo(
    () => buildLiveTrackMap(discoveredTracks, queue, latestCharts),
    [discoveredTracks, queue, latestCharts],
  );

  const availableTracksToAdd = useMemo(() => {
    if (!playlist) return [];
    const q = trackFilter.trim().toLowerCase();
    const candidates = Array.from(
      new Map(Array.from(liveTrackMap.values()).map((t) => [t.id, t])).values(),
    );
    return candidates.filter((t) => {
      if (playlist.trackIds.includes(t.id)) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.album.toLowerCase().includes(q)
      );
    });
  }, [liveTrackMap, playlist, trackFilter]);

  const allResolvedTracks = useMemo(
    () => (playlist ? resolveLiveTracksByIds(playlist.trackIds, liveTrackMap) : []),
    [liveTrackMap, playlist],
  );

  const displayedTracks = useMemo(() => {
    const q = inPlaylistQuery.trim().toLowerCase();
    const filtered = q
      ? allResolvedTracks.filter(
          (t) =>
            t.title.toLowerCase().includes(q) ||
            t.artist.toLowerCase().includes(q) ||
            t.album.toLowerCase().includes(q),
        )
      : [...allResolvedTracks];

    switch (sortBy) {
      case 'title':
        return filtered.sort((a, b) => a.title.localeCompare(b.title));
      case 'artist':
        return filtered.sort((a, b) => a.artist.localeCompare(b.artist));
      case 'duration':
        return filtered.sort((a, b) => b.durationSec - a.durationSec);
      case 'recently-added':
        return filtered.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
      case 'custom':
      default:
        return filtered;
    }
  }, [allResolvedTracks, inPlaylistQuery, sortBy]);

  if (!playlist) {
    return (
      <EmptyState
        icon={<ListMusic className="h-5 w-5" />}
        title="Playlist not found"
        description="This playlist may have been removed or renamed."
        actionLabel="View All Playlists"
        onAction={() => navigate('playlists')}
      />
    );
  }

  const isOwned = playlist.ownerMode !== 'curated';
  const totalSec = allResolvedTracks.reduce((sum, t) => sum + t.durationSec, 0);
  const coverUrl = playlist.artworkUrl ?? allResolvedTracks[0]?.artworkUrl ?? null;
  const isPlaylistActive = contextLabel === playlist.name;
  const isPlaylistPlaying = isPlaylistActive && isPlaying;
  const canReorderNow =
    isOwned && sortBy === 'custom' && !inPlaylistQuery.trim() && !bulkSelectMode;

  const handleDuplicate = () => {
    const copy = duplicatePlaylist(playlist);
    openPlaylist(copy.id);
  };

  const handleSaveArtwork = (e: React.FormEvent) => {
    e.preventDefault();
    setArtworkError(null);
    const ok = updatePlaylistArtwork(playlist.id, artworkInput.trim() || null);
    if (!ok) {
      setArtworkError('Enter a valid public https:// image URL or leave blank to reset.');
      return;
    }
    setShowArtworkEditor(false);
  };

  const toggleSelectedTrack = (trackId: string) => {
    setSelectedTrackIds((prev) =>
      prev.includes(trackId)
        ? prev.filter((id) => id !== trackId)
        : [...prev, trackId],
    );
  };

  const handleBulkRemove = () => {
    bulkRemoveTracksFromPlaylist(playlist.id, selectedTrackIds);
    setSelectedTrackIds([]);
    setBulkSelectMode(false);
  };

  const safeSlug = playlist.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'playlist';

  return (
    <div className="space-y-10">
      {/* Desktop back control */}
      <div className="hidden md:flex">
        <button
          type="button"
          onClick={goBack}
          className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back</span>
        </button>
      </div>

      {/* Playlist Header */}
      <header className="flex flex-col gap-6 sm:flex-row sm:items-end border-b border-[var(--border-subtle)] pb-8">
        <div className="w-44 sm:w-52 shrink-0">
          <Artwork
            src={coverUrl}
            alt={`${playlist.name} cover`}
            size="lg"
            className="shadow-xl shadow-black/40"
          />
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-[12px] font-medium tracking-[0.04em] text-[var(--text-muted)]">
            {formatPlaylistSyncLabel(playlist)}
          </p>
          <h1 className="font-display text-[28px] sm:text-[40px] font-semibold leading-[1.1] tracking-[-0.025em] text-[var(--text-primary)]">
            {playlist.name}
          </h1>
          {playlist.description && (
            <p className="max-w-xl text-[14px] leading-relaxed text-[var(--text-secondary)]">
              {playlist.description}
            </p>
          )}
          <p className="text-[13px] text-[var(--text-muted)]">
            <span>
              {allResolvedTracks.length}{' '}
              {allResolvedTracks.length === 1 ? 'track' : 'tracks'}
            </span>
            <span aria-hidden="true" className="mx-2">
              ·
            </span>
            <span>{formatTotalDuration(totalSec)}</span>
            {playlist.source && (
              <>
                <span aria-hidden="true" className="mx-2">
                  ·
                </span>
                <span>
                  Imported from {playlist.source === 'spotify' ? 'Spotify' : 'YouTube'}
                </span>
              </>
            )}
          </p>

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              disabled={displayedTracks.length === 0}
              onClick={() =>
                isPlaylistActive
                  ? togglePlayPause()
                  : playQueue(displayedTracks, 0, { contextLabel: playlist.name })
              }
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[14px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              {isPlaylistPlaying ? (
                <>
                  <Pause className="h-4 w-4 fill-current" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  <span>Play Playlist</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={displayedTracks.length === 0}
              onClick={() =>
                playQueue(displayedTracks, 0, {
                  shuffle: true,
                  contextLabel: playlist.name,
                })
              }
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Shuffle className="h-4 w-4 text-[var(--text-secondary)]" />
              <span>Shuffle</span>
            </button>

            <button
              type="button"
              onClick={handleDuplicate}
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] whitespace-nowrap shrink-0"
            >
              <Copy className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{isOwned ? 'Duplicate' : 'Copy to My Playlists'}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  `${safeSlug}.json`,
                  exportPlaylistToJson(playlist, allResolvedTracks),
                  'application/json',
                )
              }
              className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>JSON</span>
            </button>

            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  `${safeSlug}.m3u8`,
                  exportPlaylistToM3u(playlist, allResolvedTracks),
                  'audio/x-mpegurl',
                )
              }
              className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>M3U8</span>
            </button>

            {isOwned && (
              <>
                <button
                  type="button"
                  onClick={() => setShowAddTracks((prev) => !prev)}
                  className={`inline-flex h-11 items-center gap-2 rounded-xl border px-3.5 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    showAddTracks
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]'
                  }`}
                >
                  <Plus className="h-4 w-4" />
                  <span>{showAddTracks ? 'Done Adding' : 'Add Tracks'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setArtworkInput(playlist.artworkUrl ?? '');
                    setArtworkError(null);
                    setShowArtworkEditor((v) => !v);
                  }}
                  className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span>Cover Art</span>
                </button>

                <button
                  type="button"
                  onClick={() => togglePlaylistVisibility(playlist.id)}
                  className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
                >
                  {playlist.isPublic ? (
                    <>
                      <Globe className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                      <span>Public</span>
                    </>
                  ) : (
                    <>
                      <Lock className="h-3.5 w-3.5" />
                      <span>Private</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setIsEditOpen(true)}
                  className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Edit</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsDeleteOpen(true)}
                  className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[#EF4444] hover:bg-[#DC2626]/10 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Validated Custom Artwork URL Editor */}
      {isOwned && showArtworkEditor && (
        <form
          onSubmit={handleSaveArtwork}
          className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-4 space-y-3"
        >
          <p className="text-[13px] font-medium text-[var(--text-primary)]">
            Custom Playlist Cover Artwork URL
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              type="url"
              value={artworkInput}
              onChange={(e) => setArtworkInput(e.target.value)}
              placeholder="https://example.com/cover.jpg (leave blank to use first track cover)"
              className="flex-1 min-w-[220px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-xl bg-[var(--accent)] px-4 py-2 text-[13px] font-semibold text-[var(--accent-ink)]"
            >
              Save Cover
            </button>
            <button
              type="button"
              onClick={() => setShowArtworkEditor(false)}
              className="rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-[13px] text-[var(--text-secondary)]"
            >
              Cancel
            </button>
          </div>
          {artworkError && (
            <p className="text-[12px] text-rose-400">{artworkError}</p>
          )}
        </form>
      )}

      {/* Track List with Sort, Filter, Bulk Selection, Reorder & Remove */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <SectionHeader
            title="Tracks"
            subtitle={
              canReorderNow && displayedTracks.length > 1
                ? 'Use arrow buttons to reorder, or enable Bulk Select to remove multiple tracks'
                : undefined
            }
          />
          {allResolvedTracks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <SearchBar
                value={inPlaylistQuery}
                onChange={setInPlaylistQuery}
                placeholder="Filter playlist..."
                ariaLabel="Filter tracks inside playlist"
              />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as PlaylistSortOption)}
                aria-label="Sort playlist tracks"
                className="h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="custom">Sort: Custom Order</option>
                <option value="title">Sort: Title (A–Z)</option>
                <option value="artist">Sort: Artist (A–Z)</option>
                <option value="duration">Sort: Longest First</option>
                <option value="recently-added">Sort: Recently Added</option>
              </select>
              {isOwned && (
                <button
                  type="button"
                  onClick={() => {
                    setBulkSelectMode((v) => !v);
                    setSelectedTrackIds([]);
                  }}
                  className={`h-10 rounded-xl border px-3 text-[12px] font-medium transition-colors ${
                    bulkSelectMode
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {bulkSelectMode ? 'Cancel Select' : 'Bulk Select'}
                </button>
              )}
            </div>
          )}
        </div>

        {bulkSelectMode && selectedTrackIds.length > 0 && (
          <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-[13px] text-rose-100">
            <span>{selectedTrackIds.length} tracks selected</span>
            <button
              type="button"
              onClick={handleBulkRemove}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/25 px-3 py-1.5 text-[12px] font-semibold text-rose-100 hover:bg-rose-500/35"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Remove Selected</span>
            </button>
          </div>
        )}

        {allResolvedTracks.length === 0 ? (
          <EmptyState
            icon={<ListMusic className="h-5 w-5" />}
            title="This playlist is empty"
            description="Add songs from the catalog below or use the + button on any track across the app."
            actionLabel={isOwned ? 'Add Tracks' : undefined}
            onAction={isOwned ? () => setShowAddTracks(true) : undefined}
          />
        ) : displayedTracks.length === 0 ? (
          <p className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center text-[13px] text-[var(--text-muted)]">
            No tracks in this playlist match "{inPlaylistQuery}".
          </p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            {displayedTracks.map((track, idx) => {
              const isSelected = selectedTrackIds.includes(track.id);
              return (
                <div key={track.id} className="flex items-center">
                  {bulkSelectMode && isOwned && (
                    <button
                      type="button"
                      onClick={() => toggleSelectedTrack(track.id)}
                      aria-label={isSelected ? `Deselect ${track.title}` : `Select ${track.title}`}
                      className="pl-3.5 pr-1 py-3 text-[var(--accent-text)]"
                    >
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4" />
                      ) : (
                        <Square className="h-4 w-4 text-[var(--text-muted)]" />
                      )}
                    </button>
                  )}
                  <div className="flex-1 min-w-0">
                    <TrackRow
                      track={track}
                      index={idx}
                      contextQueue={displayedTracks}
                      contextLabel={playlist.name}
                      reorderControls={
                        canReorderNow
                          ? {
                              canMoveUp: idx > 0,
                              canMoveDown: idx < displayedTracks.length - 1,
                              onMoveUp: () =>
                                reorderPlaylistTrack(playlist.id, idx, idx - 1),
                              onMoveDown: () =>
                                reorderPlaylistTrack(playlist.id, idx, idx + 1),
                              onRemove: () =>
                                removeTrackFromPlaylist(playlist.id, track.id),
                            }
                          : undefined
                      }
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Imported Playlist Unmatched / Needs Review / Duplicate Items */}
      {(() => {
        const pendingItems = (playlist.importedTracks ?? []).filter(
          (item) =>
            item.matchStatus === 'unmatched' ||
            item.matchStatus === 'needs_review' ||
            item.matchStatus === 'duplicate',
        );
        if (pendingItems.length === 0) return null;

        const handleRetryItem = async (item: ImportedTrackRecord) => {
          setRetryingPositions((prev) => new Set(prev).add(item.position));
          try {
            await retryImportedTrackMatch(playlist.id, item);
          } finally {
            setRetryingPositions((prev) => {
              const next = new Set(prev);
              next.delete(item.position);
              return next;
            });
          }
        };

        return (
          <section className="space-y-4">
            <SectionHeader
              title="Unmatched & Review"
              subtitle="Items from the original imported playlist that were skipped, duplicated, or need confirmation"
            />
            <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {pendingItems.map((item) => {
                const isRetrying = retryingPositions.has(item.position);
                return (
                  <div
                    key={`${item.position}:${item.sourceTrackId}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-[var(--text-muted)]" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {item.title}
                          </p>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              item.matchStatus === 'needs_review'
                                ? 'bg-amber-500/15 text-amber-300'
                                : item.matchStatus === 'duplicate'
                                  ? 'bg-sky-500/15 text-sky-300'
                                  : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {item.matchStatus === 'needs_review'
                              ? 'Needs review'
                              : item.matchStatus === 'duplicate'
                                ? 'Duplicate'
                                : 'Unmatched'}
                          </span>
                        </div>
                        <p className="truncate text-[12px] text-[var(--text-secondary)]">
                          {item.artist || 'Unknown Artist'}
                          {item.durationSec ? ` · ${formatDuration(item.durationSec)}` : ''}
                        </p>
                        {item.matchReason && (
                          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                            {item.matchReason}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {item.matchStatus === 'needs_review' && item.matchedTrackId && (
                        <button
                          type="button"
                          onClick={() => void approveNeedsReviewTrack(playlist.id, item)}
                          className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-3 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)]"
                        >
                          <Check className="h-3 w-3" />
                          <span>Add Match</span>
                        </button>
                      )}
                      {item.matchStatus !== 'duplicate' && (
                        <button
                          type="button"
                          disabled={isRetrying}
                          onClick={() => void handleRetryItem(item)}
                          className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--border-subtle)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3 w-3 ${isRetrying ? 'animate-spin' : ''}`} />
                          <span>{isRetrying ? 'Retrying...' : 'Retry Matching'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* Inline Add Tracks Panel (for User Playlists) */}
      {isOwned && showAddTracks && (
        <section className="space-y-4 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
                Add Tracks to "{playlist.name}"
              </h2>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                Add tracks from your discovered history or live charts, or search the catalog for more.
              </p>
            </div>
            <SearchBar
              value={trackFilter}
              onChange={setTrackFilter}
              placeholder="Filter available songs..."
              ariaLabel="Filter available songs to add"
            />
          </div>

          {availableTracksToAdd.length === 0 ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-[13px] text-[var(--text-muted)]">
                No matching tracks ready to add right now.
              </p>
              <button
                type="button"
                onClick={() => navigate('search')}
                className="text-[12px] font-medium text-[var(--accent-text)] hover:underline"
              >
                Search live music catalog
              </button>
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {availableTracksToAdd.map((track) => (
                <div
                  key={track.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Artwork src={track.artworkUrl} alt={track.album} size="xs" />
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {track.title}
                      </p>
                      <p className="truncate text-[12px] text-[var(--text-muted)]">
                        {track.artist} · {track.album} · {formatDuration(track.durationSec)}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      recordDiscoveredTrack(track);
                      addTrackToPlaylist(playlist.id, track.id);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-3 text-[12px] font-semibold text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <PlaylistModal
        isOpen={isEditOpen}
        mode="edit"
        initialName={playlist.name}
        initialDescription={playlist.description}
        initialIsPublic={Boolean(playlist.isPublic)}
        onSubmit={(name, description, isPublic) =>
          updatePlaylist(playlist.id, name, description, isPublic)
        }
        onClose={() => setIsEditOpen(false)}
      />

      <ConfirmDialog
        isOpen={isDeleteOpen}
        title="Delete playlist?"
        description={`Are you sure you want to delete "${playlist.name}"? This will permanently remove the playlist from local storage.`}
        confirmLabel="Delete Playlist"
        destructive
        onConfirm={() => {
          deletePlaylist(playlist.id);
          setIsDeleteOpen(false);
          navigate('playlists');
        }}
        onCancel={() => setIsDeleteOpen(false)}
      />
    </div>
  );
}
