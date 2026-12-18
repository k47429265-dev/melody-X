import {
  areTrackRecordsSameRecording,
  computeCanonicalTrackId,
  extractNormalizedIsrc,
  mergeMatchingUnifiedTracks,
  normalizeAlbumForIdentity,
  normalizeArtistForIdentity,
} from './CanonicalTrackIdentity.ts';
import type {
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from './types.ts';

export interface DeduplicationResult<T> {
  readonly items: readonly T[];
  readonly removedCount: number;
}

function ensureCanonicalTrack(track: UnifiedTrack): UnifiedTrack {
  const isrc = extractNormalizedIsrc(track.isrc ?? track.metadata);
  const canonicalId =
    track.canonicalId ??
    computeCanonicalTrackId({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.duration,
      isrc,
      metadata: track.metadata,
    });

  if (track.canonicalId === canonicalId && (track.isrc ?? null) === isrc) {
    return track;
  }

  return {
    ...track,
    canonicalId,
    ...(isrc ? { isrc } : {}),
  };
}

/**
 * Deduplicates tracks across providers using canonical recording identity
 * (ISRC, normalized title/artist/album, variant separation, and duration tolerance)
 * while selecting the highest-priority eligible playback source and retaining
 * alternate sources internally for seamless failover.
 */
export function deduplicateTracks(
  tracks: readonly UnifiedTrack[],
): DeduplicationResult<UnifiedTrack> {
  const merged: UnifiedTrack[] = [];
  let removedCount = 0;

  for (const rawCandidate of tracks) {
    const candidate = ensureCanonicalTrack(rawCandidate);
    const existingIndex = merged.findIndex((existing) =>
      areTrackRecordsSameRecording(existing, candidate),
    );

    if (existingIndex === -1) {
      merged.push(candidate);
      continue;
    }

    removedCount += 1;
    merged[existingIndex] = mergeMatchingUnifiedTracks(merged[existingIndex], candidate);
  }

  return { items: merged, removedCount };
}

export function deduplicateAlbums(
  albums: readonly UnifiedAlbum[],
): DeduplicationResult<UnifiedAlbum> {
  const merged: UnifiedAlbum[] = [];
  let removedCount = 0;

  for (const candidate of albums) {
    const titleC = normalizeAlbumForIdentity(candidate.title);
    const artistC = normalizeArtistForIdentity(candidate.artist).primary;

    const existingIndex = merged.findIndex((item) => {
      if (item.providerId === candidate.providerId) {
        return item.providerAlbumId === candidate.providerAlbumId;
      }
      const titleI = normalizeAlbumForIdentity(item.title);
      const artistI = normalizeArtistForIdentity(item.artist).primary;
      return (
        Boolean(titleC) &&
        Boolean(artistC) &&
        artistC !== 'unknown artist' &&
        titleI === titleC &&
        artistI === artistC
      );
    });

    if (existingIndex === -1) {
      merged.push(candidate);
    } else {
      removedCount += 1;
      const existing = merged[existingIndex];
      const mergedTracks =
        existing.tracks.length > 0 || candidate.tracks.length > 0
          ? deduplicateTracks([...existing.tracks, ...candidate.tracks]).items
          : existing.tracks;
      merged[existingIndex] = {
        ...existing,
        artworkUrl: existing.artworkUrl ?? candidate.artworkUrl,
        releaseDate: existing.releaseDate ?? candidate.releaseDate,
        trackCount: existing.trackCount ?? candidate.trackCount,
        rights: existing.rights ?? candidate.rights,
        tracks: mergedTracks,
      };
    }
  }

  return { items: merged, removedCount };
}

export function deduplicateArtists(
  artists: readonly UnifiedArtist[],
): DeduplicationResult<UnifiedArtist> {
  const merged: UnifiedArtist[] = [];
  let removedCount = 0;

  for (const candidate of artists) {
    const nameC = normalizeArtistForIdentity(candidate.name).primary;

    const existingIndex = merged.findIndex((item) => {
      if (item.providerId === candidate.providerId) {
        return item.providerArtistId === candidate.providerArtistId;
      }
      const nameI = normalizeArtistForIdentity(item.name).primary;
      return Boolean(nameC) && nameC !== 'unknown artist' && nameI === nameC;
    });

    if (existingIndex === -1) {
      merged.push(candidate);
    } else {
      removedCount += 1;
      const existing = merged[existingIndex];
      const combinedGenres = Array.from(
        new Set([...existing.genres, ...candidate.genres]),
      );
      const combinedAlbums =
        existing.albums.length > 0 || candidate.albums.length > 0
          ? deduplicateAlbums([...existing.albums, ...candidate.albums]).items
          : existing.albums;
      merged[existingIndex] = {
        ...existing,
        artworkUrl: existing.artworkUrl ?? candidate.artworkUrl,
        biography: existing.biography ?? candidate.biography,
        genres: combinedGenres,
        albums: combinedAlbums,
      };
    }
  }

  return { items: merged, removedCount };
}
