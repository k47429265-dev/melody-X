import { useMemo } from 'react';
import {
  BarChart3,
  Clock,
  Disc3,
  Download,
  ListMusic,
  Music,
  Shield,
  Trash2,
  User,
} from 'lucide-react';
import {
  MOCK_ALBUMS,
  MOCK_TRACKS,
  useLibraryStore,
  useNavigationStore,
} from '../core';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';
import {
  computeListeningStats,
  exportListeningStatsCsv,
} from '../services/stats/ListeningStatsEngine';

function formatListeningDuration(totalSec: number): string {
  if (totalSec <= 0) return '0m';
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${totalSec % 60}s`;
  return `${totalSec}s`;
}

function triggerFileDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ListeningStatsScreen() {
  const navigate = useNavigationStore((s) => s.navigate);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const playbackEvents = useLibraryStore((s) => s.playbackEvents);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const clearListeningHistory = useLibraryStore((s) => s.clearListeningHistory);

  const listeningHistoryEnabled = usePersonalizationStore(
    (s) => s.listeningHistoryEnabled,
  );
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);

  const stats = useMemo(
    () =>
      computeListeningStats({
        listeningHistory,
        playbackEvents,
        catalogTracks: [...MOCK_TRACKS, ...discoveredTracks],
        catalogAlbums: MOCK_ALBUMS,
        userPlaylists,
      }),
    [listeningHistory, playbackEvents, discoveredTracks, userPlaylists],
  );

  const maxActivityPlays = Math.max(
    1,
    ...stats.activityTimeline.map((d) => d.playCount),
  );
  const maxGenrePlays = Math.max(
    1,
    ...stats.favoriteGenres.map((g) => g.count),
  );

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Listening Statistics
          </h1>
          <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
            Calculated strictly from your actual recorded playback history and completion events.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              triggerFileDownload(
                'unified-music-listening-stats.json',
                JSON.stringify(stats, null, 2),
                'application/json',
              )
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
          >
            <Download className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() =>
              triggerFileDownload(
                'unified-music-listening-stats.csv',
                exportListeningStatsCsv(stats),
                'text/csv;charset=utf-8',
              )
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
          >
            <Download className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            <span>Export CSV</span>
          </button>
          {stats.totalRecordedPlays > 0 && (
            <button
              type="button"
              onClick={clearListeningHistory}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-[12px] font-medium text-rose-200 hover:bg-rose-500/20"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear History</span>
            </button>
          )}
        </div>
      </header>

      {!listeningHistoryEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-[13px] text-amber-100">
          <div className="flex items-center gap-2.5">
            <Shield className="h-4 w-4 text-amber-300 shrink-0" />
            <span>
              Listening history tracking is currently paused in your Privacy settings. New plays will not be recorded.
            </span>
          </div>
          <button
            type="button"
            onClick={() => navigate('settings')}
            className="rounded-lg bg-amber-500/20 px-3 py-1.5 text-[12px] font-medium hover:bg-amber-500/30"
          >
            Privacy Settings
          </button>
        </div>
      )}

      {/* Top KPI Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">Recorded Listens</span>
            <Music className="h-4 w-4 text-[var(--accent-text)]" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold text-[var(--text-primary)]">
            {stats.totalRecordedPlays}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            {stats.uniqueTracksPlayed} unique tracks
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">Recorded Time</span>
            <Clock className="h-4 w-4 text-[var(--accent-text)]" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold text-[var(--text-primary)]">
            {formatListeningDuration(stats.totalListeningTimeSec)}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Actual accumulated playback
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">Artists Explored</span>
            <User className="h-4 w-4 text-[var(--accent-text)]" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold text-[var(--text-primary)]">
            {stats.uniqueArtistsPlayed}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Across recorded sessions
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between text-[var(--text-muted)]">
            <span className="text-[12px] font-medium">Playlist Activity</span>
            <ListMusic className="h-4 w-4 text-[var(--accent-text)]" />
          </div>
          <p className="mt-2 font-display text-2xl font-semibold text-[var(--text-primary)]">
            {stats.playlistActivity.totalPlaylists}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            {stats.playlistActivity.totalSavedTracksInPlaylists} total tracks saved
          </p>
        </div>
      </section>

      {/* Activity Chart & Playback Outcomes */}
      <section className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
                Listening Activity
              </h2>
              <p className="text-[12px] text-[var(--text-muted)]">
                Recorded plays by day (most recent active dates)
              </p>
            </div>
            <BarChart3 className="h-4 w-4 text-[var(--accent-text)]" />
          </div>

          {stats.activityTimeline.length === 0 ? (
            <p className="py-10 text-center text-[13px] text-[var(--text-muted)]">
              Listen to tracks for at least 30 seconds to see daily activity charts.
            </p>
          ) : (
            <div className="flex items-end gap-2 h-40 pt-4">
              {stats.activityTimeline.map((bucket) => {
                const heightPct = Math.max(
                  12,
                  Math.round((bucket.playCount / maxActivityPlays) * 100),
                );
                return (
                  <div
                    key={bucket.dateKey}
                    className="flex-1 flex flex-col items-center gap-1.5 min-w-0"
                    title={`${bucket.dateKey}: ${bucket.playCount} plays (${formatListeningDuration(bucket.durationSec)})`}
                  >
                    <span className="font-mono-tabular text-[10px] text-[var(--text-muted)]">
                      {bucket.playCount}
                    </span>
                    <div className="w-full max-w-[36px] flex-1 flex items-end">
                      <div
                        className="w-full rounded-t-md bg-[var(--accent)]/85 transition-all"
                        style={{ height: `${heightPct}%` }}
                      />
                    </div>
                    <span className="font-mono-tabular text-[10px] text-[var(--text-muted)] truncate">
                      {bucket.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div>
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
              Playback Breakdown
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              Skips and failed attempts are tracked separately
            </p>
          </div>
          <div className="space-y-2.5 text-[13px]">
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Completed plays</span>
              <span className="font-mono-tabular font-medium text-emerald-300">
                {stats.completedCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Meaningful listens (≥30s)</span>
              <span className="font-mono-tabular font-medium text-[var(--text-primary)]">
                {stats.meaningfulCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Early skips</span>
              <span className="font-mono-tabular font-medium text-amber-300">
                {stats.skippedCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-secondary)]">Failed attempts</span>
              <span className="font-mono-tabular font-medium text-rose-300">
                {stats.failedCount}
              </span>
            </div>
          </div>

          {stats.monthlySummaries.length > 0 && (
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
              <p className="text-[11px] font-medium text-[var(--text-muted)]">
                Monthly Summaries
              </p>
              {stats.monthlySummaries.map((m) => (
                <div
                  key={m.monthKey}
                  className="flex items-center justify-between text-[12px]"
                >
                  <span className="text-[var(--text-secondary)]">{m.label}</span>
                  <span className="font-mono-tabular text-[var(--text-primary)]">
                    {m.playCount} plays · {formatListeningDuration(m.totalDurationSec)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Top Lists Grid */}
      <section className="grid gap-6 md:grid-cols-2">
        {/* Most Played Tracks */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)] mb-3">
            Most Played Tracks
          </h2>
          {stats.topTracks.length === 0 ? (
            <p className="text-[13px] text-[var(--text-muted)]">No recorded tracks yet.</p>
          ) : (
            <ol className="divide-y divide-[var(--border-subtle)]">
              {stats.topTracks.map((item, i) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono-tabular w-5 text-[12px] text-[var(--text-muted)]">
                      {i + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                        {item.label}
                      </p>
                      <p className="text-[12px] text-[var(--text-muted)] truncate">
                        {item.subtitle}
                      </p>
                    </div>
                  </div>
                  <span className="font-mono-tabular text-[12px] text-[var(--text-secondary)] shrink-0">
                    {item.count} {item.count === 1 ? 'play' : 'plays'}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        {/* Most Played Artists */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)] mb-3">
            Most Played Artists
          </h2>
          {stats.topArtists.length === 0 ? (
            <p className="text-[13px] text-[var(--text-muted)]">No recorded artists yet.</p>
          ) : (
            <ol className="divide-y divide-[var(--border-subtle)]">
              {stats.topArtists.map((item, i) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono-tabular w-5 text-[12px] text-[var(--text-muted)]">
                      {i + 1}
                    </span>
                    <p className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                      {item.label}
                    </p>
                  </div>
                  <span className="font-mono-tabular text-[12px] text-[var(--text-secondary)] shrink-0">
                    {item.count} plays · {formatListeningDuration(item.totalDurationSec)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        {/* Most Played Albums */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center gap-2 mb-3">
            <Disc3 className="h-4 w-4 text-[var(--accent-text)]" />
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
              Most Played Albums
            </h2>
          </div>
          {stats.topAlbums.length === 0 ? (
            <p className="text-[13px] text-[var(--text-muted)]">No recorded albums yet.</p>
          ) : (
            <ol className="divide-y divide-[var(--border-subtle)]">
              {stats.topAlbums.map((item, i) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono-tabular w-5 text-[12px] text-[var(--text-muted)]">
                      {i + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                        {item.label}
                      </p>
                      <p className="text-[12px] text-[var(--text-muted)] truncate">
                        {item.subtitle}
                      </p>
                    </div>
                  </div>
                  <span className="font-mono-tabular text-[12px] text-[var(--text-secondary)] shrink-0">
                    {item.count} plays
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        {/* Favorite Genres */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)] mb-3">
            Favorite Genres
          </h2>
          {stats.favoriteGenres.length === 0 ? (
            <p className="text-[13px] text-[var(--text-muted)]">No genre statistics yet.</p>
          ) : (
            <div className="space-y-3">
              {stats.favoriteGenres.map((genre) => {
                const widthPct = Math.max(
                  10,
                  Math.round((genre.count / maxGenrePlays) * 100),
                );
                return (
                  <div key={genre.id} className="space-y-1">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-medium text-[var(--text-primary)]">
                        {genre.label}
                      </span>
                      <span className="font-mono-tabular text-[var(--text-muted)]">
                        {genre.count} plays
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[var(--bg-surface-elevated)] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--accent)]"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
