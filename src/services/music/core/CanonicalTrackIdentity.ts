import type { TrackRightsMetadata } from './RightsMetadata.ts';
import type {
  MusicAvailability,
  MusicPlaybackType,
  MusicProviderId,
  TrackAlternateSource,
  UnifiedTrack,
} from './types.ts';

/**
 * Phase 8.1 — Canonical Track Identity & Recording Matching Engine.
 *
 * Unifies multi-provider recordings into a single canonical track identity while
 * strictly preserving distinct recordings (live, remix, acoustic, cover,
 * instrumental, demo, alternate takes, different artists, or incompatible durations).
 */

export interface CanonicalPlaybackSource {
  readonly id: string;
  readonly providerId: MusicProviderId;
  readonly providerTrackId: string;
  readonly sourceUrl: string | null;
  readonly streamUrl?: string | null;
  readonly embedUrl?: string | null;
  readonly playbackType: MusicPlaybackType;
  readonly availability: MusicAvailability;
  readonly rights?: TrackRightsMetadata;
}

export interface CanonicalTrack {
  readonly canonicalId: string;
  readonly displayTitle: string;
  readonly primaryArtist: string;
  readonly album: string | null;
  readonly artworkUrl: string | null;
  readonly durationSec: number | null;
  readonly releaseDate: string | null;
  readonly genre: string | null;
  readonly isrc: string | null;
  readonly variantSignature: string;
  readonly explicit: boolean;
  /** Strictly internal playback sources — never exposed as provider labels in normal UI */
  readonly sources: readonly CanonicalPlaybackSource[];
}

export interface TrackIdentityLike {
  readonly id?: string;
  readonly canonicalId?: string;
  readonly title: string;
  readonly artist: string;
  readonly album?: string | null;
  readonly duration?: number | null;
  readonly durationSec?: number | null;
  readonly isrc?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

const DURATION_TOLERANCE_SEC = 5;
const ISRC_PATTERN = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;

const NOISE_BRACKET_PATTERNS: readonly RegExp[] = [
  /\((?:official\s+)?(?:music\s+)?(?:audio|video|lyric\s+video|lyrics|visualizer|hd|hq|4k|explicit|clean|single\s+version|album\s+version)\)/gi,
  /\[(?:official\s+)?(?:music\s+)?(?:audio|video|lyric\s+video|lyrics|visualizer|hd|hq|4k|explicit|clean)\]/gi,
  /\((?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?\)/gi,
  /\[(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?\]/gi,
  /\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?$/gi,
];

const FEAT_BRACKET_PATTERN =
  /\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+[^\)\]]+[\)\]]/gi;

const FEAT_INLINE_PATTERN = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;

const GENERIC_ALBUM_LABELS = new Set([
  '',
  'single',
  'unknown album',
  'unknown',
  'discovery',
  'archive',
  'internet archive release',
  'jamendo release',
  'youtube release',
  'audius release',
  'openverse release',
  'wikimedia release',
  'local mock release',
  'catalog release',
]);

const VARIANT_RULES: readonly { readonly tag: string; readonly regex: RegExp }[] = [
  { tag: 'live', regex: /\b(?:live(?:\s+at|\s+from|\s+in|\s+version|\s+session|\s+recording)?|in\s+concert|concert\s+version)\b/i },
  { tag: 'acoustic', regex: /\b(?:acoustic|unplugged)\b/i },
  { tag: 'remix', regex: /\b(?:remix|rework|bootleg|club\s+mix|vip\s+mix|mashup)\b/i },
  { tag: 'cover', regex: /\b(?:cover|tribute|originally\s+performed\s+by)\b/i },
  { tag: 'instrumental', regex: /\b(?:instrumental|karaoke)\b/i },
  { tag: 'demo', regex: /\b(?:demo(?:\s+version|\s+take)?|rough\s+mix|early\s+version)\b/i },
  { tag: 'radio-edit', regex: /\b(?:radio\s+edit)\b/i },
  { tag: 'extended', regex: /\b(?:extended(?:\s+mix|\s+version)?)\b/i },
  { tag: 'dub', regex: /\b(?:dub\s+mix|dub\s+version)\b/i },
  { tag: 'orchestral', regex: /\b(?:orchestral|symphonic|piano\s+version|string\s+version)\b/i },
  { tag: 'a-cappella', regex: /\b(?:a\s*cappella|acapella)\b/i },
  { tag: 'sped-up', regex: /\b(?:sped\s+up|nightcore)\b/i },
  { tag: 'slowed', regex: /\b(?:slowed(?:\s+and\s+reverb|\s*\+\s*reverb)?)\b/i },
  { tag: 'lo-fi', regex: /\b(?:lo[\s-]?fi\s+(?:version|mix|remix))\b/i },
  { tag: 'alternate-take', regex: /\b(?:alternate\s+take|alt\s+take|session\s+take|take\s+\d+)\b/i },
];

/**
 * Deterministic 64-bit hex fingerprint (dual FNV-1a 32-bit) that runs identically
 * in browser, Node.js, and React Native without Node crypto dependencies.
 */
function deterministicHash64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function stripDiacritics(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

/**
 * Validates and normalizes an ISRC code (12 alphanumeric characters: CCXXXYYNNNNN).
 */
export function extractNormalizedIsrc(
  source:
    | string
    | null
    | undefined
    | Readonly<Record<string, unknown>>,
): string | null {
  let raw: unknown = source;
  if (source && typeof source === 'object') {
    raw =
      source.isrc ??
      source.ISRC ??
      (typeof source.externalIds === 'object' && source.externalIds !== null
        ? (source.externalIds as Record<string, unknown>).isrc
        : undefined);
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return ISRC_PATTERN.test(cleaned) ? cleaned : null;
}

/**
 * Cleans user-visible display titles by stripping noise tags like "(Official HD Video)"
 * while keeping meaningful recording qualifiers like "(Live)" or "(Acoustic)".
 */
export function cleanDisplayTitle(rawTitle: string): string {
  let cleaned = rawTitle.trim();
  for (const pattern of NOISE_BRACKET_PATTERNS) {
    cleaned = cleaned.replace(pattern, '');
  }
  return cleaned.replace(/\s{2,}/g, ' ').replace(/\s+-\s*$/, '').trim() || rawTitle.trim();
}

/**
 * Extracts a deterministic signature of recording qualifiers (live, remix, acoustic,
 * cover, instrumental, etc.) including specific remix qualifiers so distinct remixes
 * or versions never merge into one recording.
 */
export function extractRecordingVariantSignature(input: {
  title: string;
  album?: string | null;
  metadata?: Readonly<Record<string, unknown>>;
}): string {
  const tags = new Set<string>();
  const titleText = stripDiacritics(input.title).toLowerCase();
  const albumText = input.album ? stripDiacritics(input.album).toLowerCase() : '';
  const metaVersion =
    input.metadata && typeof input.metadata.recordingVersion === 'string'
      ? stripDiacritics(input.metadata.recordingVersion).toLowerCase()
      : input.metadata && typeof input.metadata.version === 'string'
        ? stripDiacritics(input.metadata.version).toLowerCase()
        : '';

  const combinedTitle = `${titleText} ${metaVersion}`.trim();

  for (const rule of VARIANT_RULES) {
    if (rule.regex.test(combinedTitle)) {
      tags.add(rule.tag);
    }
  }

  // Album-level live/acoustic/remix indicators when album explicitly marks a live or remix set
  if (albumText) {
    if (/\b(?:live\s+at|live\s+in|live\s+from|in\s+concert|unplugged)\b/i.test(albumText)) {
      tags.add('live');
    }
    if (/\b(?:acoustic\s+sessions?|unplugged)\b/i.test(albumText)) {
      tags.add('acoustic');
    }
    if (/\b(?:remixes|remix\s+album)\b/i.test(albumText)) {
      tags.add('remix');
    }
  }

  // Capture specific remix creator qualifier (e.g., "(Solaris Remix)" vs "(Kite Remix)")
  if (tags.has('remix')) {
    const remixQualifier = /[\(\[-]\s*([a-z0-9\s.&'-]{2,40}?)\s+(?:remix|rework|bootleg|mix)\b/i.exec(
      combinedTitle,
    );
    if (remixQualifier?.[1]) {
      const remixer = remixQualifier[1]
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (remixer && remixer !== 'official' && remixer !== 'club' && remixer !== 'extended') {
        tags.add(`remixer:${remixer}`);
      }
    }
  }

  return Array.from(tags).sort().join('+');
}

/**
 * Normalizes track title for matching across formatting variations
 * (case, diacritics, punctuation, whitespace, Official Audio/Video/Remastered tags,
 * and featured artist placement).
 */
export function normalizeTitleForIdentity(rawTitle: string | null | undefined): string {
  if (!rawTitle) return '';
  let text = stripDiacritics(rawTitle).toLowerCase();

  for (const pattern of NOISE_BRACKET_PATTERNS) {
    text = text.replace(pattern, ' ');
  }

  // Remove featured artist annotations inside title so "Song (feat. B)" by "A"
  // can match "Song" by "A feat. B"
  text = text.replace(FEAT_BRACKET_PATTERN, ' ');
  text = text.replace(FEAT_INLINE_PATTERN, ' ');

  return text
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface NormalizedArtistProfile {
  readonly full: string;
  readonly primary: string;
  readonly tokens: readonly string[];
}

/**
 * Normalizes artist strings, removing YouTube Topic/VEVO suffixes and separating
 * primary artist from featured collaborators.
 */
export function normalizeArtistForIdentity(
  rawArtist: string | null | undefined,
): NormalizedArtistProfile {
  if (!rawArtist) {
    return { full: '', primary: '', tokens: [] };
  }

  let text = stripDiacritics(rawArtist)
    .toLowerCase()
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\bvevo$/i, '')
    .replace(/\bofficial\b/gi, '')
    .trim();

  const splitParts = text
    .split(/\s*(?:,|&|\band\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|\/|;)\s*/i)
    .map((part) =>
      part
        .replace(/['’`]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((p) => p.length > 0 && p !== 'various artists');

  const full = text
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const primary = splitParts[0] ?? full;
  return {
    full,
    primary,
    tokens: Array.from(new Set(splitParts)),
  };
}

/**
 * Normalizes album names, stripping edition noise ("Deluxe", "Remastered") and
 * mapping generic placeholders ("Single", "Internet Archive Release") to "".
 */
export function normalizeAlbumForIdentity(rawAlbum: string | null | undefined): string {
  if (!rawAlbum) return '';
  let text = stripDiacritics(rawAlbum)
    .toLowerCase()
    .replace(/\((?:deluxe|expanded|special|collector'?s|anniversary|remastered|bonus\s+track)(?:\s+edition|\s+version)?\)/gi, '')
    .replace(/\[(?:deluxe|expanded|remastered)(?:\s+edition|\s+version)?\]/gi, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (GENERIC_ALBUM_LABELS.has(text)) {
    return '';
  }
  return text;
}

/**
 * Computes a deterministic canonical track ID (`canon:trk:<16hex>`) from
 * ISRC (highest priority) or normalized primary artist + title + variant signature.
 */
export function computeCanonicalTrackId(input: TrackIdentityLike): string {
  const isrc = extractNormalizedIsrc(input.isrc ?? input.metadata);
  if (isrc) {
    return `canon:trk:${deterministicHash64(`isrc:${isrc}`)}`;
  }

  const artist = normalizeArtistForIdentity(input.artist);
  const titleCore = normalizeTitleForIdentity(input.title);
  const variant = extractRecordingVariantSignature({
    title: input.title,
    album: input.album,
    metadata: input.metadata,
  });

  if (!titleCore || !artist.primary || artist.primary === 'unknown artist') {
    const fallbackSeed = input.id
      ? `id:${input.id}`
      : `raw:${input.artist}:${input.title}`;
    return `canon:trk:${deterministicHash64(fallbackSeed)}`;
  }

  return `canon:trk:${deterministicHash64(`meta:${artist.primary}|${titleCore}|${variant}`)}`;
}

function extractDurationSec(item: TrackIdentityLike): number | null {
  if (typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0) {
    return Math.round(item.duration);
  }
  if (
    typeof item.durationSec === 'number' &&
    Number.isFinite(item.durationSec) &&
    item.durationSec > 0
  ) {
    return Math.round(item.durationSec);
  }
  return null;
}

/**
 * Determines whether two track records represent the same underlying recording.
 * Conservative against false positives:
 * - Never merges different artists with the same title
 * - Never merges different valid ISRCs
 * - Never merges different recording variants (live vs studio vs remix vs acoustic vs cover)
 * - Never merges incompatible durations (> 5s difference)
 * - Never merges conflicting specific albums unless verified by identical ISRC
 */
export function areTrackRecordsSameRecording(
  a: TrackIdentityLike & { readonly providerId?: string; readonly providerTrackId?: string },
  b: TrackIdentityLike & { readonly providerId?: string; readonly providerTrackId?: string },
  options?: { readonly allowSameProvider?: boolean },
): boolean {
  // Exact same provider & track ID
  if (
    a.providerId &&
    b.providerId &&
    a.providerId === b.providerId &&
    a.providerTrackId &&
    b.providerTrackId &&
    a.providerTrackId === b.providerTrackId
  ) {
    return true;
  }

  // Exact same explicit ID
  if (a.id && b.id && a.id === b.id) {
    return true;
  }

  const isrcA = extractNormalizedIsrc(a.isrc ?? a.metadata);
  const isrcB = extractNormalizedIsrc(b.isrc ?? b.metadata);

  if (isrcA && isrcB) {
    return isrcA === isrcB;
  }

  // Conservatively avoid collapsing distinct tracks within the same provider unless explicitly allowed
  if (
    !options?.allowSameProvider &&
    a.providerId &&
    b.providerId &&
    a.providerId === b.providerId
  ) {
    return false;
  }

  // Recording variant signature must match (keeps studio, live, remix, acoustic, cover, etc. separate)
  const variantA = extractRecordingVariantSignature({
    title: a.title,
    album: a.album,
    metadata: a.metadata,
  });
  const variantB = extractRecordingVariantSignature({
    title: b.title,
    album: b.album,
    metadata: b.metadata,
  });
  if (variantA !== variantB) {
    return false;
  }

  // Core title must match
  const titleA = normalizeTitleForIdentity(a.title);
  const titleB = normalizeTitleForIdentity(b.title);
  if (!titleA || titleA !== titleB) {
    return false;
  }

  // Artist identity must match cleanly (never merge by title alone)
  const artistA = normalizeArtistForIdentity(a.artist);
  const artistB = normalizeArtistForIdentity(b.artist);
  if (
    !artistA.primary ||
    !artistB.primary ||
    artistA.primary === 'unknown artist' ||
    artistB.primary === 'unknown artist'
  ) {
    return false;
  }

  const artistsMatch =
    artistA.full === artistB.full ||
    artistA.primary === artistB.primary;
  if (!artistsMatch) {
    return false;
  }

  // If both specify non-generic albums, require agreement (prevents merging studio album vs compilation/live album)
  const albumA = normalizeAlbumForIdentity(a.album);
  const albumB = normalizeAlbumForIdentity(b.album);
  if (albumA && albumB && albumA !== albumB) {
    return false;
  }

  // Duration similarity check when both durations are known
  const durA = extractDurationSec(a);
  const durB = extractDurationSec(b);
  if (durA !== null && durB !== null) {
    if (Math.abs(durA - durB) > DURATION_TOLERANCE_SEC) {
      return false;
    }
  }

  return true;
}

export function isPreviewPlaybackSource(source: {
  readonly providerId?: string;
  readonly playbackType?: MusicPlaybackType;
  readonly isPreviewStream?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly rights?: TrackRightsMetadata;
}): boolean {
  if (source.isPreviewStream === true) return true;
  if (source.metadata?.isPreviewStream === true) return true;
  if (
    source.rights?.licenseName &&
    /\b30s\b|\b30-second\b|\bpreview\b/i.test(source.rights.licenseName)
  ) {
    return true;
  }
  return false;
}

export function isYouTubePlaybackSource(source: {
  readonly providerId?: string | null;
}): boolean {
  return (source.providerId ?? '').toLowerCase() === 'youtube';
}

/**
 * Scores a playback source strictly following full-length Non-YouTube-First policy:
 * full direct-audio > full non-YouTube official-embed > full YouTube official-embed >
 * 30s preview clip > external-link > mock-demo.
 */
export function scorePlaybackSourcePriority(source: {
  readonly providerId?: string;
  readonly playbackType: MusicPlaybackType;
  readonly availability: MusicAvailability;
  readonly artworkUrl?: string | null;
  readonly duration?: number | null;
  readonly album?: string | null;
  readonly isPreviewStream?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly rights?: TrackRightsMetadata;
}): number {
  let score = 0;
  const isPreview = isPreviewPlaybackSource(source);
  const isYouTube = isYouTubePlaybackSource(source);

  if (source.availability === 'available') {
    score += 50;
  } else if (source.availability === 'mock') {
    score += 10;
  } else {
    score -= 40;
  }

  switch (source.playbackType) {
    case 'direct-audio':
      // Full-length authorized direct audio beats everything; preview clips are strictly penalized
      score += isPreview ? 45 : 140;
      break;
    case 'official-embed':
      // Full-length non-YouTube embeds stay ahead of YouTube fallback; YouTube beats preview clips
      score += isYouTube ? 90 : 115;
      break;
    case 'external-link':
      score += 30;
      break;
    case 'mock-demo':
      score += 15;
      break;
    case 'unsupported':
      score -= 30;
      break;
  }

  if (source.artworkUrl) score += 6;
  if (source.duration && source.duration > 0) score += 4;
  if (normalizeAlbumForIdentity(source.album)) score += 3;

  return score;
}

export interface TrackIdentityValidationResult {
  readonly matches: boolean;
  readonly reason: string;
}

/**
 * Validates that a resolved fallback or candidate track truly matches the target
 * song's canonical identity (title, artist, variant qualifier, and duration tolerance)
 * before allowing playback.
 */
export function validateTrackIdentityMatch(
  target: TrackIdentityLike & {
    readonly isPreviewStream?: boolean;
    readonly providerId?: string;
    readonly playbackType?: MusicPlaybackType;
  },
  candidate: TrackIdentityLike & {
    readonly isPreviewStream?: boolean;
    readonly providerId?: string;
    readonly playbackType?: MusicPlaybackType;
  },
  options?: { readonly maxDurationDiffSec?: number },
): TrackIdentityValidationResult {
  const isrcA = extractNormalizedIsrc(target.isrc ?? target.metadata);
  const isrcB = extractNormalizedIsrc(candidate.isrc ?? candidate.metadata);
  if (isrcA && isrcB) {
    return isrcA === isrcB
      ? { matches: true, reason: 'Matched exact ISRC.' }
      : { matches: false, reason: 'ISRC mismatch.' };
  }

  const targetTitle = normalizeTitleForIdentity(target.title);
  const candTitle = normalizeTitleForIdentity(candidate.title);
  if (!targetTitle || !candTitle) {
    return { matches: false, reason: 'Missing normalized track title.' };
  }

  const titlesEquivalent =
    targetTitle === candTitle ||
    (candTitle.length >= 4 &&
      targetTitle.length >= 4 &&
      (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)));
  if (!titlesEquivalent) {
    return { matches: false, reason: 'Track title does not match target song.' };
  }

  const targetVariant = extractRecordingVariantSignature({
    title: target.title,
    album: target.album,
    metadata: target.metadata,
  });
  const candVariant = extractRecordingVariantSignature({
    title: candidate.title,
    album: candidate.album,
    metadata: candidate.metadata,
  });
  if (targetVariant !== candVariant) {
    return { matches: false, reason: `Recording variant mismatch (${targetVariant} vs ${candVariant}).` };
  }

  const targetArtist = normalizeArtistForIdentity(target.artist);
  const candArtist = normalizeArtistForIdentity(candidate.artist);
  const hasUnknownArtist =
    !targetArtist.primary ||
    !candArtist.primary ||
    targetArtist.primary === 'unknown artist' ||
    candArtist.primary === 'unknown artist';
  if (hasUnknownArtist) {
    return { matches: false, reason: 'Artist identity cannot be verified.' };
  }

  const artistsMatch =
    targetArtist.full === candArtist.full ||
    targetArtist.primary === candArtist.primary ||
    candArtist.tokens.some((t) => t.length > 1 && targetArtist.tokens.includes(t));
  if (!artistsMatch) {
    return { matches: false, reason: 'Artist does not match target track.' };
  }

  const durA = extractDurationSec(target);
  const durB = extractDurationSec(candidate);
  const maxDiff = options?.maxDurationDiffSec ?? 15;
  if (durA !== null && durB !== null) {
    if (Math.abs(durA - durB) > maxDiff) {
      return {
        matches: false,
        reason: `Duration differs by ${Math.abs(durA - durB)}s (tolerance ${maxDiff}s).`,
      };
    }
  }

  return { matches: true, reason: 'Title, artist, variant, and duration verified.' };
}

function pickBestTitle(a: string, b: string): string {
  const cleanA = cleanDisplayTitle(a);
  const cleanB = cleanDisplayTitle(b);
  // Prefer cleaner title without noise tags; tie-break on mixed case vs ALL CAPS / all lower
  const isMixedCase = (s: string) => /[A-Z]/.test(s) && /[a-z]/.test(s);
  const score = (raw: string, cleaned: string) =>
    (raw === cleaned ? 4 : 0) + (isMixedCase(cleaned) ? 3 : 0);
  return score(b, cleanB) > score(a, cleanA) ? cleanB : cleanA;
}

function pickBestAlbum(a: string | null, b: string | null): string | null {
  const normA = normalizeAlbumForIdentity(a);
  const normB = normalizeAlbumForIdentity(b);
  if (normA && !normB) return a;
  if (normB && !normA) return b;
  if (a && !b) return a;
  if (b && !a) return b;
  return a && b && b.length > a.length && !GENERIC_ALBUM_LABELS.has(b.toLowerCase()) ? b : a;
}

export function extractStreamUrlFromMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): string | null {
  if (!metadata) return null;
  if (typeof metadata.audioStreamUrl === 'string' && metadata.audioStreamUrl) {
    return metadata.audioStreamUrl;
  }
  if (typeof metadata.directAudioUrl === 'string' && metadata.directAudioUrl) {
    return metadata.directAudioUrl;
  }
  return null;
}

export function extractEmbedUrlFromMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
): string | null {
  if (!metadata) return null;
  if (typeof metadata.embedUrl === 'string' && metadata.embedUrl) {
    return metadata.embedUrl;
  }
  if (typeof metadata.widgetEmbedUrl === 'string' && metadata.widgetEmbedUrl) {
    return metadata.widgetEmbedUrl;
  }
  return null;
}

export function unifiedTrackToAlternateSource(track: UnifiedTrack): TrackAlternateSource {
  const isPreviewStream = isPreviewPlaybackSource(track);
  return {
    id: track.id,
    providerId: track.providerId,
    providerTrackId: track.providerTrackId,
    sourceUrl: track.sourceUrl,
    streamUrl: extractStreamUrlFromMetadata(track.metadata),
    embedUrl: extractEmbedUrlFromMetadata(track.metadata),
    playbackType: track.playbackType,
    availability: track.availability,
    ...(isPreviewStream ? { isPreviewStream: true } : {}),
    ...(track.rights ? { rights: track.rights } : {}),
  };
}

/**
 * Merges two matching UnifiedTrack records into a single canonical UnifiedTrack,
 * selecting the highest-priority eligible playback source as primary and keeping
 * all alternate sources internally for silent failover.
 */
export function mergeMatchingUnifiedTracks(
  existing: UnifiedTrack,
  candidate: UnifiedTrack,
): UnifiedTrack {
  // Same-provider exact duplicate — preserve existing without duplicating alternate
  if (existing.providerId === candidate.providerId && existing.providerTrackId === candidate.providerTrackId) {
    return existing;
  }

  const existingScore = scorePlaybackSourcePriority(existing);
  const candidateScore = scorePlaybackSourcePriority(candidate);

  const primary = candidateScore > existingScore ? candidate : existing;
  const secondary = candidateScore > existingScore ? existing : candidate;

  const isrc =
    extractNormalizedIsrc(primary.isrc ?? primary.metadata) ??
    extractNormalizedIsrc(secondary.isrc ?? secondary.metadata);

  const canonicalId =
    primary.canonicalId ??
    secondary.canonicalId ??
    computeCanonicalTrackId({
      id: primary.id,
      title: primary.title,
      artist: primary.artist,
      album: pickBestAlbum(primary.album, secondary.album),
      isrc,
      metadata: primary.metadata,
    });

  // Collect all alternate sources cleanly without duplicating primary or duplicates
  const alternateMap = new Map<string, TrackAlternateSource>();
  const addAlt = (alt: TrackAlternateSource) => {
    if (alt.id === primary.id) return;
    if (!alternateMap.has(alt.id)) {
      alternateMap.set(alt.id, alt);
    }
  };

  for (const alt of primary.alternateSources ?? []) addAlt(alt);
  addAlt(unifiedTrackToAlternateSource(secondary));
  for (const alt of secondary.alternateSources ?? []) addAlt(alt);

  // Order alternates by playback priority so fallback always tries the best next source first
  const orderedAlternates = Array.from(alternateMap.values()).sort(
    (a, b) => scorePlaybackSourcePriority(b) - scorePlaybackSourcePriority(a),
  );

  const mergedMetadata: Record<string, unknown> = {
    ...secondary.metadata,
    ...primary.metadata,
  };
  const numericMaxFields = ['playCount', 'plays', 'favoriteCount', 'viewCount', 'popularity'] as const;
  for (const field of numericMaxFields) {
    const pVal = typeof primary.metadata?.[field] === 'number' ? (primary.metadata[field] as number) : null;
    const sVal = typeof secondary.metadata?.[field] === 'number' ? (secondary.metadata[field] as number) : null;
    if (pVal !== null && sVal !== null) {
      mergedMetadata[field] = Math.max(pVal, sVal);
    } else if (pVal === null && sVal !== null) {
      mergedMetadata[field] = sVal;
    }
  }
  if (primary.metadata?.isVerified === true || secondary.metadata?.isVerified === true) {
    mergedMetadata.isVerified = true;
  }

  return {
    ...primary,
    canonicalId,
    isrc: isrc ?? undefined,
    title: pickBestTitle(primary.title, secondary.title),
    album: pickBestAlbum(primary.album, secondary.album),
    artworkUrl: primary.artworkUrl ?? secondary.artworkUrl,
    duration: primary.duration ?? secondary.duration,
    releaseDate: primary.releaseDate ?? secondary.releaseDate,
    genre: primary.genre ?? secondary.genre,
    explicit: primary.explicit || secondary.explicit,
    rights: primary.rights ?? secondary.rights,
    metadata: mergedMetadata,
    alternateSources: orderedAlternates,
  };
}

/**
 * Projects a deduplicated UnifiedTrack into the clean CanonicalTrack view model.
 */
export function toCanonicalTrack(track: UnifiedTrack): CanonicalTrack {
  const isrc = extractNormalizedIsrc(track.isrc ?? track.metadata);
  const canonicalId =
    track.canonicalId ??
    computeCanonicalTrackId({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      isrc,
      metadata: track.metadata,
    });

  const primarySource: CanonicalPlaybackSource = unifiedTrackToAlternateSource(track);
  const altSources: CanonicalPlaybackSource[] = (track.alternateSources ?? []).map((alt) => ({
    id: alt.id,
    providerId: alt.providerId,
    providerTrackId: alt.providerTrackId,
    sourceUrl: alt.sourceUrl,
    streamUrl: alt.streamUrl ?? null,
    embedUrl: alt.embedUrl ?? null,
    playbackType: alt.playbackType,
    availability: alt.availability,
    rights: alt.rights,
  }));

  return {
    canonicalId,
    displayTitle: cleanDisplayTitle(track.title),
    primaryArtist: track.artist,
    album: track.album,
    artworkUrl: track.artworkUrl,
    durationSec: track.duration,
    releaseDate: track.releaseDate,
    genre: track.genre,
    isrc,
    variantSignature: extractRecordingVariantSignature({
      title: track.title,
      album: track.album,
      metadata: track.metadata,
    }),
    explicit: track.explicit,
    sources: [primarySource, ...altSources],
  };
}

/**
 * Resolves a deterministic canonicalId for any Track / PlayableTrack / history entry.
 */
export function resolveCanonicalTrackId(track: TrackIdentityLike): string {
  if (track.canonicalId && track.canonicalId.startsWith('canon:trk:')) {
    return track.canonicalId;
  }
  return computeCanonicalTrackId(track);
}

/**
 * Deduplicates an array of PlayableTrack / Track-like items by canonical recording
 * identity while keeping the highest-quality entry (preferring direct-audio and
 * richer metadata) and never merging distinct variants or different artists.
 */
export function deduplicateTrackCollection<
  T extends TrackIdentityLike & {
    readonly id: string;
    readonly artworkUrl?: string | null;
    readonly playbackMethod?: string;
    readonly availabilityStatus?: string;
  },
>(tracks: readonly T[]): T[] {
  const result: T[] = [];

  const scoreItem = (item: T): number => {
    let score = 0;
    if (item.availabilityStatus === 'available') score += 40;
    else if (item.availabilityStatus === 'placeholder') score += 5;
    else if (item.availabilityStatus) score -= 20;

    if (item.playbackMethod === 'direct-audio') score += 60;
    else if (item.playbackMethod === 'official-embed') score += 35;
    else if (item.playbackMethod === 'external-link') score += 15;
    else if (item.playbackMethod === 'placeholder') score += 5;

    if (item.artworkUrl) score += 5;
    if (normalizeAlbumForIdentity(item.album)) score += 3;
    return score;
  };

  for (const candidate of tracks) {
    const existingIdx = result.findIndex((existing) =>
      areTrackRecordsSameRecording(existing, candidate, { allowSameProvider: true }),
    );
    if (existingIdx === -1) {
      result.push(candidate);
      continue;
    }

    const existing = result[existingIdx];
    if (scoreItem(candidate) > scoreItem(existing)) {
      result[existingIdx] = {
        ...candidate,
        artworkUrl: candidate.artworkUrl ?? existing.artworkUrl,
      };
    } else if (!existing.artworkUrl && candidate.artworkUrl) {
      result[existingIdx] = {
        ...existing,
        artworkUrl: candidate.artworkUrl,
      };
    }
  }

  return result;
}

