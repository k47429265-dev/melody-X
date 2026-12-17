import { Pause, Play } from 'lucide-react';
import {
  type Album,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import { extractChartPlayableTracks } from '../../services/music/charts/catalogLookup';
import { getCachedLatestCharts } from '../../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { Artwork } from '../ui/Artwork';

interface AlbumCardProps {
  album: Album;
}

export function AlbumCard({ album }: AlbumCardProps) {
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const density = usePreferencesStore((s) => s.density);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const currentTrack = queue[currentIndex] ?? null;
  const isAlbumActive = currentTrack?.albumId === album.id;
  const isAlbumPlaying = isAlbumActive && isPlaying;

  const handleQuickPlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAlbumActive) {
      togglePlayPause();
      return;
    }
    const discovered = usePersonalizationStore.getState().discoveredTracks;
    const pool = [...discovered, ...extractChartPlayableTracks(getCachedLatestCharts())];
    const albumTracks = pool.filter((t) => t.albumId === album.id);
    if (albumTracks.length > 0) {
      playQueue(albumTracks, 0, { contextLabel: album.title });
    } else {
      openAlbum(album.id);
    }
  };

  return (
    <div
      onClick={() => openAlbum(album.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openAlbum(album.id);
        }
      }}
      className={`design-card design-card-interactive group flex cursor-pointer flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
        density === 'compact' ? 'p-3' : 'p-3.5 sm:p-4'
      }`}
    >
      <div className="relative w-full">
        <Artwork src={album.artworkUrl} alt={`${album.title} cover art`} size="lg" />
        <button
          type="button"
          onClick={handleQuickPlay}
          aria-label={isAlbumPlaying ? `Pause ${album.title}` : `Play ${album.title}`}
          className={`absolute bottom-2.5 right-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-all duration-150 hover:bg-[var(--accent-hover)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            isAlbumActive
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 focus-visible:opacity-100'
          }`}
        >
          {isAlbumPlaying ? (
            <Pause className="h-4 w-4 fill-current" />
          ) : (
            <Play className="h-4 w-4 fill-current ml-0.5" />
          )}
        </button>
      </div>

      <div className="mt-3 min-w-0">
        <p className="truncate font-display text-[15px] font-semibold text-[var(--text-primary)]">
          {album.title}
        </p>
        <p className="mt-1 truncate text-[13px] text-[var(--text-secondary)]">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openArtist(album.artistId);
            }}
            className="hover:text-[var(--text-primary)] hover:underline focus-visible:outline-none"
          >
            {album.artist}
          </button>
        </p>
        <p className="mt-1 text-[12px] text-[var(--text-muted)] truncate">
          {album.isSingle ? 'Single' : 'Album'} · {album.releaseYear}
        </p>
      </div>
    </div>
  );
}
