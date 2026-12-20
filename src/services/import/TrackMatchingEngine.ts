import {
  extractNormalizedIsrc,
  extractRecordingVariantSignature,
  isPreviewPlaybackSource,
  normalizeAlbumForIdentity,
  normalizeArtistForIdentity,
  normalizeTitleForIdentity,
  scorePlaybackSourcePriority,
} from '../music/core/CanonicalTrackIdentity.ts';
import type { MusicEngine } from '../music/core/MusicEngine.ts';
import type { MusicProviderId, UnifiedTrack } from '../music/core/types.ts';

export type ImportTrackMatchStatus =
  | 'matched'
  | 'unmatched'
  | 'duplicate'
  | 'needs_review';

export interface ImportTrackInput {
  readonly source: 'spotify' | 'youtube';
  readonly sourceTrackId: string;
  readonly position: number;
  readonly title: string;
  readonly artist: string;
  readonly album?: string | null;
  readonly durationSec?: number | null;
  readonly isrc?: string | null;
  readonly artworkUrl?: string | null;
}

export interface TrackMatchScore {
  readonly confidence: number;
  readonly status: Exclude<ImportTrackMatchStatus, 'duplicate'>;
  readonly reason: string;
}

export interface ImportTrackMatchResult {
  readonly position: number;
  readonly source: 'spotify' | 'youtube';
  readonly sourceTrackId: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSec: number | null;
  readonly isrc: string | null;
  readonly artworkUrl: string | null;
  readonly status: ImportTrackMatchStatus;
  readonly confidence: number;
  readonly reason: string;
  readonly matchedTrack: UnifiedTrack | null;
}

const NON_YOUTUBE_MATCH_PROVIDERS: readonly MusicProviderId[] = [
  'jiosaavn',
  'audius',
  'jamendo',
  'archive',
  'openverse',
  'wikimedia',
  'ccmixter',
];

const YOUTUBE_FALLBACK_PROVIDERS: readonly MusicProviderId[] = ['youtube'];

function tokenize(value: string): string[] {
  return value
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function tokenJaccard(a: string, b: string): number {
  const setA = new Set(tokenize(a));
  const setB = new Set(tokenize(b));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * Pure deterministic scoring between an imported playlist track and a Melody X candidate.
 * Strict against false positives: rejects unrelated artists, incompatible recording
 * variants (e.g., live vs studio), and 30-second preview clips.
 */
export function scoreImportCandidateMatch(
  target: ImportTrackInput,
  candidate: UnifiedTrack,
): TrackMatchScore {
  // Never match 30s preview clips or Spotify metadata-only entries as playable targets
  if (candidate.providerId === 'spotify') {
    return {
      confidence: 0,
      status: 'unmatched',
      reason: 'Spotify metadata entries are not direct Melody X audio streams.',
    };
  }
  if (isPreviewPlaybackSource(candidate)) {
    return {
      confidence: 0,
      status: 'unmatched',
      reason: 'Excluded short preview clip.',
    };
  }
  if (candidate.availability !== 'available') {
    return {
      confidence: 0,
      status: 'unmatched',
      reason: 'Candidate is not currently available for playback.',
    };
  }

  // 1. Exact ISRC match is authoritative
  const targetIsrc = extractNormalizedIsrc(target.isrc);
  const candIsrc = extractNormalizedIsrc(candidate.isrc ?? candidate.metadata);
  if (targetIsrc && candIsrc) {
    if (targetIsrc === candIsrc) {
      return {
        confidence: 1.0,
        status: 'matched',
        reason: 'Matched exact ISRC recording identifier.',
      };
    }
    return {
      confidence: 0.1,
      status: 'unmatched',
      reason: 'ISRC identifier mismatch.',
    };
  }

  // 2. Title similarity
  const targetTitle = normalizeTitleForIdentity(target.title);
  const candTitle = normalizeTitleForIdentity(candidate.title);
  if (!targetTitle || !candTitle) {
    return {
      confidence: 0,
      status: 'unmatched',
      reason: 'Missing track title for reliable matching.',
    };
  }

  let titleScore = 0;
  if (targetTitle === candTitle) {
    titleScore = 1.0;
  } else {
    const jaccard = tokenJaccard(targetTitle, candTitle);
    const contains =
      targetTitle.length >= 4 &&
      candTitle.length >= 4 &&
      (candTitle.includes(targetTitle) || targetTitle.includes(candTitle));
    titleScore = contains ? Math.max(jaccard, 0.78) : jaccard;
  }

  if (titleScore < 0.55) {
    return {
      confidence: Math.round(titleScore * 30) / 100,
      status: 'unmatched',
      reason: 'Track title does not sufficiently match.',
    };
  }

  // 3. Artist verification (never blindly match by title alone)
  const targetArtist = normalizeArtistForIdentity(target.artist);
  const candArtist = normalizeArtistForIdentity(candidate.artist);
  const targetHasKnownArtist =
    Boolean(targetArtist.primary) && targetArtist.primary !== 'unknown artist';
  const candHasKnownArtist =
    Boolean(candArtist.primary) && candArtist.primary !== 'unknown artist';

  let artistScore = 0;
  if (targetHasKnownArtist && candHasKnownArtist) {
    if (targetArtist.full === candArtist.full) {
      artistScore = 1.0;
    } else if (targetArtist.primary === candArtist.primary) {
      artistScore = 0.94;
    } else if (
      candArtist.tokens.some((t) => t.length > 1 && targetArtist.tokens.includes(t))
    ) {
      artistScore = 0.8;
    } else {
      const artistJaccard = tokenJaccard(targetArtist.full, candArtist.full);
      artistScore = artistJaccard;
    }
  } else if (
    targetHasKnownArtist &&
    candTitle.includes(targetArtist.primary) &&
    targetArtist.primary.length >= 3
  ) {
    // Handle YouTube-style video titles containing the artist name
    artistScore = 0.7;
  }

  if (targetHasKnownArtist && artistScore < 0.45) {
    return {
      confidence: Math.round(titleScore * 40) / 100,
      status: 'unmatched',
      reason: 'Artist does not match the imported track.',
    };
  }

  // 4. Recording variant verification (live, remix, acoustic, cover, instrumental)
  const targetVariant = extractRecordingVariantSignature({
    title: target.title,
    album: target.album,
  });
  const candVariant = extractRecordingVariantSignature({
    title: candidate.title,
    album: candidate.album,
    metadata: candidate.metadata,
  });
  const variantPenalty = targetVariant !== candVariant ? 0.32 : 0;

  // 5. Duration agreement
  const targetDur =
    typeof target.durationSec === 'number' &&
    Number.isFinite(target.durationSec) &&
    target.durationSec > 0
      ? Math.round(target.durationSec)
      : null;
  const candDur =
    typeof candidate.duration === 'number' &&
    Number.isFinite(candidate.duration) &&
    candidate.duration > 0
      ? Math.round(candidate.duration)
      : null;

  let durationScore = 0.7; // Neutral when one duration is unavailable
  let durationReason = '';
  if (targetDur !== null && candDur !== null) {
    const diff = Math.abs(targetDur - candDur);
    if (diff <= 5) {
      durationScore = 1.0;
    } else if (diff <= 12) {
      durationScore = 0.88;
    } else if (diff <= 25) {
      durationScore = 0.55;
      durationReason = `Duration differs by ${diff}s.`;
    } else {
      durationScore = 0.15;
      durationReason = `Duration differs substantially (${diff}s).`;
    }
  }

  // 6. Optional album bonus
  const targetAlbum = normalizeAlbumForIdentity(target.album);
  const candAlbum = normalizeAlbumForIdentity(candidate.album);
  const albumBonus = targetAlbum && candAlbum && targetAlbum === candAlbum ? 0.06 : 0;

  const weighted =
    titleScore * 0.44 +
    (targetHasKnownArtist ? artistScore : 0.6) * 0.36 +
    durationScore * 0.2 +
    albumBonus -
    variantPenalty;

  const confidence = Math.max(0, Math.min(0.99, Math.round(weighted * 100) / 100));

  if (variantPenalty > 0) {
    return {
      confidence,
      status: confidence >= 0.5 ? 'needs_review' : 'unmatched',
      reason: `Recording variant differs (${targetVariant || 'studio'} vs ${candVariant || 'studio'}).`,
    };
  }

  if (confidence >= 0.8 && (!targetHasKnownArtist || artistScore >= 0.7)) {
    return {
      confidence,
      status: 'matched',
      reason:
        durationReason ||
        (albumBonus > 0
          ? 'Matched title, artist, album, and duration.'
          : 'Matched title, artist, and duration.'),
    };
  }

  if (confidence >= 0.55) {
    return {
      confidence,
      status: 'needs_review',
      reason: durationReason || 'Partial match — please review before relying on this version.',
    };
  }

  return {
    confidence,
    status: 'unmatched',
    reason: durationReason || 'No confident match found across Melody X providers.',
  };
}

function buildSearchQuery(track: ImportTrackInput): string {
  const cleanTitle = track.title.replace(/[\(\[][^\)\]]{0,40}[\)\]]/g, ' ').trim();
  const cleanArtist =
    track.artist && track.artist.toLowerCase() !== 'unknown artist'
      ? track.artist.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim()
      : '';
  return `${cleanArtist} ${cleanTitle || track.title}`.trim().slice(0, 140);
}

/**
 * Matches a single imported track against Melody X providers following the
 * Non-YouTube-First policy (direct-audio sources first, YouTube only as fallback).
 */
export async function matchImportedTrack(params: {
  engine: MusicEngine;
  track: ImportTrackInput;
  allowYouTubeFallback?: boolean;
  signal?: AbortSignal;
}): Promise<ImportTrackMatchResult> {
  const query = buildSearchQuery(params.track);
  const baseResult: Omit<
    ImportTrackMatchResult,
    'status' | 'confidence' | 'reason' | 'matchedTrack'
  > = {
    position: params.track.position,
    source: params.track.source,
    sourceTrackId: params.track.sourceTrackId,
    title: params.track.title,
    artist: params.track.artist,
    album: params.track.album ?? null,
    durationSec: params.track.durationSec ?? null,
    isrc: params.track.isrc ?? null,
    artworkUrl: params.track.artworkUrl ?? null,
  };

  if (!query) {
    return {
      ...baseResult,
      status: 'unmatched',
      confidence: 0,
      reason: 'Missing title and artist metadata.',
      matchedTrack: null,
    };
  }

  const pickBest = (
    candidates: readonly UnifiedTrack[],
  ): { track: UnifiedTrack; score: TrackMatchScore } | null => {
    let best: { track: UnifiedTrack; score: TrackMatchScore; priority: number } | null = null;
    for (const candidate of candidates) {
      const score = scoreImportCandidateMatch(params.track, candidate);
      if (score.status === 'unmatched') continue;
      const priority = scorePlaybackSourcePriority(candidate);
      if (
        !best ||
        score.confidence > best.score.confidence + 0.03 ||
        (Math.abs(score.confidence - best.score.confidence) <= 0.03 &&
          priority > best.priority)
      ) {
        best = { track: candidate, score, priority };
      }
    }
    return best ? { track: best.track, score: best.score } : null;
  };

  // Stage 1: Authorized non-YouTube providers first
  let bestNonYouTube: { track: UnifiedTrack; score: TrackMatchScore } | null = null;
  try {
    const nonYtResponse = await params.engine.search({
      query,
      types: ['track'],
      providers: NON_YOUTUBE_MATCH_PROVIDERS,
      limit: 6,
      page: 1,
      sort: 'relevance',
      signal: params.signal,
    });
    bestNonYouTube = pickBest(nonYtResponse.tracks);
  } catch {
    // Continue to fallback stage if non-YouTube search fails
  }

  if (bestNonYouTube && bestNonYouTube.score.status === 'matched') {
    return {
      ...baseResult,
      status: 'matched',
      confidence: bestNonYouTube.score.confidence,
      reason: bestNonYouTube.score.reason,
      matchedTrack: bestNonYouTube.track,
    };
  }

  // Stage 2: YouTube fallback only when no confident non-YouTube match was found
  if (params.allowYouTubeFallback !== false) {
    try {
      const ytResponse = await params.engine.search({
        query,
        types: ['track'],
        providers: YOUTUBE_FALLBACK_PROVIDERS,
        limit: 4,
        page: 1,
        sort: 'relevance',
        signal: params.signal,
      });
      const bestYt = pickBest(ytResponse.tracks);
      if (bestYt && bestYt.score.status === 'matched') {
        return {
          ...baseResult,
          status: 'matched',
          confidence: bestYt.score.confidence,
          reason: bestYt.score.reason,
          matchedTrack: bestYt.track,
        };
      }
      if (
        bestYt &&
        (!bestNonYouTube || bestYt.score.confidence > bestNonYouTube.score.confidence)
      ) {
        return {
          ...baseResult,
          status: bestYt.score.status,
          confidence: bestYt.score.confidence,
          reason: bestYt.score.reason,
          matchedTrack: bestYt.track,
        };
      }
    } catch {
      // Fall through to best non-YouTube candidate or unmatched
    }
  }

  if (bestNonYouTube) {
    return {
      ...baseResult,
      status: bestNonYouTube.score.status,
      confidence: bestNonYouTube.score.confidence,
      reason: bestNonYouTube.score.reason,
      matchedTrack: bestNonYouTube.track,
    };
  }

  return {
    ...baseResult,
    status: 'unmatched',
    confidence: 0,
    reason: 'No matching full-length track found in Melody X right now.',
    matchedTrack: null,
  };
}
