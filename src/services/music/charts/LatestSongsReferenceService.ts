import {
  cleanDisplayTitle,
  computeCanonicalTrackId,
  isPreviewPlaybackSource,
  isYouTubePlaybackSource,
  normalizeArtistForIdentity,
  unifiedTrackToAlternateSource,
} from '../core/CanonicalTrackIdentity.ts';
import { deduplicateTracks } from '../core/MusicDeduplicator.ts';
import { cleanText, normalizeAlbum, normalizeArtist, normalizeTrack, sanitizeExternalUrl } from '../core/MusicNormalizer.ts';
import { buildProviderRestrictedRights, stripHtmlToPlainText } from '../core/RightsMetadata.ts';
import type { UnifiedAlbum, UnifiedArtist, UnifiedTrack } from '../core/types.ts';
import { findBestYouTubeEmbedForTrack } from '../providers/youtube/YouTubePublicDiscovery.ts';
import {
  buildOfficialYouTubeEmbedUrl,
  extractValidYouTubeVideoId,
} from '../../playback/MediaUrlValidator.ts';

export interface ReferenceSourceStatus {
  readonly id: 'spotify' | 'youtube-music';
  readonly name: string;
  readonly status: 'ok' | 'error';
  readonly trackCount: number;
  readonly chartDate: string | null;
}

export interface LatestSongsResponse {
  readonly updatedAt: string;
  readonly fromCache: boolean;
  readonly latestReleases: readonly UnifiedTrack[];
  readonly globalCharts: readonly UnifiedTrack[];
  readonly trendingAlbums: readonly UnifiedAlbum[];
  readonly trendingArtists: readonly UnifiedArtist[];
  readonly referenceSources: readonly ReferenceSourceStatus[];
}

export interface LatestSongsServiceOptions {
  readonly fetchFn?: typeof fetch;
  readonly cacheTtlMs?: number;
  readonly resolveNonYouTubeTrack?: (
    track: UnifiedTrack,
    signal?: AbortSignal,
  ) => Promise<UnifiedTrack | null>;
}

const SPOTIFY_PUBLIC_CHARTS_URL =
  'https://charts-spotify-com-service.spotify.com/public/v0/charts';

const YOUTUBE_MUSIC_FEEDS = [
  {
    id: 'RDCLAK5uy_kmPRjHDECIcuVwnKsx2Ng7fyNgFKWNJFs',
    label: 'RELEASED (New Releases)',
    bucket: 'latest' as const,
  },
  {
    id: 'PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i',
    label: 'Top Songs Global',
    bucket: 'charts' as const,
  },
  {
    id: 'PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI',
    label: 'Top Songs US',
    bucket: 'charts' as const,
  },
];

const VIDEO_NOISE_SUFFIXES =
  /\s*[\(\[]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyric\s+video|lyrics|visualizer|performance\s+video|hd|hq|4k)\s*[\)\]]/gi;

function decodeXmlEntities(raw: string): string {
  return stripHtmlToPlainText(
    raw
      .replace(/&apos;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>'),
  );
}

function cleanYouTubeEntryMeta(
  rawTitle: string,
  rawAuthor: string,
): { title: string; artist: string } {
  let title = decodeXmlEntities(rawTitle).replace(VIDEO_NOISE_SUFFIXES, '').trim();
  const cleanAuthor = decodeXmlEntities(rawAuthor)
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\bVEVO$/i, '')
    .trim();

  let artist = cleanAuthor || 'Featured Artist';

  const dashSplit = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  if (dashSplit) {
    const left = dashSplit[1].trim();
    const right = dashSplit[2].trim();
    const leftProfile = normalizeArtistForIdentity(left);
    const authorProfile = normalizeArtistForIdentity(cleanAuthor);
    const leftLooksLikeArtist =
      !cleanAuthor ||
      leftProfile.primary === authorProfile.primary ||
      /vevo|records|music|official/i.test(cleanAuthor);
    if (leftLooksLikeArtist && left.length <= 60 && right.length >= 2) {
      artist = left;
      title = right;
    }
  }

  return {
    title: cleanDisplayTitle(title) || 'Untitled Release',
    artist: artist || 'Featured Artist',
  };
}

export function parseYouTubeMusicAtomFeed(
  xml: string,
  bucket: 'latest' | 'charts',
  feedLabel: string,
): UnifiedTrack[] {
  const tracks: UnifiedTrack[] = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let match: RegExpExecArray | null;
  let rank = 0;

  while ((match = entryRegex.exec(xml)) !== null) {
    rank += 1;
    const block = match[1];
    const videoIdMatch = /<yt:videoId>([^<]+)<\/yt:videoId>/i.exec(block);
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const authorMatch = /<author>\s*<name>([\s\S]*?)<\/name>/i.exec(block);
    const publishedMatch = /<published>([^<]+)<\/published>/i.exec(block);
    const thumbMatch = /<media:thumbnail[^>]+url="([^"]+)"/i.exec(block);

    const validVideoId = extractValidYouTubeVideoId(videoIdMatch?.[1]?.trim());
    if (!validVideoId) continue;

    const embedUrl = buildOfficialYouTubeEmbedUrl(validVideoId);
    const sourceUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(validVideoId)}`;
    const parsedMeta = cleanYouTubeEntryMeta(
      titleMatch?.[1] ?? 'Untitled Track',
      authorMatch?.[1] ?? 'Featured Artist',
    );
    const releaseDate = publishedMatch?.[1]?.trim().slice(0, 10) || null;
    const artworkUrl = sanitizeExternalUrl(thumbMatch?.[1]);

    const rights = buildProviderRestrictedRights({
      providerName: 'YouTube Music',
      playbackPermission: 'official-embed-only',
      licenseName: 'Official YouTube Music Stream (Embedded Player)',
      licenseUrl: 'https://www.youtube.com/t/terms',
      attributionText: `${parsedMeta.title} — ${parsedMeta.artist}`,
      notice: 'Referenced from public YouTube Music charts; plays via official embedded player.',
    });

    tracks.push(
      normalizeTrack({
        providerId: 'youtube',
        providerTrackId: validVideoId,
        title: parsedMeta.title,
        artist: parsedMeta.artist,
        artworkUrl,
        releaseDate,
        genre: bucket === 'latest' ? 'New Release' : 'Trending',
        sourceUrl,
        playbackType: embedUrl ? 'official-embed' : 'external-link',
        availability: 'available',
        explicit: false,
        rights,
        metadata: {
          videoId: validVideoId,
          embedUrl,
          chartBucket: bucket,
          chartFeedLabel: feedLabel,
          chartRank: rank,
          chartRefs: ['youtube-music'],
        },
      }),
    );
  }

  return tracks;
}

interface SpotifyChartArtistRaw {
  readonly name?: string;
  readonly spotifyUri?: string;
}

interface SpotifyChartEntryViewRaw {
  readonly displayChart?: {
    readonly chartMetadata?: {
      readonly alias?: string;
      readonly readableTitle?: string;
    };
    readonly date?: string;
  };
  readonly entries?: ReadonlyArray<{
    readonly chartEntryData?: {
      readonly currentRank?: number;
      readonly previousRank?: number;
      readonly entryStatus?: string;
    };
    readonly trackMetadata?: {
      readonly trackName?: string;
      readonly trackUri?: string;
      readonly displayImageUri?: string;
      readonly releaseDate?: string;
      readonly isExplicit?: boolean;
      readonly artists?: readonly SpotifyChartArtistRaw[];
    };
    readonly albumMetadata?: {
      readonly albumName?: string;
      readonly albumUri?: string;
      readonly displayImageUri?: string;
      readonly releaseDate?: string;
      readonly artists?: readonly SpotifyChartArtistRaw[];
    };
    readonly artistMetadata?: {
      readonly artistName?: string;
      readonly artistUri?: string;
      readonly displayImageUri?: string;
    };
  }>;
}

interface SpotifyPublicChartsPayload {
  readonly chartEntryViewResponses?: readonly SpotifyChartEntryViewRaw[];
}

export function parseSpotifyPublicCharts(payload: SpotifyPublicChartsPayload): {
  tracks: UnifiedTrack[];
  albums: UnifiedAlbum[];
  artists: UnifiedArtist[];
  chartDate: string | null;
} {
  const tracks: UnifiedTrack[] = [];
  const albums: UnifiedAlbum[] = [];
  const artists: UnifiedArtist[] = [];
  let chartDate: string | null = null;

  for (const view of payload.chartEntryViewResponses ?? []) {
    const alias = view.displayChart?.chartMetadata?.alias ?? '';
    if (!chartDate && view.displayChart?.date) {
      chartDate = view.displayChart.date;
    }

    for (const entry of view.entries ?? []) {
      const rank = entry.chartEntryData?.currentRank ?? null;

      if (entry.trackMetadata?.trackName && (alias.includes('REGIONAL') || !alias)) {
        const uri = entry.trackMetadata.trackUri ?? '';
        const spotifyId = uri.split(':').pop() || `sp-${tracks.length + 1}`;
        const artistNames = (entry.trackMetadata.artists ?? [])
          .map((a) => cleanText(a.name))
          .filter(Boolean);
        const artist = artistNames.join(', ') || 'Chart Artist';
        const firstArtistId = entry.trackMetadata.artists?.[0]?.spotifyUri?.split(':').pop() ?? null;
        const sourceUrl = spotifyId.startsWith('sp-')
          ? null
          : `https://open.spotify.com/track/${encodeURIComponent(spotifyId)}`;

        tracks.push(
          normalizeTrack({
            providerId: 'mock',
            providerTrackId: `spotify-chart-${spotifyId}`,
            title: cleanText(entry.trackMetadata.trackName, 'Chart Track'),
            artist,
            artistId: firstArtistId,
            album: null,
            artworkUrl: sanitizeExternalUrl(entry.trackMetadata.displayImageUri),
            releaseDate: entry.trackMetadata.releaseDate ?? chartDate,
            genre: 'Global Chart',
            sourceUrl,
            playbackType: sourceUrl ? 'external-link' : 'unsupported',
            availability: 'available',
            explicit: Boolean(entry.trackMetadata.isExplicit),
            metadata: {
              spotifyUri: uri || null,
              spotifyTrackId: spotifyId,
              chartRank: rank,
              previousRank: entry.chartEntryData?.previousRank ?? null,
              chartEntryStatus: entry.chartEntryData?.entryStatus ?? null,
              chartRefs: ['spotify'],
              isChartReference: true,
            },
          }),
        );
      } else if (entry.albumMetadata?.albumName && alias.includes('ALBUM')) {
        const uri = entry.albumMetadata.albumUri ?? '';
        const albumId = uri.split(':').pop() || `sp-alb-${albums.length + 1}`;
        const artist =
          (entry.albumMetadata.artists ?? [])
            .map((a) => cleanText(a.name))
            .filter(Boolean)
            .join(', ') || 'Chart Artist';
        const sourceUrl = albumId.startsWith('sp-alb-')
          ? null
          : `https://open.spotify.com/album/${encodeURIComponent(albumId)}`;

        albums.push(
          normalizeAlbum({
            providerId: 'mock',
            providerAlbumId: `spotify-chart-${albumId}`,
            title: cleanText(entry.albumMetadata.albumName, 'Chart Album'),
            artist,
            artworkUrl: sanitizeExternalUrl(entry.albumMetadata.displayImageUri),
            releaseDate: entry.albumMetadata.releaseDate ?? chartDate,
            sourceUrl,
            metadata: {
              chartRank: rank,
              chartRefs: ['spotify'],
            },
          }),
        );
      } else if (entry.artistMetadata?.artistName && alias.includes('ARTIST')) {
        const uri = entry.artistMetadata.artistUri ?? '';
        const artistId = uri.split(':').pop() || `sp-art-${artists.length + 1}`;
        const sourceUrl = artistId.startsWith('sp-art-')
          ? null
          : `https://open.spotify.com/artist/${encodeURIComponent(artistId)}`;

        artists.push(
          normalizeArtist({
            providerId: 'mock',
            providerArtistId: `spotify-chart-${artistId}`,
            name: cleanText(entry.artistMetadata.artistName, 'Chart Artist'),
            artworkUrl: sanitizeExternalUrl(entry.artistMetadata.displayImageUri),
            genres: ['Global Chart'],
            sourceUrl,
            metadata: {
              chartRank: rank,
              chartRefs: ['spotify'],
            },
          }),
        );
      }
    }
  }

  return { tracks, albums, artists, chartDate };
}

function mergeChartMetadata(target: UnifiedTrack, reference: UnifiedTrack): UnifiedTrack {
  const existingRefs = Array.isArray(target.metadata.chartRefs)
    ? (target.metadata.chartRefs as string[])
    : [];
  const incomingRefs = Array.isArray(reference.metadata.chartRefs)
    ? (reference.metadata.chartRefs as string[])
    : [];
  const mergedRefs = Array.from(new Set([...existingRefs, ...incomingRefs]));

  const rankA = typeof target.metadata.chartRank === 'number' ? target.metadata.chartRank : 999;
  const rankB = typeof reference.metadata.chartRank === 'number' ? reference.metadata.chartRank : 999;

  return {
    ...target,
    artworkUrl: target.artworkUrl ?? reference.artworkUrl,
    releaseDate: target.releaseDate ?? reference.releaseDate,
    metadata: {
      ...target.metadata,
      chartRefs: mergedRefs,
      chartRank: Math.min(rankA, rankB),
    },
  };
}

export class LatestSongsReferenceService {
  private readonly fetchFn: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly resolveNonYouTubeTrack?: (
    track: UnifiedTrack,
    signal?: AbortSignal,
  ) => Promise<UnifiedTrack | null>;
  private cachedResponse: { expiresAt: number; data: LatestSongsResponse } | null = null;
  private inflight: Promise<LatestSongsResponse> | null = null;

  constructor(options: LatestSongsServiceOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? 15 * 60_000;
    this.resolveNonYouTubeTrack = options.resolveNonYouTubeTrack;
  }

  clearCache(): void {
    this.cachedResponse = null;
  }

  async getLatestSongs(options?: {
    bypassCache?: boolean;
    signal?: AbortSignal;
  }): Promise<LatestSongsResponse> {
    if (
      !options?.bypassCache &&
      this.cachedResponse &&
      this.cachedResponse.expiresAt > Date.now()
    ) {
      return {
        ...this.cachedResponse.data,
        fromCache: true,
      };
    }

    if (!this.inflight || options?.bypassCache) {
      this.inflight = this.fetchAndAssemble(options?.signal).finally(() => {
        this.inflight = null;
      });
    }

    const result = await this.inflight;
    if (result.latestReleases.length > 0 || result.globalCharts.length > 0) {
      this.cachedResponse = {
        expiresAt: Date.now() + this.cacheTtlMs,
        data: result,
      };
    }
    return result;
  }

  private async fetchWithTimeout(
    url: string,
    accept: string,
    timeoutMs: number,
    externalSignal?: AbortSignal,
  ): Promise<Response> {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    return this.fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: accept,
        'User-Agent': 'UnifiedMusic/1.1 (Latest Music Discovery)',
      },
      signal,
    });
  }

  private async fetchAndAssemble(signal?: AbortSignal): Promise<LatestSongsResponse> {
    const referenceSources: ReferenceSourceStatus[] = [];
    const isServerless =
      typeof process !== 'undefined' &&
      Boolean(process.env?.VERCEL || process.env?.AWS_LAMBDA_FUNCTION_NAME);
    const chartTimeoutMs = isServerless ? 4500 : 6500;

    const spotifyPromise = (async () => {
      const res = await this.fetchWithTimeout(
        SPOTIFY_PUBLIC_CHARTS_URL,
        'application/json',
        chartTimeoutMs,
        signal,
      );
      if (!res.ok) throw new Error(`Spotify HTTP ${res.status}`);
      const json = (await res.json()) as SpotifyPublicChartsPayload;
      return parseSpotifyPublicCharts(json);
    })();

    const ytPromises = YOUTUBE_MUSIC_FEEDS.map(async (feed) => {
      const url = `https://www.youtube.com/feeds/videos.xml?playlist_id=${feed.id}`;
      const res = await this.fetchWithTimeout(
        url,
        'application/atom+xml,text/xml',
        chartTimeoutMs,
        signal,
      );
      if (!res.ok) throw new Error(`YouTube RSS HTTP ${res.status}`);
      const xml = await res.text();
      return {
        bucket: feed.bucket,
        tracks: parseYouTubeMusicAtomFeed(xml, feed.bucket, feed.label),
      };
    });

    const [spotifySettled, ...ytSettled] = await Promise.allSettled([
      spotifyPromise,
      ...ytPromises,
    ]);

    const spotifyData =
      spotifySettled.status === 'fulfilled'
        ? spotifySettled.value
        : { tracks: [], albums: [], artists: [], chartDate: null };

    referenceSources.push({
      id: 'spotify',
      name: 'Spotify Charts',
      status: spotifySettled.status === 'fulfilled' && spotifyData.tracks.length > 0 ? 'ok' : 'error',
      trackCount: spotifyData.tracks.length,
      chartDate: spotifyData.chartDate,
    });

    const ytLatestTracks: UnifiedTrack[] = [];
    const ytChartTracks: UnifiedTrack[] = [];
    for (const outcome of ytSettled) {
      if (outcome.status !== 'fulfilled') continue;
      if (outcome.value.bucket === 'latest') {
        ytLatestTracks.push(...outcome.value.tracks);
      } else {
        ytChartTracks.push(...outcome.value.tracks);
      }
    }

    const totalYtTracks = ytLatestTracks.length + ytChartTracks.length;
    referenceSources.push({
      id: 'youtube-music',
      name: 'YouTube Music',
      status: totalYtTracks > 0 ? 'ok' : 'error',
      trackCount: totalYtTracks,
      chartDate: ytLatestTracks[0]?.releaseDate ?? ytChartTracks[0]?.releaseDate ?? null,
    });

    // Cross-match Spotify + YouTube Music chart tracks into unified full-length playable tracks
    const spotifyNewEntries = spotifyData.tracks.filter(
      (t) =>
        t.metadata.chartEntryStatus === 'NEW_ENTRY' ||
        (t.releaseDate && t.releaseDate >= '2026-01-01'),
    );

    const rawLatest = [...ytLatestTracks, ...spotifyNewEntries.slice(0, 10)];
    const rawGlobalCharts = [
      ...spotifyData.tracks.slice(0, 30),
      ...ytChartTracks,
    ];

    const dedupedLatest = deduplicateTracks(rawLatest).items.slice(0, 20);
    const dedupedCharts = deduplicateTracks(rawGlobalCharts).items.slice(0, 25);

    const enrichedLatest = await this.enrichWithFullPlayback(dedupedLatest, 12, signal);
    const enrichedCharts = await this.enrichWithFullPlayback(dedupedCharts, 18, signal);

    return {
      updatedAt: new Date().toISOString(),
      fromCache: false,
      latestReleases: enrichedLatest,
      globalCharts: enrichedCharts,
      trendingAlbums: spotifyData.albums.slice(0, 12),
      trendingArtists: spotifyData.artists.slice(0, 12),
      referenceSources,
    };
  }

  private async enrichWithFullPlayback(
    tracks: readonly UnifiedTrack[],
    maxLookups: number,
    signal?: AbortSignal,
  ): Promise<UnifiedTrack[]> {
    const needsLookupIndices: number[] = [];
    for (let i = 0; i < tracks.length && needsLookupIndices.length < maxLookups; i += 1) {
      const t = tracks[i];
      const isNonYouTubeFull =
        !isYouTubePlaybackSource(t) &&
        !isPreviewPlaybackSource(t) &&
        (t.playbackType === 'direct-audio' || t.playbackType === 'official-embed');
      if (!isNonYouTubeFull) {
        needsLookupIndices.push(i);
      }
    }

    if (needsLookupIndices.length === 0) {
      return [...tracks];
    }

    const updated = [...tracks];
    await Promise.allSettled(
      needsLookupIndices.map(async (idx) => {
        const track = tracks[idx];
        const hasExistingYouTubeEmbed =
          track.providerId === 'youtube' && track.playbackType === 'official-embed';

        // Case 1: Try authorized full-length non-YouTube resolver if configured
        if (this.resolveNonYouTubeTrack) {
          const nonYtMatch = await this.resolveNonYouTubeTrack(track, signal).catch(
            () => null,
          );
          if (
            nonYtMatch &&
            !isYouTubePlaybackSource(nonYtMatch) &&
            !isPreviewPlaybackSource(nonYtMatch)
          ) {
            const alts = [...(track.alternateSources ?? [])];
            if (hasExistingYouTubeEmbed || track.sourceUrl) {
              alts.push(unifiedTrackToAlternateSource(track));
            }
            updated[idx] = mergeMatchingUnifiedTracksSafe(nonYtMatch, track, alts);
            return;
          }
        }

        // Case 2: Keep existing full-length YouTube embed fallback if present
        if (hasExistingYouTubeEmbed) {
          return;
        }

        // Case 3: Chart track has no full-length playback -> resolve full-length YouTube official embed
        const ytFallbackTrack = await findBestYouTubeEmbedForTrack({
          title: track.title,
          artist: track.artist,
          durationSec: track.duration,
          fetchFn: this.fetchFn,
          signal,
        }).catch(() => null);

        if (ytFallbackTrack) {
          const alts = [...(track.alternateSources ?? [])];
          if (track.sourceUrl) {
            alts.push(unifiedTrackToAlternateSource(track));
          }
          const ytWithMeta: UnifiedTrack = {
            ...ytFallbackTrack,
            album: track.album ?? ytFallbackTrack.album,
            artworkUrl: track.artworkUrl ?? ytFallbackTrack.artworkUrl,
            duration: ytFallbackTrack.duration ?? track.duration,
            releaseDate: track.releaseDate ?? ytFallbackTrack.releaseDate,
            genre: track.genre ?? ytFallbackTrack.genre,
          };
          updated[idx] = mergeMatchingUnifiedTracksSafe(ytWithMeta, track, alts);
        }
      }),
    );

    return updated;
  }
}

function mergeMatchingUnifiedTracksSafe(
  primaryPlayable: UnifiedTrack,
  chartSource: UnifiedTrack,
  alternates: readonly import('../core/types').TrackAlternateSource[],
): UnifiedTrack {
  const withCharts = mergeChartMetadata(primaryPlayable, chartSource);
  const canonicalId = computeCanonicalTrackId({
    id: withCharts.id,
    title: withCharts.title,
    artist: withCharts.artist,
    album: withCharts.album,
    duration: withCharts.duration,
  });

  const uniqueAlts = new Map<string, import('../core/types').TrackAlternateSource>();
  for (const alt of alternates) {
    if (alt.id !== withCharts.id && !uniqueAlts.has(alt.id)) {
      uniqueAlts.set(alt.id, alt);
    }
  }

  return {
    ...withCharts,
    canonicalId,
    alternateSources: Array.from(uniqueAlts.values()),
  };
}
