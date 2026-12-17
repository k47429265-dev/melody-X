/**
 * Authorized Lyrics Integration via LRCLIB (https://lrclib.net).
 * LRCLIB is an open, free, community-maintained lyrics API that requires no
 * copyrighted-site scraping and supports both synced LRC and plain lyrics.
 * Never fabricates or scrapes lyrics when unavailable.
 */

export interface SyncedLyricLine {
  readonly timeSec: number;
  readonly text: string;
}

export interface LyricsLookupResult {
  readonly status: 'found' | 'instrumental' | 'unavailable' | 'error';
  readonly trackTitle: string;
  readonly artistName: string;
  readonly syncedLines: readonly SyncedLyricLine[];
  readonly plainLyrics: string | null;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly attributionNotice: string;
  readonly message?: string;
}

const LRC_LINE_REGEX = /^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/;

/**
 * Parses standard LRC timestamped lyrics into sorted { timeSec, text } entries.
 */
export function parseSyncedLrc(rawLrc: string | null | undefined): SyncedLyricLine[] {
  if (!rawLrc || typeof rawLrc !== 'string') return [];

  const parsed: SyncedLyricLine[] = [];
  const lines = rawLrc.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // Support multiple timestamps on one line, e.g. [00:12.00][01:02.50] Chorus
    const timestamps: number[] = [];
    let remainder = trimmed;
    let match = LRC_LINE_REGEX.exec(remainder);

    while (match) {
      const minutes = Number.parseInt(match[1], 10);
      const seconds = Number.parseInt(match[2], 10);
      const fracRaw = match[3] ?? '0';
      const frac = Number.parseInt(fracRaw.padEnd(3, '0').slice(0, 3), 10) / 1000;
      if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
        timestamps.push(minutes * 60 + seconds + frac);
      }
      remainder = match[4] ?? '';
      match = LRC_LINE_REGEX.exec(remainder);
    }

    const cleanText = remainder.trim();
    if (timestamps.length > 0) {
      for (const timeSec of timestamps) {
        parsed.push({ timeSec, text: cleanText || '♪' });
      }
    }
  }

  return parsed.sort((a, b) => a.timeSec - b.timeSec);
}

/**
 * Returns the active lyric line index for the current playback position, or -1 if before line 0.
 */
export function getActiveLyricLineIndex(
  lines: readonly SyncedLyricLine[],
  positionSec: number,
): number {
  if (lines.length === 0 || !Number.isFinite(positionSec) || positionSec < 0) {
    return -1;
  }

  let active = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (positionSec + 0.15 >= lines[i].timeSec) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

interface LrclibRecord {
  readonly id?: number;
  readonly trackName?: string;
  readonly artistName?: string;
  readonly albumName?: string;
  readonly duration?: number;
  readonly instrumental?: boolean;
  readonly plainLyrics?: string | null;
  readonly syncedLyrics?: string | null;
}

function buildUnavailableResult(
  title: string,
  artist: string,
  message: string,
  status: 'unavailable' | 'error' = 'unavailable',
): LyricsLookupResult {
  return {
    status,
    trackTitle: title,
    artistName: artist,
    syncedLines: [],
    plainLyrics: null,
    sourceName: 'LRCLIB',
    sourceUrl: 'https://lrclib.net',
    attributionNotice: 'Lyrics sourced via the open LRCLIB API (no web scraping).',
    message,
  };
}

function normalizeLrclibRecord(
  record: LrclibRecord,
  fallbackTitle: string,
  fallbackArtist: string,
): LyricsLookupResult {
  const title = record.trackName || fallbackTitle;
  const artist = record.artistName || fallbackArtist;

  if (record.instrumental) {
    return {
      status: 'instrumental',
      trackTitle: title,
      artistName: artist,
      syncedLines: [],
      plainLyrics: null,
      sourceName: 'LRCLIB',
      sourceUrl: 'https://lrclib.net',
      attributionNotice: 'Metadata sourced via LRCLIB.',
      message: 'This track is marked as instrumental.',
    };
  }

  const syncedLines = parseSyncedLrc(record.syncedLyrics);
  const plainLyrics =
    typeof record.plainLyrics === 'string' && record.plainLyrics.trim()
      ? record.plainLyrics.trim()
      : null;

  if (syncedLines.length === 0 && !plainLyrics) {
    return buildUnavailableResult(
      title,
      artist,
      'Authorized lyrics are not available for this recording.',
    );
  }

  return {
    status: 'found',
    trackTitle: title,
    artistName: artist,
    syncedLines,
    plainLyrics,
    sourceName: 'LRCLIB',
    sourceUrl: 'https://lrclib.net',
    attributionNotice: 'Lyrics provided via the open LRCLIB API. All rights belong to their respective owners.',
  };
}

/**
 * Server-side (or test-injected) lookup against the official LRCLIB API.
 * Tries exact metadata match first, then falls back to LRCLIB search.
 */
export async function fetchAuthorizedLyricsFromLrclib(
  params: {
    title: string;
    artist: string;
    album?: string;
    durationSec?: number;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<LyricsLookupResult> {
  const title = params.title.trim();
  const artist = params.artist.trim();
  const album = params.album?.trim() ?? '';

  if (!title || !artist) {
    return buildUnavailableResult(
      title,
      artist,
      'Track title and artist are required to look up authorized lyrics.',
    );
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'UnifiedMusic/1.1 (https://github.com/unified-music)',
  };

  try {
    // 1. Exact get lookup
    const getUrl = new URL('https://lrclib.net/api/get');
    getUrl.searchParams.set('track_name', title);
    getUrl.searchParams.set('artist_name', artist);
    if (album) getUrl.searchParams.set('album_name', album);
    if (params.durationSec && params.durationSec > 0) {
      getUrl.searchParams.set('duration', String(Math.round(params.durationSec)));
    }

    const exactRes = await fetchImpl(getUrl.toString(), {
      headers,
      signal: AbortSignal.timeout(6_000),
    });

    if (exactRes.ok) {
      const record = (await exactRes.json()) as LrclibRecord;
      return normalizeLrclibRecord(record, title, artist);
    }

    // 2. Fallback to LRCLIB search API if exact get returned 404
    if (exactRes.status === 404) {
      const searchUrl = new URL('https://lrclib.net/api/search');
      searchUrl.searchParams.set('track_name', title);
      searchUrl.searchParams.set('artist_name', artist);

      const searchRes = await fetchImpl(searchUrl.toString(), {
        headers,
        signal: AbortSignal.timeout(6_000),
      });

      if (searchRes.ok) {
        const list = (await searchRes.json()) as LrclibRecord[];
        if (Array.isArray(list) && list.length > 0) {
          // Prefer a match with synced lyrics if available
          const best =
            list.find((item) => Boolean(item.syncedLyrics)) ??
            list.find((item) => Boolean(item.plainLyrics)) ??
            list[0];
          if (best) {
            return normalizeLrclibRecord(best, title, artist);
          }
        }
      }

      return buildUnavailableResult(
        title,
        artist,
        'No authorized lyrics were found for this track on LRCLIB.',
      );
    }

    return buildUnavailableResult(
      title,
      artist,
      `Lyrics service returned HTTP ${exactRes.status}. Please try again later.`,
      'error',
    );
  } catch {
    return buildUnavailableResult(
      title,
      artist,
      'Unable to reach the LRCLIB lyrics service right now.',
      'error',
    );
  }
}

const clientLyricsCache = new Map<string, LyricsLookupResult>();
const MAX_CLIENT_LYRICS_CACHE = 80;

/**
 * Browser client helper that queries Unified Music's Express `/api/lyrics` proxy
 * with bounded in-memory caching.
 */
export async function fetchTrackLyrics(params: {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  signal?: AbortSignal;
}): Promise<LyricsLookupResult> {
  const key = `${params.title.toLowerCase()}::${params.artist.toLowerCase()}`;
  const cached = clientLyricsCache.get(key);
  if (cached) return cached;

  const qs = new URLSearchParams({
    title: params.title,
    artist: params.artist,
  });
  if (params.album) qs.set('album', params.album);
  if (params.durationSec && params.durationSec > 0) {
    qs.set('duration', String(Math.round(params.durationSec)));
  }

  try {
    const res = await fetch(`/api/lyrics?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: params.signal,
    });

    if (!res.ok) {
      return buildUnavailableResult(
        params.title,
        params.artist,
        'Lyrics are currently unavailable for this track.',
        'error',
      );
    }

    const result = (await res.json()) as LyricsLookupResult;
    if (clientLyricsCache.size >= MAX_CLIENT_LYRICS_CACHE) {
      const oldestKey = clientLyricsCache.keys().next().value;
      if (oldestKey) clientLyricsCache.delete(oldestKey);
    }
    clientLyricsCache.set(key, result);
    return result;
  } catch {
    return buildUnavailableResult(
      params.title,
      params.artist,
      'Unable to load lyrics right now.',
      'error',
    );
  }
}
