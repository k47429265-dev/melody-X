import { sanitizeSafeImageUrl } from '../../../playback/MediaUrlValidator.ts';
import { cleanDisplayTitle } from '../../core/CanonicalTrackIdentity.ts';
import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import { cleanText, parseIsoDuration } from '../../core/MusicNormalizer.ts';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const SAFE_YOUTUBE_PLAYLIST_ID = /^[A-Za-z0-9_-]{2,80}$/;

export interface NormalizedYouTubePlaylistSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly artworkUrl: string | null;
  readonly ownerName: string;
  readonly trackCount: number;
  readonly privacyStatus: 'public' | 'unlisted' | 'private' | 'unknown';
  readonly externalUrl: string;
}

export interface NormalizedYouTubePlaylistPage {
  readonly playlists: readonly NormalizedYouTubePlaylistSummary[];
  readonly nextPageToken: string | null;
  readonly totalResults: number | null;
}

export interface NormalizedYouTubePlaylistItem {
  readonly videoId: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSec: number | null;
  readonly artworkUrl: string | null;
  readonly availability: 'available' | 'unavailable';
  readonly unavailableReason: string | null;
}

export interface NormalizedYouTubePlaylistItemsPage {
  readonly playlistId: string;
  readonly items: readonly NormalizedYouTubePlaylistItem[];
  readonly nextPageToken: string | null;
  readonly totalResults: number | null;
  readonly unavailableCount: number;
}

interface RawThumbnails {
  maxres?: { url?: string };
  standard?: { url?: string };
  high?: { url?: string };
  medium?: { url?: string };
  default?: { url?: string };
}

interface RawYouTubePlaylistsResponse {
  nextPageToken?: string;
  pageInfo?: { totalResults?: number };
  items?: Array<{
    id?: string;
    snippet?: {
      title?: string;
      description?: string;
      channelTitle?: string;
      thumbnails?: RawThumbnails;
    };
    contentDetails?: {
      itemCount?: number;
    };
    status?: {
      privacyStatus?: string;
    };
  }>;
}

interface RawYouTubePlaylistItemsResponse {
  nextPageToken?: string;
  pageInfo?: { totalResults?: number };
  items?: Array<{
    snippet?: {
      title?: string;
      videoOwnerChannelTitle?: string;
      channelTitle?: string;
      thumbnails?: RawThumbnails;
      resourceId?: { videoId?: string };
    };
    contentDetails?: {
      videoId?: string;
    };
    status?: {
      privacyStatus?: string;
    };
  }>;
}

interface RawYouTubeVideosResponse {
  items?: Array<{
    id?: string;
    contentDetails?: {
      duration?: string;
    };
    status?: {
      privacyStatus?: string;
      embeddable?: boolean;
      uploadStatus?: string;
    };
  }>;
}

function pickBestThumbnail(thumbs?: RawThumbnails): string | null {
  if (!thumbs) return null;
  const candidates = [
    thumbs.high?.url,
    thumbs.medium?.url,
    thumbs.standard?.url,
    thumbs.maxres?.url,
    thumbs.default?.url,
  ];
  for (const url of candidates) {
    const safe = sanitizeSafeImageUrl(url);
    if (safe) return safe;
  }
  return null;
}

export function isValidYouTubePlaylistId(id: string): boolean {
  return SAFE_YOUTUBE_PLAYLIST_ID.test(id.trim());
}

/**
 * Parses music artist and song title from typical YouTube video titles
 * (e.g., "Artist - Song (Official Video)", or "- Topic" auto-generated tracks).
 */
export function parseYouTubeMusicTitleAndArtist(
  rawTitle: string,
  channelTitle?: string | null,
): { title: string; artist: string } {
  const cleanedChannel = cleanText(channelTitle, '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\bVEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .trim();

  const cleanedTitle = cleanDisplayTitle(cleanText(rawTitle, 'Untitled Video'));
  const sepMatch = /^(.{2,80}?)\s+[–—-]\s+(.{2,140})$/.exec(cleanedTitle);

  if (sepMatch) {
    const maybeArtist = sepMatch[1].trim();
    const maybeTitle = cleanDisplayTitle(sepMatch[2].trim());
    if (maybeArtist && maybeTitle) {
      return {
        artist: maybeArtist,
        title: maybeTitle,
      };
    }
  }

  return {
    title: cleanedTitle,
    artist: cleanedChannel || 'Unknown Artist',
  };
}

/**
 * Fetches authenticated user's accessible YouTube playlists via the official
 * YouTube Data API v3 (`youtube.readonly`). Never scrapes or uses private APIs.
 */
export async function fetchUserYouTubePlaylistsPage(params: {
  accessToken: string;
  pageToken?: string;
  maxResults?: number;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<NormalizedYouTubePlaylistPage> {
  const fetchFn = params.fetchFn ?? fetch;
  const maxResults = Math.min(Math.max(Math.floor(params.maxResults ?? 50), 1), 50);
  const url = new URL(`${YOUTUBE_API_BASE}/playlists`);
  url.searchParams.set('part', 'snippet,contentDetails,status');
  url.searchParams.set('mine', 'true');
  url.searchParams.set('maxResults', String(maxResults));
  if (params.pageToken) {
    url.searchParams.set('pageToken', params.pageToken);
  }

  const response = await fetchFn(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    },
    signal: params.signal,
  });

  if (!response.ok) {
    throw classifyHttpStatus(
      response.status,
      'youtube',
      'YouTube Data API',
      response.headers.get('Retry-After'),
    );
  }

  const data = (await response.json()) as RawYouTubePlaylistsResponse;
  const playlists: NormalizedYouTubePlaylistSummary[] = [];

  for (const item of data.items ?? []) {
    const id = item.id?.trim();
    if (!id || !isValidYouTubePlaylistId(id)) continue;
    const rawPrivacy = (item.status?.privacyStatus || '').toLowerCase();
    const privacyStatus: NormalizedYouTubePlaylistSummary['privacyStatus'] =
      rawPrivacy === 'public' || rawPrivacy === 'unlisted' || rawPrivacy === 'private'
        ? rawPrivacy
        : 'unknown';

    playlists.push({
      id,
      name: cleanText(item.snippet?.title, 'Untitled YouTube Playlist'),
      description: item.snippet?.description ? cleanText(item.snippet.description) : null,
      artworkUrl: pickBestThumbnail(item.snippet?.thumbnails),
      ownerName: cleanText(item.snippet?.channelTitle, 'YouTube Account'),
      trackCount: Math.max(0, Math.floor(item.contentDetails?.itemCount ?? 0)),
      privacyStatus,
      externalUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`,
    });
  }

  return {
    playlists,
    nextPageToken: data.nextPageToken ?? null,
    totalResults:
      typeof data.pageInfo?.totalResults === 'number'
        ? data.pageInfo.totalResults
        : null,
  };
}

/**
 * Fetches one page of playlist items and enriches available videos with ISO
 * durations and availability status via batched `videos.list`.
 */
export async function fetchYouTubePlaylistItemsPage(params: {
  accessToken: string;
  playlistId: string;
  pageToken?: string;
  maxResults?: number;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<NormalizedYouTubePlaylistItemsPage> {
  const cleanPlaylistId = params.playlistId.trim();
  if (!isValidYouTubePlaylistId(cleanPlaylistId)) {
    throw new MusicEngineError({
      code: 'INVALID_QUERY',
      message: 'Invalid YouTube Playlist ID.',
      providerId: 'youtube',
    });
  }

  const fetchFn = params.fetchFn ?? fetch;
  const maxResults = Math.min(Math.max(Math.floor(params.maxResults ?? 50), 1), 50);
  const itemsUrl = new URL(`${YOUTUBE_API_BASE}/playlistItems`);
  itemsUrl.searchParams.set('part', 'snippet,contentDetails,status');
  itemsUrl.searchParams.set('playlistId', cleanPlaylistId);
  itemsUrl.searchParams.set('maxResults', String(maxResults));
  if (params.pageToken) {
    itemsUrl.searchParams.set('pageToken', params.pageToken);
  }

  const response = await fetchFn(itemsUrl.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    },
    signal: params.signal,
  });

  if (!response.ok) {
    throw classifyHttpStatus(
      response.status,
      'youtube',
      'YouTube Data API',
      response.headers.get('Retry-After'),
    );
  }

  const raw = (await response.json()) as RawYouTubePlaylistItemsResponse;
  const rawItems = raw.items ?? [];

  const candidateVideoIds = Array.from(
    new Set(
      rawItems
        .map((item) => item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? '')
        .map((id) => id.trim())
        .filter((id) => /^[A-Za-z0-9_-]{6,20}$/.test(id)),
    ),
  );

  // Batch videos.list lookup (up to 50 IDs in one quota-cheap call)
  const durationMap = new Map<string, number | null>();
  const videoStatusMap = new Map<string, { privacy?: string; uploadStatus?: string }>();
  if (candidateVideoIds.length > 0) {
    try {
      const videosUrl = new URL(`${YOUTUBE_API_BASE}/videos`);
      videosUrl.searchParams.set('part', 'contentDetails,status');
      videosUrl.searchParams.set('id', candidateVideoIds.slice(0, 50).join(','));
      const vidResp = await fetchFn(videosUrl.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          Accept: 'application/json',
        },
        signal: params.signal,
      });
      if (vidResp.ok) {
        const vidData = (await vidResp.json()) as RawYouTubeVideosResponse;
        for (const vid of vidData.items ?? []) {
          if (!vid.id) continue;
          const parsedDur = vid.contentDetails?.duration
            ? parseIsoDuration(vid.contentDetails.duration)
            : null;
          durationMap.set(vid.id, parsedDur);
          videoStatusMap.set(vid.id, {
            privacy: vid.status?.privacyStatus,
            uploadStatus: vid.status?.uploadStatus,
          });
        }
      }
    } catch {
      // Non-fatal: continue with playlistItem metadata without durations
    }
  }

  const items: NormalizedYouTubePlaylistItem[] = [];
  let unavailableCount = 0;

  for (const entry of rawItems) {
    const videoId = (
      entry.contentDetails?.videoId ??
      entry.snippet?.resourceId?.videoId ??
      ''
    ).trim();
    const rawTitle = entry.snippet?.title?.trim() ?? '';
    const itemPrivacy = (entry.status?.privacyStatus || '').toLowerCase();
    const videoMeta = videoId ? videoStatusMap.get(videoId) : undefined;
    const isDeletedOrPrivate =
      !videoId ||
      rawTitle === 'Deleted video' ||
      rawTitle === 'Private video' ||
      itemPrivacy === 'private' ||
      itemPrivacy === 'privacyStatusUnspecified' ||
      videoMeta?.uploadStatus === 'rejected' ||
      videoMeta?.uploadStatus === 'deleted';

    if (isDeletedOrPrivate) {
      unavailableCount += 1;
      items.push({
        videoId: videoId || `unavailable-${items.length}`,
        title: rawTitle || 'Unavailable video',
        artist: cleanText(entry.snippet?.videoOwnerChannelTitle, 'YouTube'),
        album: null,
        durationSec: null,
        artworkUrl: null,
        availability: 'unavailable',
        unavailableReason:
          rawTitle === 'Private video' || itemPrivacy === 'private'
            ? 'Private YouTube video cannot be accessed.'
            : 'Deleted or unavailable YouTube video.',
      });
      continue;
    }

    const parsed = parseYouTubeMusicTitleAndArtist(
      rawTitle,
      entry.snippet?.videoOwnerChannelTitle ?? entry.snippet?.channelTitle,
    );

    items.push({
      videoId,
      title: parsed.title,
      artist: parsed.artist,
      album: null,
      durationSec: durationMap.get(videoId) ?? null,
      artworkUrl: pickBestThumbnail(entry.snippet?.thumbnails),
      availability: 'available',
      unavailableReason: null,
    });
  }

  return {
    playlistId: cleanPlaylistId,
    items,
    nextPageToken: raw.nextPageToken ?? null,
    totalResults:
      typeof raw.pageInfo?.totalResults === 'number'
        ? raw.pageInfo.totalResults
        : null,
    unavailableCount,
  };
}
