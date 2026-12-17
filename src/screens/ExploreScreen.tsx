import { useMemo } from 'react';
import {
  CURATED_PLAYLISTS,
  MOCK_ALBUMS,
  MOCK_ARTISTS,
  MUSIC_CATEGORIES,
  useNavigationStore,
} from '../core';
import { AlbumCard } from '../components/music/AlbumCard';
import { ArtistCard } from '../components/music/ArtistCard';
import { PlaylistCard } from '../components/music/PlaylistCard';
import { EmptyState } from '../components/ui/EmptyState';
import { SectionHeader } from '../components/ui/SectionHeader';

export function ExploreScreen() {
  const selectedGenre = useNavigationStore((s) => s.exploreMood);
  const setSelectedGenre = useNavigationStore((s) => s.setExploreMood);
  const navigate = useNavigationStore((s) => s.navigate);

  const newReleases = useMemo(() => {
    const base = MOCK_ALBUMS.filter((a) => a.isNewRelease);
    return selectedGenre === 'All'
      ? base
      : base.filter((a) => a.genre === selectedGenre);
  }, [selectedGenre]);

  const popularAlbums = useMemo(() => {
    const base = MOCK_ALBUMS.filter((a) => !a.isSingle);
    return selectedGenre === 'All'
      ? base
      : base.filter((a) => a.genre === selectedGenre);
  }, [selectedGenre]);

  const trendingArtists = useMemo(() => {
    const sorted = [...MOCK_ARTISTS].sort(
      (a, b) => b.monthlyListeners - a.monthlyListeners,
    );
    return selectedGenre === 'All'
      ? sorted
      : sorted.filter((a) => a.genre === selectedGenre);
  }, [selectedGenre]);

  return (
    <div className="space-y-11">
      <header className="space-y-2 border-b border-[var(--border-subtle)] pb-6">
        <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
          Explore
        </h1>
        <p className="max-w-xl text-[14px] text-[var(--text-secondary)]">
          Discover new releases, genre collections, trending independent artists, and editorial
          playlists.
        </p>
      </header>

      {/* Music Categories / Genre Collections */}
      <section aria-labelledby="explore-categories-heading" className="space-y-4">
        <SectionHeader
          headingId="explore-categories-heading"
          title="Music Categories & Genres"
          subtitle="Select a genre collection to filter discovery below"
          actionLabel={selectedGenre !== 'All' ? 'Show all genres' : undefined}
          onAction={selectedGenre !== 'All' ? () => setSelectedGenre('All') : undefined}
        />

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => setSelectedGenre('All')}
            aria-pressed={selectedGenre === 'All'}
            className={`flex flex-col justify-between rounded-2xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
              selectedGenre === 'All'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]'
            }`}
          >
            <p className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
              All Genres
            </p>
            <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
              Explore music across all styles
            </p>
          </button>

          {MUSIC_CATEGORIES.map((category) => {
            const isSelected = selectedGenre === category.genreKey;
            return (
              <button
                key={category.id}
                type="button"
                onClick={() =>
                  setSelectedGenre(isSelected ? 'All' : category.genreKey)
                }
                aria-pressed={isSelected}
                className={`relative overflow-hidden flex flex-col justify-between rounded-2xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                  isSelected
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]'
                }`}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-6 -top-6 h-20 w-20 rounded-full opacity-20 blur-xl"
                  style={{ backgroundColor: category.accentHex }}
                />
                <p className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                  {category.name}
                </p>
                <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
                  {category.tagline}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* New Releases (Horizontal Rail on mobile/tablet, crisp 4-col grid on desktop) */}
      <section aria-labelledby="explore-new-releases-heading" className="space-y-4">
        <SectionHeader
          headingId="explore-new-releases-heading"
          title={selectedGenre === 'All' ? 'New Releases' : `New in ${selectedGenre}`}
          subtitle="Latest albums and singles"
        />
        {newReleases.length === 0 ? (
          <EmptyState
            title={`No new releases in ${selectedGenre}`}
            description="Reset the genre filter to view all new arrivals across the catalog."
            actionLabel="Show all genres"
            onAction={() => setSelectedGenre('All')}
          />
        ) : (
          <div className="flex gap-4 overflow-x-auto pb-2 no-scrollbar lg:grid lg:grid-cols-4 lg:overflow-visible">
            {newReleases.map((album) => (
              <div key={album.id} className="w-[184px] shrink-0 lg:w-auto">
                <AlbumCard album={album} />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Popular Albums */}
      <section aria-labelledby="explore-popular-albums-heading" className="space-y-4">
        <SectionHeader
          headingId="explore-popular-albums-heading"
          title={selectedGenre === 'All' ? 'Popular Albums' : `${selectedGenre} Albums`}
          subtitle="Full-length records across the catalog"
        />
        {popularAlbums.length === 0 ? (
          <EmptyState
            title={`No albums in ${selectedGenre}`}
            description="Try selecting another genre collection above."
            actionLabel="Show all genres"
            onAction={() => setSelectedGenre('All')}
          />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {popularAlbums.map((album) => (
              <AlbumCard key={album.id} album={album} />
            ))}
          </div>
        )}
      </section>

      {/* Trending Artists */}
      <section aria-labelledby="explore-artists-heading" className="space-y-4">
        <SectionHeader
          headingId="explore-artists-heading"
          title="Trending Artists"
          subtitle="Creators listeners are following right now"
        />
        {trendingArtists.length > 0 && (
          <div className="flex gap-4 overflow-x-auto pb-2 no-scrollbar lg:grid lg:grid-cols-5 lg:overflow-visible">
            {trendingArtists.map((artist) => (
              <div key={artist.id} className="w-[172px] shrink-0 lg:w-auto">
                <ArtistCard artist={artist} />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Featured Playlists */}
      <section aria-labelledby="explore-playlists-heading" className="space-y-4">
        <SectionHeader
          headingId="explore-playlists-heading"
          title="Featured Playlists"
          subtitle="Handpicked mood and genre playlists"
          actionLabel="Manage playlists"
          onAction={() => navigate('playlists')}
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {CURATED_PLAYLISTS.map((playlist) => (
            <PlaylistCard key={playlist.id} playlist={playlist} />
          ))}
        </div>
      </section>
    </div>
  );
}
