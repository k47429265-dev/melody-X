import type { Album, Artist, Playlist } from '../../core/types/music';
import {
  deduplicateTrackCollection,
  resolveCanonicalTrackId,
} from '../music/core/CanonicalTrackIdentity';
import type { PlayableTrack } from '../playback/PlaybackState';
import type { ListeningHistoryEntry } from '../supabase/types';

export interface RecommendedTrackItem {
  readonly track: PlayableTrack;
  readonly score: number;
  readonly reason: string;
  readonly signalType:
    | 'artist-affinity'
    | 'genre-preference'
    | 'playlist-context'
    | 'similar-listening'
    | 'saved-album'
    | 'trending';
}

export interface RecommendedArtistItem {
  readonly artist: Artist;
  readonly score: number;
  readonly reason: string;
}

export interface RecommendedAlbumItem {
  readonly album: Album;
  readonly score: number;
  readonly reason: string;
}

export interface RecommendationInput {
  readonly enabled: boolean;
  readonly catalogTracks: readonly PlayableTrack[];
  readonly catalogArtists: readonly Artist[];
  readonly catalogAlbums: readonly Album[];
  readonly discoveredTracks: readonly PlayableTrack[];
  readonly favoriteTrackIds: readonly string[];
  readonly savedAlbumIds: readonly string[];
  readonly followedArtistIds: readonly string[];
  readonly recentlyPlayedTrackIds: readonly string[];
  readonly listeningHistory: readonly ListeningHistoryEntry[];
  readonly userPlaylists: readonly Playlist[];
  readonly preferredGenres: readonly string[];
  readonly dismissedTrackIds: readonly string[];
  readonly activeTrack?: PlayableTrack | null;
  readonly refreshSeed?: number;
}

export interface RecommendationBundle {
  readonly enabled: boolean;
  readonly recommendedForYou: readonly RecommendedTrackItem[];
  readonly discoverNewArtists: readonly RecommendedArtistItem[];
  readonly similarTracks: readonly RecommendedTrackItem[];
  readonly similarAlbums: readonly RecommendedAlbumItem[];
  readonly recentlyDiscovered: readonly RecommendedTrackItem[];
  readonly trendingTracks: readonly RecommendedTrackItem[];
  readonly anchorTrackTitle: string | null;
}

function deterministicNoise(id: string, seed: number): number {
  let hash = seed * 2654435761;
  for (let i = 0; i < id.length; i += 1) {
    hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
  }
  return (Math.abs(hash) % 100) / 100;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Transparent, metadata-driven recommendation engine.
 * Deduplicates multi-provider tracks into canonical songs and computes explainable
 * suggestions exclusively from the user's own listening history, favorites,
 * playlists, saved albums, followed artists, and preferred genres.
 */
export function buildRecommendations(input: RecommendationInput): RecommendationBundle {
  if (!input.enabled) {
    return {
      enabled: false,
      recommendedForYou: [],
      discoverNewArtists: [],
      similarTracks: [],
      similarAlbums: [],
      recentlyDiscovered: [],
      trendingTracks: [],
      anchorTrackTitle: null,
    };
  }

  const seed = input.refreshSeed ?? 0;

  // Build lookup by raw track ID AND canonical ID so multi-provider tracks unify cleanly
  const rawTrackMap = new Map<string, PlayableTrack>();
  for (const track of input.catalogTracks) {
    rawTrackMap.set(track.id, track);
  }
  for (const track of input.discoveredTracks) {
    if (!rawTrackMap.has(track.id)) {
      rawTrackMap.set(track.id, track);
    }
  }

  const combinedUniqueTracks = deduplicateTrackCollection([
    ...input.catalogTracks,
    ...input.discoveredTracks,
  ]).map((track) => ({
    ...track,
    canonicalId: resolveCanonicalTrackId(track),
  }));

  const canonicalKeyForTrackId = (trackId: string): string => {
    const matched = rawTrackMap.get(trackId);
    return matched ? resolveCanonicalTrackId(matched) : trackId;
  };

  const dismissedIds = new Set(input.dismissedTrackIds);
  const dismissedCanonical = new Set(
    input.dismissedTrackIds.map((id) => canonicalKeyForTrackId(id)),
  );
  const isDismissed = (track: PlayableTrack): boolean =>
    dismissedIds.has(track.id) ||
    dismissedCanonical.has(resolveCanonicalTrackId(track));

  const favoriteIds = new Set(input.favoriteTrackIds);
  const favoriteCanonical = new Set(
    input.favoriteTrackIds.map((id) => canonicalKeyForTrackId(id)),
  );
  const isFavorite = (track: PlayableTrack): boolean =>
    favoriteIds.has(track.id) ||
    favoriteCanonical.has(resolveCanonicalTrackId(track));

  const savedAlbumSet = new Set(input.savedAlbumIds);
  const followedArtistSet = new Set(input.followedArtistIds);
  const recentCanonicalSet = new Set(
    input.recentlyPlayedTrackIds.slice(0, 6).map((id) => canonicalKeyForTrackId(id)),
  );

  const allTracks = combinedUniqueTracks.filter((t) => !isDismissed(t));

  // Build transparent affinity profiles
  const artistAffinity = new Map<string, { weight: number; sourceLabel: string }>();
  const genreAffinity = new Map<string, { weight: number; sourceLabel: string }>();
  const playlistCanonicalSet = new Set<string>();
  const playlistArtistMap = new Map<string, string>();

  const bumpArtist = (artistName: string, weight: number, sourceLabel: string) => {
    const key = normalizeText(artistName);
    if (!key) return;
    const prev = artistAffinity.get(key);
    if (!prev || weight > prev.weight) {
      artistAffinity.set(key, {
        weight: (prev?.weight ?? 0) + weight,
        sourceLabel: prev && prev.weight >= weight ? prev.sourceLabel : sourceLabel,
      });
    } else {
      artistAffinity.set(key, {
        weight: prev.weight + weight,
        sourceLabel: prev.sourceLabel,
      });
    }
  };

  const bumpGenre = (genre: string, weight: number, sourceLabel: string) => {
    const key = normalizeText(genre);
    if (!key) return;
    const prev = genreAffinity.get(key);
    genreAffinity.set(key, {
      weight: (prev?.weight ?? 0) + weight,
      sourceLabel: prev && prev.weight >= weight ? prev.sourceLabel : sourceLabel,
    });
  };

  // 1. User-selected preferred genres
  for (const genre of input.preferredGenres) {
    bumpGenre(genre, 5, `Matches your selected ${genre} preference`);
  }

  // 2. Followed artists
  for (const artist of input.catalogArtists) {
    if (followedArtistSet.has(artist.id)) {
      bumpArtist(artist.name, 6, `Because you follow ${artist.name}`);
      bumpGenre(artist.genre, 3, `Inspired by your followed ${artist.genre} artists`);
    }
  }

  // 3. Favorite tracks (deduplicated by canonical ID)
  const seenFavCanonical = new Set<string>();
  for (const trackId of input.favoriteTrackIds) {
    const track = rawTrackMap.get(trackId);
    if (!track) continue;
    const canonId = resolveCanonicalTrackId(track);
    if (seenFavCanonical.has(canonId)) continue;
    seenFavCanonical.add(canonId);
    bumpArtist(track.artist, 5, `Because you favorited "${track.title}"`);
    bumpGenre(track.genre, 4, `Similar ${track.genre} feel to "${track.title}"`);
  }

  // 4. Listening history (weighted by recency)
  input.listeningHistory.slice(0, 30).forEach((entry, idx) => {
    const recencyWeight = Math.max(1, 4 - Math.floor(idx / 8));
    if (entry.artist) {
      bumpArtist(entry.artist, recencyWeight, `Because you listened to ${entry.artist}`);
    }
    const matched = rawTrackMap.get(entry.trackId);
    if (matched) {
      bumpGenre(
        matched.genre,
        recencyWeight,
        `Based on your recent ${matched.genre} listening`,
      );
    }
  });

  // 5. Playlist contents
  for (const playlist of input.userPlaylists) {
    for (const trackId of playlist.trackIds) {
      playlistCanonicalSet.add(canonicalKeyForTrackId(trackId));
      const track = rawTrackMap.get(trackId);
      if (!track) continue;
      playlistArtistMap.set(normalizeText(track.artist), playlist.name);
      bumpArtist(track.artist, 3, `Fits your "${playlist.name}" playlist`);
      bumpGenre(track.genre, 2.5, `Matches the ${track.genre} mood in "${playlist.name}"`);
    }
  }

  // 6. Saved albums
  for (const album of input.catalogAlbums) {
    if (savedAlbumSet.has(album.id)) {
      bumpArtist(album.artist, 4, `From the artist of your saved album "${album.title}"`);
      bumpGenre(album.genre, 3, `Matches your saved ${album.genre} albums`);
    }
  }

  // Score candidate tracks for "Recommended for You"
  const recommendedCandidates: RecommendedTrackItem[] = allTracks
    .filter((track) => !isFavorite(track))
    .map((track) => {
      let score = 0;
      let reason = `Popular ${track.genre} pick`;
      let signalType: RecommendedTrackItem['signalType'] = 'trending';

      const canonId = resolveCanonicalTrackId(track);
      const artistMatch = artistAffinity.get(normalizeText(track.artist));
      const genreMatch = genreAffinity.get(normalizeText(track.genre));
      const playlistName = playlistArtistMap.get(normalizeText(track.artist));

      if (savedAlbumSet.has(track.albumId)) {
        score += 9;
        reason = `From your saved album "${track.album}"`;
        signalType = 'saved-album';
      }

      if (artistMatch) {
        score += artistMatch.weight * 1.4;
        reason = artistMatch.sourceLabel;
        signalType = 'artist-affinity';
      } else if (playlistName) {
        score += 7;
        reason = `Complements your "${playlistName}" playlist`;
        signalType = 'playlist-context';
      }

      if (genreMatch) {
        score += genreMatch.weight * 1.1;
        if (!artistMatch && !savedAlbumSet.has(track.albumId)) {
          reason = genreMatch.sourceLabel;
          signalType = 'genre-preference';
        }
      }

      // Slight novelty boost for tracks not already in playlists or just played
      if (!playlistCanonicalSet.has(canonId)) score += 1.5;
      if (recentCanonicalSet.has(canonId)) score -= 2.5;

      // Normalize popularity gently (0 - 2.5 pts)
      score += Math.min(2.5, Math.log10(Math.max(10, track.plays)) * 0.4);

      // Refresh rotation tie-breaker so clicking Refresh surfaces fresh picks cleanly
      if (seed > 0) {
        score += deterministicNoise(canonId, seed) * 3.5;
      }

      return {
        track,
        score: Number(score.toFixed(2)),
        reason,
        signalType,
      };
    })
    .sort((a, b) => b.score - a.score);

  const recommendedForYou = recommendedCandidates.slice(0, 8);

  // Discover New Artists (exclude already-followed artists)
  const discoverNewArtists: RecommendedArtistItem[] = input.catalogArtists
    .filter((artist) => !followedArtistSet.has(artist.id))
    .map((artist) => {
      const genreMatch = genreAffinity.get(normalizeText(artist.genre));
      const relatedToFollowed = artist.relatedArtistIds.find((relId) =>
        followedArtistSet.has(relId),
      );
      const relatedArtistObj = relatedToFollowed
        ? input.catalogArtists.find((a) => a.id === relatedToFollowed)
        : undefined;

      let score = Math.log10(Math.max(100, artist.monthlyListeners));
      let reason = `Trending ${artist.genre} artist to explore`;

      if (relatedArtistObj) {
        score += 8;
        reason = `Similar to ${relatedArtistObj.name}, whom you follow`;
      } else if (genreMatch) {
        score += genreMatch.weight * 1.2;
        reason = `New ${artist.genre} artist matching your taste`;
      }

      if (seed > 0) {
        score += deterministicNoise(artist.id, seed + 7) * 2.5;
      }

      return { artist, score: Number(score.toFixed(2)), reason };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  // Similar Tracks & Albums anchored to active track or most recent play / favorite
  let anchorTrack: PlayableTrack | null = input.activeTrack ?? null;
  if (!anchorTrack && input.recentlyPlayedTrackIds[0]) {
    anchorTrack = rawTrackMap.get(input.recentlyPlayedTrackIds[0]) ?? null;
  }
  if (!anchorTrack && input.favoriteTrackIds[0]) {
    anchorTrack = rawTrackMap.get(input.favoriteTrackIds[0]) ?? null;
  }
  if (!anchorTrack) {
    anchorTrack = allTracks[0] ?? null;
  }

  const anchorCanonicalId = anchorTrack ? resolveCanonicalTrackId(anchorTrack) : null;
  const anchorArtistObj = anchorTrack
    ? input.catalogArtists.find((a) => a.id === anchorTrack.artistId)
    : undefined;
  const relatedArtistIds = new Set(anchorArtistObj?.relatedArtistIds ?? []);

  const similarTracks: RecommendedTrackItem[] = anchorTrack
    ? allTracks
        .filter(
          (t) =>
            t.id !== anchorTrack.id &&
            resolveCanonicalTrackId(t) !== anchorCanonicalId,
        )
        .map((track) => {
          let score = 0;
          let reason = `Similar vibe to "${anchorTrack.title}"`;
          if (normalizeText(track.genre) === normalizeText(anchorTrack.genre)) {
            score += 6;
            reason = `Same ${track.genre} sound as "${anchorTrack.title}"`;
          }
          if (relatedArtistIds.has(track.artistId)) {
            score += 7;
            reason = `Related artist to ${anchorTrack.artist}`;
          } else if (normalizeText(track.artist) === normalizeText(anchorTrack.artist)) {
            score += 5;
            reason = `More by ${anchorTrack.artist}`;
          }
          if (Math.abs(track.releaseYear - anchorTrack.releaseYear) <= 1) {
            score += 1;
          }
          if (seed > 0) {
            score += deterministicNoise(resolveCanonicalTrackId(track), seed + 13) * 2;
          }
          return {
            track,
            score: Number(score.toFixed(2)),
            reason,
            signalType: 'similar-listening' as const,
          };
        })
        .filter((item) => item.score >= 5)
        .sort((a, b) => b.score - a.score)
        .slice(0, 6)
    : [];

  const similarAlbums: RecommendedAlbumItem[] = input.catalogAlbums
    .filter((album) => !savedAlbumSet.has(album.id))
    .map((album) => {
      const genreMatch = genreAffinity.get(normalizeText(album.genre));
      const artistMatch = artistAffinity.get(normalizeText(album.artist));
      let score = album.isNewRelease ? 3 : 1;
      let reason = `Highlighted ${album.genre} release`;

      if (anchorTrack && normalizeText(album.genre) === normalizeText(anchorTrack.genre)) {
        score += 6;
        reason = `Similar ${album.genre} album to "${anchorTrack.album}"`;
      } else if (artistMatch) {
        score += 5;
        reason = `By ${album.artist}, an artist you listen to`;
      } else if (genreMatch) {
        score += genreMatch.weight;
        reason = `Matches your ${album.genre} listening`;
      }

      if (seed > 0) {
        score += deterministicNoise(album.id, seed + 19) * 2;
      }

      return { album, score: Number(score.toFixed(2)), reason };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  // Recently Discovered: canonical deduplicated discovered tracks first, then newest catalog tracks
  const discoveredUnique = deduplicateTrackCollection(input.discoveredTracks)
    .map((track) => ({ ...track, canonicalId: resolveCanonicalTrackId(track) }))
    .filter((t) => !isDismissed(t));

  const discoveredReal: RecommendedTrackItem[] = discoveredUnique
    .slice(0, 6)
    .map((track) => ({
      track,
      score: 10,
      reason: 'Recently discovered',
      signalType: 'similar-listening',
    }));

  const recentlyDiscovered: RecommendedTrackItem[] =
    discoveredReal.length > 0
      ? discoveredReal
      : [...allTracks]
          .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
          .slice(0, 6)
          .map((track) => ({
            track,
            score: 5,
            reason: `Fresh ${track.genre} addition (${track.releaseYear})`,
            signalType: 'trending',
          }));

  // Trending & Popular
  const trendingTracks: RecommendedTrackItem[] = [...allTracks]
    .sort((a, b) => b.plays - a.plays)
    .slice(0, 6)
    .map((track) => ({
      track,
      score: track.plays,
      reason: `Popular ${track.genre} track`,
      signalType: 'trending',
    }));

  return {
    enabled: true,
    recommendedForYou,
    discoverNewArtists,
    similarTracks,
    similarAlbums,
    recentlyDiscovered,
    trendingTracks,
    anchorTrackTitle: anchorTrack?.title ?? null,
  };
}
