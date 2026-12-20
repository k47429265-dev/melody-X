import { useEffect } from 'react';
import { Heart, ListPlus, Play, Plus, X } from 'lucide-react';
import {
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../../core';
import type { PlayableTrack } from '../../services/playback/PlaybackState';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { Artwork } from '../ui/Artwork';

interface TrackActionSheetProps {
  track: PlayableTrack | null;
  contextQueue?: readonly PlayableTrack[];
  contextLabel?: string;
  onClose: () => void;
}

export function TrackActionSheet({
  track,
  contextQueue,
  contextLabel = 'Flow',
  onClose,
}: TrackActionSheetProps) {
  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const toggleFavoriteTrack = useLibraryStore((s) => s.toggleFavoriteTrack);
  const openAddToPlaylistModal = useNavigationStore((s) => s.openAddToPlaylistModal);
  const recordDiscoveredTrack = usePersonalizationStore((s) => s.recordDiscoveredTrack);

  const playTrack = usePlayerStore((s) => s.playTrack);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  useEffect(() => {
    if (!track) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [track, onClose]);

  if (!track) return null;

  const isFavorite = favoriteTrackIds.includes(track.id);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${track.title} actions`}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/65 backdrop-blur-sm p-0 md:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full md:max-w-sm rounded-t-[28px] md:rounded-[24px] border-t md:border border-[var(--border-strong)] bg-[#0b1311] px-5 pt-2.5 pb-[calc(24px+env(safe-area-inset-bottom,0px))] md:pb-5 shadow-2xl shadow-black/75"
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-3.5 h-1 w-10 rounded-full bg-[var(--text-muted)]/45 md:hidden"
        />

        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[var(--border-subtle)]">
          <div className="flex min-w-0 items-center gap-3">
            <Artwork src={track.artworkUrl} alt={track.title} size="sm" />
            <div className="min-w-0">
              <p className="truncate font-display text-[17px] font-semibold text-[var(--text-primary)]">
                {track.title}
              </p>
              <p className="truncate text-[12px] text-[var(--text-secondary)]">
                {track.artist}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close song menu"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-3 space-y-1.5">
          <button
            type="button"
            onClick={() => {
              playTrack(track, contextQueue ?? [track], contextLabel);
              onClose();
            }}
            className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)]"
          >
            <Play className="h-4 w-4 text-[var(--accent)] fill-current" />
            <span>Play now</span>
          </button>

          <button
            type="button"
            onClick={() => {
              recordDiscoveredTrack(track);
              addToQueue(track);
              onClose();
            }}
            className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)]"
          >
            <ListPlus className="h-4 w-4 text-[var(--accent)]" />
            <span>Add to queue</span>
          </button>

          <button
            type="button"
            onClick={() => {
              recordDiscoveredTrack(track);
              toggleFavoriteTrack(track.id);
              onClose();
            }}
            className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)]"
          >
            <Heart
              className={`h-4 w-4 text-[var(--accent)] ${isFavorite ? 'fill-current' : ''}`}
            />
            <span>{isFavorite ? 'Remove from liked songs' : 'Save to liked songs'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              recordDiscoveredTrack(track);
              openAddToPlaylistModal(track.id);
              onClose();
            }}
            className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)]"
          >
            <Plus className="h-4 w-4 text-[var(--accent)]" />
            <span>Add to playlist</span>
          </button>
        </div>
      </div>
    </div>
  );
}
