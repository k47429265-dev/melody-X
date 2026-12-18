import {
  buildOfficialYouTubeEmbedUrl,
  extractValidYouTubeVideoId,
} from '../../../playback/MediaUrlValidator.ts';
import {
  cleanDisplayTitle,
  extractRecordingVariantSignature,
  normalizeArtistForIdentity,
  normalizeTitleForIdentity,
} from '../../core/CanonicalTrackIdentity.ts';
import {
  cleanText,
  normalizeTrack,
  parseFlexibleDuration,
} from '../../core/MusicNormalizer.ts';
import { buildProviderRestrictedRights } from '../../core/RightsMetadata.ts';
import type { UnifiedTrack } from '../../core/types.ts';

export interface YouTubePublicVideoCandidate {
  readonly videoId: string;
  readonly rawTitle: string;
  readonly title: string;
  readonly artist: string;
  readonly channelName: string;
  readonly durationSec: number | null;
  readonly artworkUrl: string | null;
  readonly sourceUrl: string;
  readonly embedUrl: string;
  readonly isOfficialOrTopic: boolean;
}

const YOUTUBE_RESULTS_URL = 'https://www.youtube.com/results';
const YOUTUBE_OEMBED_URL = 'https://www.youtube.com/oembed';

const VIDEO_NOISE_PATTERNS =
  /\s*[\(\[]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyric\s+video|lyrics|visualizer|performance\s+video|hd|hq|4k|full\s+song|full\s+audio)\s*[\)\]]/gi;

const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface RawYtTextRun {
  readonly text?: string;
}

interface RawYtVideoRenderer {
  readonly videoId?: string;
  readonly title?: {
    readonly simpleText?: string;
    readonly runs?: readonly RawYtTextRun[];
  };
  readonly ownerText?: {
    readonly simpleText?: string;
    readonly runs?: readonly RawYtTextRun[];
  };
  readonly longBylineText?: {
    readonly runs?: readonly RawYtTextRun[];
  };
  readonly lengthText?: {
    readonly simpleText?: string;
  };
  readonly thumbnail?: {
    readonly thumbnails?: ReadonlyArray<{ readonly url?: string }>;
  };
}

function readYtText(field?: {
  readonly simpleText?: string;
  readonly runs?: readonly RawYtTextRun[];
}): string {
  if (!field) return '';
  if (typeof field.simpleText === 'string' && field.simpleText.trim()) {
    return field.simpleText.trim();
  }
  if (Array.isArray(field.runs)) {
    return field.runs
      .map((r) => (typeof r.text === 'string' ? r.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function collectVideoRenderers(
  node: unknown,
  out: RawYtVideoRenderer[],
  depth = 0,
): void {
  if (!node || typeof node !== 'object' || depth > 14 || out.length >= 40) return;

  if (Array.isArray(node)) {
    for (const item of node) {
      collectVideoRenderers(item, out, depth + 1);
      if (out.length >= 40) break;
    }
    return;
  }

  const record = node as Record<string, unknown>;
  if (record.videoRenderer && typeof record.videoRenderer === 'object') {
    out.push(record.videoRenderer as RawYtVideoRenderer);
    return;
  }

  for (const val of Object.values(record)) {
    if (val && typeof val === 'object') {
      collectVideoRenderers(val, out, depth + 1);
      if (out.length >= 40) break;
    }
  }
}

function splitArtistAndTitle(
  rawTitle: string,
  channelName: string,
): { title: string; artist: string } {
  const cleanChannel = channelName
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\bVEVO$/i, '')
    .trim();

  let title = rawTitle.replace(VIDEO_NOISE_PATTERNS, '').trim();
  let artist = cleanChannel || 'YouTube Creator';

  const dashMatch = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const right = dashMatch[2].trim();
    if (left.length >= 2 && left.length <= 64 && right.length >= 2) {
      artist = left;
      title = right;
    }
  }

  return {
    title: cleanDisplayTitle(title) || cleanText(rawTitle, 'Untitled Track'),
    artist: cleanText(artist, 'YouTube Creator'),
  };
}

export function extractYouTubePublicCandidatesFromHtml(
  html: string,
  limit = 12,
): YouTubePublicVideoCandidate[] {
  const patterns = [
    /var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/,
    /window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});/,
  ];

  let parsedData: unknown = null;
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) {
      try {
        parsedData = JSON.parse(match[1]);
        break;
      } catch {
        // Try next pattern
      }
    }
  }

  if (!parsedData) return [];

  const renderers: RawYtVideoRenderer[] = [];
  collectVideoRenderers(parsedData, renderers);

  const candidates: YouTubePublicVideoCandidate[] = [];
  const seenIds = new Set<string>();

  for (const renderer of renderers) {
    const videoId = extractValidYouTubeVideoId(renderer.videoId);
    if (!videoId || seenIds.has(videoId)) continue;

    const lengthStr = renderer.lengthText?.simpleText?.trim();
    // Skip Shorts / livestreams without finite length or ultra-short clips (< 45s)
    const durationSec = lengthStr ? parseFlexibleDuration(lengthStr) : null;
    if (durationSec !== null && durationSec < 45) continue;

    const rawTitle = readYtText(renderer.title);
    if (!rawTitle) continue;

    const channelName =
      readYtText(renderer.ownerText) || readYtText(renderer.longBylineText);
    const parsedMeta = splitArtistAndTitle(rawTitle, channelName);
    const embedUrl = buildOfficialYouTubeEmbedUrl(videoId);
    if (!embedUrl) continue;

    const thumbs = renderer.thumbnail?.thumbnails ?? [];
    const bestThumb = thumbs[thumbs.length - 1]?.url ?? thumbs[0]?.url ?? null;
    const isOfficialOrTopic =
      /-\s*Topic$/i.test(channelName) ||
      /\bVEVO\b/i.test(channelName) ||
      /\bofficial\s+(?:audio|lyric\s+video|music\s+video)\b/i.test(rawTitle) ||
      normalizeArtistForIdentity(channelName).primary ===
        normalizeArtistForIdentity(parsedMeta.artist).primary;

    seenIds.add(videoId);
    candidates.push({
      videoId,
      rawTitle,
      title: parsedMeta.title,
      artist: parsedMeta.artist,
      channelName,
      durationSec,
      artworkUrl:
        bestThumb?.startsWith('https://')
          ? bestThumb
          : `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
      sourceUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      embedUrl,
      isOfficialOrTopic,
    });

    if (candidates.length >= limit) break;
  }

  return candidates;
}

export function mapPublicVideoToUnifiedTrack(
  candidate: YouTubePublicVideoCandidate,
): UnifiedTrack {
  const rights = buildProviderRestrictedRights({
    providerName: 'YouTube',
    playbackPermission: 'official-embed-only',
    licenseName: 'Official YouTube IFrame Embed (Full-Length)',
    licenseUrl: 'https://www.youtube.com/t/terms',
    attributionText: `${candidate.title} — ${candidate.artist}`,
    notice: 'Full-length playback delivered via the official YouTube embedded player.',
  });

  return normalizeTrack({
    providerId: 'youtube',
    providerTrackId: candidate.videoId,
    title: candidate.title,
    artist: candidate.artist,
    artistId: null,
    album: null,
    albumId: null,
    artworkUrl: candidate.artworkUrl,
    duration: candidate.durationSec,
    releaseDate: null,
    genre: null,
    sourceUrl: candidate.sourceUrl,
    playbackType: 'official-embed',
    availability: 'available',
    explicit: false,
    rights,
    metadata: {
      videoId: candidate.videoId,
      embedUrl: candidate.embedUrl,
      channelTitle: candidate.channelName || candidate.artist,
      rawVideoTitle: candidate.rawTitle,
      isFullLength: true,
    },
  });
}

export async function searchYouTubePublicVideos(params: {
  query: string;
  limit?: number;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<YouTubePublicVideoCandidate[]> {
  const cleanQuery = params.query.trim();
  if (!cleanQuery) return [];

  const fetchFn = params.fetchFn ?? fetch;
  const url = new URL(YOUTUBE_RESULTS_URL);
  url.searchParams.set('search_query', cleanQuery);
  // sp=EgIQAQ== filters results strictly to Video items
  url.searchParams.set('sp', 'EgIQAQ==');

  const response = await fetchFn(url.toString(), {
    method: 'GET',
    headers: {
      'User-Agent': DESKTOP_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: params.signal,
  });

  if (!response.ok) {
    return [];
  }

  const html = await response.text();
  return extractYouTubePublicCandidatesFromHtml(html, params.limit ?? 12);
}

export async function checkYouTubeVideoEmbeddable(
  videoId: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const res = await fetchFn(
      `${YOUTUBE_OEMBED_URL}?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`,
      )}&format=json`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      },
    );
    return res.ok;
  } catch {
    return true;
  }
}

function scoreCandidateForTrackMatch(
  candidate: YouTubePublicVideoCandidate,
  target: {
    title: string;
    artist: string;
    durationSec?: number | null;
  },
): number {
  const targetTitle = normalizeTitleForIdentity(target.title);
  const targetArtist = normalizeArtistForIdentity(target.artist);
  const candTitle = normalizeTitleForIdentity(candidate.title);
  const candRawTitle = normalizeTitleForIdentity(candidate.rawTitle);
  const candArtist = normalizeArtistForIdentity(candidate.artist);
  const candChannel = normalizeArtistForIdentity(candidate.channelName);

  if (!candTitle || !targetTitle) return -100;

  let score = 0;

  // Title matching
  if (candTitle === targetTitle) {
    score += 200;
  } else if (
    candTitle.includes(targetTitle) ||
    candRawTitle.includes(targetTitle)
  ) {
    score += 120;
  } else {
    const targetWords = targetTitle.split(' ').filter((w) => w.length > 1);
    const hits = targetWords.filter((w) => candRawTitle.includes(w)).length;
    if (targetWords.length > 0 && hits === targetWords.length) {
      score += 90;
    } else if (hits > 0) {
      score += hits * 20;
    } else {
      return -100;
    }
  }

  // Artist matching
  if (targetArtist.primary) {
    const artistMatched =
      candArtist.primary === targetArtist.primary ||
      candChannel.primary === targetArtist.primary ||
      candRawTitle.includes(targetArtist.primary) ||
      candArtist.full.includes(targetArtist.primary);
    if (artistMatched) {
      score += 120;
    } else {
      score -= 80;
    }
  }

  // Variant matching (avoid accidentally replacing studio song with remix/cover/live)
  const targetVariant = extractRecordingVariantSignature({ title: target.title });
  const candVariant = extractRecordingVariantSignature({ title: candidate.rawTitle });
  if (targetVariant !== candVariant) {
    score -= 90;
  }

  // Prefer embed-friendly official audio / lyric / Topic uploads over restricted music videos
  if (/\b(?:official\s+audio|official\s+lyric|lyric\s+video|audio)\b/i.test(candidate.rawTitle)) {
    score += 45;
  }
  if (/-\s*Topic$/i.test(candidate.channelName)) {
    score += 40;
  }
  if (candidate.isOfficialOrTopic) {
    score += 25;
  }
  if (/\b(?:reaction|tutorial|piano\s+lesson|8d\s+audio|slowed|reverb|nightcore|karaoke)\b/i.test(candidate.rawTitle)) {
    score -= 140;
  }

  // Duration closeness check (filters out shorts/loops/hour mixes)
  if (target.durationSec && target.durationSec > 35 && candidate.durationSec) {
    const diff = Math.abs(candidate.durationSec - target.durationSec);
    if (diff <= 8) score += 50;
    else if (diff <= 20) score += 25;
    else if (diff > 60) score -= 80;
  }

  if (candidate.durationSec && candidate.durationSec > 900) {
    score -= 120;
  }

  return score;
}

/**
 * Resolves a verified full-length official YouTube IFrame Embed track
 * matching a given song title & artist (zero-key, zero audio extraction).
 */
export async function findBestYouTubeEmbedForTrack(params: {
  title: string;
  artist: string;
  durationSec?: number | null;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}): Promise<UnifiedTrack | null> {
  const cleanTitle = cleanDisplayTitle(params.title);
  const cleanArtist = normalizeArtistForIdentity(params.artist).primary || params.artist.trim();
  if (!cleanTitle || !cleanArtist) return null;

  const query = `${cleanArtist} ${cleanTitle} audio`;
  let candidates = await searchYouTubePublicVideos({
    query,
    limit: 8,
    fetchFn: params.fetchFn,
    signal: params.signal,
  });

  if (candidates.length === 0) {
    candidates = await searchYouTubePublicVideos({
      query: `${cleanArtist} ${cleanTitle}`,
      limit: 8,
      fetchFn: params.fetchFn,
      signal: params.signal,
    });
  }

  if (candidates.length === 0) return null;

  const ranked = candidates
    .map((candidate) => ({
      candidate,
      score: scoreCandidateForTrackMatch(candidate, {
        title: cleanTitle,
        artist: params.artist,
        durationSec: params.durationSec,
      }),
    }))
    .filter((entry) => entry.score >= 150)
    .sort((a, b) => b.score - a.score);

  for (const entry of ranked.slice(0, 3)) {
    const embeddable = await checkYouTubeVideoEmbeddable(
      entry.candidate.videoId,
      params.fetchFn,
      params.signal,
    );
    if (embeddable) {
      return mapPublicVideoToUnifiedTrack(entry.candidate);
    }
  }

  return ranked[0] ? mapPublicVideoToUnifiedTrack(ranked[0].candidate) : null;
}
