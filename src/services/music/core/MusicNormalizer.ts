import { computeCanonicalTrackId, extractNormalizedIsrc } from './CanonicalTrackIdentity.ts';
import type { TrackRightsMetadata } from './RightsMetadata.ts';
import type {
  MusicAvailability,
  MusicEntityType,
  MusicPlaybackType,
  MusicProviderId,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from './types.ts';

/**
 * Produces a stable, collision-free provider-prefixed identifier.
 */
export function buildUnifiedId(
  providerId: MusicProviderId,
  entityType: MusicEntityType | 'playlist',
  providerEntityId: string,
): string {
  const cleanId = String(providerEntityId).trim();
  return `${providerId}:${entityType}:${cleanId}`;
}

/**
 * Validates external URLs to allow only safe http(s) links or local app asset paths.
 * Blocks javascript:, data:, and malformed URLs.
 */
export function sanitizeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;

  if (trimmed.startsWith('/src/assets/')) {
    if (trimmed.includes('..') || trimmed.includes('//') || trimmed.includes('\\')) {
      return null;
    }
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Parses ISO 8601 duration strings (e.g. YouTube "PT3M42S") into whole seconds.
 */
export function parseIsoDuration(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total > 0 ? total : null;
}

/**
 * Parses numeric seconds or "HH:MM:SS" / "MM:SS" strings into whole seconds.
 */
export function parseFlexibleDuration(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const parsed = Math.round(Number(trimmed));
    return parsed > 0 ? parsed : null;
  }

  const parts = trimmed.split(':').map((p) => Number(p));
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) {
    return null;
  }
  if (parts.length === 2) {
    const total = parts[0] * 60 + parts[1];
    return total > 0 ? Math.round(total) : null;
  }
  if (parts.length === 3) {
    const total = parts[0] * 3600 + parts[1] * 60 + parts[2];
    return total > 0 ? Math.round(total) : null;
  }
  return null;
}

/**
 * Normalizes strings for conservative deduplication comparisons.
 */
export function normalizeComparisonText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\((?:official\s+)?(?:audio|video|lyric\s+video|hd|hq|remastered)\)/gi, '')
    .replace(/\[(?:official\s+)?(?:audio|video|hd|hq)\]/gi, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    const trimmed = value[0].trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  return fallback;
}

export interface NormalizeTrackInput {
  providerId: MusicProviderId;
  providerTrackId: string;
  title: string;
  artist: string;
  artistId?: string | null;
  album?: string | null;
  albumId?: string | null;
  artworkUrl?: string | null;
  duration?: number | null;
  releaseDate?: string | null;
  genre?: string | null;
  sourceUrl?: string | null;
  playbackType: MusicPlaybackType;
  availability: MusicAvailability;
  explicit?: boolean;
  isrc?: string | null;
  rights?: TrackRightsMetadata;
  metadata?: Record<string, unknown>;
}

export function normalizeTrack(input: NormalizeTrackInput): UnifiedTrack {
  const providerTrackId = String(input.providerTrackId).trim();
  const normalizedDuration =
    typeof input.duration === 'number' && Number.isFinite(input.duration) && input.duration > 0
      ? Math.round(input.duration)
      : null;

  const id = buildUnifiedId(input.providerId, 'track', providerTrackId);
  const title = cleanText(input.title, 'Untitled Track');
  const artist = cleanText(input.artist, 'Unknown Artist');
  const album = input.album ? cleanText(input.album) || null : null;
  const metadata = input.metadata ?? {};
  const isrc = extractNormalizedIsrc(input.isrc ?? metadata);
  const canonicalId = computeCanonicalTrackId({
    id,
    title,
    artist,
    album,
    duration: normalizedDuration,
    isrc,
    metadata,
  });

  return {
    id,
    canonicalId,
    ...(isrc ? { isrc } : {}),
    providerId: input.providerId,
    providerTrackId,
    title,
    artist,
    artistId: input.artistId
      ? buildUnifiedId(input.providerId, 'artist', input.artistId)
      : null,
    album,
    albumId: input.albumId
      ? buildUnifiedId(input.providerId, 'album', input.albumId)
      : null,
    artworkUrl: sanitizeExternalUrl(input.artworkUrl),
    duration: normalizedDuration,
    releaseDate: input.releaseDate ? cleanText(input.releaseDate) || null : null,
    genre: input.genre ? cleanText(input.genre) || null : null,
    sourceUrl: sanitizeExternalUrl(input.sourceUrl),
    playbackType: input.playbackType,
    availability: input.availability,
    explicit: Boolean(input.explicit),
    ...(input.rights ? { rights: input.rights } : {}),
    metadata,
  };
}

export interface NormalizeAlbumInput {
  providerId: MusicProviderId;
  providerAlbumId: string;
  title: string;
  artist: string;
  artistId?: string | null;
  artworkUrl?: string | null;
  releaseDate?: string | null;
  trackCount?: number | null;
  tracks?: readonly UnifiedTrack[];
  sourceUrl?: string | null;
  rights?: TrackRightsMetadata;
  metadata?: Record<string, unknown>;
}

export function normalizeAlbum(input: NormalizeAlbumInput): UnifiedAlbum {
  const providerAlbumId = String(input.providerAlbumId).trim();
  return {
    id: buildUnifiedId(input.providerId, 'album', providerAlbumId),
    providerId: input.providerId,
    providerAlbumId,
    title: cleanText(input.title, 'Untitled Album'),
    artist: cleanText(input.artist, 'Unknown Artist'),
    artistId: input.artistId
      ? buildUnifiedId(input.providerId, 'artist', input.artistId)
      : null,
    artworkUrl: sanitizeExternalUrl(input.artworkUrl),
    releaseDate: input.releaseDate ? cleanText(input.releaseDate) || null : null,
    trackCount:
      typeof input.trackCount === 'number' && Number.isFinite(input.trackCount) && input.trackCount >= 0
        ? Math.round(input.trackCount)
        : input.tracks
          ? input.tracks.length
          : null,
    tracks: input.tracks ?? [],
    sourceUrl: sanitizeExternalUrl(input.sourceUrl),
    ...(input.rights ? { rights: input.rights } : {}),
    metadata: input.metadata ?? {},
  };
}

export interface NormalizeArtistInput {
  providerId: MusicProviderId;
  providerArtistId: string;
  name: string;
  artworkUrl?: string | null;
  biography?: string | null;
  genres?: readonly string[];
  albums?: readonly UnifiedAlbum[];
  sourceUrl?: string | null;
  metadata?: Record<string, unknown>;
}

export function normalizeArtist(input: NormalizeArtistInput): UnifiedArtist {
  const providerArtistId = String(input.providerArtistId).trim();
  return {
    id: buildUnifiedId(input.providerId, 'artist', providerArtistId),
    providerId: input.providerId,
    providerArtistId,
    name: cleanText(input.name, 'Unknown Artist'),
    artworkUrl: sanitizeExternalUrl(input.artworkUrl),
    biography: input.biography ? cleanText(input.biography) || null : null,
    genres: (input.genres ?? []).map((g) => cleanText(g)).filter(Boolean),
    albums: input.albums ?? [],
    sourceUrl: sanitizeExternalUrl(input.sourceUrl),
    metadata: input.metadata ?? {},
  };
}
