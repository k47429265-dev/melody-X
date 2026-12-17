import { useMemo } from 'react';
import { ArrowLeft, Bookmark, Check, Pause, Play, Shuffle } from 'lucide-react';
import {
  formatTotalDuration,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { AlbumCard } from '../components/music/AlbumCard';
import { TrackRow } from '../components/music/TrackRow';
import { Artwork } from '../components/ui/Artwork';
import { EmptyState } from '../components/ui/EmptyState';
import { SectionHeader } from '../components/ui/SectionHeader';
import {
  collectLiveAlbums,
  extractChartPlayableTracks,
} from '../services/music/charts/catalogLookup';
import { useLatestCharts } from '../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';

interface AlbumDetailScreenProps {
  albumId: string;
}

export function AlbumDetailScreen({ albumId }: AlbumDetailScreenProps) {
  const goBack = useNavigationStore((s) => s.goBack);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const navigate = useNavigationStore((s) => s.navigate);

  const savedAlbumIds = useLibraryStore((s) => s.savedAlbumIds);
  const toggleSaveAlbum = useLibraryStore((s) => s.toggleSaveAlbum);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const { data: latestCharts } = useLatestCharts();

  const allLiveAlbums = useMemo(
    () => collectLiveAlbums(discoveredTracks, latestCharts),
    [discoveredTracks, latestCharts],
  );
  const album = allLiveAlbums.find((a) => a.id === albumId);

  const allTracks = useMemo(() => {
    const chartTracks = extractChartPlayableTracks(latestCharts);
    const map = new Map<string, (typeof discoveredTracks)[number]>();
    for (const t of [...discoveredTracks, ...queue, ...chartTracks]) {
      if (!map.has(t.id)) map.set(t.id, t);
    }
    return Array.from(map.values());
  }, [discoveredTracks, latestCharts, queue]);

  if (!album) {
    return (
      <EmptyState
        title="Album not found"
        description="The requested album could not be located in your current session."
        actionLabel="Return Home"
        onAction={() => navigate('home')}
      />
    );
  }

  const tracks = allTracks.filter(
    (t) =>
      t.albumId === album.id ||
      (t.album.toLowerCase() === album.title.toLowerCase() &&
        t.artist.toLowerCase() === album.artist.toLowerCase()),
  );
  const moreByArtist = allLiveAlbums.filter(
    (other) => other.artistId === album.artistId && other.id !== album.id,
  );
  const totalSec = tracks.reduce((sum, t) => sum + t.durationSec, 0);
  const isSaved = savedAlbumIds.includes(album.id);
  const currentTrack = queue[currentIndex] ?? null;
  const isAlbumActive = currentTrack?.albumId === album.id;
  const isAlbumPlaying = isAlbumActive && isPlaying;

  return (
    <div className="space-y-10">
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

      <header className="flex flex-col gap-6 sm:flex-row sm:items-end border-b border-[var(--border-subtle)] pb-8">
        <div className="w-48 sm:w-56 shrink-0">
          <Artwork
            src={album.artworkUrl}
            alt={`${album.title} cover art`}
            size="lg"
            className="shadow-xl shadow-black/40"
          />
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-[12px] font-medium tracking-[0.04em] text-[var(--text-muted)]">
            {album.isSingle ? 'Single' : 'Album'} · {album.genre}
          </p>
          <h1 className="font-display text-[28px] sm:text-[40px] font-semibold leading-[1.1] tracking-[-0.025em] text-[var(--text-primary)]">
            {album.title}
          </h1>
          <p className="text-[14px] text-[var(--text-secondary)]">
            <button
              type="button"
              onClick={() => openArtist(album.artistId)}
              className="font-semibold text-[var(--text-primary)] hover:text-[var(--accent-text)] hover:underline"
            >
              {album.artist}
            </button>
            <span aria-hidden="true" className="mx-2 text-[var(--text-muted)]">
              ·
            </span>
            <span className="font-mono-tabular">{album.releaseYear}</span>
            <span aria-hidden="true" className="mx-2 text-[var(--text-muted)]">
              ·
            </span>
            <span>
              {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
            </span>
            {totalSec > 0 && (
              <>
                <span aria-hidden="true" className="mx-2 text-[var(--text-muted)]">
                  ·
                </span>
                <span>{formatTotalDuration(totalSec)}</span>
              </>
            )}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            {tracks.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    isAlbumActive
                      ? togglePlayPause()
                      : playQueue(tracks, 0, { contextLabel: album.title })
                  }
                  className="inline-flex h-11 items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[14px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
                >
                  {isAlbumPlaying ? (
                    <>
                      <Pause className="h-4 w-4 fill-current" />
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 fill-current" />
                      <span>Play Album</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    playQueue(tracks, 0, { shuffle: true, contextLabel: album.title })
                  }
                  className="inline-flex h-11 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] whitespace-nowrap shrink-0"
                >
                  <Shuffle className="h-4 w-4 text-[var(--text-secondary)]" />
                  <span>Shuffle</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => toggleSaveAlbum(album.id)}
              aria-pressed={isSaved}
              className={`inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-[14px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                isSaved
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isSaved ? (
                <>
                  <Check className="h-4 w-4" />
                  <span>Saved in Library</span>
                </>
              ) : (
                <>
                  <Bookmark className="h-4 w-4" />
                  <span>Add to Library</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {tracks.length > 0 && (
        <section aria-labelledby="album-tracks-heading" className="space-y-4">
          <SectionHeader headingId="album-tracks-heading" title="Track List" />
          <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            {tracks.map((track, idx) => (
              <TrackRow
                key={track.id}
                track={track}
                index={idx}
                contextQueue={tracks}
                contextLabel={album.title}
                showArtwork={false}
                showAlbum={false}
              />
            ))}
          </div>
        </section>
      )}

      {moreByArtist.length > 0 && (
        <section aria-labelledby="more-by-artist-heading" className="space-y-4">
          <SectionHeader
            headingId="more-by-artist-heading"
            title={`More by ${album.artist}`}
            actionLabel="View artist"
            onAction={() => openArtist(album.artistId)}
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {moreByArtist.map((item) => (
              <AlbumCard key={item.id} album={item} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
