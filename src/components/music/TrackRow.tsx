import {
  ArrowDown,
  ArrowUp,
  Heart,
  ListPlus,
  Pause,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  formatCompactNumber,
  formatDuration,
  type Track,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { Artwork } from '../ui/Artwork';

interface TrackRowProps {
  track: Track;
  index?: number;
  contextQueue?: readonly Track[];
  contextLabel?: string;
  showArtwork?: boolean;
  showAlbum?: boolean;
  showPlays?: boolean;
  reorderControls?: {
    canMoveUp: boolean;
    canMoveDown: boolean;
    onMoveUp: () => void;
    onMoveDown: () => void;
    onRemove: () => void;
  };
}

export function TrackRow({
  track,
  index,
  contextQueue,
  contextLabel,
  showArtwork = true,
  showAlbum = true,
  showPlays = false,
  reorderControls,
}: TrackRowProps) {
  const density = usePreferencesStore((s) => s.density);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openAddToPlaylistModal = useNavigationStore((s) => s.openAddToPlaylistModal);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const toggleFavoriteTrack = useLibraryStore((s) => s.toggleFavoriteTrack);
  const recordDiscoveredTrack = usePersonalizationStore((s) => s.recordDiscoveredTrack);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const currentTrack = queue[currentIndex] ?? null;
  const isCurrent = currentTrack?.id === track.id;
  const isActivePlaying = isCurrent && isPlaying;
  const isFavorite = favoriteTrackIds.includes(track.id);

  const handlePlay = () => {
    if (isCurrent) {
      togglePlayPause();
    } else {
      playTrack(track, contextQueue, contextLabel);
    }
  };

  return (
    <div
      className={`group flex items-center gap-3 transition-colors ${
        density === 'compact' ? 'px-3 py-2' : 'px-3.5 sm:px-4 py-2.5'
      } ${
        isCurrent
          ? 'bg-[var(--accent-soft)]'
          : 'hover:bg-[var(--bg-surface-elevated)]'
      }`}
    >
      {/* Index / Play button */}
      <button
        type="button"
        onClick={handlePlay}
        aria-label={isActivePlaying ? `Pause ${track.title}` : `Play ${track.title}`}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
          isCurrent
            ? 'text-[var(--accent-text)]'
            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
        }`}
      >
        {isActivePlaying ? (
          <Pause className="h-4 w-4 fill-current" />
        ) : isCurrent ? (
          <Play className="h-4 w-4 fill-current ml-0.5" />
        ) : typeof index === 'number' ? (
          <>
            <span className="font-mono-tabular text-[12px] group-hover:hidden">
              {String(index + 1).padStart(2, '0')}
            </span>
            <Play className="hidden h-4 w-4 fill-current ml-0.5 group-hover:block text-[var(--text-primary)]" />
          </>
        ) : (
          <Play className="h-4 w-4 fill-current ml-0.5" />
        )}
      </button>

      {/* Artwork */}
      {showArtwork && (
        <button
          type="button"
          onClick={handlePlay}
          className="shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <Artwork src={track.artworkUrl} alt={`${track.album} cover`} size="xs" />
        </button>
      )}

      {/* Title & Artist */}
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={handlePlay}
          className={`block max-w-full truncate text-left text-[14px] font-medium hover:underline focus-visible:outline-none ${
            isCurrent ? 'text-[var(--accent-text)]' : 'text-[var(--text-primary)]'
          }`}
        >
          {track.title}
        </button>
        <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
          <button
            type="button"
            onClick={() => openArtist(track.artistId)}
            className="hover:text-[var(--text-primary)] hover:underline focus-visible:outline-none"
          >
            {track.artist}
          </button>
          {showAlbum && (
            <>
              <span aria-hidden="true" className="mx-1.5 text-[var(--text-muted)]">
                ·
              </span>
              <button
                type="button"
                onClick={() => openAlbum(track.albumId)}
                className="hover:text-[var(--text-primary)] hover:underline focus-visible:outline-none"
              >
                {track.album}
              </button>
            </>
          )}
        </p>
      </div>

      {/* Optional play count on desktop */}
      {showPlays && (
        <span className="font-mono-tabular hidden lg:inline w-16 text-right text-[12px] text-[var(--text-muted)] shrink-0">
          {formatCompactNumber(track.plays)}
        </span>
      )}

      {/* Action buttons */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            recordDiscoveredTrack(track);
            toggleFavoriteTrack(track.id);
          }}
          aria-label={isFavorite ? `Remove ${track.title} from favorites` : `Save ${track.title} to favorites`}
          aria-pressed={isFavorite}
          className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
            isFavorite
              ? 'text-[var(--accent-text)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Heart className={`h-4 w-4 ${isFavorite ? 'fill-current' : ''}`} strokeWidth={1.8} />
        </button>

        <button
          type="button"
          onClick={() => {
            recordDiscoveredTrack(track);
            openAddToPlaylistModal(track.id);
          }}
          aria-label={`Add ${track.title} to playlist`}
          title="Add to playlist"
          className="hidden sm:flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <Plus className="h-4 w-4" strokeWidth={1.8} />
        </button>

        <button
          type="button"
          onClick={() => addToQueue(track)}
          aria-label={`Add ${track.title} to queue`}
          title="Add to queue"
          className="hidden md:flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <ListPlus className="h-4 w-4" strokeWidth={1.8} />
        </button>

        {reorderControls && (
          <div className="flex items-center gap-0.5 ml-1 border-l border-[var(--border-subtle)] pl-1.5">
            <button
              type="button"
              disabled={!reorderControls.canMoveUp}
              onClick={reorderControls.onMoveUp}
              aria-label={`Move ${track.title} up`}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-30 disabled:pointer-events-none"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!reorderControls.canMoveDown}
              onClick={reorderControls.onMoveDown}
              aria-label={`Move ${track.title} down`}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-30 disabled:pointer-events-none"
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={reorderControls.onRemove}
              aria-label={`Remove ${track.title} from playlist`}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[#DC2626]/15 hover:text-[#EF4444]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Duration */}
      <span className="font-mono-tabular hidden sm:inline w-10 text-right text-[12px] text-[var(--text-muted)] shrink-0">
        {formatDuration(track.durationSec)}
      </span>
    </div>
  );
}
