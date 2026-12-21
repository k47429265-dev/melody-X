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
import type { RecommendationHistoryEntry } from '../personalization/personalizationStore';

export type RecommendationBucket =
  | 'preferences'
  | 'similar'
  | 'new-discovery'
  | 'trending';

export interface RecommendationMixConfig {
  /** Share of feed grounded in established listening preferences (default 0.50). */
  readonly preferencesRatio: number;
  /** Share of feed from similar artists and enjoyed genres (default 0.25). */
  readonly similarRatio: number;
  /** Share of feed dedicated to unheard / newly discovered tracks (default 0.15). */
  readonly newDiscoveryRatio: number;
  /** Share of feed dedicated to trending / popular songs (default 0.10). */
  readonly trendingRatio: number;
  /** Base cooldown hours before a recently recommended track decays back to full eligibility. */
  readonly cooldownHours: number;
  /** Maximum days a skipped/ignored recommendation stays strongly demoted before full decay. */
  readonly maxCooldownPenaltyDays: number;
  /** Maximum consecutive songs from the same artist when alternatives exist. */
  readonly maxConsecutiveArtist: number;
  /** Maximum songs per artist in a single feed batch when catalog is large enough. */
  readonly maxPerArtist: number;
  /** Maximum consecutive songs from the same genre when alternatives exist. */
  readonly maxConsecutiveGenre: number;
  /** Target number of songs in the primary Your Feed batch. */
  readonly targetFeedSize: number;
}

export const DEFAULT_RECOMMENDATION_MIX_CONFIG: RecommendationMixConfig = {
  preferencesRatio: 0.5,
  similarRatio: 0.25,
  newDiscoveryRatio: 0.15,
  trendingRatio: 0.1,
  cooldownHours: 24,
  maxCooldownPenaltyDays: 7,
  maxConsecutiveArtist: 1,
  maxPerArtist: 2,
  maxConsecutiveGenre: 2,
  targetFeedSize: 16,
};

export interface RecommendationMixBreakdown {
  readonly preferences: number;
  readonly similar: number;
  readonly newDiscovery: number;
  readonly trending: number;
}

export interface RecommendedTrackItem {
  readonly track: PlayableTrack;
  readonly score: number;
  readonly reason: string;
  readonly bucket?: RecommendationBucket;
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
  readonly recommendationHistory?: readonly RecommendationHistoryEntry[];
  readonly persistedPreferences?: UserMusicPreferencesPayload | null;
  readonly userPlaylists: readonly Playlist[];
  readonly preferredGenres: readonly string[];
  readonly dismissedTrackIds: readonly string[];
  readonly excludedCanonicalIds?: readonly string[];
  readonly mixConfig?: Partial<RecommendationMixConfig>;
  readonly activeTrack?: PlayableTrack | null;
  readonly refreshSeed?: number;
  readonly nowMs?: number;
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
  readonly mixBreakdown: RecommendationMixBreakdown;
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

function resolveEffectiveMixConfig(
  override?: Partial<RecommendationMixConfig>,
): RecommendationMixConfig {
  const merged: RecommendationMixConfig = {
    preferencesRatio: Math.max(0, override?.preferencesRatio ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.preferencesRatio),
    similarRatio: Math.max(0, override?.similarRatio ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.similarRatio),
    newDiscoveryRatio: Math.max(0, override?.newDiscoveryRatio ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.newDiscoveryRatio),
    trendingRatio: Math.max(0, override?.trendingRatio ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.trendingRatio),
    cooldownHours: Math.max(1, override?.cooldownHours ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.cooldownHours),
    maxCooldownPenaltyDays: Math.max(1, override?.maxCooldownPenaltyDays ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.maxCooldownPenaltyDays),
    maxConsecutiveArtist: Math.max(1, Math.round(override?.maxConsecutiveArtist ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.maxConsecutiveArtist)),
    maxPerArtist: Math.max(1, Math.round(override?.maxPerArtist ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.maxPerArtist)),
    maxConsecutiveGenre: Math.max(1, Math.round(override?.maxConsecutiveGenre ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.maxConsecutiveGenre)),
    targetFeedSize: Math.max(4, Math.min(40, Math.round(override?.targetFeedSize ?? DEFAULT_RECOMMENDATION_MIX_CONFIG.targetFeedSize))),
  };
  const ratioSum =
    merged.preferencesRatio +
    merged.similarRatio +
    merged.newDiscoveryRatio +
    merged.trendingRatio;
  if (ratioSum <= 0) {
    return DEFAULT_RECOMMENDATION_MIX_CONFIG;
  }
  return {
    ...merged,
    preferencesRatio: merged.preferencesRatio / ratioSum,
    similarRatio: merged.similarRatio / ratioSum,
    newDiscoveryRatio: merged.newDiscoveryRatio / ratioSum,
    trendingRatio: merged.trendingRatio / ratioSum,
  };
}

function normalizeTitleForDedupe(rawTitle: string | undefined | null): string {
  const cleaned = cleanDisplayTitle(rawTitle ?? '').toLowerCase();
  return cleaned
    .replace(/\((official|audio|video|lyric|lyrics|visualizer|hd|hq|remastered)[^)]*\)/gi, '')
    .replace(/\[(official|audio|video|lyric|lyrics|visualizer|hd|hq|remastered)[^\]]*\]/gi, '')
    .replace(/[^a-z0-9\u0900-\u097f\u0b80-\u0bff]+/gi, ' ')
    .trim();
}

function normalizeArtistForDedupe(rawArtist: string | undefined | null): string {
  const lower = (rawArtist ?? '').trim().toLowerCase();
  if (!lower || lower === 'unknown' || lower === 'unknown artist') return '';
  return lower
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\b(vevo|official|music)\b/gi, '')
    .replace(/[^a-z0-9\u0900-\u097f\u0b80-\u0bff]+/gi, ' ')
    .trim();
}

/**
 * Produces a stable normalized title+artist key used alongside canonical track IDs
 * so cross-provider copies with slightly different suffixes/metadata never duplicate.
 */
export function buildNormalizedTrackSignature(track: {
  readonly title?: string | null;
  readonly artist?: string | null;
  readonly id?: string | null;
}): string {
  const title = normalizeTitleForDedupe(track.title);
  const artist = normalizeArtistForDedupe(track.artist);
  if (title && artist) return `ta:${title}::${artist}`;
  if (title) return `t:${title}::${(track.id ?? '').trim().toLowerCase()}`;
  return `id:${(track.id ?? '').trim().toLowerCase()}`;
}

function trackDedupeKeys(track: PlayableTrack): string[] {
  const keys = [resolveCanonicalTrackId(track)];
  const titleArtist = buildNormalizedTrackSignature(track);
  if (titleArtist.startsWith('ta:')) {
    keys.push(titleArtist);
  }
  return keys;
}

function isTrackSeen(track: PlayableTrack, seenSet: Set<string>): boolean {
  if (seenSet.has(track.id)) return true;
  for (const key of trackDedupeKeys(track)) {
    if (seenSet.has(key)) return true;
  }
  return false;
}

function markTrackSeen(track: PlayableTrack, seenSet: Set<string>): void {
  seenSet.add(track.id);
  for (const key of trackDedupeKeys(track)) {
    seenSet.add(key);
  }
}

/**
 * Computes a smooth, decaying cooldown penalty for a previously recommended track.
 * Tracks are never permanently excluded; after the cooldown period the penalty reaches 0.
 */
export function computeRecommendationCooldownPenalty(
  entry: RecommendationHistoryEntry | undefined,
  nowMs: number,
  config: RecommendationMixConfig = DEFAULT_RECOMMENDATION_MIX_CONFIG,
): number {
  if (!entry) return 0;
  const recMs = Date.parse(entry.recommendedAt);
  if (!Number.isFinite(recMs)) return 0;
  const elapsedHours = Math.max(0, (nowMs - recMs) / 3_600_000);
  const maxHours = Math.max(config.cooldownHours, config.maxCooldownPenaltyDays * 24);
  const repeatFactor = Math.min(2, 1 + Math.max(0, entry.timesRecommended - 1) * 0.25);

  if (entry.skipped && !entry.liked) {
    if (elapsedHours >= maxHours) return 0;
    const decay = 1 - elapsedHours / maxHours;
    return Number((16 * decay * repeatFactor).toFixed(2));
  }

  if (entry.liked) {
    const windowHours = config.cooldownHours;
    if (elapsedHours >= windowHours) return 0;
    const decay = 1 - elapsedHours / windowHours;
    return Number((4 * decay).toFixed(2));
  }

  if (entry.played) {
    const windowHours = Math.min(maxHours, config.cooldownHours * 1.5);
    if (elapsedHours >= windowHours) return 0;
    const decay = 1 - elapsedHours / windowHours;
    return Number((7 * decay).toFixed(2));
  }

  // Recommended previously and ignored: moderate cooldown scaling with repeat impressions
  const ignoredWindowHours = Math.min(maxHours, config.cooldownHours * 2);
  if (elapsedHours >= ignoredWindowHours) return 0;
  const decay = 1 - elapsedHours / ignoredWindowHours;
  return Number((10 * decay * repeatFactor).toFixed(2));
}

function safeArtistDisplay(artist: string | undefined | null): string {
  const clean = (artist ?? '').trim();
  return clean && clean.toLowerCase() !== 'unknown artist' ? clean : '';
}

function computeBucketQuotas(
  targetTotal: number,
  config: RecommendationMixConfig,
  availability: Record<RecommendationBucket, number>,
): Record<RecommendationBucket, number> {
  const order: RecommendationBucket[] = [
    'preferences',
    'similar',
    'new-discovery',
    'trending',
  ];
  const raw: Record<RecommendationBucket, number> = {
    preferences: Math.floor(targetTotal * config.preferencesRatio),
    similar: Math.floor(targetTotal * config.similarRatio),
    'new-discovery': Math.floor(targetTotal * config.newDiscoveryRatio),
    trending: Math.floor(targetTotal * config.trendingRatio),
  };

  // Distribute rounding remainder to buckets with the largest fractional parts
  let assigned = raw.preferences + raw.similar + raw['new-discovery'] + raw.trending;
  const remainders = order
    .map((bucket) => {
      const exact =
        targetTotal *
        (bucket === 'preferences'
          ? config.preferencesRatio
          : bucket === 'similar'
            ? config.similarRatio
            : bucket === 'new-discovery'
              ? config.newDiscoveryRatio
              : config.trendingRatio);
      return { bucket, frac: exact - raw[bucket] };
    })
    .sort((a, b) => b.frac - a.frac);

  for (let i = 0; assigned < targetTotal && i < remainders.length; i += 1) {
    raw[remainders[i].bucket] += 1;
    assigned += 1;
  }

  // Cap each quota at available candidates and rebalance deficit to buckets with surplus
  const finalQuotas: Record<RecommendationBucket, number> = { ...raw };
  let surplusNeeded = 0;
  for (const bucket of order) {
    const cap = Math.max(0, availability[bucket]);
    if (finalQuotas[bucket] > cap) {
      surplusNeeded += finalQuotas[bucket] - cap;
      finalQuotas[bucket] = cap;
    }
  }

  while (surplusNeeded > 0) {
    let allocatedThisRound = false;
    for (const bucket of order) {
      if (surplusNeeded <= 0) break;
      const room = availability[bucket] - finalQuotas[bucket];
      if (room > 0) {
        finalQuotas[bucket] += 1;
        surplusNeeded -= 1;
        allocatedThisRound = true;
      }
    }
    if (!allocatedThisRound) break;
  }

  return finalQuotas;
}

/**
 * Interleaves selected recommendation items to avoid consecutive repeats of the
 * same artist or genre while preserving high-relevance leading tracks.
 */
function interleaveForDiversity<T extends RecommendedTrackItem>(
  items: readonly T[],
  config: RecommendationMixConfig,
): T[] {
  if (items.length <= 2) return [...items];

  const remaining = [...items].sort((a, b) => b.score - a.score);
  const result: T[] = [];

  const getArtistKey = (item: RecommendedTrackItem) => normalizeArtistForDedupe(item.track.artist);
  const getGenreKey = (item: RecommendedTrackItem) =>
    isMeaningfulGenre(item.track.genre) ? normalizeText(item.track.genre) : '';

  while (remaining.length > 0) {
    const recentArtists = result
      .slice(-config.maxConsecutiveArtist)
      .map(getArtistKey)
      .filter(Boolean);
    const recentGenres = result
      .slice(-config.maxConsecutiveGenre)
      .map(getGenreKey)
      .filter(Boolean);

    const lastArtistBlocked =
      recentArtists.length === config.maxConsecutiveArtist &&
      recentArtists.every((a) => a === recentArtists[0])
        ? recentArtists[0]
        : null;
    const lastGenreBlocked =
      recentGenres.length === config.maxConsecutiveGenre &&
      recentGenres.every((g) => g === recentGenres[0])
        ? recentGenres[0]
        : null;

    // 1. Prefer highest-scoring item violating neither consecutive artist nor consecutive genre
    let chosenIdx = remaining.findIndex((candidate) => {
      const a = getArtistKey(candidate);
      const g = getGenreKey(candidate);
      if (lastArtistBlocked && a && a === lastArtistBlocked) return false;
      if (lastGenreBlocked && g && g === lastGenreBlocked) return false;
      return true;
    });

    // 2. Relax genre constraint before relaxing artist constraint
    if (chosenIdx === -1) {
      chosenIdx = remaining.findIndex((candidate) => {
        const a = getArtistKey(candidate);
        return !(lastArtistBlocked && a && a === lastArtistBlocked);
      });
    }

    // 3. Fallback to highest remaining item
    if (chosenIdx === -1) chosenIdx = 0;

    const [chosen] = remaining.splice(chosenIdx, 1);
    result.push(chosen);
  }

  return result;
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
  readonly recommendationHistory?: readonly RecommendationHistoryEntry[];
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

  // Incorporate feedback recorded on previously recommended / discovered songs
  for (const rec of (input.recommendationHistory ?? []).slice(0, 150)) {
    if (rec.liked) {
      bumpArtist(rec.artist, 3.5, 0);
      bumpGenre(rec.genre, 2.5, 0);
    } else if (rec.played) {
      bumpArtist(rec.artist, 1.5, 0);
      bumpGenre(rec.genre, 1.0, 0);
    }
    if (rec.skipped && !rec.liked) {
      skipCountsMap.set(rec.canonicalId, Math.max(1, (skipCountsMap.get(rec.canonicalId) ?? 0) + 1));
      skipCountsMap.set(rec.trackId, Math.max(1, (skipCountsMap.get(rec.trackId) ?? 0) + 1));
      const artistKey = normalizeText(rec.artist);
      if (artistKey) artistSkipCounts.set(artistKey, (artistSkipCounts.get(artistKey) ?? 0) + 1);
    }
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
      mixBreakdown: { preferences: 0, similar: 0, newDiscovery: 0, trending: 0 },
      anchorTrackTitle: null,
    };
  }

  const seed = input.refreshSeed ?? 0;
  const nowMs = input.nowMs ?? Date.now();
  const mixConfig = resolveEffectiveMixConfig(input.mixConfig);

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

  // Deduplicate by both canonical identity AND normalized title+artist across providers
  const rawDeduped = deduplicateTrackCollection([
    ...input.catalogTracks,
    ...input.discoveredTracks,
  ]).map((track) => ({
    ...track,
    canonicalId: resolveCanonicalTrackId(track),
  }));

  const combinedUniqueTracks: PlayableTrack[] = [];
  const seenCombinedKeys = new Set<string>();
  for (const track of rawDeduped) {
    if (isTrackSeen(track, seenCombinedKeys)) continue;
    markTrackSeen(track, seenCombinedKeys);
    combinedUniqueTracks.push(track);
  }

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

  // Build transparent aggregated preference profile (including skips, replays & recommendation feedback)
  const preferences = computeUserMusicPreferences({
    listeningHistory: input.listeningHistory,
    playbackEvents: input.playbackEvents,
    recommendationHistory: input.recommendationHistory,
    catalogTracks: [...input.catalogTracks, ...input.discoveredTracks],
    favoriteTrackIds: input.favoriteTrackIds,
    followedArtistIds: input.followedArtistIds,
    catalogArtists: input.catalogArtists,
    userPlaylists: input.userPlaylists,
    preferredGenres: input.preferredGenres,
    persistedPreferences: input.persistedPreferences,
  });

  // Lookup map for smart recommendation history (cooldown decay & feedback evaluation)
  const recHistoryByCanon = new Map<string, RecommendationHistoryEntry>();
  const recHistoryByTitleArtist = new Map<string, RecommendationHistoryEntry>();
  for (const entry of input.recommendationHistory ?? []) {
    if (!recHistoryByCanon.has(entry.canonicalId)) {
      recHistoryByCanon.set(entry.canonicalId, entry);
    }
    const taKey = buildNormalizedTrackSignature(entry);
    if (taKey.startsWith('ta:') && !recHistoryByTitleArtist.has(taKey)) {
      recHistoryByTitleArtist.set(taKey, entry);
    }
  }
  const lookupRecHistory = (track: PlayableTrack): RecommendationHistoryEntry | undefined => {
    const canon = resolveCanonicalTrackId(track);
    return (
      recHistoryByCanon.get(canon) ??
      recHistoryByTitleArtist.get(buildNormalizedTrackSignature(track))
    );
  };

  // Excluded IDs from current displayed batch during manual refresh
  const excludedBatchKeys = new Set<string>();
  for (const rawId of input.excludedCanonicalIds ?? []) {
    if (!rawId) continue;
    excludedBatchKeys.add(rawId);
    const matched = rawTrackMap.get(rawId);
    if (matched) markTrackSeen(matched, excludedBatchKeys);
  }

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

  // Reserve explicit discovered tracks for Recently Discovered when catalog has ample headroom
  const discoveredUniqueRaw = deduplicateTrackCollection(input.discoveredTracks)
    .map((track) => ({ ...track, canonicalId: resolveCanonicalTrackId(track) }))
    .filter((t) => !isDismissed(t));

  const discoveredUnique: PlayableTrack[] = [];
  const seenDiscoveredKeys = new Set<string>();
  for (const track of discoveredUniqueRaw) {
    if (isTrackSeen(track, seenDiscoveredKeys)) continue;
    markTrackSeen(track, seenDiscoveredKeys);
    discoveredUnique.push(track);
  }

  // Score candidate tracks and classify them into the 4 discovery-balanced buckets:
  // preferences (50%), similar (25%), new-discovery (15%), trending (10%)
  const discoveredIdSet = new Set(discoveredUnique.map((t) => resolveCanonicalTrackId(t)));
  const shouldReserveDiscovered =
    discoveredUnique.length > 0 &&
    allTracks.length - discoveredUnique.length >= Math.min(8, mixConfig.targetFeedSize);

  const scoredCandidates: Array<RecommendedTrackItem & { readonly bucket: RecommendationBucket; readonly cooldownPenalty: number; readonly isExcludedRefresh: boolean }> = allTracks
    .filter((track) => !isFavorite(track))
    .map((track) => {
      const canonId = resolveCanonicalTrackId(track);
      const artistDisplay = safeArtistDisplay(track.artist);
      const artistKey = normalizeText(artistDisplay);
      const genreKey = normalizeText(track.genre);
      const hasGenre = isMeaningfulGenre(track.genre);
      const artistMatch = artistKey ? artistAffinity.get(artistKey) : undefined;
      const genreMatch = hasGenre ? genreAffinity.get(genreKey) : undefined;
      const playlistName = artistKey ? playlistArtistMap.get(artistKey) : undefined;
      const skipCount =
        (preferences.skipCounts[canonId] ?? 0) +
        (preferences.skipCounts[track.id] ?? 0);
      const listenCount = trackListenCount.get(canonId) ?? 0;
      const recEntry = lookupRecHistory(track);
      const cooldownPenalty = computeRecommendationCooldownPenalty(recEntry, nowMs, mixConfig);
      const isExcludedRefresh = isTrackSeen(track, excludedBatchKeys);
      const isDiscovered = discoveredIdSet.has(canonId);

      let score = 0;
      let reason = hasGenre
        ? `Popular ${track.genre} discovery`
        : 'Popular pick right now';
      let signalType: RecommendedTrackItem['signalType'] = isDiscoveryFallback
        ? 'discovery'
        : 'trending';
      let bucket: RecommendationBucket = 'trending';

      if (isDiscoveryFallback) {
        // New user experience: balance popular live tracks, genre hints, and unheard discovery
        score += Math.min(8, Math.log10(Math.max(10, track.plays)) * 1.4);
        if (genreMatch) {
          score += genreMatch.weight * 0.9;
          reason = `Popular ${track.genre} pick to start your feed`;
          signalType = 'genre-preference';
          bucket = 'similar';
        } else if (isDiscovered) {
          score += 2.5;
          reason = hasGenre ? `Fresh ${track.genre} discovery` : 'Newly added discovery';
          signalType = 'discovery';
          bucket = 'new-discovery';
        } else {
          bucket = track.plays >= 1000 ? 'trending' : 'new-discovery';
        }
        if (skipCount > 0) {
          score -= skipCount * 4.5;
        }
        if (recEntry?.liked) score += 2.5;
      } else {
        const hasEstablishedPref =
          savedAlbumSet.has(track.albumId) ||
          Boolean(artistMatch && artistMatch.weight > 0) ||
          Boolean(playlistName);
        const hasSimilarMatch =
          !hasEstablishedPref && (Boolean(genreMatch) || replayedGenres.has(genreKey));

        // Tier 1: Saved album & frequent artists (preferences bucket)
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

        // Tier 2: Enjoyed genres (similar bucket when artist isn't already established)
        if (genreMatch) {
          score += genreMatch.weight * 1.15;
          if (!artistMatch?.weight && !savedAlbumSet.has(track.albumId)) {
            reason = genreMatch.sourceLabel;
            signalType = 'genre-preference';
          }
        }

        // Tier 3: Similar feel to repeatedly played or liked tracks
        if (!artistMatch?.weight && replayedGenres.has(genreKey) && hasGenre) {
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
          reason = hasGenre
            ? `Fresh ${track.genre} discovery`
            : 'Trending pick outside your usual rotation';
        }

        // Classify bucket clearly for 50 / 25 / 15 / 10 balanced mix
        if (hasEstablishedPref) {
          bucket = 'preferences';
        } else if (hasSimilarMatch) {
          bucket = 'similar';
        } else if (track.plays >= 50_000 && !isDiscovered) {
          bucket = 'trending';
        } else if (listenCount === 0 && !playlistCanonicalSet.has(canonId)) {
          bucket = 'new-discovery';
        } else {
          bucket = 'trending';
        }

        // Novelty boost for tracks not already in user playlists
        if (!playlistCanonicalSet.has(canonId)) score += 1.2;

        // Evaluate newly discovered songs by actual listening feedback
        if (recEntry?.liked) {
          score += 3.0;
        } else if (recEntry?.played && !recEntry.skipped) {
          score += 1.2;
        }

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

      // Smart recommendation history cooldown decay (soft demotion, never permanent ban)
      if (cooldownPenalty > 0) {
        score -= cooldownPenalty;
      }

      // Refresh rotation tie-breaker so repeated refreshes stay lively
      if (seed > 0) {
        score += deterministicNoise(canonId, seed) * 3.8;
      }

      return {
        track,
        score: Number(score.toFixed(2)),
        reason,
        bucket,
        signalType,
        cooldownPenalty,
        isExcludedRefresh,
      };
    })
    .sort((a, b) => b.score - a.score);

  // Assemble deduplicated `yourFeed` using balanced 50/25/15/10 buckets + diversity interleaving
  const usedFeedKeys = new Set<string>();
  const artistFeedCounts = new Map<string, number>();

  const eligiblePrimary = scoredCandidates.filter((item) => {
    const canon = resolveCanonicalTrackId(item.track);
    if (isPersonalized && recentCanonicalSet.has(canon)) return false;
    if (item.isExcludedRefresh) return false;
    if (shouldReserveDiscovered && discoveredIdSet.has(canon)) return false;
    return true;
  });

  const bucketPools: Record<RecommendationBucket, typeof scoredCandidates> = {
    preferences: eligiblePrimary.filter((i) => i.bucket === 'preferences'),
    similar: eligiblePrimary.filter((i) => i.bucket === 'similar'),
    'new-discovery': eligiblePrimary.filter((i) => i.bucket === 'new-discovery'),
    trending: eligiblePrimary.filter((i) => i.bucket === 'trending'),
  };

  const targetCount = Math.min(
    mixConfig.targetFeedSize,
    Math.max(eligiblePrimary.length, 0),
  );

  const selectedFromBuckets: typeof scoredCandidates = [];
  const mixBreakdownCounts: Record<RecommendationBucket, number> = {
    preferences: 0,
    similar: 0,
    'new-discovery': 0,
    trending: 0,
  };

  const canTakeArtist = (artist: string | undefined | null, enforceCap: boolean): boolean => {
    if (!enforceCap || scoredCandidates.length <= mixConfig.targetFeedSize) return true;
    const key = normalizeArtistForDedupe(artist);
    if (!key) return true;
    return (artistFeedCounts.get(key) ?? 0) < mixConfig.maxPerArtist;
  };

  const takeItem = (item: (typeof scoredCandidates)[number]): boolean => {
    if (isTrackSeen(item.track, usedFeedKeys)) return false;
    markTrackSeen(item.track, usedFeedKeys);
    const key = normalizeArtistForDedupe(item.track.artist);
    if (key) {
      artistFeedCounts.set(key, (artistFeedCounts.get(key) ?? 0) + 1);
    }
    selectedFromBuckets.push(item);
    mixBreakdownCounts[item.bucket] += 1;
    return true;
  };

  if (isDiscoveryFallback) {
    // For brand-new users, take top-scoring eligible picks cleanly (preserving highest popularity first)
    for (const item of eligiblePrimary) {
      if (!canTakeArtist(item.track.artist, true)) continue;
      takeItem(item);
      if (selectedFromBuckets.length >= mixConfig.targetFeedSize) break;
    }
  } else {
    const quotas = computeBucketQuotas(targetCount, mixConfig, {
      preferences: bucketPools.preferences.length,
      similar: bucketPools.similar.length,
      'new-discovery': bucketPools['new-discovery'].length,
      trending: bucketPools.trending.length,
    });

    const bucketOrder: RecommendationBucket[] = [
      'preferences',
      'similar',
      'new-discovery',
      'trending',
    ];

    // Fill each bucket up to its quota honoring artist variety cap
    for (const bucket of bucketOrder) {
      const target = quotas[bucket];
      for (const item of bucketPools[bucket]) {
        if (mixBreakdownCounts[bucket] >= target) break;
        if (!canTakeArtist(item.track.artist, true)) continue;
        takeItem(item);
      }
    }

    // Rebalance any remaining unfilled slots across all eligible candidates
    if (selectedFromBuckets.length < mixConfig.targetFeedSize) {
      for (const item of eligiblePrimary) {
        if (selectedFromBuckets.length >= mixConfig.targetFeedSize) break;
        if (!canTakeArtist(item.track.artist, false)) continue;
        takeItem(item);
      }
    }
  }

  // Graceful fallback: if refresh exclusion or Recently Played filtering left feed sparse,
  // backfill with remaining unique candidates (excluding recent/dismissed only when possible)
  const minHealthyFeedSize = Math.min(6, scoredCandidates.length);
  if (selectedFromBuckets.length < minHealthyFeedSize) {
    for (const item of scoredCandidates) {
      if (selectedFromBuckets.length >= Math.min(12, scoredCandidates.length)) break;
      const canon = resolveCanonicalTrackId(item.track);
      if (isPersonalized && recentCanonicalSet.has(canon)) continue;
      if (shouldReserveDiscovered && discoveredIdSet.has(canon)) continue;
      takeItem(item);
    }
  }
  if (selectedFromBuckets.length < minHealthyFeedSize) {
    for (const item of scoredCandidates) {
      if (selectedFromBuckets.length >= Math.min(12, scoredCandidates.length)) break;
      takeItem(item);
    }
  }

  // Interleave artists/genres so consecutive recommendations stay varied
  const interleavedFeed = interleaveForDiversity(selectedFromBuckets, mixConfig);
  const yourFeed: RecommendedTrackItem[] = interleavedFeed.map(
    ({ cooldownPenalty: _cp, isExcludedRefresh: _ex, ...rest }) => rest,
  );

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

  // Track used keys across feed sections to prevent cross-section duplicates
  const usedAcrossSections = new Set<string>();
  for (const item of yourFeed) markTrackSeen(item.track, usedAcrossSections);
  for (const recentId of recentCanonicalList.slice(0, 12)) {
    usedAcrossSections.add(recentId);
    const matched = rawTrackMap.get(recentId);
    if (matched) markTrackSeen(matched, usedAcrossSections);
  }

  let recentlyDiscovered: RecommendedTrackItem[] = [];
  if (discoveredUnique.length > 0) {
    const discoveredPrimary = discoveredUnique.filter((t) => !isTrackSeen(t, usedAcrossSections));
    const discoveredOrdered =
      discoveredPrimary.length > 0 ? discoveredPrimary : discoveredUnique;
    recentlyDiscovered = discoveredOrdered.slice(0, 6).map((track) => {
      markTrackSeen(track, usedAcrossSections);
      return {
        track,
        score: 10,
        reason: 'Recently discovered',
        bucket: 'new-discovery' as const,
        signalType: 'similar-listening' as const,
      };
    });
  }

  // Similar Tracks: prefer tracks not already shown in Your Feed / Recently Played / Discovered
  const similarCandidates = anchorTrack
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
          } else if (
            normalizeArtistForDedupe(track.artist) &&
            normalizeArtistForDedupe(track.artist) ===
              normalizeArtistForDedupe(anchorTrack.artist)
          ) {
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
          const cooldown = computeRecommendationCooldownPenalty(
            lookupRecHistory(track),
            nowMs,
            mixConfig,
          );
          if (cooldown > 0) score -= cooldown * 0.4;
          if (seed > 0) {
            score += deterministicNoise(resolveCanonicalTrackId(track), seed + 13) * 2;
          }
          return {
            track,
            score: Number(score.toFixed(2)),
            reason,
            bucket: 'similar' as const,
            signalType: 'similar-listening' as const,
          };
        })
        .filter((item) => item.score >= 5)
        .sort((a, b) => b.score - a.score)
    : [];

  const similarFresh = similarCandidates.filter(
    (item) => !isTrackSeen(item.track, usedAcrossSections),
  );
  const similarTracks: RecommendedTrackItem[] = (
    similarFresh.length > 0 || allTracks.length > yourFeed.length
      ? similarFresh
      : similarCandidates
  ).slice(0, 6);
  for (const item of similarTracks) markTrackSeen(item.track, usedAcrossSections);

  // Fallback Recently Discovered from newest unused catalog tracks when discoveredTracks is empty
  if (recentlyDiscovered.length === 0) {
    const newestPool = [...allTracks].sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    const newestFresh = newestPool.filter((t) => !isTrackSeen(t, usedAcrossSections));
    const newestOrdered =
      newestFresh.length > 0 || allTracks.length > yourFeed.length
        ? newestFresh
        : newestPool;
    recentlyDiscovered = newestOrdered.slice(0, 6).map((track) => {
      markTrackSeen(track, usedAcrossSections);
      return {
        track,
        score: 5,
        reason: isMeaningfulGenre(track.genre)
          ? `Fresh ${track.genre} addition (${track.releaseYear})`
          : `Fresh addition (${track.releaseYear})`,
        bucket: 'new-discovery' as const,
        signalType: 'trending' as const,
      };
    });
  }

  const similarAlbums: RecommendedAlbumItem[] = input.catalogAlbums
    .filter((album) => !savedAlbumSet.has(album.id))
    .map((album) => {
      const genreMatch = genreAffinity.get(normalizeText(album.genre));
      const artistMatch = artistAffinity.get(normalizeText(album.artist));
      let score = album.isNewRelease ? 3 : 1;
      let reason = isMeaningfulGenre(album.genre)
        ? `Highlighted ${album.genre} release`
        : 'Highlighted release';

      if (
        anchorTrack &&
        isMeaningfulGenre(album.genre) &&
        normalizeText(album.genre) === normalizeText(anchorTrack.genre)
      ) {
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

  // Trending & Popular: prefer tracks not already displayed across earlier sections
  const trendingSorted = [...allTracks].sort((a, b) => b.plays - a.plays);
  const trendingFresh = trendingSorted.filter(
    (track) => !isTrackSeen(track, usedAcrossSections),
  );
  const trendingTracks: RecommendedTrackItem[] = (
    trendingFresh.length > 0 ? trendingFresh : trendingSorted
  )
    .slice(0, 6)
    .map((track) => ({
      track,
      score: track.plays,
      reason: isMeaningfulGenre(track.genre)
        ? `Popular ${track.genre} track`
        : 'Popular track right now',
      bucket: 'trending' as const,
      signalType: 'trending' as const,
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
    mixBreakdown: {
      preferences: mixBreakdownCounts.preferences,
      similar: mixBreakdownCounts.similar,
      newDiscovery: mixBreakdownCounts['new-discovery'],
      trending: mixBreakdownCounts.trending,
    },
    anchorTrackTitle: anchorTrack?.title ?? null,
  };
}
