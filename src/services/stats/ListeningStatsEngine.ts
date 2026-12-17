import type { Album, Playlist, Track } from '../../core/types/music';
import {
  cleanDisplayTitle,
  computeCanonicalTrackId,
} from '../music/core/CanonicalTrackIdentity';
import type { ListeningHistoryEntry } from '../supabase/types';

export type PlaybackEventOutcome = 'completed' | 'meaningful' | 'skipped' | 'failed';

export interface RecordedPlaybackEvent {
  readonly id: string;
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly genre: string;
  readonly providerId: string;
  readonly outcome: PlaybackEventOutcome;
  readonly durationPlayedSec: number;
  readonly trackDurationSec: number;
  readonly timestamp: string;
}

export interface RankedStatItem {
  readonly id: string;
  readonly label: string;
  readonly subtitle?: string;
  readonly count: number;
  readonly totalDurationSec: number;
}

export interface MonthlySummaryItem {
  readonly monthKey: string; // YYYY-MM
  readonly label: string;
  readonly playCount: number;
  readonly totalDurationSec: number;
}

export interface ActivityDayBucket {
  readonly dateKey: string; // YYYY-MM-DD
  readonly label: string;
  readonly playCount: number;
  readonly durationSec: number;
}

export interface ListeningStatsReport {
  readonly totalRecordedPlays: number;
  readonly totalListeningTimeSec: number;
  readonly uniqueTracksPlayed: number;
  readonly uniqueArtistsPlayed: number;
  readonly completedCount: number;
  readonly meaningfulCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly topTracks: readonly RankedStatItem[];
  readonly topArtists: readonly RankedStatItem[];
  readonly topAlbums: readonly RankedStatItem[];
  readonly favoriteGenres: readonly RankedStatItem[];
  readonly monthlySummaries: readonly MonthlySummaryItem[];
  readonly activityTimeline: readonly ActivityDayBucket[];
  readonly playlistActivity: {
    readonly totalPlaylists: number;
    readonly totalSavedTracksInPlaylists: number;
    readonly publicPlaylists: number;
    readonly recentlyUpdatedName: string | null;
  };
}

function formatMonthLabel(monthKey: string): string {
  const [year, month] = monthKey.split('-');
  const names = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  const idx = Number.parseInt(month, 10) - 1;
  return `${names[idx] ?? month} ${year}`;
}

/**
 * Computes truthful listening statistics strictly from recorded playback events
 * and recorded listening history, aggregated by canonical track identity so
 * plays of the same song across different internal sources unify cleanly.
 */
export function computeListeningStats(params: {
  listeningHistory: readonly ListeningHistoryEntry[];
  playbackEvents: readonly RecordedPlaybackEvent[];
  catalogTracks: readonly Track[];
  catalogAlbums: readonly Album[];
  userPlaylists: readonly Playlist[];
}): ListeningStatsReport {
  const trackMap = new Map<string, Track>();
  for (const t of params.catalogTracks) trackMap.set(t.id, t);

  const albumByTitle = new Map<string, Album>();
  for (const a of params.catalogAlbums) {
    albumByTitle.set(a.title.toLowerCase(), a);
  }

  // Separate explicit outcome events
  let completedCount = 0;
  let meaningfulCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const evt of params.playbackEvents) {
    if (evt.outcome === 'completed') completedCount += 1;
    else if (evt.outcome === 'meaningful') meaningfulCount += 1;
    else if (evt.outcome === 'skipped') skippedCount += 1;
    else if (evt.outcome === 'failed') failedCount += 1;
  }

  // Use listeningHistory as the canonical source of genuine listens (>= threshold),
  // combined with any completed events not already represented in listeningHistory.
  const historyIds = new Set(params.listeningHistory.map((h) => h.id));
  interface NormalizedListen {
    trackId: string;
    canonicalId: string;
    title: string;
    artist: string;
    album: string;
    genre: string;
    durationSec: number;
    timestamp: string;
  }

  const genuineListens: NormalizedListen[] = params.listeningHistory.map((entry) => {
    const matched = trackMap.get(entry.trackId);
    const title = cleanDisplayTitle(entry.title || matched?.title || 'Unknown Track');
    const artist = entry.artist || matched?.artist || 'Unknown Artist';
    const album = entry.album || matched?.album || 'Single';
    const canonicalId = computeCanonicalTrackId({
      id: entry.trackId,
      canonicalId: matched?.canonicalId,
      title,
      artist,
      album,
      isrc: matched?.isrc,
    });

    return {
      trackId: entry.trackId,
      canonicalId,
      title,
      artist,
      album,
      genre: matched?.genre || 'Uncategorized',
      durationSec: Math.max(0, Math.round(entry.durationPlayed || 0)),
      timestamp: entry.playedAt,
    };
  });

  // Include explicit completed events if not logged in history yet
  for (const evt of params.playbackEvents) {
    if (evt.outcome !== 'completed' && evt.outcome !== 'meaningful') continue;
    if (historyIds.has(evt.id)) continue;

    const matched = trackMap.get(evt.trackId);
    const title = cleanDisplayTitle(evt.title || matched?.title || 'Unknown Track');
    const artist = evt.artist || matched?.artist || 'Unknown Artist';
    const album = evt.album || matched?.album || 'Single';
    const evtCanonicalId = computeCanonicalTrackId({
      id: evt.trackId,
      canonicalId: matched?.canonicalId,
      title,
      artist,
      album,
      isrc: matched?.isrc,
    });

    const alreadyLogged = genuineListens.some(
      (h) =>
        (h.trackId === evt.trackId || h.canonicalId === evtCanonicalId) &&
        Math.abs(Date.parse(h.timestamp) - Date.parse(evt.timestamp)) < 60_000,
    );

    if (!alreadyLogged) {
      genuineListens.push({
        trackId: evt.trackId,
        canonicalId: evtCanonicalId,
        title,
        artist,
        album,
        genre: evt.genre || matched?.genre || 'Uncategorized',
        durationSec: Math.max(0, Math.round(evt.durationPlayedSec)),
        timestamp: evt.timestamp,
      });
    }
  }

  const trackAgg = new Map<
    string,
    { primaryTrackId: string; label: string; subtitle: string; count: number; duration: number }
  >();
  const artistAgg = new Map<string, { count: number; duration: number }>();
  const albumAgg = new Map<string, { subtitle: string; count: number; duration: number }>();
  const genreAgg = new Map<string, { count: number; duration: number }>();
  const monthAgg = new Map<string, { count: number; duration: number }>();
  const dayAgg = new Map<string, { count: number; duration: number }>();

  let totalListeningTimeSec = 0;

  for (const listen of genuineListens) {
    totalListeningTimeSec += listen.durationSec;

    const tPrev = trackAgg.get(listen.canonicalId);
    trackAgg.set(listen.canonicalId, {
      primaryTrackId: tPrev?.primaryTrackId ?? listen.trackId,
      label: tPrev?.label ?? listen.title,
      subtitle: tPrev?.subtitle ?? listen.artist,
      count: (tPrev?.count ?? 0) + 1,
      duration: (tPrev?.duration ?? 0) + listen.durationSec,
    });

    const aPrev = artistAgg.get(listen.artist);
    artistAgg.set(listen.artist, {
      count: (aPrev?.count ?? 0) + 1,
      duration: (aPrev?.duration ?? 0) + listen.durationSec,
    });

    const albKey = listen.album || 'Single';
    const albMatch = albumByTitle.get(albKey.toLowerCase());
    const albPrev = albumAgg.get(albKey);
    albumAgg.set(albKey, {
      subtitle: albMatch?.artist ?? listen.artist,
      count: (albPrev?.count ?? 0) + 1,
      duration: (albPrev?.duration ?? 0) + listen.durationSec,
    });

    const gPrev = genreAgg.get(listen.genre);
    genreAgg.set(listen.genre, {
      count: (gPrev?.count ?? 0) + 1,
      duration: (gPrev?.duration ?? 0) + listen.durationSec,
    });

    const dateObj = new Date(listen.timestamp);
    if (!Number.isNaN(dateObj.getTime())) {
      const monthKey = dateObj.toISOString().slice(0, 7);
      const mPrev = monthAgg.get(monthKey);
      monthAgg.set(monthKey, {
        count: (mPrev?.count ?? 0) + 1,
        duration: (mPrev?.duration ?? 0) + listen.durationSec,
      });

      const dayKey = dateObj.toISOString().slice(0, 10);
      const dPrev = dayAgg.get(dayKey);
      dayAgg.set(dayKey, {
        count: (dPrev?.count ?? 0) + 1,
        duration: (dPrev?.duration ?? 0) + listen.durationSec,
      });
    }
  }

  const topTracks: RankedStatItem[] = Array.from(trackAgg.values())
    .map((data) => ({
      id: data.primaryTrackId,
      label: data.label,
      subtitle: data.subtitle,
      count: data.count,
      totalDurationSec: data.duration,
    }))
    .sort((a, b) => b.count - a.count || b.totalDurationSec - a.totalDurationSec)
    .slice(0, 8);

  const topArtists: RankedStatItem[] = Array.from(artistAgg.entries())
    .map(([artist, data]) => ({
      id: artist,
      label: artist,
      count: data.count,
      totalDurationSec: data.duration,
    }))
    .sort((a, b) => b.count - a.count || b.totalDurationSec - a.totalDurationSec)
    .slice(0, 8);

  const topAlbums: RankedStatItem[] = Array.from(albumAgg.entries())
    .map(([album, data]) => ({
      id: album,
      label: album,
      subtitle: data.subtitle,
      count: data.count,
      totalDurationSec: data.duration,
    }))
    .sort((a, b) => b.count - a.count || b.totalDurationSec - a.totalDurationSec)
    .slice(0, 6);

  const favoriteGenres: RankedStatItem[] = Array.from(genreAgg.entries())
    .map(([genre, data]) => ({
      id: genre,
      label: genre,
      count: data.count,
      totalDurationSec: data.duration,
    }))
    .sort((a, b) => b.count - a.count || b.totalDurationSec - a.totalDurationSec)
    .slice(0, 6);

  const monthlySummaries: MonthlySummaryItem[] = Array.from(monthAgg.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 6)
    .map(([monthKey, data]) => ({
      monthKey,
      label: formatMonthLabel(monthKey),
      playCount: data.count,
      totalDurationSec: data.duration,
    }));

  const activityTimeline: ActivityDayBucket[] = Array.from(dayAgg.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-14)
    .map(([dateKey, data]) => ({
      dateKey,
      label: dateKey.slice(5),
      playCount: data.count,
      durationSec: data.duration,
    }));

  const sortedPlaylists = [...params.userPlaylists].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );

  return {
    totalRecordedPlays: genuineListens.length,
    totalListeningTimeSec,
    uniqueTracksPlayed: trackAgg.size,
    uniqueArtistsPlayed: artistAgg.size,
    completedCount,
    meaningfulCount: Math.max(meaningfulCount, genuineListens.length - completedCount),
    skippedCount,
    failedCount,
    topTracks,
    topArtists,
    topAlbums,
    favoriteGenres,
    monthlySummaries,
    activityTimeline,
    playlistActivity: {
      totalPlaylists: params.userPlaylists.length,
      totalSavedTracksInPlaylists: params.userPlaylists.reduce(
        (sum, pl) => sum + pl.trackIds.length,
        0,
      ),
      publicPlaylists: params.userPlaylists.filter((pl) => pl.isPublic).length,
      recentlyUpdatedName: sortedPlaylists[0]?.name ?? null,
    },
  };
}

export function exportListeningStatsCsv(report: ListeningStatsReport): string {
  const rows: string[] = [
    'Section,Name,Subtitle,PlayCount,TotalDurationSec',
  ];
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;

  for (const t of report.topTracks) {
    rows.push(`Top Track,${esc(t.label)},${esc(t.subtitle ?? '')},${t.count},${t.totalDurationSec}`);
  }
  for (const a of report.topArtists) {
    rows.push(`Top Artist,${esc(a.label)},,${a.count},${a.totalDurationSec}`);
  }
  for (const alb of report.topAlbums) {
    rows.push(`Top Album,${esc(alb.label)},${esc(alb.subtitle ?? '')},${alb.count},${alb.totalDurationSec}`);
  }
  for (const g of report.favoriteGenres) {
    rows.push(`Genre,${esc(g.label)},,${g.count},${g.totalDurationSec}`);
  }
  for (const m of report.monthlySummaries) {
    rows.push(`Monthly Summary,${esc(m.label)},${m.monthKey},${m.playCount},${m.totalDurationSec}`);
  }

  return `${rows.join('\n')}\n`;
}
