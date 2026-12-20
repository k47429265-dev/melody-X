import { useMemo, useState } from 'react';
import { Flame, Play, RefreshCw } from 'lucide-react';
import { usePlayerStore } from '../../core';
import { deduplicateTracks } from '../../services/music/core/MusicDeduplicator';
import { useLatestCharts } from '../../services/music/charts/useLatestCharts';
import type { UnifiedTrack } from '../../services/music/core/types';
import { LoadingState } from '../ui/LoadingState';
import {
  UnifiedAlbumCard,
  UnifiedArtistCard,
  UnifiedTrackRow,
  unifiedTrackToDemoTrack,
} from './UnifiedResultCards';

type ChartTab = 'all' | 'releases' | 'charts';

export function LatestChartsSection({
  showAlbumsAndArtists = false,
  maxTracks = 10,
}: {
  showAlbumsAndArtists?: boolean;
  maxTracks?: number;
}) {
  const playQueue = usePlayerStore((s) => s.playQueue);
  const { data, loading, refreshing, error, refresh } = useLatestCharts();
  const [activeTab, setActiveTab] = useState<ChartTab>('all');

  const displayedTracks = useMemo<UnifiedTrack[]>(() => {
    if (!data) return [];
    let pool: UnifiedTrack[];
    if (activeTab === 'releases') {
      pool = [...data.latestReleases];
    } else if (activeTab === 'charts') {
      pool = [...data.globalCharts];
    } else {
      pool = [
        ...deduplicateTracks([...data.latestReleases.slice(0, 6), ...data.globalCharts]).items,
      ];
    }
    const playable = pool.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length >= 4 ? playable : pool;
    return ordered.slice(0, maxTracks);
  }, [data, activeTab, maxTracks]);

  const updatedLabel = useMemo(() => {
    if (!data?.updatedAt) return null;
    const parsed = Date.parse(data.updatedAt);
    if (!Number.isFinite(parsed)) return null;
    return new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }, [data?.updatedAt]);

  return (
    <div className="space-y-8">
      <section aria-labelledby="latest-charts-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2
              id="latest-charts-heading"
              className="flex items-center gap-2 font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              <Flame className="h-4 w-4 text-[var(--accent-text)]" />
              <span>Latest &amp; Trending Songs</span>
            </h2>
            <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
              Fresh music releases and live global hits ready to play
              {updatedLabel ? ` · Updated ${updatedLabel}` : ''}
            </p>
          </div>

          <div className="flex max-w-full flex-wrap items-center gap-2">
            <div
              role="tablist"
              aria-label="Filter latest and trending songs"
              className="inline-flex max-w-full overflow-x-auto no-scrollbar rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
            >
              {(
                [
                  { id: 'all', label: 'All Hits' },
                  { id: 'releases', label: 'New Releases' },
                  { id: 'charts', label: 'Global Top' },
                ] as const
              ).map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      selected
                        ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {displayedTracks.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const demoQueue = displayedTracks.map(unifiedTrackToDemoTrack);
                  playQueue(demoQueue, 0, { contextLabel: 'Latest & Trending Songs' });
                }}
                className="design-control inline-flex h-8 items-center gap-1.5 bg-[var(--accent)] px-3 text-[12px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] whitespace-nowrap"
              >
                <Play className="h-3 w-3 fill-current" />
                <span>Play all</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void refresh()}
              disabled={refreshing}
              aria-label="Refresh latest and trending songs"
              className="design-control inline-flex h-8 items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-[var(--accent-text)] ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {loading ? (
          <LoadingState variant="rows" count={6} />
        ) : error ? (
          <div className="design-card flex items-center justify-between gap-4 p-5 text-[13px] text-[var(--text-secondary)]">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void refresh()}
              className="text-[12px] font-semibold text-[var(--accent-text)] hover:underline"
            >
              Retry
            </button>
          </div>
        ) : displayedTracks.length === 0 ? (
          <div className="design-card p-5 text-[13px] text-[var(--text-secondary)]">
            No chart entries available right now. Try refreshing shortly.
          </div>
        ) : (
          <div className="design-card divide-y divide-[var(--border-subtle)] overflow-hidden">
            {displayedTracks.map((track, idx) => (
              <UnifiedTrackRow
                key={`${track.canonicalId ?? track.id}-${idx}`}
                track={track}
                index={idx}
                allTracks={displayedTracks}
                contextLabel="Latest & Trending Songs"
              />
            ))}
          </div>
        )}
      </section>

      {showAlbumsAndArtists && data && data.trendingAlbums.length > 0 && (
        <section aria-labelledby="latest-albums-heading" className="space-y-4">
          <div>
            <h2
              id="latest-albums-heading"
              className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              Top Charting Albums
            </h2>
            <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
              Most-streamed albums worldwide right now
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {data.trendingAlbums.slice(0, 8).map((album, idx) => (
              <UnifiedAlbumCard key={`${album.id}-${idx}`} album={album} />
            ))}
          </div>
        </section>
      )}

      {showAlbumsAndArtists && data && data.trendingArtists.length > 0 && (
        <section aria-labelledby="latest-artists-heading" className="space-y-4">
          <div>
            <h2
              id="latest-artists-heading"
              className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              Charting Artists
            </h2>
            <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
              Artists leading global listening charts
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {data.trendingArtists.slice(0, 5).map((artist, idx) => (
              <UnifiedArtistCard key={`${artist.id}-${idx}`} artist={artist} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
