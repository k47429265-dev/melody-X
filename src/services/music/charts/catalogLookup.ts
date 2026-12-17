import type { Album, Artist } from '../../../core/types/music';
import { unifiedTrackToDemoTrack } from '../../../components/music/UnifiedResultCards';
import type { PlayableTrack } from '../../playback/PlaybackState';
import type { LatestSongsResponse } from './LatestSongsReferenceService';
import { getCachedLatestCharts } from './useLatestCharts';

export function extractChartPlayableTracks(
  latest: LatestSongsResponse | null,
): PlayableTrack[] {
  if (!latest) return [];
  return [...latest.latestReleases, ...latest.globalCharts].map(unifiedTrackToDemoTrack);
}

export function buildLiveTrackMap(
  discoveredTracks: readonly PlayableTrack[],
  extraTracks: readonly PlayableTrack[] = [],
  latest: LatestSongsResponse | null = getCachedLatestCharts(),
): Map<string, PlayableTrack> {
  const map = new Map<string, PlayableTrack>();
  const add = (track: PlayableTrack) => {
    if (!map.has(track.id)) map.set(track.id, track);
    if (track.canonicalId && !map.has(track.canonicalId)) {
      map.set(track.canonicalId, track);
    }
  };

  for (const t of discoveredTracks) add(t);
  for (const t of extraTracks) add(t);
  for (const t of extractChartPlayableTracks(latest)) add(t);
  return map;
}

export function resolveLiveTracksByIds(
  trackIds: readonly string[],
  trackMap: ReadonlyMap<string, PlayableTrack>,
): PlayableTrack[] {
  const seen = new Set<string>();
  const resolved: PlayableTrack[] = [];
  for (const id of trackIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const match = trackMap.get(id);
    if (match) {
      resolved.push(match);
    }
  }
  return resolved;
}

export function collectLiveAlbums(
  discoveredTracks: readonly PlayableTrack[],
  latest: LatestSongsResponse | null = getCachedLatestCharts(),
): Album[] {
  const map = new Map<string, Album>();

  for (const track of [...discoveredTracks, ...extractChartPlayableTracks(latest)]) {
    if (!track.albumId || track.albumId.startsWith('alb-')) continue;
    if (!map.has(track.albumId)) {
      map.set(track.albumId, {
        id: track.albumId,
        providerId: track.providerId,
        title: track.album || track.title,
        artist: track.artist,
        artistId: track.artistId,
        artworkUrl: track.artworkUrl,
        releaseYear: track.releaseYear,
        genre: track.genre || 'Music',
        description: `${track.album || track.title} by ${track.artist}`,
        trackCount: 1,
        addedAt: track.addedAt,
        sourceUrl: track.sourceUrl,
        isSingle: !track.album || track.album === 'Single' || track.album === track.title,
      });
    } else {
      const existing = map.get(track.albumId)!;
      map.set(track.albumId, {
        ...existing,
        trackCount: existing.trackCount + 1,
        isSingle: false,
      });
    }
  }

  if (latest) {
    for (const alb of latest.trendingAlbums) {
      if (!map.has(alb.id)) {
        map.set(alb.id, {
          id: alb.id,
          providerId: 'placeholder',
          title: alb.title,
          artist: alb.artist,
          artistId: alb.artistId ?? `remote-artist:${alb.id}`,
          artworkUrl: alb.artworkUrl,
          releaseYear: alb.releaseDate
            ? Number.parseInt(alb.releaseDate.slice(0, 4), 10) || 2026
            : 2026,
          genre:
            typeof alb.metadata.genre === 'string' && alb.metadata.genre
              ? alb.metadata.genre
              : 'Music',
          description: `${alb.title} by ${alb.artist}`,
          trackCount: alb.trackCount ?? alb.tracks.length,
          addedAt: alb.releaseDate ?? '2026-12-15',
          sourceUrl: alb.sourceUrl,
          isSingle: false,
        });
      }
    }
  }

  return Array.from(map.values());
}

export function collectLiveArtists(
  discoveredTracks: readonly PlayableTrack[],
  latest: LatestSongsResponse | null = getCachedLatestCharts(),
): Artist[] {
  const map = new Map<string, Artist>();

  for (const track of [...discoveredTracks, ...extractChartPlayableTracks(latest)]) {
    if (!track.artistId || track.artistId.startsWith('art-')) continue;
    if (!map.has(track.artistId)) {
      map.set(track.artistId, {
        id: track.artistId,
        providerId: track.providerId,
        name: track.artist,
        artworkUrl: track.artworkUrl,
        sourceUrl: track.sourceUrl,
        genre: track.genre || 'Music',
        bio: `${track.artist}`,
        monthlyListeners: 0,
        relatedArtistIds: [],
      });
    }
  }

  if (latest) {
    for (const art of latest.trendingArtists) {
      if (!map.has(art.id)) {
        map.set(art.id, {
          id: art.id,
          providerId: 'placeholder',
          name: art.name,
          artworkUrl: art.artworkUrl,
          sourceUrl: art.sourceUrl,
          genre: art.genres[0] ?? 'Music',
          bio: art.biography ?? `${art.name}`,
          monthlyListeners: 0,
          relatedArtistIds: [],
        });
      }
    }
  }

  return Array.from(map.values());
}
