import type { Playlist, Track } from '../../core/types/music';
import { validateSafeAvatarUrl } from '../../services/supabase/auth';

export interface PortablePlaylistTrackRef {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  readonly providerId: string;
  readonly durationSec: number;
  readonly sourceUrl?: string | null;
}

export interface PortablePlaylistFile {
  readonly schema: 'unified-music-playlist-v1';
  readonly exportedAt: string;
  readonly name: string;
  readonly description: string;
  readonly artworkUrl: string | null;
  readonly isPublic: boolean;
  readonly tracks: readonly PortablePlaylistTrackRef[];
}

export interface ImportedPlaylistValidation {
  readonly valid: boolean;
  readonly error?: string;
  readonly name: string;
  readonly description: string;
  readonly artworkUrl: string | null;
  readonly isPublic: boolean;
  readonly matchedTrackIds: string[];
  readonly skippedCount: number;
}

const MAX_IMPORT_BYTES = 250_000;
const MAX_IMPORT_TRACKS = 200;

/**
 * Exports a playlist and its resolved track metadata as a clean, schema-versioned JSON string.
 */
export function exportPlaylistToJson(
  playlist: Playlist,
  resolvedTracks: readonly Track[],
): string {
  const payload: PortablePlaylistFile = {
    schema: 'unified-music-playlist-v1',
    exportedAt: new Date().toISOString(),
    name: playlist.name,
    description: playlist.description,
    artworkUrl: playlist.artworkUrl,
    isPublic: Boolean(playlist.isPublic),
    tracks: resolvedTracks.map((track) => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      providerId: track.providerId,
      durationSec: track.durationSec,
      sourceUrl: track.sourceUrl,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Exports a playlist in standard Extended M3U8 text format (metadata + safe source URLs only).
 */
export function exportPlaylistToM3u(
  playlist: Playlist,
  resolvedTracks: readonly Track[],
): string {
  const lines: string[] = ['#EXTM3U', `#PLAYLIST:${playlist.name.replace(/[\r\n]/g, ' ')}`];
  for (const track of resolvedTracks) {
    const cleanArtist = track.artist.replace(/[\r\n]/g, ' ');
    const cleanTitle = track.title.replace(/[\r\n]/g, ' ');
    lines.push(`#EXTINF:${Math.max(0, Math.round(track.durationSec))},${cleanArtist} - ${cleanTitle}`);
    lines.push(track.sourceUrl || `unified-music://track/${encodeURIComponent(track.id)}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Strictly validates an untrusted JSON playlist import and matches track IDs
 * against known catalog/discovered tracks (or matches by title + artist).
 */
export function parseAndValidateImportedPlaylistJson(
  rawText: string,
  knownTracks: readonly Track[],
): ImportedPlaylistValidation {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return {
      valid: false,
      error: 'Import file is empty.',
      name: '',
      description: '',
      artworkUrl: null,
      isPublic: false,
      matchedTrackIds: [],
      skippedCount: 0,
    };
  }

  if (rawText.length > MAX_IMPORT_BYTES) {
    return {
      valid: false,
      error: 'Playlist file exceeds the 250 KB import safety limit.',
      name: '',
      description: '',
      artworkUrl: null,
      isPublic: false,
      matchedTrackIds: [],
      skippedCount: 0,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      valid: false,
      error: 'Invalid JSON syntax. Please select a Melody X playlist JSON file.',
      name: '',
      description: '',
      artworkUrl: null,
      isPublic: false,
      matchedTrackIds: [],
      skippedCount: 0,
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      valid: false,
      error: 'Playlist payload must be a JSON object.',
      name: '',
      description: '',
      artworkUrl: null,
      isPublic: false,
      matchedTrackIds: [],
      skippedCount: 0,
    };
  }

  const obj = parsed as Record<string, unknown>;
  const name =
    typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 80)
      : 'Imported Playlist';
  const description =
    typeof obj.description === 'string'
      ? obj.description.trim().slice(0, 300)
      : '';
  const isPublic = typeof obj.isPublic === 'boolean' ? obj.isPublic : false;

  let artworkUrl: string | null = null;
  if (typeof obj.artworkUrl === 'string' && obj.artworkUrl.trim()) {
    const trimmedArt = obj.artworkUrl.trim();
    if (
      trimmedArt.startsWith('/src/assets/') &&
      !trimmedArt.includes('..') &&
      !trimmedArt.includes('//') &&
      !trimmedArt.includes('\\') &&
      !/[\u0000-\u001f\u007f]/.test(trimmedArt)
    ) {
      artworkUrl = trimmedArt;
    } else {
      try {
        artworkUrl = validateSafeAvatarUrl(trimmedArt);
      } catch {
        artworkUrl = null;
      }
    }
  }

  const rawTracks = Array.isArray(obj.tracks)
    ? obj.tracks.slice(0, MAX_IMPORT_TRACKS)
    : Array.isArray(obj.trackIds)
      ? obj.trackIds.slice(0, MAX_IMPORT_TRACKS)
      : null;

  if (!rawTracks) {
    return {
      valid: false,
      error: 'Playlist JSON must include a "tracks" or "trackIds" array.',
      name,
      description,
      artworkUrl,
      isPublic,
      matchedTrackIds: [],
      skippedCount: 0,
    };
  }

  const byId = new Map<string, Track>();
  const byTitleArtist = new Map<string, Track>();
  for (const track of knownTracks) {
    byId.set(track.id, track);
    byTitleArtist.set(
      `${track.title.trim().toLowerCase()}::${track.artist.trim().toLowerCase()}`,
      track,
    );
  }

  const matchedTrackIds: string[] = [];
  const seen = new Set<string>();
  let skippedCount = 0;

  for (const item of rawTracks) {
    let matched: Track | undefined;
    if (typeof item === 'string') {
      matched = byId.get(item);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (typeof rec.id === 'string') {
        matched = byId.get(rec.id);
      }
      if (!matched && typeof rec.title === 'string' && typeof rec.artist === 'string') {
        matched = byTitleArtist.get(
          `${rec.title.trim().toLowerCase()}::${rec.artist.trim().toLowerCase()}`,
        );
      }
    }

    if (matched && !seen.has(matched.id)) {
      seen.add(matched.id);
      matchedTrackIds.push(matched.id);
    } else if (!matched) {
      skippedCount += 1;
    }
  }

  return {
    valid: true,
    name,
    description,
    artworkUrl,
    isPublic,
    matchedTrackIds,
    skippedCount,
  };
}
