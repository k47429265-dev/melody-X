import { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { MUSIC_CATEGORIES, useNavigationStore } from '../core';
import { LatestChartsSection } from '../components/music/LatestChartsSection';
import {
  UnifiedAlbumCard,
  UnifiedArtistCard,
  UnifiedTrackRow,
} from '../components/music/UnifiedResultCards';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingState } from '../components/ui/LoadingState';
import { SectionHeader } from '../components/ui/SectionHeader';
import { musicApiClient } from '../services/music/client/MusicApiClient';
import {
  deduplicateAlbums,
  deduplicateArtists,
  deduplicateTracks,
} from '../services/music/core/MusicDeduplicator';
import type {
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from '../services/music/core/types';

export function ExploreScreen() {
  const selectedGenre = useNavigationStore((s) => s.exploreMood);
  const setSelectedGenre = useNavigationStore((s) => s.setExploreMood);

  const [genreLoading, setGenreLoading] = useState(false);
  const [genreError, setGenreError] = useState<string | null>(null);
  const [genreTracks, setGenreTracks] = useState<UnifiedTrack[]>([]);
  const [genreAlbums, setGenreAlbums] = useState<UnifiedAlbum[]>([]);
  const [genreArtists, setGenreArtists] = useState<UnifiedArtist[]>([]);
  const [retryToken, setRetryToken] = useState(0);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (selectedGenre === 'All') {
      abortRef.current?.abort();
      setGenreLoading(false);
      setGenreError(null);
      setGenreTracks([]);
      setGenreAlbums([]);
      setGenreArtists([]);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setGenreLoading(true);
    setGenreError(null);

    void musicApiClient
      .search({
        query: selectedGenre,
        types: ['track', 'album', 'artist'],
        sort: 'relevance',
        limit: 12,
        page: 1,
        includeMockFallback: false,
        signal: controller.signal,
      })
      .then((res) => {
        if (controller.signal.aborted) return;
        setGenreTracks([...deduplicateTracks(res.tracks).items]);
        setGenreAlbums([...deduplicateAlbums(res.albums).items]);
        setGenreArtists([...deduplicateArtists(res.artists).items]);
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setGenreError(`Could not load ${selectedGenre} results right now.`);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setGenreLoading(false);
        }
      });

    return () => controller.abort();
  }, [selectedGenre, retryToken]);

  return (
    <div className="space-y-11">
      <header className="space-y-2 border-b border-[var(--border-subtle)] pb-6">
        <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
          Explore
        </h1>
        <p className="max-w-xl text-[14px] text-[var(--text-secondary)]">
          Discover live global charts, new releases, charting artists, and genre collections.
        </p>
      </header>

      {/* Music Categories / Genre Collections */}
      <section aria-labelledby="explore-categories-heading" className="space-y-4">
        <SectionHeader
          headingId="explore-categories-heading"
          title="Music Categories & Genres"
          subtitle="Select a genre to search live releases below"
          actionLabel={selectedGenre !== 'All' ? 'Show global charts' : undefined}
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
              All Charts
            </p>
            <p className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
              Live global hits &amp; new releases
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

      {selectedGenre === 'All' ? (
        <LatestChartsSection showAlbumsAndArtists maxTracks={12} />
      ) : (
        <div className="space-y-9">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                {selectedGenre} Discovery
              </h2>
              <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                Live tracks, albums, and artists matching {selectedGenre}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRetryToken((t) => t + 1)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-[var(--accent-text)] ${genreLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {genreLoading ? (
            <div className="space-y-6">
              <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-text)]" />
                <span>Loading live {selectedGenre} music...</span>
              </div>
              <LoadingState variant="rows" count={6} />
              <LoadingState variant="cards" count={4} />
            </div>
          ) : genreError ? (
            <EmptyState
              title={`Unable to load ${selectedGenre}`}
              description={genreError}
              actionLabel="Retry"
              onAction={() => setRetryToken((t) => t + 1)}
            />
          ) : genreTracks.length === 0 && genreAlbums.length === 0 && genreArtists.length === 0 ? (
            <EmptyState
              title={`No results found in ${selectedGenre}`}
              description="Try another genre above or view live global charts."
              actionLabel="Show global charts"
              onAction={() => setSelectedGenre('All')}
            />
          ) : (
            <div className="space-y-9">
              {genreTracks.length > 0 && (
                <section aria-labelledby="explore-genre-tracks-heading" className="space-y-4">
                  <SectionHeader
                    headingId="explore-genre-tracks-heading"
                    title={`${selectedGenre} Songs`}
                  />
                  <div className="design-card divide-y divide-[var(--border-subtle)] overflow-hidden">
                    {genreTracks.slice(0, 12).map((track, idx) => (
                      <UnifiedTrackRow
                        key={`${track.canonicalId ?? track.id}-${idx}`}
                        track={track}
                        index={idx}
                        allTracks={genreTracks}
                        contextLabel={selectedGenre}
                      />
                    ))}
                  </div>
                </section>
              )}

              {genreAlbums.length > 0 && (
                <section aria-labelledby="explore-genre-albums-heading" className="space-y-4">
                  <SectionHeader
                    headingId="explore-genre-albums-heading"
                    title={`${selectedGenre} Albums`}
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                    {genreAlbums.slice(0, 8).map((album, idx) => (
                      <UnifiedAlbumCard key={`${album.id}-${idx}`} album={album} />
                    ))}
                  </div>
                </section>
              )}

              {genreArtists.length > 0 && (
                <section aria-labelledby="explore-genre-artists-heading" className="space-y-4">
                  <SectionHeader
                    headingId="explore-genre-artists-heading"
                    title={`${selectedGenre} Artists`}
                  />
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
                    {genreArtists.slice(0, 5).map((artist, idx) => (
                      <UnifiedArtistCard key={`${artist.id}-${idx}`} artist={artist} />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
