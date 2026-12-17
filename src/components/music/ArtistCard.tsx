import { Pause, Play } from 'lucide-react';
import {
  type Artist,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import { extractChartPlayableTracks } from '../../services/music/charts/catalogLookup';
import { getCachedLatestCharts } from '../../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { Artwork } from '../ui/Artwork';

interface ArtistCardProps {
  artist: Artist;
}

export function ArtistCard({ artist }: ArtistCardProps) {
  const openArtist = useNavigationStore((s) => s.openArtist);
  const density = usePreferencesStore((s) => s.density);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const currentTrack = queue[currentIndex] ?? null;
  const isArtistActive = currentTrack?.artistId === artist.id;
  const isArtistPlaying = isArtistActive && isPlaying;

  const handleQuickPlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isArtistActive) {
      togglePlayPause();
      return;
    }
    const discovered = usePersonalizationStore.getState().discoveredTracks;
    const pool = [...discovered, ...extractChartPlayableTracks(getCachedLatestCharts())];
    const artistTracks = pool.filter((t) => t.artistId === artist.id);
    if (artistTracks.length > 0) {
      playQueue(artistTracks, 0, { contextLabel: artist.name });
    } else {
      openArtist(artist.id);
    }
  };

  return (
    <div
      onClick={() => openArtist(artist.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openArtist(artist.id);
        }
      }}
      className={`design-card design-card-interactive group flex cursor-pointer flex-col items-center text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
        density === 'compact' ? 'p-3' : 'p-4'
      }`}
    >
      <div className="relative w-full max-w-[164px]">
        <Artwork
          src={artist.artworkUrl}
          alt={artist.name}
          size="lg"
          shape="circle"
        />
        <button
          type="button"
          onClick={handleQuickPlay}
          aria-label={isArtistPlaying ? `Pause ${artist.name}` : `Play ${artist.name}`}
          className={`absolute bottom-1.5 right-1.5 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-all duration-150 hover:bg-[var(--accent-hover)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
            isArtistActive
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 focus-visible:opacity-100'
          }`}
        >
          {isArtistPlaying ? (
            <Pause className="h-4 w-4 fill-current" />
          ) : (
            <Play className="h-4 w-4 fill-current ml-0.5" />
          )}
        </button>
      </div>

      <p className="mt-3.5 w-full truncate font-display text-[15px] font-semibold text-[var(--text-primary)]">
        {artist.name}
      </p>
      <p className="mt-0.5 w-full truncate text-[12px] text-[var(--text-muted)]">
        {artist.genre}
      </p>
    </div>
  );
}
