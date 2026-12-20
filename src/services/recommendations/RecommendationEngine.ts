import type { Album, Artist, Playlist, ProviderId } from '../../core/types/music';
import {
  cleanDisplayTitle,
  computeCanonicalTrackId,
  deduplicateTrackCollection,
  resolveCanonicalTrackId,
} from '../music/core/CanonicalTrackIdentity';
import type { MusicProviderId } from '../music/core/types';
import type { PlayableTrack } from '../playback/PlaybackState';
import type { RecordedPlaybackEvent } from '../stats/ListeningStatsEngine';
import type { AffinityScoreEntry, ListeningHistoryEntry } from '../supabase/types';
import type { UserMusicPreferencesPayload } from '../supabase/personalizationDb';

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
    | 'replay-favorite'
    | 'related-artist'
    | 'discovery'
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

export interface ComputedMusicProfile extends UserMusicPreferencesPayload {
  readonly hasSufficientHistory: boolean;
  readonly profileSignature: string;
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
  readonly playbackEvents?: readonly RecordedPlaybackEvent[];
  readonly persistedPreferences?: UserMusicPreferencesPayload | null;
  readonly userPlaylists: readonly Playlist[];
  readonly preferredGenres: readonly string[];
  readonly dismissedTrackIds: readonly string[];
  readonly activeTrack?: PlayableTrack | null;
  readonly refreshSeed?: number;
}

export interface RecommendationBundle {
  readonly enabled: boolean;
  readonly isPersonalized: boolean;
  readonly isDiscoveryFallback: boolean;
  readonly profileSignature: string;
  readonly preferences: ComputedMusicProfile;
  readonly yourFeed: readonly RecommendedTrackItem[];
  readonly recommendedForYou: readonly RecommendedTrackItem[];
  readonly discoverNewArtists: readonly RecommendedArtistItem[];
  readonly similarTracks: readonly RecommendedTrackItem[];
  readonly similarAlbums: readonly RecommendedAlbumItem[];
  readonly recentlyDiscovered: readonly RecommendedTrackItem[];
  readonly trendingTracks: readonly RecommendedTrackItem[];
  readonly anchorTrackTitle: string | null;
}

const KNOWN_PROVIDERS = new Set<string>([
  'internet-archive',
  'jamendo',
  'audius',
  'ccmixter',
  'openverse',
  'wikimedia',
  'youtube',
  'soundcloud',
  'jiosaavn',
  'spotify',
  'placeholder',
]);

function deterministicNoise(id: string, seed: number): number {
  let hash = seed * 2654435761;
  for (let i = 0; i < id.length; i += 1) {
    hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
  }
  return (Math.abs(hash) % 100) / 100;
}

function normalizeText(value: string | undefined | null): string {
  return (value ?? '').trim().toLowerCase();
}

function isMeaningfulGenre(genre: string | undefined | null): boolean {
  const clean = normalizeText(genre);
  return Boolean(
    clean &&
      clean !== 'uncategorized' &&
      clean !== 'unknown' &&
      clean !== 'music' &&
      clean !== 'all',
  );
}

function mapRawProviderToCore(raw: string): ProviderId {
  const norm = normalizeText(raw);
  if (norm === 'archive') return 'internet-archive';
  if (norm === 'mock') return 'placeholder';
  if (KNOWN_PROVIDERS.has(norm)) return norm as ProviderId;
  return 'internet-archive';
}

function mapRawProviderToMusic(raw: string): MusicProviderId | undefined {
  const norm = normalizeText(raw);
  if (norm === 'internet-archive') return 'archive';
  if (norm === 'placeholder') return 'mock';
  const validMusicProviders = new Set<string>([
    'archive',
    'jamendo',
    'audius',
    'ccmixter',
    'openverse',
    'wikimedia',
    'youtube',
    'soundcloud',
    'jiosaavn',
    'spotify',
    'mock',
  ]);
  return validMusicProviders.has(norm) ? (norm as MusicProviderId) : undefined;
}

function hashSignature(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `sig-${(h >>> 0).toString(36)}`;
}

/**
 * Hydrates unique Recently Played tracks ordered strictly by most recent timestamp.
 * Reuses live catalog metadata when available, and falls back to the metadata
 * persisted directly on listening_history rows so older and cross-device tracks
 * always display with title, artist, and artwork.
 */
export function extractRecentlyPlayedTracks(
  listeningHistory: readonly ListeningHistoryEntry[],
  catalogTracks: readonly PlayableTrack[],
  limit = 12,
): PlayableTrack[] {
  const byId = new Map<string, PlayableTrack>();
  const byCanonical = new Map<string, PlayableTrack>();

  for (const track of catalogTracks) {
    if (!byId.has(track.id)) byId.set(track.id, track);
    const canon = resolveCanonicalTrackId(track);
    if (!byCanonical.has(canon)) byCanonical.set(canon, track);
  }

  const sortedHistory = [...listeningHistory]
    .filter((entry) => entry.skipped !== true && entry.trackId && entry.providerId !== 'placeholder')
    .sort((a, b) => Date.parse(b.playedAt) - Date.parse(a.playedAt));

  const seenCanonical = new Set<string>();
  const result: PlayableTrack[] = [];

  for (const entry of sortedHistory) {
    const matched = byId.get(entry.trackId);
    const title = cleanDisplayTitle(entry.title || matched?.title || '');
    const artist = (entry.artist || matched?.artist || '').trim();
    const album = (entry.album || matched?.album || 'Single').trim();

    // Skip rows with neither catalog match nor persisted title metadata
    if (!matched && !title) continue;

    const canonId = matched
      ? resolveCanonicalTrackId(matched)
      : computeCanonicalTrackId({
          id: entry.trackId,
          title: title || entry.trackId,
          artist: artist || 'Unknown Artist',
          album,
          duration: entry.totalDurationSec ?? entry.durationPlayed,
        });

    if (seenCanonical.has(canonId)) continue;
    const matchedByCanon = matched ?? byCanonical.get(canonId);
    seenCanonical.add(canonId);

    if (matchedByCanon) {
      result.push({
        ...matchedByCanon,
        canonicalId: canonId,
        artworkUrl: matchedByCanon.artworkUrl || entry.artworkUrl || '',
        genre:
          isMeaningfulGenre(matchedByCanon.genre)
            ? matchedByCanon.genre
            : entry.genre || matchedByCanon.genre || 'Music',
      });
    } else {
      const releaseYear = (() => {
        const d = new Date(entry.playedAt);
        return Number.isNaN(d.getTime()) ? new Date().getFullYear() : d.getFullYear();
      })();
      const coreProvider = mapRawProviderToCore(String(entry.providerId));
      const musicProvider = mapRawProviderToMusic(String(entry.providerId));

      result.push({
        id: entry.trackId,
        canonicalId: canonId,
        title: title || 'Untitled Track',
        artist: artist || 'Unknown Artist',
        artistId: `art:${normalizeText(artist || 'unknown').replace(/\s+/g, '-')}`,
        album: album || 'Single',
        albumId: `alb:${normalizeText(album || 'single').replace(/\s+/g, '-')}`,
        durationSec: Math.max(0, Math.round(entry.totalDurationSec || entry.durationPlayed || 0)),
        genre: isMeaningfulGenre(entry.genre) ? entry.genre! : 'Music',
        releaseYear,
        plays: 1,
        artworkUrl: entry.artworkUrl || '',
        addedAt: entry.playedAt,
        providerId: coreProvider,
        musicProviderId: musicProvider,
        providerTrackId: entry.providerTrackId || entry.trackId,
        playbackMethod: 'direct-audio',
        sourceUrl: null,
        availabilityStatus: 'available',
      });
    }

    if (result.length >= limit) break;
  }

  return result;
}

/**
 * Computes an aggregated, weighted listening taste profile suitable for
 * persisting in public.user_music_preferences and driving live recommendations.
 */
export function computeUserMusicPreferences(input: {
  readonly listeningHistory: readonly ListeningHistoryEntry[];
  readonly playbackEvents?: readonly RecordedPlaybackEvent[];
  readonly catalogTracks: readonly PlayableTrack[];
  readonly favoriteTrackIds: readonly string[];
  readonly followedArtistIds?: readonly string[];
  readonly catalogArtists?: readonly Artist[];
  readonly userPlaylists?: readonly Playlist[];
  readonly preferredGenres?: readonly string[];
  readonly persistedPreferences?: UserMusicPreferencesPayload | null;
}): ComputedMusicProfile {
  const rawTrackMap = new Map<string, PlayableTrack>();
  for (const track of input.catalogTracks) {
    if (!rawTrackMap.has(track.id)) rawTrackMap.set(track.id, track);
  }

  const artistScores = new Map<string, { display: string; score: number; count: number }>();
  const genreScores = new Map<string, { display: string; score: number; count: number }>();
  const playCounts = new Map<string, number>();
  const skipCountsMap = new Map<string, number>();
  const artistSkipCounts = new Map<string, number>();

  const bumpArtist = (name: string | undefined | null, weight: number, countDelta = 1) => {
    const clean = (name ?? '').trim();
    const key = normalizeText(clean);
    if (!key || key === 'unknown artist') return;
    const prev = artistScores.get(key);
    artistScores.set(key, {
      display: prev?.display ?? clean,
      score: Number(((prev?.score ?? 0) + weight).toFixed(2)),
      count: (prev?.count ?? 0) + countDelta,
    });
  };

  const bumpGenre = (genre: string | undefined | null, weight: number, countDelta = 1) => {
    if (!isMeaningfulGenre(genre)) return;
    const clean = genre!.trim();
    const key = normalizeText(clean);
    const prev = genreScores.get(key);
    genreScores.set(key, {
      display: prev?.display ?? clean,
      score: Number(((prev?.score ?? 0) + weight).toFixed(2)),
      count: (prev?.count ?? 0) + countDelta,
    });
  };

  // Seed gently from persisted cross-device preferences if available
  if (input.persistedPreferences) {
    for (const entry of input.persistedPreferences.topArtists.slice(0, 12)) {
      bumpArtist(entry.name, Math.min(8, entry.score * 0.4), 0);
    }
    for (const entry of input.persistedPreferences.topGenres.slice(0, 10)) {
      bumpGenre(entry.name, Math.min(6, entry.score * 0.4), 0);
    }
    for (const [id, count] of Object.entries(input.persistedPreferences.skipCounts ?? {})) {
      if (Number.isFinite(count) && count > 0) {
        skipCountsMap.set(id, Math.max(skipCountsMap.get(id) ?? 0, count));
      }
    }
  }

  // Analyze genuine listening history (bounded to most recent 100 entries)
  const validHistory = [...input.listeningHistory]
    .filter((entry) => entry.skipped !== true && entry.providerId !== 'placeholder')
    .sort((a, b) => Date.parse(b.playedAt) - Date.parse(a.playedAt))
    .slice(0, 100);

  let historySkips = 0;
  for (const entry of input.listeningHistory) {
    if (entry.skipped === true) {
      historySkips += 1;
      const matched = rawTrackMap.get(entry.trackId);
      const canon = matched
        ? resolveCanonicalTrackId(matched)
        : computeCanonicalTrackId({
            id: entry.trackId,
            title: entry.title || entry.trackId,
            artist: entry.artist || 'Unknown Artist',
            album: entry.album || 'Single',
          });
      skipCountsMap.set(canon, (skipCountsMap.get(canon) ?? 0) + 1);
      skipCountsMap.set(entry.trackId, (skipCountsMap.get(entry.trackId) ?? 0) + 1);
      const artistKey = normalizeText(entry.artist || matched?.artist);
      if (artistKey) artistSkipCounts.set(artistKey, (artistSkipCounts.get(artistKey) ?? 0) + 1);
    }
  }

  validHistory.forEach((entry, idx) => {
    const matched = rawTrackMap.get(entry.trackId);
    const recencyWeight = Math.max(1, 5 - Math.floor(idx / 8));
    const completionBonus = entry.completed ? 1.8 : 0;
    const totalWeight = recencyWeight + completionBonus;

    const artist = entry.artist || matched?.artist;
    const genre = isMeaningfulGenre(entry.genre) ? entry.genre : matched?.genre;

    bumpArtist(artist, totalWeight, 1);
    bumpGenre(genre, totalWeight * 0.85, 1);

    const canon = matched
      ? resolveCanonicalTrackId(matched)
      : computeCanonicalTrackId({
          id: entry.trackId,
          title: entry.title || entry.trackId,
          artist: artist || 'Unknown Artist',
          album: entry.album || 'Single',
        });
    playCounts.set(canon, (playCounts.get(canon) ?? 0) + 1);
  });

  // Analyze recorded skip events (reduces recommendation weight for skipped songs)
  let eventSkips = 0;
  for (const evt of (input.playbackEvents ?? []).slice(0, 200)) {
    if (evt.outcome !== 'skipped') continue;
    eventSkips += 1;
    const matched = rawTrackMap.get(evt.trackId);
    const canon = matched
      ? resolveCanonicalTrackId(matched)
      : computeCanonicalTrackId({
          id: evt.trackId,
          title: evt.title || evt.trackId,
          artist: evt.artist || 'Unknown Artist',
          album: evt.album || 'Single',
        });
    skipCountsMap.set(canon, (skipCountsMap.get(canon) ?? 0) + 1);
    skipCountsMap.set(evt.trackId, (skipCountsMap.get(evt.trackId) ?? 0) + 1);
    const artistKey = normalizeText(evt.artist || matched?.artist);
    if (artistKey) artistSkipCounts.set(artistKey, (artistSkipCounts.get(artistKey) ?? 0) + 1);
  }

  // Favorites boost (extra weight for liked songs)
  const seenFavCanon = new Set<string>();
  for (const favId of input.favoriteTrackIds) {
    const track = rawTrackMap.get(favId);
    if (!track) continue;
    const canon = resolveCanonicalTrackId(track);
    if (seenFavCanon.has(canon)) continue;
    seenFavCanon.add(canon);
    bumpArtist(track.artist, 6, 1);
    bumpGenre(track.genre, 4.5, 1);
  }

  // Followed artists boost
  const followedSet = new Set(input.followedArtistIds ?? []);
  for (const artist of input.catalogArtists ?? []) {
    if (followedSet.has(artist.id)) {
      bumpArtist(artist.name, 6.5, 1);
      bumpGenre(artist.genre, 3, 1);
    }
  }

  // Playlist contents boost
  for (const playlist of input.userPlaylists ?? []) {
    for (const trackId of playlist.trackIds.slice(0, 40)) {
      const track = rawTrackMap.get(trackId);
      if (!track) continue;
      bumpArtist(track.artist, 2.5, 0);
      bumpGenre(track.genre, 2, 0);
    }
  }

  // Explicitly selected preferred genres
  for (const genre of input.preferredGenres ?? []) {
    bumpGenre(genre, 4, 0);
  }

  const topArtists: AffinityScoreEntry[] = Array.from(artistScores.entries())
    .map(([key, value]) => {
      const skips = artistSkipCounts.get(key) ?? 0;
      const adjusted = Math.max(0.5, value.score - Math.max(0, skips - 2) * 1.2);
      return { name: value.display, score: Number(adjusted.toFixed(2)), count: value.count };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);

  const topGenres: AffinityScoreEntry[] = Array.from(genreScores.values())
    .map((value) => ({
      name: value.display,
      score: Number(value.score.toFixed(2)),
      count: value.count,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 15);

  const replayedTrackIds = Array.from(playCounts.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
    .slice(0, 60);

  const skipCountsObj: Record<string, number> = {};
  for (const [key, count] of Array.from(skipCountsMap.entries()).slice(0, 120)) {
    skipCountsObj[key] = count;
  }

  const skippedTrackIds = Array.from(skipCountsMap.entries())
    .filter(([, count]) => count >= 1)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
    .slice(0, 100);

  const totalListens = Math.max(
    validHistory.length,
    input.persistedPreferences?.totalListens ?? 0,
  );
  const totalSkips = Math.max(
    historySkips + eventSkips,
    input.persistedPreferences?.totalSkips ?? 0,
  );

  const hasPlaylistTracks = (input.userPlaylists ?? []).some((pl) => pl.trackIds.length > 0);
  const hasSufficientHistory =
    totalListens >= 3 ||
    input.favoriteTrackIds.length >= 2 ||
    hasPlaylistTracks ||
    (input.persistedPreferences?.totalListens ?? 0) >= 3;

  const signatureSource = [
    totalListens,
    totalSkips,
    input.favoriteTrackIds.length,
    topArtists.slice(0, 5).map((a) => `${a.name}:${a.count}`).join(','),
    topGenres.slice(0, 4).map((g) => `${g.name}:${g.count}`).join(','),
    skippedTrackIds.slice(0, 6).join(','),
    replayedTrackIds.slice(0, 6).join(','),
  ].join('|');

  return {
    topArtists,
    topGenres,
    replayedTrackIds,
    skippedTrackIds,
    skipCounts: skipCountsObj,
    totalListens,
    totalSkips,
    hasSufficientHistory,
    profileSignature: hashSignature(signatureSource),
  };
}

/**
 * Transparent, metadata-driven recommendation engine.
 * Deduplicates multi-provider tracks into canonical songs and computes explainable
 * suggestions exclusively from the user's own listening history, replays, skips,
 * favorites, playlists, saved albums, followed artists, and preferred genres.
 * Automatically falls back to live popular discovery for new users.
 */
export function buildRecommendations(input: RecommendationInput): RecommendationBundle {
  const emptyProfile: ComputedMusicProfile = {
    topArtists: [],
    topGenres: [],
    replayedTrackIds: [],
    skippedTrackIds: [],
    skipCounts: {},
    totalListens: 0,
    totalSkips: 0,
    hasSufficientHistory: false,
    profileSignature: 'sig-disabled',
  };

  if (!input.enabled) {
    return {
      enabled: false,
      isPersonalized: false,
      isDiscoveryFallback: false,
      profileSignature: 'sig-disabled',
      preferences: emptyProfile,
      yourFeed: [],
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

  // Recent canonical set built from BOTH recentlyPlayedTrackIds and latest non-skipped history
  const recentCanonicalList: string[] = [];
  const seenRecentCanon = new Set<string>();
  for (const id of input.recentlyPlayedTrackIds) {
    const canon = canonicalKeyForTrackId(id);
    if (!seenRecentCanon.has(canon)) {
      seenRecentCanon.add(canon);
      recentCanonicalList.push(canon);
    }
  }
  for (const entry of input.listeningHistory) {
    if (entry.skipped === true) continue;
    const matched = rawTrackMap.get(entry.trackId);
    const canon = matched
      ? resolveCanonicalTrackId(matched)
      : entry.title
        ? computeCanonicalTrackId({
            id: entry.trackId,
            title: entry.title,
            artist: entry.artist || 'Unknown Artist',
            album: entry.album || 'Single',
          })
        : entry.trackId;
    if (!seenRecentCanon.has(canon)) {
      seenRecentCanon.add(canon);
      recentCanonicalList.push(canon);
    }
    if (recentCanonicalList.length >= 12) break;
  }
  const recentCanonicalSet = new Set(recentCanonicalList.slice(0, 12));

  const allTracks = combinedUniqueTracks.filter((t) => !isDismissed(t));

  // Build transparent aggregated preference profile (including skips & replays)
  const preferences = computeUserMusicPreferences({
    listeningHistory: input.listeningHistory,
    playbackEvents: input.playbackEvents,
    catalogTracks: [...input.catalogTracks, ...input.discoveredTracks],
    favoriteTrackIds: input.favoriteTrackIds,
    followedArtistIds: input.followedArtistIds,
    catalogArtists: input.catalogArtists,
    userPlaylists: input.userPlaylists,
    preferredGenres: input.preferredGenres,
    persistedPreferences: input.persistedPreferences,
  });

  // Track-level listen counts and skip counts
  const trackListenCount = new Map<string, number>();
  for (const entry of input.listeningHistory) {
    if (entry.skipped === true) continue;
    const matched = rawTrackMap.get(entry.trackId);
    const canon = matched
      ? resolveCanonicalTrackId(matched)
      : computeCanonicalTrackId({
          id: entry.trackId,
          title: entry.title || entry.trackId,
          artist: entry.artist || 'Unknown Artist',
          album: entry.album || 'Single',
        });
    trackListenCount.set(canon, (trackListenCount.get(canon) ?? 0) + 1);
  }

  // Build transparent affinity profiles for explainable reasons
  const artistAffinity = new Map<string, { weight: number; sourceLabel: string; skipCount: number }>();
  const genreAffinity = new Map<string, { weight: number; sourceLabel: string }>();
  const playlistCanonicalSet = new Set<string>();
  const playlistArtistMap = new Map<string, string>();
  const replayedGenres = new Set<string>();
  const replayedArtists = new Set<string>();

  const bumpArtist = (artistName: string, weight: number, sourceLabel: string) => {
    const key = normalizeText(artistName);
    if (!key) return;
    const prev = artistAffinity.get(key);
    artistAffinity.set(key, {
      weight: (prev?.weight ?? 0) + weight,
      sourceLabel: prev && prev.weight >= weight ? prev.sourceLabel : sourceLabel,
      skipCount: prev?.skipCount ?? 0,
    });
  };

  const bumpGenre = (genre: string, weight: number, sourceLabel: string) => {
    if (!isMeaningfulGenre(genre)) return;
    const key = normalizeText(genre);
    const prev = genreAffinity.get(key);
    genreAffinity.set(key, {
      weight: (prev?.weight ?? 0) + weight,
      sourceLabel: prev && prev.weight >= weight ? prev.sourceLabel : sourceLabel,
    });
  };

  // Seed persisted cross-device preferences lightly
  if (input.persistedPreferences) {
    for (const a of input.persistedPreferences.topArtists.slice(0, 10)) {
      bumpArtist(a.name, Math.min(6, a.score * 0.35), `Inspired by your listening to ${a.name}`);
    }
    for (const g of input.persistedPreferences.topGenres.slice(0, 8)) {
      bumpGenre(g.name, Math.min(4.5, g.score * 0.35), `Matches your ${g.name} taste`);
    }
  }

  // 1. User-selected preferred genres
  for (const genre of input.preferredGenres) {
    bumpGenre(genre, 5, `Matches your selected ${genre} preference`);
  }

  // 2. Followed artists
  for (const artist of input.catalogArtists) {
    if (followedArtistSet.has(artist.id)) {
      bumpArtist(artist.name, 6.5, `Because you follow ${artist.name}`);
      bumpGenre(artist.genre, 3, `Inspired by your followed ${artist.genre} artists`);
    }
  }

  // 3. Favorite tracks (extra weight for liked songs)
  const seenFavCanonical = new Set<string>();
  for (const trackId of input.favoriteTrackIds) {
    const track = rawTrackMap.get(trackId);
    if (!track) continue;
    const canonId = resolveCanonicalTrackId(track);
    if (seenFavCanonical.has(canonId)) continue;
    seenFavCanonical.add(canonId);
    replayedArtists.add(normalizeText(track.artist));
    if (isMeaningfulGenre(track.genre)) replayedGenres.add(normalizeText(track.genre));
    bumpArtist(track.artist, 6.5, `Because you liked "${cleanDisplayTitle(track.title)}"`);
    bumpGenre(track.genre, 4.5, `Similar ${track.genre} feel to "${cleanDisplayTitle(track.title)}"`);
  }

  // 4. Listening history (weighted by recency, completion, and repeat plays)
  const sortedValidHistory = [...input.listeningHistory]
    .filter((entry) => entry.skipped !== true)
    .sort((a, b) => Date.parse(b.playedAt) - Date.parse(a.playedAt))
    .slice(0, 60);

  sortedValidHistory.forEach((entry, idx) => {
    const recencyWeight = Math.max(1, 5 - Math.floor(idx / 8));
    const completionBonus = entry.completed ? 1.5 : 0;
    const matched = rawTrackMap.get(entry.trackId);
    const canonId = matched ? resolveCanonicalTrackId(matched) : entry.trackId;
    const replayCount = trackListenCount.get(canonId) ?? 1;
    const replayMultiplier = replayCount >= 3 ? 1.45 : replayCount === 2 ? 1.2 : 1;
    const artistName = entry.artist || matched?.artist;
    const genreName = isMeaningfulGenre(entry.genre) ? entry.genre : matched?.genre;

    if (replayCount >= 2) {
      if (artistName) replayedArtists.add(normalizeText(artistName));
      if (genreName) replayedGenres.add(normalizeText(genreName));
    }

    if (artistName) {
      bumpArtist(
        artistName,
        (recencyWeight + completionBonus) * replayMultiplier,
        replayCount >= 2
          ? `Because you replay ${artistName}`
          : `Because you listened to ${artistName}`,
      );
    }
    if (genreName) {
      bumpGenre(
        genreName,
        (recencyWeight + completionBonus * 0.5) * 0.9,
        `Based on your recent ${genreName} listening`,
      );
    }
  });

  // Track artist skip frequencies to gently lower skipped-artist weight
  for (const evt of input.playbackEvents ?? []) {
    if (evt.outcome !== 'skipped') continue;
    const key = normalizeText(evt.artist);
    if (!key) continue;
    const existing = artistAffinity.get(key);
    if (existing) {
      artistAffinity.set(key, { ...existing, skipCount: existing.skipCount + 1 });
    } else {
      artistAffinity.set(key, {
        weight: 0,
        sourceLabel: '',
        skipCount: 1,
      });
    }
  }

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

  const isPersonalized = preferences.hasSufficientHistory;
  const isDiscoveryFallback = !isPersonalized;

  // Score candidate tracks using the 5-tier weighted ranking:
  // (1) frequent artists -> (2) enjoyed genres -> (3) similar to replayed/liked
  // -> (4) related/new artists -> (5) discovery outside usual tastes
  const scoredCandidates: RecommendedTrackItem[] = allTracks
    .filter((track) => !isFavorite(track))
    .map((track) => {
      const canonId = resolveCanonicalTrackId(track);
      const artistKey = normalizeText(track.artist);
      const genreKey = normalizeText(track.genre);
      const artistMatch = artistAffinity.get(artistKey);
      const genreMatch = genreAffinity.get(genreKey);
      const playlistName = playlistArtistMap.get(artistKey);
      const skipCount =
        (preferences.skipCounts[canonId] ?? 0) +
        (preferences.skipCounts[track.id] ?? 0);
      const listenCount = trackListenCount.get(canonId) ?? 0;

      let score = 0;
      let reason = isMeaningfulGenre(track.genre)
        ? `Popular ${track.genre} discovery`
        : 'Popular pick right now';
      let signalType: RecommendedTrackItem['signalType'] = isDiscoveryFallback
        ? 'discovery'
        : 'trending';

      if (isDiscoveryFallback) {
        // New user experience: prioritize popular live tracks & preferred genre hints
        score += Math.min(8, Math.log10(Math.max(10, track.plays)) * 1.4);
        if (genreMatch) {
          score += genreMatch.weight * 0.9;
          reason = `Popular ${track.genre} pick to start your feed`;
          signalType = 'genre-preference';
        }
        if (skipCount > 0) {
          score -= skipCount * 4.5;
        }
      } else {
        // Tier 1: Saved album & frequent artists
        if (savedAlbumSet.has(track.albumId)) {
          score += 9;
          reason = `From your saved album "${track.album}"`;
          signalType = 'saved-album';
        }

        if (artistMatch && artistMatch.weight > 0) {
          score += artistMatch.weight * 1.5;
          reason = artistMatch.sourceLabel;
          signalType = replayedArtists.has(artistKey)
            ? 'replay-favorite'
            : 'artist-affinity';
        } else if (playlistName) {
          score += 7;
          reason = `Complements your "${playlistName}" playlist`;
          signalType = 'playlist-context';
        }

        // Tier 2: Enjoyed genres
        if (genreMatch) {
          score += genreMatch.weight * 1.15;
          if (!artistMatch?.weight && !savedAlbumSet.has(track.albumId)) {
            reason = genreMatch.sourceLabel;
            signalType = 'genre-preference';
          }
        }

        // Tier 3: Similar feel to repeatedly played or liked tracks
        if (
          !artistMatch?.weight &&
          replayedGenres.has(genreKey) &&
          isMeaningfulGenre(track.genre)
        ) {
          score += 3.5;
          reason = `Matches the ${track.genre} vibe you replay`;
          signalType = 'similar-listening';
        }

        // Tier 4: New/unheard artists in matching taste space
        if ((!artistMatch || artistMatch.weight === 0) && genreMatch && listenCount === 0) {
          score += 2.2;
          signalType = 'related-artist';
          reason = `New ${track.genre} artist matching your taste`;
        }

        // Tier 5: Light popularity & discovery bonus so feed stays fresh outside usual tastes
        const popularityBoost = Math.min(2.8, Math.log10(Math.max(10, track.plays)) * 0.45);
        score += popularityBoost;
        if (!artistMatch?.weight && !genreMatch && !playlistName) {
          signalType = 'discovery';
          reason = isMeaningfulGenre(track.genre)
            ? `Fresh ${track.genre} discovery`
            : 'Trending pick outside your usual rotation';
        }

        // Novelty boost for tracks not already in user playlists
        if (!playlistCanonicalSet.has(canonId)) score += 1.2;

        // Avoid recommending tracks heavily skipped by the user
        if (skipCount > 0) {
          score -= skipCount * 4.5;
        }
        if (artistMatch && artistMatch.skipCount >= 3 && artistMatch.weight < 6) {
          score -= (artistMatch.skipCount - 2) * 1.5;
        }

        // Strong demotion for tracks already visible in Recently Played
        if (recentCanonicalSet.has(canonId)) {
          score -= 9;
        }
      }

      // Deterministic refresh rotation tie-breaker
      if (seed > 0) {
        score += deterministicNoise(canonId, seed) * 3.8;
      }

      return {
        track,
        score: Number(score.toFixed(2)),
        reason,
        signalType,
      };
    })
    .sort((a, b) => b.score - a.score);

  // Assemble deduplicated `yourFeed` avoiding excessive overlap with Recently Played
  const yourFeed: RecommendedTrackItem[] = [];
  const usedFeedCanonical = new Set<string>();
  const artistFeedCounts = new Map<string, number>();

  // First pass: strictly exclude tracks already shown in Recently Played, cap 3 per artist for variety
  for (const item of scoredCandidates) {
    const canon = resolveCanonicalTrackId(item.track);
    if (usedFeedCanonical.has(canon)) continue;
    if (isPersonalized && recentCanonicalSet.has(canon)) continue;
    const artistKey = normalizeText(item.track.artist);
    const artistCount = artistFeedCounts.get(artistKey) ?? 0;
    if (artistCount >= 3 && scoredCandidates.length > 16) continue;
    usedFeedCanonical.add(canon);
    artistFeedCounts.set(artistKey, artistCount + 1);
    yourFeed.push(item);
    if (yourFeed.length >= 16) break;
  }

  // Second pass: if catalog is small, gently fill remaining slots while keeping zero duplicates
  if (yourFeed.length < 6) {
    for (const item of scoredCandidates) {
      const canon = resolveCanonicalTrackId(item.track);
      if (usedFeedCanonical.has(canon)) continue;
      usedFeedCanonical.add(canon);
      yourFeed.push(item);
      if (yourFeed.length >= 12) break;
    }
  }

  // Also ensure discovery diversity: if personalized feed has >= 10 items, reserve final slot(s) for fresh discovery
  const recommendedForYou = yourFeed.slice(0, 8);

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
          if (
            isMeaningfulGenre(track.genre) &&
            normalizeText(track.genre) === normalizeText(anchorTrack.genre)
          ) {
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
          const skipCount =
            (preferences.skipCounts[resolveCanonicalTrackId(track)] ?? 0) +
            (preferences.skipCounts[track.id] ?? 0);
          if (skipCount > 0) score -= skipCount * 4;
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
      } else if (artistMatch && artistMatch.weight > 0) {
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
    isPersonalized,
    isDiscoveryFallback,
    profileSignature: preferences.profileSignature,
    preferences,
    yourFeed,
    recommendedForYou,
    discoverNewArtists,
    similarTracks,
    similarAlbums,
    recentlyDiscovered,
    trendingTracks,
    anchorTrackTitle: anchorTrack?.title ?? null,
  };
}
