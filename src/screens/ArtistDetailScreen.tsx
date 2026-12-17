import { useMemo } from 'react';
import { ArrowLeft, Check, Pause, Play, Shuffle, UserPlus } from 'lucide-react';
import {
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
  collectLiveArtists,
  extractChartPlayableTracks,
} from '../services/music/charts/catalogLookup';
import { useLatestCharts } from '../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';

interface ArtistDetailScreenProps {
  artistId: string;
}

export function ArtistDetailScreen({ artistId }: ArtistDetailScreenProps) {
  const goBack = useNavigationStore((s) => s.goBack);
  const navigate = useNavigationStore((s) => s.navigate);

  const followedArtistIds = useLibraryStore((s) => s.followedArtistIds);
  const toggleFollowArtist = useLibraryStore((s) => s.toggleFollowArtist);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const { data: latestCharts } = useLatestCharts();

  const artist = useMemo(
    () => collectLiveArtists(discoveredTracks, latestCharts).find((a) => a.id === artistId),
    [artistId, discoveredTracks, latestCharts],
  );

  const allTracks = useMemo(() => {
    const chartTracks = extractChartPlayableTracks(latestCharts);
    const map = new Map<string, (typeof discoveredTracks)[number]>();
    for (const t of [...discoveredTracks, ...queue, ...chartTracks]) {
      if (!map.has(t.id)) map.set(t.id, t);
    }
    return Array.from(map.values());
  }, [discoveredTracks, latestCharts, queue]);

  const allAlbums = useMemo(
    () => collectLiveAlbums(discoveredTracks, latestCharts),
    [discoveredTracks, latestCharts],
  );

  if (!artist) {
    return (
      <EmptyState
        title="Artist not found"
        description="This artist profile could not be found in your current session."
        actionLabel="Return Home"
        onAction={() => navigate('home')}
      />
    );
  }

  const popularTracks = allTracks.filter(
    (t) =>
      t.artistId === artist.id ||
      t.artist.toLowerCase() === artist.name.toLowerCase(),
  );
  const allReleases = allAlbums.filter(
    (a) =>
      a.artistId === artist.id ||
      a.artist.toLowerCase() === artist.name.toLowerCase(),
  );
  const albums = allReleases.filter((r) => !r.isSingle);
  const singles = allReleases.filter((r) => r.isSingle);

  const isFollowed = followedArtistIds.includes(artist.id);
  const currentTrack = queue[currentIndex] ?? null;
  const isArtistActive = currentTrack?.artistId === artist.id;
  const isArtistPlaying = isArtistActive && isPlaying;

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

      <header className="flex flex-col gap-6 sm:flex-row sm:items-center border-b border-[var(--border-subtle)] pb-8">
        <div className="w-40 sm:w-48 shrink-0">
          <Artwork
            src={artist.artworkUrl}
            alt={artist.name}
            size="lg"
            shape="circle"
            className="shadow-xl shadow-black/40"
          />
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-[12px] font-medium tracking-[0.04em] text-[var(--text-muted)]">
            Artist · {artist.genre}
          </p>
          <h1 className="font-display text-[30px] sm:text-[42px] font-semibold leading-[1.1] tracking-[-0.025em] text-[var(--text-primary)]">
            {artist.name}
          </h1>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            {popularTracks.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    isArtistActive
                      ? togglePlayPause()
                      : playQueue(popularTracks, 0, { contextLabel: artist.name })
                  }
                  className="inline-flex h-11 items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[14px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
                >
                  {isArtistPlaying ? (
                    <>
                      <Pause className="h-4 w-4 fill-current" />
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 fill-current" />
                      <span>Play Tracks</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    playQueue(popularTracks, 0, { shuffle: true, contextLabel: artist.name })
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
              onClick={() => toggleFollowArtist(artist.id)}
              aria-pressed={isFollowed}
              className={`inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-[14px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                isFollowed
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
              }`}
            >
              {isFollowed ? (
                <>
                  <Check className="h-4 w-4" />
                  <span>Following</span>
                </>
              ) : (
                <>
                  <UserPlus className="h-4 w-4" />
                  <span>Follow Artist</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {popularTracks.length > 0 && (
        <section aria-labelledby="artist-popular-heading" className="space-y-4">
          <SectionHeader headingId="artist-popular-heading" title="Tracks" />
          <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            {popularTracks.map((track, idx) => (
              <TrackRow
                key={track.id}
                track={track}
                index={idx}
                contextQueue={popularTracks}
                contextLabel={artist.name}
              />
            ))}
          </div>
        </section>
      )}

      {albums.length > 0 && (
        <section aria-labelledby="artist-albums-heading" className="space-y-4">
          <SectionHeader headingId="artist-albums-heading" title="Albums" />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {albums.map((album) => (
              <AlbumCard key={album.id} album={album} />
            ))}
          </div>
        </section>
      )}

      {singles.length > 0 && (
        <section aria-labelledby="artist-singles-heading" className="space-y-4">
          <SectionHeader headingId="artist-singles-heading" title="Singles & EPs" />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {singles.map((single) => (
              <AlbumCard key={single.id} album={single} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
