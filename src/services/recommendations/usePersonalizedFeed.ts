import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { unifiedTrackToDemoTrack } from '../../components/music/UnifiedResultCards';
import { useLibraryStore, usePlayerStore, usePreferencesStore } from '../../core';
import { getStorageAdapter } from '../../core/store/storage';
import { getActiveCloudUserId } from '../../features/favorites/libraryCloudBridge';
import { useLatestCharts } from '../music/charts/useLatestCharts';
import { musicApiClient } from '../music/client/MusicApiClient';
import { resolveCanonicalTrackId } from '../music/core/CanonicalTrackIdentity';
import { deduplicateTracks } from '../music/core/MusicDeduplicator';
import type { MusicProviderId } from '../music/core/types';
import type { PlayableTrack } from '../playback/PlaybackState';
import {
  normalizeRecommendationScope,
  usePersonalizationStore,
  type RecommendationHistoryEntry,
} from '../personalization/personalizationStore';
import {
  fetchRecommendationCache,
  fetchRecommendationHistory,
  fetchUserMusicPreferences,
  upsertRecommendationCache,
  upsertRecommendationHistoryBatch,
  upsertUserMusicPreferences,
  type UserMusicPreferencesPayload,
} from '../supabase/personalizationDb';
import {
  buildNormalizedTrackSignature,
  buildRecommendations,
  computeUserMusicPreferences,
  extractRecentlyPlayedTracks,
  type RecommendationMixBreakdown,
  type RecommendedTrackItem,
} from './RecommendationEngine';

const CANDIDATE_CACHE_STORAGE_PREFIX = 'melodyx_feed_candidates_v2:';
const CANDIDATE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_SEED_QUERIES = 3;
const MAX_STORED_CANDIDATES = 60;

interface LocalFeedCandidateCache {
  readonly signature: string;
  readonly savedAt: number;
  readonly tracks: PlayableTrack[];
}

function getCandidateCacheKey(userId?: string | null): string {
  return `${CANDIDATE_CACHE_STORAGE_PREFIX}${normalizeRecommendationScope(userId)}`;
}

function readLocalCandidateCache(userId?: string | null): LocalFeedCandidateCache | null {
  try {
    const raw = getStorageAdapter().getItem(getCandidateCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalFeedCandidateCache>;
    if (
      typeof parsed.signature !== 'string' ||
      typeof parsed.savedAt !== 'number' ||
      !Array.isArray(parsed.tracks)
    ) {
      return null;
    }
    if (Date.now() - parsed.savedAt > CANDIDATE_CACHE_TTL_MS) {
      return null;
    }
    return parsed as LocalFeedCandidateCache;
  } catch {
    return null;
  }
}

function writeLocalCandidateCache(
  userId: string | null | undefined,
  cache: LocalFeedCandidateCache,
): void {
  try {
    getStorageAdapter().setItem(
      getCandidateCacheKey(userId),
      JSON.stringify({
        ...cache,
        tracks: cache.tracks.slice(0, MAX_STORED_CANDIDATES),
      }),
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function isUsableGenreName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return Boolean(
    lower &&
      lower !== 'uncategorized' &&
      lower !== 'unknown' &&
      lower !== 'music' &&
      lower !== 'all',
  );
}

export function buildSeedSearchQueries(params: {
  readonly topArtists: readonly { name: string }[];
  readonly topGenres: readonly { name: string }[];
  readonly preferredGenres: readonly string[];
  readonly refreshSeed?: number;
}): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();
  const seed = Math.max(0, Math.floor(params.refreshSeed ?? 0));

  const pushUnique = (q: string) => {
    const trimmed = q.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || key.length < 2 || seen.has(key)) return;
    seen.add(key);
    queries.push(trimmed);
  };

  const artists = params.topArtists
    .map((a) => a.name.trim())
    .filter((name) => name.length >= 2 && name.toLowerCase() !== 'unknown artist');
  const genres = params.topGenres
    .map((g) => g.name.trim())
    .filter(isUsableGenreName);
  const preferred = params.preferredGenres
    .map((g) => g.trim())
    .filter(isUsableGenreName);

  if (seed === 0) {
    // Default deterministic ordering for initial load
    for (const artist of artists.slice(0, 2)) {
      pushUnique(artist);
    }
    for (const genre of genres.slice(0, 1)) {
      pushUnique(`${genre} songs`);
    }
  } else {
    // Rotate across artists, genres, and fresh discovery modifiers on refresh
    if (artists.length > 0) {
      const a1 = artists[seed % artists.length];
      pushUnique(a1);
      if (artists.length > 1) {
        const a2 = artists[(seed + 1) % artists.length];
        pushUnique(seed % 2 === 1 ? `${a2} mix` : a2);
      }
    }
    const genrePool = genres.length > 0 ? genres : preferred;
    if (genrePool.length > 0) {
      const g = genrePool[seed % genrePool.length];
      const suffix = seed % 3 === 1 ? 'new releases' : seed % 3 === 2 ? 'indie hits' : 'songs';
      pushUnique(`${g} ${suffix}`);
    }
  }

  if (queries.length < MAX_SEED_QUERIES) {
    const fallbackPool = preferred.length > 0 ? preferred : genres;
    for (let i = 0; i < fallbackPool.length && queries.length < MAX_SEED_QUERIES; i += 1) {
      const idx = (seed + i) % fallbackPool.length;
      pushUnique(seed === 0 ? `${fallbackPool[idx]} music` : `${fallbackPool[idx]} discovery`);
    }
  }

  return queries.slice(0, MAX_SEED_QUERIES);
}

export function isRecommendationCacheFresh(
  expiresAtIso: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!expiresAtIso) return false;
  const expiresMs = Date.parse(expiresAtIso);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

function dedupeCrossSectionTracks(
  primary: readonly PlayableTrack[],
  excludeKeys: Set<string>,
  limit: number,
): PlayableTrack[] {
  const uniquePrimary: PlayableTrack[] = [];
  const localSeen = new Set<string>();
  for (const track of primary) {
    const canon = resolveCanonicalTrackId(track);
    const sig = buildNormalizedTrackSignature(track);
    if (localSeen.has(track.id) || localSeen.has(canon) || (sig.startsWith('ta:') && localSeen.has(sig))) {
      continue;
    }
    localSeen.add(track.id);
    localSeen.add(canon);
    if (sig.startsWith('ta:')) localSeen.add(sig);
    uniquePrimary.push(track);
  }

  const fresh = uniquePrimary.filter((track) => {
    const canon = resolveCanonicalTrackId(track);
    const sig = buildNormalizedTrackSignature(track);
    return !excludeKeys.has(track.id) && !excludeKeys.has(canon) && !(sig.startsWith('ta:') && excludeKeys.has(sig));
  });

  const ordered = fresh.length >= Math.min(4, uniquePrimary.length) ? fresh : uniquePrimary;
  return ordered.slice(0, limit);
}

export interface PersonalizedFeedState {
  readonly recentlyPlayed: readonly PlayableTrack[];
  readonly feedItems: readonly RecommendedTrackItem[];
  readonly trendingTracks: readonly PlayableTrack[];
  readonly newReleaseTracks: readonly PlayableTrack[];
  readonly latestCharts: ReturnType<typeof useLatestCharts>['data'];
  readonly allLiveCatalog: readonly PlayableTrack[];
  readonly mixBreakdown: RecommendationMixBreakdown;
  readonly isPersonalized: boolean;
  readonly isDiscoveryFallback: boolean;
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly error: string | null;
  readonly topArtistNames: readonly string[];
  readonly topGenreNames: readonly string[];
  readonly recommendationsEnabled: boolean;
  readonly refreshFeed: () => Promise<void>;
}

/**
 * Coordinates live charts, cross-device preferences, smart recommendation history,
 * user-scoped cached candidates, rotating refreshes, and listening-history hydration
 * without interrupting active playback.
 */
export function usePersonalizedFeed(): PersonalizedFeedState {
  const activeUserId = getActiveCloudUserId();
  const userScope = normalizeRecommendationScope(activeUserId);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const savedAlbumIds = useLibraryStore((s) => s.savedAlbumIds);
  const followedArtistIds = useLibraryStore((s) => s.followedArtistIds);
  const recentlyPlayedTrackIds = useLibraryStore((s) => s.recentlyPlayedTrackIds);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const playbackEvents = useLibraryStore((s) => s.playbackEvents);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);

  const recommendationsEnabled = usePersonalizationStore((s) => s.recommendationsEnabled);
  const preferredGenres = usePersonalizationStore((s) => s.preferredGenres);
  const dismissedTrackIds = usePersonalizationStore((s) => s.dismissedTrackIds);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const recommendationHistory = usePersonalizationStore((s) => s.recommendationHistory);
  const switchRecommendationHistoryScope = usePersonalizationStore(
    (s) => s.switchRecommendationHistoryScope,
  );
  const recordRecommendationsDisplayed = usePersonalizationStore(
    (s) => s.recordRecommendationsDisplayed,
  );
  const markRecommendationInteraction = usePersonalizationStore(
    (s) => s.markRecommendationInteraction,
  );
  const hydrateRecommendationHistory = usePersonalizationStore(
    (s) => s.hydrateRecommendationHistory,
  );

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const currentTrack = queue[currentIndex] ?? null;

  const {
    data: latestCharts,
    loading: chartsLoading,
    refreshing: chartsRefreshing,
    error: chartsError,
    refresh: refreshCharts,
  } = useLatestCharts();

  const [refreshSeed, setRefreshSeed] = useState(0);
  const [excludedBatchIds, setExcludedBatchIds] = useState<string[]>([]);
  const [persistedPreferences, setPersistedPreferences] =
    useState<UserMusicPreferencesPayload | null>(null);
  const [seededCandidates, setSeededCandidates] = useState<PlayableTrack[]>(
    () => readLocalCandidateCache(activeUserId)?.tracks ?? [],
  );
  const [feedRefreshing, setFeedRefreshing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const lastFetchedSignatureRef = useRef<string | null>(null);
  const lastSyncedCloudSigRef = useRef<string | null>(null);
  const lastRecordedBatchSigRef = useRef<string | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const prevScopeRef = useRef<string>(userScope);

  // Isolate recommendation history & candidate cache cleanly when switching user accounts
  useEffect(() => {
    switchRecommendationHistoryScope(activeUserId);
    if (prevScopeRef.current !== userScope) {
      prevScopeRef.current = userScope;
      lastFetchedSignatureRef.current = null;
      lastSyncedCloudSigRef.current = null;
      lastRecordedBatchSigRef.current = null;
      setExcludedBatchIds([]);
      setPersistedPreferences(null);
      setSeededCandidates(readLocalCandidateCache(activeUserId)?.tracks ?? []);
      setRefreshSeed(0);
    }
  }, [activeUserId, userScope, switchRecommendationHistoryScope]);

  const rawTrendingTracks = useMemo<PlayableTrack[]>(() => {
    if (!latestCharts) return [];
    const combined = deduplicateTracks([
      ...latestCharts.globalCharts,
      ...latestCharts.latestReleases,
    ]).items;
    const playable = combined.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length >= 4 ? playable : combined;
    return ordered.map(unifiedTrackToDemoTrack).slice(0, 24);
  }, [latestCharts]);

  const rawNewReleaseTracks = useMemo<PlayableTrack[]>(() => {
    if (!latestCharts) return [];
    const combined = deduplicateTracks(latestCharts.latestReleases).items;
    const playable = combined.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length >= 4 ? playable : combined;
    return ordered.map(unifiedTrackToDemoTrack).slice(0, 20);
  }, [latestCharts]);

  const allLiveCatalog = useMemo<PlayableTrack[]>(() => {
    const merged = new Map<string, PlayableTrack>();
    for (const track of [
      ...rawTrendingTracks,
      ...rawNewReleaseTracks,
      ...seededCandidates,
      ...discoveredTracks,
    ]) {
      const key = resolveCanonicalTrackId(track);
      if (!merged.has(key)) merged.set(key, track);
    }
    return Array.from(merged.values());
  }, [rawTrendingTracks, rawNewReleaseTracks, seededCandidates, discoveredTracks]);

  const recentlyPlayed = useMemo<PlayableTrack[]>(
    () => extractRecentlyPlayedTracks(listeningHistory, allLiveCatalog, 14),
    [listeningHistory, allLiveCatalog],
  );

  // Build recommendations bundle with smart cooldown, 50/25/15/10 mix & batch exclusion
  const recommendations = useMemo(
    () =>
      buildRecommendations({
        enabled: recommendationsEnabled,
        catalogTracks: allLiveCatalog,
        catalogArtists: [],
        catalogAlbums: [],
        discoveredTracks: [...seededCandidates, ...discoveredTracks],
        favoriteTrackIds,
        savedAlbumIds,
        followedArtistIds,
        recentlyPlayedTrackIds,
        listeningHistory,
        playbackEvents,
        recommendationHistory,
        persistedPreferences,
        userPlaylists,
        preferredGenres,
        dismissedTrackIds,
        excludedCanonicalIds: excludedBatchIds,
        activeTrack: currentTrack,
        refreshSeed,
      }),
    [
      recommendationsEnabled,
      allLiveCatalog,
      seededCandidates,
      discoveredTracks,
      favoriteTrackIds,
      savedAlbumIds,
      followedArtistIds,
      recentlyPlayedTrackIds,
      listeningHistory,
      playbackEvents,
      recommendationHistory,
      persistedPreferences,
      userPlaylists,
      preferredGenres,
      dismissedTrackIds,
      excludedBatchIds,
      currentTrack,
      refreshSeed,
    ],
  );

  // Prevent duplicate songs across Recently Played, Your Feed, Trending, and New Releases
  const { trendingTracks, newReleaseTracks } = useMemo(() => {
    const usedKeys = new Set<string>();
    const addTrackKeys = (track: PlayableTrack) => {
      usedKeys.add(track.id);
      usedKeys.add(resolveCanonicalTrackId(track));
      const sig = buildNormalizedTrackSignature(track);
      if (sig.startsWith('ta:')) usedKeys.add(sig);
    };

    for (const track of recentlyPlayed) addTrackKeys(track);
    for (const item of recommendations.yourFeed) addTrackKeys(item.track);

    const trending = dedupeCrossSectionTracks(rawTrendingTracks, usedKeys, 14);
    for (const track of trending) addTrackKeys(track);

    const newReleases = dedupeCrossSectionTracks(rawNewReleaseTracks, usedKeys, 12);
    return { trendingTracks: trending, newReleaseTracks: newReleases };
  }, [recentlyPlayed, recommendations.yourFeed, rawTrendingTracks, rawNewReleaseTracks]);

  // Load cross-device preferences, feed cache & smart recommendation history for signed-in users
  useEffect(() => {
    if (!activeUserId || !recommendationsEnabled) return;
    let cancelled = false;

    void (async () => {
      try {
        const [cloudPrefs, cloudCache, cloudRecHistory] = await Promise.all([
          fetchUserMusicPreferences(activeUserId),
          fetchRecommendationCache(activeUserId),
          fetchRecommendationHistory(activeUserId, 150),
        ]);
        if (cancelled) return;
        if (cloudPrefs) {
          setPersistedPreferences({
            topArtists: cloudPrefs.top_artists ?? [],
            topGenres: cloudPrefs.top_genres ?? [],
            replayedTrackIds: cloudPrefs.replayed_track_ids ?? [],
            skippedTrackIds: cloudPrefs.skipped_track_ids ?? [],
            skipCounts: cloudPrefs.skip_counts ?? {},
            totalListens: cloudPrefs.total_listens ?? 0,
            totalSkips: cloudPrefs.total_skips ?? 0,
          });
        }
        if (cloudRecHistory.length > 0) {
          const mappedHistory: RecommendationHistoryEntry[] = cloudRecHistory.map((row) => ({
            canonicalId: row.canonical_track_id,
            trackId: row.track_id,
            title: row.title,
            artist: row.artist,
            genre: row.genre ?? undefined,
            providerId: row.provider_id ?? undefined,
            recommendedAt: row.recommended_at,
            timesRecommended: row.times_recommended,
            played: Boolean(row.played),
            liked: Boolean(row.liked),
            skipped: Boolean(row.skipped),
            lastInteractionAt: row.last_interaction_at ?? undefined,
          }));
          hydrateRecommendationHistory(mappedHistory, activeUserId);
        }
        if (
          cloudCache &&
          isRecommendationCacheFresh(cloudCache.expires_at) &&
          Array.isArray(cloudCache.feed_items) &&
          seededCandidates.length === 0
        ) {
          const cachedTracks = cloudCache.feed_items
            .map((item) => item?.track as PlayableTrack | undefined)
            .filter((t): t is PlayableTrack => Boolean(t && t.id && t.title && t.artist));
          if (cachedTracks.length > 0) {
            setSeededCandidates(cachedTracks);
          }
        }
      } catch {
        // Non-blocking: local recommendations remain fully functional
      }
    })();

    return () => {
      cancelled = true;
    };
    // Run on account switch or when recommendations are toggled back on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUserId, recommendationsEnabled]);

  // Reconcile actual user interactions (played / liked / skipped) against recommendation history
  useEffect(() => {
    if (!recommendationsEnabled || recommendationHistory.length === 0) return;
    const favSet = new Set(favoriteTrackIds);
    const playedIds = new Set(
      listeningHistory.filter((h) => h.skipped !== true).map((h) => h.trackId),
    );
    const skippedIds = new Set([
      ...listeningHistory.filter((h) => h.skipped === true).map((h) => h.trackId),
      ...playbackEvents.filter((e) => e.outcome === 'skipped').map((e) => e.trackId),
    ]);

    for (const entry of recommendationHistory.slice(0, 60)) {
      const isLiked = favSet.has(entry.trackId) || favSet.has(entry.canonicalId);
      const isPlayed = playedIds.has(entry.trackId) || playedIds.has(entry.canonicalId);
      const isSkipped = skippedIds.has(entry.trackId) || skippedIds.has(entry.canonicalId);

      const needsUpdate =
        (isLiked && !entry.liked) ||
        (isPlayed && !entry.played) ||
        (isSkipped && !entry.skipped);

      if (needsUpdate) {
        markRecommendationInteraction(
          entry.canonicalId,
          {
            ...(isPlayed ? { played: true } : {}),
            ...(isLiked ? { liked: true } : {}),
            ...(isSkipped ? { skipped: true } : {}),
          },
          { userId: activeUserId },
        );
      }
    }
  }, [
    recommendationsEnabled,
    recommendationHistory,
    favoriteTrackIds,
    listeningHistory,
    playbackEvents,
    activeUserId,
    markRecommendationInteraction,
  ]);

  // Record displayed recommendation batches into smart history (debounced, deduplicated)
  useEffect(() => {
    if (!recommendationsEnabled || recommendations.yourFeed.length === 0) return;
    const batchTracks = recommendations.yourFeed.map((item) => item.track);
    const batchSig = batchTracks.map((t) => resolveCanonicalTrackId(t)).join(',');
    if (lastRecordedBatchSigRef.current === batchSig) return;

    const timer = setTimeout(() => {
      lastRecordedBatchSigRef.current = batchSig;
      const updated = recordRecommendationsDisplayed(batchTracks, {
        userId: activeUserId,
        forceIncrement: refreshSeed > 0,
      });
      if (activeUserId && updated.length > 0) {
        void upsertRecommendationHistoryBatch(
          activeUserId,
          updated.map((entry) => ({
            canonicalTrackId: entry.canonicalId,
            trackId: entry.trackId,
            title: entry.title,
            artist: entry.artist,
            genre: entry.genre ?? null,
            providerId: entry.providerId ?? null,
            recommendedAt: entry.recommendedAt,
            timesRecommended: entry.timesRecommended,
            played: entry.played,
            liked: entry.liked,
            skipped: entry.skipped,
            lastInteractionAt: entry.lastInteractionAt ?? null,
          })),
        );
      }
    }, 1_500);

    return () => clearTimeout(timer);
  }, [
    recommendationsEnabled,
    recommendations.yourFeed,
    activeUserId,
    refreshSeed,
    recordRecommendationsDisplayed,
  ]);

  const fetchCandidateTracksForProfile = useCallback(
    async (force = false, seedOverride?: number) => {
      if (!recommendationsEnabled) return;

      const effectiveSeed = seedOverride ?? refreshSeed;
      const profile = computeUserMusicPreferences({
        listeningHistory,
        playbackEvents,
        recommendationHistory,
        catalogTracks: allLiveCatalog,
        favoriteTrackIds,
        followedArtistIds,
        userPlaylists,
        preferredGenres,
        persistedPreferences,
      });

      const queries = buildSeedSearchQueries({
        topArtists: profile.topArtists,
        topGenres: profile.topGenres,
        preferredGenres,
        refreshSeed: effectiveSeed,
      });
      if (queries.length === 0) return;

      const localCache = readLocalCandidateCache(activeUserId);
      if (
        !force &&
        localCache &&
        localCache.signature === profile.profileSignature &&
        localCache.tracks.length >= 6
      ) {
        if (lastFetchedSignatureRef.current !== profile.profileSignature) {
          lastFetchedSignatureRef.current = profile.profileSignature;
          setSeededCandidates(localCache.tracks);
        }
        return;
      }

      if (!force && lastFetchedSignatureRef.current === profile.profileSignature) {
        return;
      }

      // Abort previous in-flight feed candidate lookup (does NOT touch playback)
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      setFeedRefreshing(true);
      setFeedError(null);

      try {
        const { preferredProviders, providerTimeoutMs } = usePreferencesStore.getState();
        const activeEngineProviders: MusicProviderId[] = [];
        for (const raw of preferredProviders) {
          const id = (raw === 'internet-archive' ? 'archive' : raw) as MusicProviderId;
          if (!activeEngineProviders.includes(id)) {
            activeEngineProviders.push(id);
          }
        }
        const providersToQuery: MusicProviderId[] =
          activeEngineProviders.length > 0 ? activeEngineProviders : ['audius', 'jiosaavn'];

        // Rotate search page on refresh to introduce fresh candidates rather than re-shuffling
        const page = force ? 1 + (effectiveSeed % 3) : 1;

        const results = await Promise.allSettled(
          queries.map((query) =>
            musicApiClient.search({
              query,
              types: ['track'],
              providers: providersToQuery,
              limit: 10,
              page,
              timeoutMs: providerTimeoutMs,
              fastSettle: true,
              signal: controller.signal,
            }),
          ),
        );

        if (controller.signal.aborted) return;

        const gathered = results.flatMap((res) =>
          res.status === 'fulfilled' ? res.value.tracks : [],
        );

        if (gathered.length > 0) {
          const deduped = deduplicateTracks(gathered).items;
          const incoming = deduped.map(unifiedTrackToDemoTrack);

          // Merge fresh candidates ahead of previous ones so pool grows cleanly without duplicates
          setSeededCandidates((prev) => {
            const byKey = new Map<string, PlayableTrack>();
            for (const track of [...incoming, ...prev]) {
              const canon = resolveCanonicalTrackId(track);
              if (!byKey.has(canon)) byKey.set(canon, track);
            }
            const merged = Array.from(byKey.values()).slice(0, MAX_STORED_CANDIDATES);
            writeLocalCandidateCache(activeUserId, {
              signature: profile.profileSignature,
              savedAt: Date.now(),
              tracks: merged,
            });
            return merged;
          });
          lastFetchedSignatureRef.current = profile.profileSignature;
        } else if (results.every((res) => res.status === 'rejected')) {
          setFeedError('Unable to refresh personalized picks right now.');
        }
      } catch {
        if (!controller.signal.aborted) {
          setFeedError('Unable to refresh personalized picks right now.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setFeedRefreshing(false);
        }
      }
    },
    [
      recommendationsEnabled,
      refreshSeed,
      listeningHistory,
      playbackEvents,
      recommendationHistory,
      allLiveCatalog,
      favoriteTrackIds,
      followedArtistIds,
      userPlaylists,
      preferredGenres,
      persistedPreferences,
      activeUserId,
    ],
  );

  // Trigger background personalized candidate lookup when user has meaningful listening signals
  useEffect(() => {
    if (!recommendationsEnabled) return;
    if (!recommendations.isPersonalized && seededCandidates.length >= 6) return;
    void fetchCandidateTracksForProfile(false);
    return () => {
      activeAbortRef.current?.abort();
    };
    // Only re-fetch when profile signature changes (avoids spamming on every play tick)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recommendationsEnabled, recommendations.profileSignature, userScope]);

  // Persist aggregated preferences & recommendation cache to Supabase when signature meaningfully updates
  useEffect(() => {
    if (!activeUserId || !recommendationsEnabled || recommendations.yourFeed.length === 0) return;
    if (lastSyncedCloudSigRef.current === recommendations.profileSignature) return;

    const timer = setTimeout(() => {
      lastSyncedCloudSigRef.current = recommendations.profileSignature;
      void upsertUserMusicPreferences(activeUserId, recommendations.preferences);
      void upsertRecommendationCache(activeUserId, {
        feedItems: recommendations.yourFeed.slice(0, 16).map((item) => ({
          score: item.score,
          reason: item.reason,
          signalType: item.signalType,
          bucket: item.bucket,
          track: item.track,
        })),
        profileSignature: recommendations.profileSignature,
        isDiscoveryFallback: recommendations.isDiscoveryFallback,
        ttlMinutes: 30,
      });
    }, 3_000);

    return () => clearTimeout(timer);
  }, [
    activeUserId,
    recommendationsEnabled,
    recommendations.profileSignature,
    recommendations.preferences,
    recommendations.yourFeed,
    recommendations.isDiscoveryFallback,
  ]);

  const refreshFeed = useCallback(async () => {
    // Exclude currently displayed batch on refresh so users immediately see fresh tracks
    const currentBatchCanonIds = recommendations.yourFeed.map((item) =>
      resolveCanonicalTrackId(item.track),
    );
    const nextSeed = refreshSeed + 1;

    setExcludedBatchIds(currentBatchCanonIds);
    setRefreshSeed(nextSeed);
    setFeedError(null);
    await Promise.allSettled([
      refreshCharts(),
      fetchCandidateTracksForProfile(true, nextSeed),
    ]);
  }, [recommendations.yourFeed, refreshSeed, refreshCharts, fetchCandidateTracksForProfile]);

  const combinedError =
    recommendations.yourFeed.length === 0 ? feedError || chartsError : feedError;

  return {
    recentlyPlayed,
    feedItems: recommendations.yourFeed,
    trendingTracks,
    newReleaseTracks,
    latestCharts,
    allLiveCatalog,
    mixBreakdown: recommendations.mixBreakdown,
    isPersonalized: recommendations.isPersonalized,
    isDiscoveryFallback: recommendations.isDiscoveryFallback,
    isLoading:
      chartsLoading &&
      recommendations.yourFeed.length === 0 &&
      trendingTracks.length === 0,
    isRefreshing: chartsRefreshing || feedRefreshing,
    error: combinedError,
    topArtistNames: recommendations.preferences.topArtists
      .slice(0, 3)
      .map((a) => a.name),
    topGenreNames: recommendations.preferences.topGenres
      .filter((g) => isUsableGenreName(g.name))
      .slice(0, 3)
      .map((g) => g.name),
    recommendationsEnabled,
    refreshFeed,
  };
}
