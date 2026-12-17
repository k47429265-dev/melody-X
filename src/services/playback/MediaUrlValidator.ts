/**
 * Strict media URL validation & provider host allowlists.
 * Ensures only authorized provider streaming URLs, official embed URLs,
 * and safe http(s) external links are accepted by the playback engine.
 */

const PRIVATE_OR_LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
];

const YOUTUBE_VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{6,20}$/;

function isPrivateHost(hostname: string): boolean {
  return PRIVATE_OR_LOCAL_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
}

function parseSafeHttpUrl(rawUrl: unknown): URL | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (isPrivateHost(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isAllowedHostSuffix(hostname: string, suffixes: readonly string[]): boolean {
  const lower = hostname.toLowerCase();
  return suffixes.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}

const DIRECT_AUDIO_HOST_ALLOWLIST: Record<
  | 'internet-archive'
  | 'jamendo'
  | 'audius'
  | 'openverse'
  | 'wikimedia'
  | 'ccmixter'
  | 'itunes',
  readonly string[]
> = {
  'internet-archive': ['archive.org'],
  jamendo: ['jamendo.com'],
  audius: ['audius.co'],
  wikimedia: ['upload.wikimedia.org', 'wikimedia.org'],
  ccmixter: ['ccmixter.org', 'dig.ccmixter.org'],
  itunes: ['audio-ssl.itunes.apple.com', 'itunes.apple.com'],
  openverse: [
    'jamendo.com',
    'upload.wikimedia.org',
    'wikimedia.org',
    'freesound.org',
    'cdn.freesound.org',
    'archive.org',
    'openverse.org',
    'ccmixter.org',
  ],
};

/**
 * Validates direct authorized audio stream URLs against strict per-provider host allowlists.
 */
export function validateAuthorizedDirectAudioUrl(
  rawUrl: unknown,
  provider:
    | 'internet-archive'
    | 'jamendo'
    | 'audius'
    | 'openverse'
    | 'wikimedia'
    | 'ccmixter'
    | 'itunes',
): string | null {
  const parsed = parseSafeHttpUrl(rawUrl);
  if (!parsed) return null;

  const allowedSuffixes = DIRECT_AUDIO_HOST_ALLOWLIST[provider];
  if (!allowedSuffixes || !isAllowedHostSuffix(parsed.hostname, allowedSuffixes)) {
    return null;
  }

  // Upgrade http -> https for approved provider domains to prevent mixed-content blocks
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'https:';
  }
  return parsed.toString();
}

/**
 * Validates public HTTPS radio stream URLs (blocking private/local hosts and non-HTTPS streams).
 */
export function validateSafePublicHttpsAudioUrl(rawUrl: unknown): string | null {
  const parsed = parseSafeHttpUrl(rawUrl);
  if (!parsed || parsed.protocol !== 'https:') return null;
  return parsed.toString();
}

/**
 * Extracts and validates a canonical YouTube video ID from a track ID or URL.
 */
export function extractValidYouTubeVideoId(
  rawVideoId?: string | null,
  sourceUrl?: string | null,
  embedUrl?: string | null,
): string | null {
  if (rawVideoId) {
    const clean = rawVideoId.replace(/^youtube:track:/, '').trim();
    if (YOUTUBE_VIDEO_ID_PATTERN.test(clean)) {
      return clean;
    }
  }

  const candidateUrls = [sourceUrl, embedUrl].filter(Boolean) as string[];
  for (const raw of candidateUrls) {
    const parsed = parseSafeHttpUrl(raw);
    if (!parsed) continue;
    if (
      !isAllowedHostSuffix(parsed.hostname, [
        'youtube.com',
        'youtube-nocookie.com',
        'youtu.be',
      ])
    ) {
      continue;
    }

    const vParam = parsed.searchParams.get('v');
    if (vParam && YOUTUBE_VIDEO_ID_PATTERN.test(vParam)) {
      return vParam;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (parsed.hostname.endsWith('youtu.be') && segments[0]) {
      if (YOUTUBE_VIDEO_ID_PATTERN.test(segments[0])) return segments[0];
    }
    if (segments[0] === 'embed' && segments[1]) {
      if (YOUTUBE_VIDEO_ID_PATTERN.test(segments[1])) return segments[1];
    }
  }

  return null;
}

/**
 * Builds a validated official YouTube embed URL.
 */
export function buildOfficialYouTubeEmbedUrl(videoId: string): string | null {
  if (!YOUTUBE_VIDEO_ID_PATTERN.test(videoId)) return null;
  return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0&modestbranding=1`;
}

/**
 * Validates and builds an official SoundCloud Widget embed URL.
 */
export function buildOfficialSoundCloudEmbedUrl(
  sourceUrl?: string | null,
  embedUrl?: string | null,
): string | null {
  const candidate = sourceUrl ?? embedUrl;
  const parsed = parseSafeHttpUrl(candidate);
  if (!parsed) return null;

  if (parsed.hostname.toLowerCase() === 'w.soundcloud.com') {
    const innerUrl = parsed.searchParams.get('url');
    const innerParsed = parseSafeHttpUrl(innerUrl);
    if (!innerParsed || !isAllowedHostSuffix(innerParsed.hostname, ['soundcloud.com'])) {
      return null;
    }
    return `https://w.soundcloud.com/player/?url=${encodeURIComponent(innerParsed.toString())}&auto_play=true&visual=true&show_teaser=false`;
  }

  if (isAllowedHostSuffix(parsed.hostname, ['soundcloud.com'])) {
    parsed.protocol = 'https:';
    return `https://w.soundcloud.com/player/?url=${encodeURIComponent(parsed.toString())}&auto_play=true&visual=true&show_teaser=false`;
  }

  return null;
}

/**
 * Validates an Internet Archive official embed URL.
 */
export function buildOfficialArchiveEmbedUrl(identifierOrUrl: string): string | null {
  const parsed = parseSafeHttpUrl(identifierOrUrl);
  if (parsed) {
    if (!isAllowedHostSuffix(parsed.hostname, ['archive.org'])) return null;
    parsed.protocol = 'https:';
    return parsed.toString();
  }
  const cleanId = identifierOrUrl.replace(/^archive:track:/, '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(cleanId)) return null;
  return `https://archive.org/embed/${encodeURIComponent(cleanId)}`;
}

/**
 * Validates a safe external http(s) link for "Open on Provider" flows.
 */
export function validateSafeExternalPlaybackUrl(rawUrl: unknown): string | null {
  const parsed = parseSafeHttpUrl(rawUrl);
  return parsed ? parsed.toString() : null;
}
