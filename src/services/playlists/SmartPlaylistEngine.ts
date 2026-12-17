import {
  computeCanonicalTrackId,
  deduplicateTrackCollection,
  resolveCanonicalTrackId,
} from '../music/core/CanonicalTrackIdentity';
import type { PlayableTrack } from '../playback/PlaybackState';
import type { SmartPlaylistDefinition } from '../personalization/personalizationStore';
import type { ListeningHistoryEntry } from '../supabase/types';

export interface SmartPlaylistContext {
  readonly catalogTracks: readonly PlayableTrack[];
  readonly discoveredTracks: readonly PlayableTrack[];
  readonly favoriteTrackIds: readonly string[];
  readonly recentlyPlayedTrackIds: readonly string[];
  readonly listeningHistory: readonly ListeningHistoryEntry[];
}

/**
 * Evaluates a rule-based SmartPlaylistDefinition against the user's unified
 * catalog, discovered tracks, and recorded listening history, deduplicating
 * results by canonical track identity so no song appears twice.
 */
export function evaluateSmartPlaylist(
  definition: SmartPlaylistDefinition,
  ctx: SmartPlaylistContext,
): PlayableTrack[] {
  const rawTrackMap = new Map<string, PlayableTrack>();
  for (const t of ctx.catalogTracks) rawTrackMap.set(t.id, t);
  for (const t of ctx.discoveredTracks) {
    if (!rawTrackMap.has(t.id)) rawTrackMap.set(t.id, t);
  }

  const allTracks = deduplicateTrackCollection([
    ...ctx.catalogTracks,
    ...ctx.discoveredTracks,
  ]).map((t) => ({
    ...t,
    canonicalId: resolveCanonicalTrackId(t),
  }));

  const canonicalMap = new Map<string, PlayableTrack>();
  for (const t of allTracks) {
    canonicalMap.set(resolveCanonicalTrackId(t), t);
  }

  const resolveTrackByIdOrCanonical = (
    trackId: string,
    fallbackMeta?: { title?: string; artist?: string; album?: string },
  ): PlayableTrack | undefined => {
    const direct = rawTrackMap.get(trackId);
    if (direct) {
      return canonicalMap.get(resolveCanonicalTrackId(direct)) ?? direct;
    }
    if (fallbackMeta?.title && fallbackMeta?.artist) {
      const cid = computeCanonicalTrackId({
        id: trackId,
        title: fallbackMeta.title,
        artist: fallbackMeta.artist,
        album: fallbackMeta.album,
      });
      return canonicalMap.get(cid);
    }
    return undefined;
  };

  const limit = Math.min(Math.max(definition.maxTracks || 20, 1), 100);

  switch (definition.ruleType) {
    case 'recently-played': {
      const seenCanonical = new Set<string>();
      const ordered: PlayableTrack[] = [];
      for (const entry of ctx.listeningHistory) {
        const found = resolveTrackByIdOrCanonical(entry.trackId, {
          title: entry.title,
          artist: entry.artist,
          album: entry.album,
        });
        if (!found) continue;
        const cid = resolveCanonicalTrackId(found);
        if (seenCanonical.has(cid)) continue;
        seenCanonical.add(cid);
        ordered.push(found);
      }
      for (const id of ctx.recentlyPlayedTrackIds) {
        const found = resolveTrackByIdOrCanonical(id);
        if (!found) continue;
        const cid = resolveCanonicalTrackId(found);
        if (seenCanonical.has(cid)) continue;
        seenCanonical.add(cid);
        ordered.push(found);
      }
      return ordered.slice(0, limit);
    }

    case 'most-played': {
      const counts = new Map<string, { track: PlayableTrack; count: number }>();
      for (const entry of ctx.listeningHistory) {
        const found = resolveTrackByIdOrCanonical(entry.trackId, {
          title: entry.title,
          artist: entry.artist,
          album: entry.album,
        });
        if (!found) continue;
        const cid = resolveCanonicalTrackId(found);
        const prev = counts.get(cid);
        counts.set(cid, {
          track: prev?.track ?? found,
          count: (prev?.count ?? 0) + 1,
        });
      }
      return Array.from(counts.values())
        .sort((a, b) => b.count - a.count)
        .map((item) => item.track)
        .slice(0, limit);
    }

    case 'recently-added': {
      return [...allTracks]
        .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
        .slice(0, limit);
    }

    case 'favorites-by-genre': {
      const favCanonical = new Set(
        ctx.favoriteTrackIds.map((id) => {
          const found = rawTrackMap.get(id);
          return found ? resolveCanonicalTrackId(found) : id;
        }),
      );
      const favIds = new Set(ctx.favoriteTrackIds);
      const targetGenre = (definition.genreFilter ?? '').trim().toLowerCase();
      return allTracks
        .filter((t) => {
          if (!favIds.has(t.id) && !favCanonical.has(resolveCanonicalTrackId(t))) {
            return false;
          }
          if (!targetGenre) return true;
          return t.genre.toLowerCase().includes(targetGenre);
        })
        .slice(0, limit);
    }

    case 'provider-match': {
      const targetProvider = (definition.providerFilter ?? '').trim().toLowerCase();
      if (!targetProvider) return allTracks.slice(0, limit);
      return allTracks
        .filter(
          (t) =>
            t.providerId.toLowerCase() === targetProvider ||
            t.musicProviderId?.toLowerCase() === targetProvider,
        )
        .slice(0, limit);
    }

    case 'open-license': {
      const openProviders = new Set([
        'internet-archive',
        'jamendo',
        'openverse',
        'wikimedia',
      ]);
      return allTracks
        .filter(
          (t) =>
            t.playbackMethod === 'direct-audio' && openProviders.has(t.providerId),
        )
        .slice(0, limit);
    }
  }
}
