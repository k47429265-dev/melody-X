import { useMemo } from 'react';
import { Pause, Play } from 'lucide-react';
import {
  type Playlist,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import {
  buildLiveTrackMap,
  resolveLiveTracksByIds,
} from '../../services/music/charts/catalogLookup';
import { useLatestCharts } from '../../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { Artwork } from '../ui/Artwork';

interface PlaylistCardProps {
  playlist: Playlist;
}

export function PlaylistCard({ playlist }: PlaylistCardProps) {
  const openPlaylist = useNavigationStore((s) => s.openPlaylist);
  const density = usePreferencesStore((s) => s.density);

  const queue = usePlayerStore((s) => s.queue);
  const contextLabel = usePlayerStore((s) => s.contextLabel);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const { data: latestCharts } = useLatestCharts();

  const resolvedTracks = useMemo(() => {
    const map = buildLiveTrackMap(discoveredTracks, queue, latestCharts);
    return resolveLiveTracksByIds(playlist.trackIds, map);
  }, [discoveredTracks, latestCharts, playlist.trackIds, queue]);

  const isPlaylistActive = contextLabel === playlist.name;
  const isPlaylistPlaying = isPlaylistActive && isPlaying;
  const coverUrl = playlist.artworkUrl ?? resolvedTracks[0]?.artworkUrl ?? null;

  const handleQuickPlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (resolvedTracks.length === 0) {
      openPlaylist(playlist.id);
      return;
    }
    if (isPlaylistActive) {
      togglePlayPause();
      return;
    }
    playQueue(resolvedTracks, 0, { contextLabel: playlist.name });
  };

  return (
    <div
      onClick={() => openPlaylist(playlist.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openPlaylist(playlist.id);
        }
      }}
      className={`design-card design-card-interactive group flex cursor-pointer flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
        density === 'compact' ? 'p-3' : 'p-3.5 sm:p-4'
      }`}
    >
      <div className="relative w-full">
        <Artwork src={coverUrl} alt={`${playlist.name} artwork`} size="lg" />
        <button
          type="button"
          onClick={handleQuickPlay}
          aria-label={isPlaylistPlaying ? `Pause ${playlist.name}` : `Play ${playlist.name}`}
          className={`absolute bottom-2.5 right-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-all duration-150 hover:bg-[var(--accent-hover)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            isPlaylistActive
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 focus-visible:opacity-100'
          }`}
        >
          {isPlaylistPlaying ? (
            <Pause className="h-4 w-4 fill-current" />
          ) : (
            <Play className="h-4 w-4 fill-current ml-0.5" />
          )}
        </button>
      </div>

      <div className="mt-3 min-w-0">
        <p className="truncate font-display text-[15px] font-semibold text-[var(--text-primary)]">
          {playlist.name}
        </p>
        <p className="mt-1 line-clamp-1 text-[12px] text-[var(--text-secondary)]">
          {playlist.description || 'Personal playlist'}
        </p>
        <p className="mt-1.5 text-[12px] text-[var(--text-muted)] truncate">
          Your Playlist · {playlist.trackIds.length}{' '}
          {playlist.trackIds.length === 1 ? 'track' : 'tracks'}
        </p>
      </div>
    </div>
  );
}
