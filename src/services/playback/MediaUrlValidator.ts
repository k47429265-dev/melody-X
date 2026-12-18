/**
 * Strict media URL validation & provider host allowlists.
 * Ensures only authorized provider streaming URLs, official embed URLs,
 * and safe http(s) external links are accepted by the playback engine.
 */

const PRIVATE_OR_LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localdomain$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^0\./,
];

const YOUTUBE_VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{6,20}$/;

function decodeMappedIpv4FromHexGroups(highHex: string, lowHex: string): string | null {
  const hi = Number.parseInt(highHex, 16);
  const lo = Number.parseInt(lowHex, 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .replace(/\.+$/, '')
    .toLowerCase();

  if (!normalized) return true;
  if (PRIVATE_OR_LOCAL_HOST_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  // IPv6 unspecified (:: or 0:0:...), loopback (::1), ULA (fc00::/7), link-local (fe80::/10)
  if (
    normalized === '::' ||
    normalized === '::1' ||
    /^(?:0{1,4}:){7}0{1,4}$/.test(normalized) ||
    /^(?:0{1,4}:){7}0{0,3}1$/.test(normalized) ||
    /^f[cd][0-9a-f]{2}:/i.test(normalized) ||
    /^fe[89ab][0-9a-f]:/i.test(normalized)
  ) {
    return true;
  }

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1, ::ffff:7f00:1, 0:0:0:0:0:ffff:7f00:1)
  const mappedDotted = /^(?:::ffff:|(?:0{1,4}:){5}ffff:)(\d+\.\d+\.\d+\.\d+)$/i.exec(
    normalized,
  );
  if (mappedDotted?.[1]) {
    return isPrivateHost(mappedDotted[1]);
  }
  const mappedHex = /^(?:::ffff:|(?:0{1,4}:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(
    normalized,
  );
  if (mappedHex?.[1] && mappedHex?.[2]) {
    const ipv4 = decodeMappedIpv4FromHexGroups(mappedHex[1], mappedHex[2]);
    return ipv4 ? isPrivateHost(ipv4) : true;
  }

  return false;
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
    if (parsed.username || parsed.password) {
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
  | 'jiosaavn',
  readonly string[]
> = {
  'internet-archive': ['archive.org'],
  jamendo: ['jamendo.com'],
  audius: ['audius.co'],
  wikimedia: ['upload.wikimedia.org', 'wikimedia.org'],
  ccmixter: ['ccmixter.org', 'dig.ccmixter.org'],
  jiosaavn: ['saavncdn.com', 'jiosaavn.com', 'saavn.com'],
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
    | 'jiosaavn',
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

const SPOTIFY_BASE62_ID_PATTERN = /^[a-zA-Z0-9]{15,30}$/;

/**
 * Validates a Spotify Base62 ID (track, album, artist, or playlist ID).
 */
export function isValidSpotifyBase62Id(rawId: unknown): rawId is string {
  return typeof rawId === 'string' && SPOTIFY_BASE62_ID_PATTERN.test(rawId.trim());
}

/**
 * Extracts and validates a canonical Spotify track ID from an ID, URI, or open.spotify.com URL.
 */
export function extractValidSpotifyTrackId(
  rawId?: string | null,
  sourceUrl?: string | null,
  embedUrl?: string | null,
): string | null {
  if (rawId) {
    const clean = rawId
      .replace(/^spotify:track:/, '')
      .trim();
    if (SPOTIFY_BASE62_ID_PATTERN.test(clean)) {
      return clean;
    }
  }

  for (const raw of [sourceUrl, embedUrl]) {
    const parsed = parseSafeHttpUrl(raw);
    if (!parsed) continue;
    if (!isAllowedHostSuffix(parsed.hostname, ['open.spotify.com'])) continue;
    const segments = parsed.pathname.split('/').filter(Boolean);
    const trackIdx = segments.indexOf('track');
    const candidate = trackIdx !== -1 ? segments[trackIdx + 1] : undefined;
    if (candidate && SPOTIFY_BASE62_ID_PATTERN.test(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Builds an official Spotify Embed URL (`https://open.spotify.com/embed/track/{id}`).
 */
export function buildOfficialSpotifyEmbedUrl(trackIdOrUrl: string): string | null {
  const trackId = extractValidSpotifyTrackId(trackIdOrUrl, trackIdOrUrl, trackIdOrUrl);
  if (!trackId) return null;
  return `https://open.spotify.com/embed/track/${encodeURIComponent(trackId)}?utm_source=generator`;
}

/**
 * Validates a safe external http(s) link for "Open on Provider" flows.
 */
export function validateSafeExternalPlaybackUrl(rawUrl: unknown): string | null {
  const parsed = parseSafeHttpUrl(rawUrl);
  return parsed ? parsed.toString() : null;
}

const UNSAFE_CSS_URL_CHARS = /["'()\\\r\n\u0000-\u001f\u007f<>]/;

/**
 * Validates artwork/image URLs for <img> rendering (allows safe public http(s),
 * local /src/assets/ or /assets/ paths without traversal, and optionally blob:).
 */
export function sanitizeSafeImageUrl(
  rawUrl: unknown,
  options?: { readonly allowBlob?: boolean },
): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;

  if (trimmed.startsWith('/src/assets/') || trimmed.startsWith('/assets/')) {
    if (
      trimmed.includes('..') ||
      trimmed.includes('//') ||
      trimmed.includes('\\') ||
      UNSAFE_CSS_URL_CHARS.test(trimmed)
    ) {
      return null;
    }
    return trimmed;
  }

  if (options?.allowBlob && trimmed.startsWith('blob:')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'blob:' && !UNSAFE_CSS_URL_CHARS.test(trimmed)) {
        return trimmed;
      }
    } catch {
      return null;
    }
    return null;
  }

  const parsed = parseSafeHttpUrl(trimmed);
  return parsed ? parsed.toString() : null;
}

/**
 * Validates artwork URLs before interpolating into inline CSS url("..."),
 * rejecting characters capable of breaking out of CSS url() context.
 */
export function sanitizeSafeCssArtworkUrl(rawUrl: unknown): string | null {
  const safe = sanitizeSafeImageUrl(rawUrl, { allowBlob: false });
  if (!safe || UNSAFE_CSS_URL_CHARS.test(safe)) return null;
  return safe;
}

