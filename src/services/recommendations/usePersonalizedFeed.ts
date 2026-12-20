import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { unifiedTrackToDemoTrack } from '../../components/music/UnifiedResultCards';
import { useLibraryStore, usePlayerStore } from '../../core';
import { getStorageAdapter } from '../../core/store/storage';
import { getActiveCloudUserId } from '../../features/favorites/libraryCloudBridge';
import { useLatestCharts } from '../music/charts/useLatestCharts';
import { musicApiClient } from '../music/client/MusicApiClient';
import { resolveCanonicalTrackId } from '../music/core/CanonicalTrackIdentity';
import { deduplicateTracks } from '../music/core/MusicDeduplicator';
import type { PlayableTrack } from '../playback/PlaybackState';
import { usePersonalizationStore } from '../personalization/personalizationStore';
import {
  fetchRecommendationCache,
  fetchUserMusicPreferences,
  upsertRecommendationCache,
  upsertUserMusicPreferences,
  type UserMusicPreferencesPayload,
} from '../supabase/personalizationDb';
import {
  buildRecommendations,
  computeUserMusicPreferences,
  extractRecentlyPlayedTracks,
  type RecommendedTrackItem,
} from './RecommendationEngine';

const CANDIDATE_CACHE_STORAGE_KEY = 'melodyx_feed_candidates_v1';
const CANDIDATE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_SEED_QUERIES = 3;

interface LocalFeedCandidateCache {
  readonly signature: string;
  readonly savedAt: number;
  readonly tracks: PlayableTrack[];
}

function readLocalCandidateCache(): LocalFeedCandidateCache | null {
  try {
    const raw = getStorageAdapter().getItem(CANDIDATE_CACHE_STORAGE_KEY);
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

function writeLocalCandidateCache(cache: LocalFeedCandidateCache): void {
  try {
    getStorageAdapter().setItem(
      CANDIDATE_CACHE_STORAGE_KEY,
      JSON.stringify({
        ...cache,
        tracks: cache.tracks.slice(0, 36),
      }),
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function buildSeedSearchQueries(params: {
  readonly topArtists: readonly { name: string }[];
  readonly topGenres: readonly { name: string }[];
  readonly preferredGenres: readonly string[];
}): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (q: string) => {
    const trimmed = q.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || key.length < 2 || seen.has(key)) return;
    seen.add(key);
    queries.push(trimmed);
  };

  for (const artist of params.topArtists.slice(0, 2)) {
    pushUnique(artist.name);
  }
  for (const genre of params.topGenres.slice(0, 1)) {
    if (genre.name.toLowerCase() !== 'uncategorized') {
      pushUnique(`${genre.name} songs`);
    }
  }
  if (queries.length === 0) {
    for (const genre of params.preferredGenres.slice(0, 2)) {
      pushUnique(`${genre} music`);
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

export interface PersonalizedFeedState {
  readonly recentlyPlayed: readonly PlayableTrack[];
  readonly feedItems: readonly RecommendedTrackItem[];
  readonly trendingTracks: readonly PlayableTrack[];
  readonly newReleaseTracks: readonly PlayableTrack[];
  readonly latestCharts: ReturnType<typeof useLatestCharts>['data'];
  readonly allLiveCatalog: readonly PlayableTrack[];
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
 * Coordinates live charts, cross-device preferences, cached personalized candidates,
 * and listening-history hydration without interrupting active playback.
 */
export function usePersonalizedFeed(): PersonalizedFeedState {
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
  const [persistedPreferences, setPersistedPreferences] =
    useState<UserMusicPreferencesPayload | null>(null);
  const [seededCandidates, setSeededCandidates] = useState<PlayableTrack[]>(
    () => readLocalCandidateCache()?.tracks ?? [],
  );
  const [feedRefreshing, setFeedRefreshing] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const lastFetchedSignatureRef = useRef<string | null>(null);
  const lastSyncedCloudSigRef = useRef<string | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  const trendingTracks = useMemo<PlayableTrack[]>(() => {
    if (!latestCharts) return [];
    const combined = deduplicateTracks([
      ...latestCharts.globalCharts,
      ...latestCharts.latestReleases,
    ]).items;
    const playable = combined.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length >= 4 ? playable : combined;
    return ordered.map(unifiedTrackToDemoTrack).slice(0, 14);
  }, [latestCharts]);

  const newReleaseTracks = useMemo<PlayableTrack[]>(() => {
    if (!latestCharts) return [];
    const combined = deduplicateTracks(latestCharts.latestReleases).items;
    const playable = combined.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length >= 4 ? playable : combined;
    return ordered.map(unifiedTrackToDemoTrack).slice(0, 12);
  }, [latestCharts]);

  const allLiveCatalog = useMemo<PlayableTrack[]>(() => {
    const merged = new Map<string, PlayableTrack>();
    for (const track of [
      ...trendingTracks,
      ...newReleaseTracks,
      ...seededCandidates,
      ...discoveredTracks,
    ]) {
      const key = resolveCanonicalTrackId(track);
      if (!merged.has(key)) merged.set(key, track);
    }
    return Array.from(merged.values());
  }, [trendingTracks, newReleaseTracks, seededCandidates, discoveredTracks]);

  const recentlyPlayed = useMemo<PlayableTrack[]>(
    () => extractRecentlyPlayedTracks(listeningHistory, allLiveCatalog, 14),
    [listeningHistory, allLiveCatalog],
  );

  // Build recommendations bundle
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
        persistedPreferences,
        userPlaylists,
        preferredGenres,
        dismissedTrackIds,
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
      persistedPreferences,
      userPlaylists,
      preferredGenres,
      dismissedTrackIds,
      currentTrack,
      refreshSeed,
    ],
  );

  // Load cross-device music preferences & recommendation cache once for authenticated users
  useEffect(() => {
    const userId = getActiveCloudUserId();
    if (!userId || !recommendationsEnabled) return;
    let cancelled = false;

    void (async () => {
      try {
        const [cloudPrefs, cloudCache] = await Promise.all([
          fetchUserMusicPreferences(userId),
          fetchRecommendationCache(userId),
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
    // Only run on mount or when recommendations are toggled back on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recommendationsEnabled]);

  const fetchCandidateTracksForProfile = useCallback(
    async (force = false) => {
      if (!recommendationsEnabled) return;

      const profile = computeUserMusicPreferences({
        listeningHistory,
        playbackEvents,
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
      });
      if (queries.length === 0) return;

      const localCache = readLocalCandidateCache();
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
        const results = await Promise.allSettled(
          queries.map((query) =>
            musicApiClient.search({
              query,
              types: ['track'],
              limit: 8,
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
          const mapped = deduped.map(unifiedTrackToDemoTrack).slice(0, 30);
          setSeededCandidates(mapped);
          lastFetchedSignatureRef.current = profile.profileSignature;
          writeLocalCandidateCache({
            signature: profile.profileSignature,
            savedAt: Date.now(),
            tracks: mapped,
          });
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
      listeningHistory,
      playbackEvents,
      allLiveCatalog,
      favoriteTrackIds,
      followedArtistIds,
      userPlaylists,
      preferredGenres,
      persistedPreferences,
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
  }, [recommendationsEnabled, recommendations.profileSignature]);

  // Persist aggregated preferences & recommendation cache to Supabase when signature meaningfully updates
  useEffect(() => {
    const userId = getActiveCloudUserId();
    if (!userId || !recommendationsEnabled || recommendations.yourFeed.length === 0) return;
    if (lastSyncedCloudSigRef.current === recommendations.profileSignature) return;

    const timer = setTimeout(() => {
      lastSyncedCloudSigRef.current = recommendations.profileSignature;
      void upsertUserMusicPreferences(userId, recommendations.preferences);
      void upsertRecommendationCache(userId, {
        feedItems: recommendations.yourFeed.slice(0, 16).map((item) => ({
          score: item.score,
          reason: item.reason,
          signalType: item.signalType,
          track: item.track,
        })),
        profileSignature: recommendations.profileSignature,
        isDiscoveryFallback: recommendations.isDiscoveryFallback,
        ttlMinutes: 30,
      });
    }, 3_000);

    return () => clearTimeout(timer);
  }, [
    recommendationsEnabled,
    recommendations.profileSignature,
    recommendations.preferences,
    recommendations.yourFeed,
    recommendations.isDiscoveryFallback,
  ]);

  const refreshFeed = useCallback(async () => {
    setRefreshSeed((s) => s + 1);
    setFeedError(null);
    await Promise.allSettled([
      refreshCharts(),
      fetchCandidateTracksForProfile(true),
    ]);
  }, [refreshCharts, fetchCandidateTracksForProfile]);

  const combinedError =
    recommendations.yourFeed.length === 0 ? feedError || chartsError : feedError;

  return {
    recentlyPlayed,
    feedItems: recommendations.yourFeed,
    trendingTracks,
    newReleaseTracks,
    latestCharts,
    allLiveCatalog,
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
      .filter((g) => g.name.toLowerCase() !== 'uncategorized')
      .slice(0, 3)
      .map((g) => g.name),
    recommendationsEnabled,
    refreshFeed,
  };
}
