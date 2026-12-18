import {
  buildOfficialArchiveEmbedUrl,
  buildOfficialSoundCloudEmbedUrl,
  validateAuthorizedDirectAudioUrl,
  validateSafePublicHttpsAudioUrl,
} from '../../playback/MediaUrlValidator.ts';
import {
  cleanDisplayTitle,
  extractEmbedUrlFromMetadata,
  extractStreamUrlFromMetadata,
  isPreviewPlaybackSource,
  isYouTubePlaybackSource,
  mergeMatchingUnifiedTracks,
  normalizeArtistForIdentity,
  scorePlaybackSourcePriority,
  validateTrackIdentityMatch,
} from './CanonicalTrackIdentity.ts';
import type { MusicEngine } from './MusicEngine.ts';
import type { MusicProviderId, UnifiedTrack } from './types.ts';

export const NON_YOUTUBE_PLAYABLE_PROVIDERS: readonly MusicProviderId[] = [
  'jamendo',
  'audius',
  'archive',
  'openverse',
  'wikimedia',
  'ccmixter',
  'radiobrowser',
  'soundcloud',
];

const DIRECT_AUDIO_ALLOWLISTED_PROVIDERS = new Set<string>([
  'archive',
  'internet-archive',
  'jamendo',
  'audius',
  'openverse',
  'wikimedia',
  'ccmixter',
]);

export interface StreamVerificationResult {
  readonly playable: boolean;
  readonly normalizedUrl: string | null;
  readonly statusCode?: number;
  readonly reason: string;
}

const verificationCache = new Map<
  string,
  { expiresAt: number; result: StreamVerificationResult }
>();
const VERIFY_CACHE_TTL_MS = 5 * 60_000;
const VERIFY_CACHE_MAX = 250;

export function clearStreamVerificationCache(): void {
  verificationCache.clear();
}

function normalizeProviderForAllowlist(
  providerId: string,
):
  | 'internet-archive'
  | 'jamendo'
  | 'audius'
  | 'openverse'
  | 'wikimedia'
  | 'ccmixter'
  | null {
  const lower = providerId.toLowerCase();
  if (lower === 'archive' || lower === 'internet-archive') return 'internet-archive';
  if (
    lower === 'jamendo' ||
    lower === 'audius' ||
    lower === 'openverse' ||
    lower === 'wikimedia' ||
    lower === 'ccmixter'
  ) {
    return lower;
  }
  return null;
}

export function validateProviderAudioOrEmbedUrl(params: {
  readonly providerId: string;
  readonly playbackType: 'direct-audio' | 'official-embed' | string;
  readonly streamUrl?: string | null;
  readonly embedUrl?: string | null;
  readonly sourceUrl?: string | null;
}): string | null {
  const lowerProvider = params.providerId.toLowerCase();

  if (params.playbackType === 'direct-audio') {
    if (lowerProvider === 'radiobrowser') {
      return validateSafePublicHttpsAudioUrl(params.streamUrl);
    }
    const mapped = normalizeProviderForAllowlist(lowerProvider);
    if (!mapped) return null;
    return validateAuthorizedDirectAudioUrl(params.streamUrl, mapped);
  }

  if (params.playbackType === 'official-embed') {
    if (lowerProvider === 'soundcloud') {
      return buildOfficialSoundCloudEmbedUrl(params.sourceUrl, params.embedUrl);
    }
    if (lowerProvider === 'archive' || lowerProvider === 'internet-archive') {
      return buildOfficialArchiveEmbedUrl(params.embedUrl ?? params.sourceUrl ?? '');
    }
  }

  return null;
}

/**
 * Verifies that an authorized direct-audio URL actually resolves and serves audio
 * (handling expired tokens, 403/404/410 responses, and HTML error pages).
 */
export async function verifyAudioStreamAccessible(params: {
  readonly url: string;
  readonly providerId: string;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<StreamVerificationResult> {
  const mapped = normalizeProviderForAllowlist(params.providerId);
  const validatedUrl =
    params.providerId.toLowerCase() === 'radiobrowser'
      ? validateSafePublicHttpsAudioUrl(params.url)
      : mapped
        ? validateAuthorizedDirectAudioUrl(params.url, mapped)
        : null;

  if (!validatedUrl) {
    return {
      playable: false,
      normalizedUrl: null,
      reason: 'Stream URL failed provider host and security validation.',
    };
  }

  const cacheKey = `${params.providerId.toLowerCase()}::${validatedUrl}`;
  const cached = verificationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const fetchFn = params.fetchFn ?? fetch;
  const timeoutMs = params.timeoutMs ?? 2500;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = params.signal
    ? AbortSignal.any([params.signal, timeoutSignal])
    : timeoutSignal;

  const isAudioContentType = (contentType: string): boolean => {
    const lower = contentType.toLowerCase();
    if (!lower) return true; // Many audio CDNs omit Content-Type on HEAD
    if (
      lower.includes('text/html') ||
      lower.includes('application/json') ||
      lower.includes('application/xml') ||
      lower.includes('text/plain')
    ) {
      return false;
    }
    return (
      lower.startsWith('audio/') ||
      lower.includes('octet-stream') ||
      lower.includes('ogg') ||
      lower.includes('mp4') ||
      lower.includes('mpeg')
    );
  };

  let result: StreamVerificationResult;
  try {
    let response = await fetchFn(validatedUrl, {
      method: 'HEAD',
      headers: {
        'User-Agent': 'MelodyX/1.0 (Stream Playability Check)',
      },
      redirect: 'follow',
      signal,
    });

    // Some audio CDNs reject HEAD (405/403) while allowing byte-range GET
    if (response.status === 405 || response.status === 403 || response.status === 501) {
      response = await fetchFn(validatedUrl, {
        method: 'GET',
        headers: {
          Range: 'bytes=0-1',
          'User-Agent': 'MelodyX/1.0 (Stream Playability Check)',
        },
        redirect: 'follow',
        signal,
      });
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (response.ok || response.status === 206) {
      if (!isAudioContentType(contentType)) {
        result = {
          playable: false,
          normalizedUrl: validatedUrl,
          statusCode: response.status,
          reason: `Upstream URL returned non-audio content type (${contentType}).`,
        };
      } else {
        result = {
          playable: true,
          normalizedUrl: validatedUrl,
          statusCode: response.status,
          reason: 'Verified accessible audio stream.',
        };
      }
    } else {
      result = {
        playable: false,
        normalizedUrl: validatedUrl,
        statusCode: response.status,
        reason: `Audio source returned HTTP ${response.status}.`,
      };
    }
  } catch (err) {
    result = {
      playable: false,
      normalizedUrl: validatedUrl,
      reason:
        err instanceof Error
          ? `Audio accessibility check failed: ${err.message}`
          : 'Audio accessibility check failed.',
    };
  }

  if (verificationCache.size >= VERIFY_CACHE_MAX) {
    const oldest = verificationCache.keys().next().value;
    if (oldest !== undefined) verificationCache.delete(oldest);
  }
  verificationCache.set(cacheKey, {
    expiresAt: Date.now() + VERIFY_CACHE_TTL_MS,
    result,
  });

  return result;
}

export interface ResolveNonYouTubeOptions {
  readonly engine: MusicEngine;
  readonly title: string;
  readonly artist: string;
  readonly durationSec?: number | null;
  readonly excludeProviders?: readonly string[];
  readonly preferFullLengthOnly?: boolean;
  readonly verifyAccessibility?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
}

/**
 * Searches all eligible non-YouTube providers first, validates canonical track
 * identity (title, artist, variant, duration), resolves missing stream URLs,
 * and confirms stream accessibility before returning the best playable non-YouTube track.
 */
export async function resolveBestNonYouTubePlayableTrack(
  options: ResolveNonYouTubeOptions,
): Promise<UnifiedTrack | null> {
  const cleanTitle = cleanDisplayTitle(options.title);
  const cleanArtist =
    normalizeArtistForIdentity(options.artist).primary || options.artist.trim();
  if (!cleanTitle || !cleanArtist) return null;

  const excluded = new Set(
    (options.excludeProviders ?? []).map((p) => p.trim().toLowerCase()),
  );
  excluded.add('youtube');
  excluded.add('mock');

  const enabledNonYouTube = options.engine
    .getProviders()
    .filter(
      (p) =>
        p.enabled &&
        p.configured &&
        !p.isMock &&
        !excluded.has(p.id.toLowerCase()) &&
        p.id !== 'youtube',
    )
    .map((p) => p.id);

  if (enabledNonYouTube.length === 0) return null;

  const searchRes = await options.engine.search({
    query: `${cleanArtist} ${cleanTitle}`,
    types: ['track'],
    providers: enabledNonYouTube,
    limit: 12,
    page: 1,
    sort: 'relevance',
    signal: options.signal,
  });

  const matchingCandidates: UnifiedTrack[] = [];

  for (const candidate of searchRes.tracks) {
    if (isYouTubePlaybackSource(candidate)) continue;
    if (excluded.has(candidate.providerId.toLowerCase())) continue;
    if (candidate.availability !== 'available') continue;
    if (
      candidate.playbackType !== 'direct-audio' &&
      candidate.playbackType !== 'official-embed'
    ) {
      continue;
    }
    // Reject 30-second preview clips when resolving full-length non-YouTube playback
    if (options.preferFullLengthOnly !== false && isPreviewPlaybackSource(candidate)) {
      continue;
    }
    if (
      typeof candidate.duration === 'number' &&
      candidate.duration > 0 &&
      candidate.duration <= 35 &&
      (!options.durationSec || options.durationSec >= 60)
    ) {
      continue;
    }

    const identityCheck = validateTrackIdentityMatch(
      {
        title: cleanTitle,
        artist: options.artist,
        durationSec: options.durationSec ?? null,
      },
      candidate,
    );
    if (!identityCheck.matches) continue;

    matchingCandidates.push(candidate);
  }

  if (matchingCandidates.length === 0) return null;

  // Sort strictly by Non-YouTube-First playback priority (full direct-audio > preview > embed)
  const sorted = [...matchingCandidates].sort(
    (a, b) => scorePlaybackSourcePriority(b) - scorePlaybackSourcePriority(a),
  );

  const verifiedTracks: UnifiedTrack[] = [];

  for (const candidate of sorted) {
    if (options.signal?.aborted) break;

    let hydrated = candidate;
    let streamUrl = extractStreamUrlFromMetadata(hydrated.metadata);
    let embedUrl = extractEmbedUrlFromMetadata(hydrated.metadata);

    // Resolve stream details on-demand if search result omitted directAudioUrl (e.g. Archive)
    if (
      hydrated.playbackType === 'direct-audio' &&
      !streamUrl &&
      DIRECT_AUDIO_ALLOWLISTED_PROVIDERS.has(hydrated.providerId)
    ) {
      try {
        const detail = await options.engine.getTrack(
          hydrated.providerId,
          hydrated.providerTrackId,
          options.signal,
        );
        if (detail.supported && detail.item) {
          hydrated = {
            ...detail.item,
            alternateSources: hydrated.alternateSources,
          };
          streamUrl = extractStreamUrlFromMetadata(hydrated.metadata);
          embedUrl = extractEmbedUrlFromMetadata(hydrated.metadata);
        }
      } catch {
        continue;
      }
    }

    const validUrl = validateProviderAudioOrEmbedUrl({
      providerId: hydrated.providerId,
      playbackType: hydrated.playbackType,
      streamUrl,
      embedUrl,
      sourceUrl: hydrated.sourceUrl,
    });
    if (!validUrl) continue;

    if (
      hydrated.playbackType === 'direct-audio' &&
      options.verifyAccessibility !== false
    ) {
      const check = await verifyAudioStreamAccessible({
        url: validUrl,
        providerId: hydrated.providerId,
        fetchFn: options.fetchFn,
        signal: options.signal,
      });
      if (!check.playable) continue;
    }

    verifiedTracks.push(hydrated);
  }

  if (verifiedTracks.length === 0) return null;

  let merged = verifiedTracks[0];
  for (let i = 1; i < verifiedTracks.length; i += 1) {
    merged = mergeMatchingUnifiedTracks(merged, verifiedTracks[i]);
  }
  return merged;
}
