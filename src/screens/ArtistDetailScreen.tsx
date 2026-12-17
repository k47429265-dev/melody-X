import { ArrowLeft, Check, Pause, Play, Shuffle, UserPlus } from 'lucide-react';
import {
  formatCompactNumber,
  getAlbumsByArtist,
  getArtistById,
  getTracksByArtist,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { AlbumCard } from '../components/music/AlbumCard';
import { ArtistCard } from '../components/music/ArtistCard';
import { TrackRow } from '../components/music/TrackRow';
import { Artwork } from '../components/ui/Artwork';
import { EmptyState } from '../components/ui/EmptyState';
import { SectionHeader } from '../components/ui/SectionHeader';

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

  const artist = getArtistById(artistId);
  if (!artist) {
    return (
      <EmptyState
        title="Artist not found"
        description="This artist profile could not be found in the catalog."
        actionLabel="Return Home"
        onAction={() => navigate('home')}
      />
    );
  }

  const popularTracks = getTracksByArtist(artist.id);
  const allReleases = getAlbumsByArtist(artist.id);
  const albums = allReleases.filter((r) => !r.isSingle);
  const singles = allReleases.filter((r) => r.isSingle);
  const relatedArtists = artist.relatedArtistIds
    .map((id) => getArtistById(id))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  const isFollowed = followedArtistIds.includes(artist.id);
  const currentTrack = queue[currentIndex] ?? null;
  const isArtistActive = currentTrack?.artistId === artist.id;
  const isArtistPlaying = isArtistActive && isPlaying;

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

      {/* Artist Hero */}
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
          <p className="font-mono-tabular text-[13px] text-[var(--text-secondary)]">
            {formatCompactNumber(artist.monthlyListeners)} monthly listeners
          </p>
          <p className="max-w-2xl text-[14px] leading-relaxed text-[var(--text-secondary)]">
            {artist.bio}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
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
                  <span>Play Popular</span>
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

      {/* Popular Tracks */}
      <section aria-labelledby="artist-popular-heading" className="space-y-4">
        <SectionHeader headingId="artist-popular-heading" title="Popular Tracks" />
        <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          {popularTracks.map((track, idx) => (
            <TrackRow
              key={track.id}
              track={track}
              index={idx}
              contextQueue={popularTracks}
              contextLabel={artist.name}
              showPlays
            />
          ))}
        </div>
      </section>

      {/* Albums */}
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

      {/* Singles */}
      <section aria-labelledby="artist-singles-heading" className="space-y-4">
        <SectionHeader headingId="artist-singles-heading" title="Singles & EPs" />
        {singles.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {singles.map((single) => (
              <AlbumCard key={single.id} album={single} />
            ))}
          </div>
        ) : (
          <p className="text-[13px] text-[var(--text-muted)]">
            No standalone singles listed for {artist.name} in the catalog.
          </p>
        )}
      </section>

      {/* Related Artists */}
      {relatedArtists.length > 0 && (
        <section aria-labelledby="artist-related-heading" className="space-y-4">
          <SectionHeader
            headingId="artist-related-heading"
            title="Related Artists"
            subtitle="Listeners also explore these creators"
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {relatedArtists.map((rel) => (
              <ArtistCard key={rel.id} artist={rel} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
