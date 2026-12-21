import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { PlayableTrack } from '../../playback/PlaybackState';
import {
  buildNormalizedTrackSignature,
  buildRecommendations,
  computeRecommendationCooldownPenalty,
  DEFAULT_RECOMMENDATION_MIX_CONFIG,
} from '../../recommendations/RecommendationEngine';
import { buildSeedSearchQueries } from '../../recommendations/usePersonalizedFeed';
import {
  getRecommendationHistoryStorageKey,
  mergeRecommendationHistoryEntries,
  normalizeRecommendationScope,
  type RecommendationHistoryEntry,
} from '../personalizationStore';
import type { ListeningHistoryEntry } from '../../supabase/types';

const NOW_ISO = '2026-12-21T10:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function makeTrack(overrides: Partial<PlayableTrack> = {}): PlayableTrack {
  const id = overrides.id ?? 'audius:track-1';
  return {
    id,
    title: overrides.title ?? 'Signal Drift',
    artist: overrides.artist ?? 'Nova',
    artistId: overrides.artistId ?? `art-${(overrides.artist ?? 'nova').toLowerCase().replace(/\s+/g, '-')}`,
    album: overrides.album ?? 'Horizon',
    albumId: overrides.albumId ?? `alb-${(overrides.album ?? 'horizon').toLowerCase().replace(/\s+/g, '-')}`,
    durationSec: overrides.durationSec ?? 210,
    genre: overrides.genre ?? 'Electronic',
    releaseYear: overrides.releaseYear ?? 2025,
    plays: overrides.plays ?? 12000,
    artworkUrl: overrides.artworkUrl ?? 'https://img.example.com/art.jpg',
    addedAt: overrides.addedAt ?? '2026-12-10T00:00:00.000Z',
    providerId: overrides.providerId ?? 'audius',
    musicProviderId: overrides.musicProviderId ?? 'audius',
    providerTrackId: overrides.providerTrackId ?? id,
    playbackMethod: overrides.playbackMethod ?? 'direct-audio',
    sourceUrl: overrides.sourceUrl ?? `https://audius.co/${id}`,
    availabilityStatus: overrides.availabilityStatus ?? 'available',
    ...overrides,
  };
}

function makeHistory(overrides: Partial<ListeningHistoryEntry> = {}): ListeningHistoryEntry {
  return {
    id: overrides.id ?? `h-${Math.random().toString(36).slice(2, 8)}`,
    trackId: overrides.trackId ?? 'audius:track-1',
    providerId: overrides.providerId ?? 'audius',
    providerTrackId: overrides.providerTrackId ?? overrides.trackId ?? 'track-1',
    playedAt: overrides.playedAt ?? '2026-12-20T12:00:00.000Z',
    durationPlayed: overrides.durationPlayed ?? 180,
    title: overrides.title ?? 'Signal Drift',
    artist: overrides.artist ?? 'Nova',
    album: overrides.album ?? 'Horizon',
    artworkUrl: overrides.artworkUrl ?? 'https://img.example.com/art.jpg',
    genre: overrides.genre ?? 'Electronic',
    totalDurationSec: overrides.totalDurationSec ?? 210,
    completed: overrides.completed ?? true,
    skipped: overrides.skipped ?? false,
  };
}

// ============================================================================
// 1. Cross-provider duplicate elimination
// ============================================================================
test('Deduplicates identical songs across providers even with differing suffixes and metadata', () => {
  const catalog: PlayableTrack[] = [
    makeTrack({
      id: 'audius:dup-1',
      title: 'Starlight Echo',
      artist: 'Kora',
      album: 'Night Album',
      durationSec: 205,
      providerId: 'audius',
      musicProviderId: 'audius',
    }),
    makeTrack({
      id: 'youtube:dup-1',
      title: 'Starlight Echo (Official Audio)',
      artist: 'Kora - Topic',
      album: 'Single',
      durationSec: 206,
      providerId: 'youtube',
      musicProviderId: 'youtube',
      playbackMethod: 'official-embed',
    }),
    makeTrack({
      id: 'jiosaavn:dup-1',
      title: 'Starlight Echo [Lyric Video]',
      artist: 'Kora Official',
      album: '',
      durationSec: 204,
      providerId: 'jiosaavn',
      musicProviderId: 'jiosaavn',
    }),
    makeTrack({ id: 'audius:u-1', title: 'Other One', artist: 'Auralis', genre: 'Ambient' }),
    makeTrack({ id: 'audius:u-2', title: 'Other Two', artist: 'Vesper', genre: 'Indie' }),
    makeTrack({ id: 'audius:u-3', title: 'Other Three', artist: 'Drift', genre: 'Jazz' }),
  ];

  const bundle = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: [],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory: [],
    userPlaylists: [],
    preferredGenres: ['Electronic'],
    dismissedTrackIds: [],
    nowMs: NOW_MS,
  });

  const starlightMatches = bundle.yourFeed.filter((item) =>
    item.track.title.toLowerCase().includes('starlight echo'),
  );
  assert.equal(starlightMatches.length, 1);

  const signatures = bundle.yourFeed.map((item) => buildNormalizedTrackSignature(item.track));
  assert.equal(new Set(signatures).size, signatures.length);
});

// ============================================================================
// 2. Extensive listening history: 50/25/15/10 mix & diversity interleaving
// ============================================================================
test('Balances 50/25/15/10 mix buckets and prevents consecutive same-artist/genre clustering', () => {
  const catalog: PlayableTrack[] = [];
  // 10 established preference tracks (5 artists x 2 tracks each) — Electronic & Synthwave
  const prefArtists = ['PrefA', 'PrefB', 'PrefC', 'PrefD', 'PrefE'];
  prefArtists.forEach((artist, idx) => {
    catalog.push(
      makeTrack({ id: `pref-${idx}-1`, title: `Pref ${idx} Song 1`, artist, genre: idx % 2 === 0 ? 'Electronic' : 'Synthwave', plays: 15000 }),
      makeTrack({ id: `pref-${idx}-2`, title: `Pref ${idx} Song 2`, artist, genre: idx % 2 === 0 ? 'Electronic' : 'Synthwave', plays: 14000 }),
    );
  });
  // 6 similar genre tracks by unheard artists
  for (let i = 0; i < 6; i += 1) {
    catalog.push(
      makeTrack({ id: `sim-${i}`, title: `Similar Vibe ${i}`, artist: `SimArtist${i}`, genre: i % 2 === 0 ? 'Electronic' : 'Synthwave', plays: 8000 }),
    );
  }
  // 6 new discovery tracks (outside usual genres, moderate plays)
  const freshGenres = ['Jazz', 'Bossa Nova', 'Folk', 'Acoustic', 'Soul', 'Funk'];
  freshGenres.forEach((genre, i) => {
    catalog.push(
      makeTrack({ id: `new-${i}`, title: `Discovery Track ${i}`, artist: `NewArtist${i}`, genre, plays: 2000 + i * 200 }),
    );
  });
  // 6 trending tracks (outside usual genres, high plays >= 50k)
  for (let i = 0; i < 6; i += 1) {
    catalog.push(
      makeTrack({ id: `trend-${i}`, title: `Global Hit ${i}`, artist: `StarArtist${i}`, genre: 'Pop', plays: 90000 + i * 10000 }),
    );
  }

  // Build rich listening history across pref artists
  const listeningHistory: ListeningHistoryEntry[] = prefArtists.map((artist, i) =>
    makeHistory({
      id: `lh-${i}`,
      trackId: `hist-seed-${i}`,
      title: `Seed Song ${i}`,
      artist,
      genre: i % 2 === 0 ? 'Electronic' : 'Synthwave',
      playedAt: new Date(NOW_MS - (i + 1) * 3_600_000).toISOString(),
    }),
  );

  const bundle = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: [],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory,
    userPlaylists: [],
    preferredGenres: ['Electronic', 'Synthwave'],
    dismissedTrackIds: [],
    nowMs: NOW_MS,
  });

  assert.equal(bundle.isPersonalized, true);
  assert.equal(bundle.yourFeed.length, 16);

  // Verify exact default 50 / 25 / 15 / 10 rounded quotas (8 / 4 / 2 / 2)
  assert.equal(bundle.mixBreakdown.preferences, 8);
  assert.equal(bundle.mixBreakdown.similar, 4);
  assert.equal(bundle.mixBreakdown.newDiscovery, 2);
  assert.equal(bundle.mixBreakdown.trending, 2);

  // Diversity: never two consecutive tracks by the same artist
  for (let i = 1; i < bundle.yourFeed.length; i += 1) {
    assert.notEqual(
      bundle.yourFeed[i].track.artist.toLowerCase(),
      bundle.yourFeed[i - 1].track.artist.toLowerCase(),
      `Consecutive same artist detected at index ${i}`,
    );
  }

  // Configurable mix override works
  const custom = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: [],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory,
    userPlaylists: [],
    preferredGenres: ['Electronic'],
    dismissedTrackIds: [],
    mixConfig: {
      preferencesRatio: 0.25,
      similarRatio: 0.25,
      newDiscoveryRatio: 0.25,
      trendingRatio: 0.25,
      targetFeedSize: 12,
    },
    nowMs: NOW_MS,
  });
  assert.equal(custom.mixBreakdown.preferences, 3);
  assert.equal(custom.mixBreakdown.similar, 3);
  assert.equal(custom.mixBreakdown.newDiscovery, 3);
  assert.equal(custom.mixBreakdown.trending, 3);
});

// ============================================================================
// 3. Repeated feed refreshes, batch exclusion, query rotation & cooldown decay
// ============================================================================
test('Refresh excludes current batch, rotates queries, and applies decaying cooldown penalty', () => {
  const catalog = Array.from({ length: 24 }, (_, idx) =>
    makeTrack({
      id: `rf-${idx}`,
      title: `Track ${idx}`,
      artist: `Artist ${idx % 12}`,
      genre: ['Electronic', 'Indie', 'Jazz', 'Ambient'][idx % 4],
      plays: 10000 + idx * 500,
    }),
  );

  const history = [
    makeHistory({ id: 'h1', trackId: 'seed-1', artist: 'Artist 0', genre: 'Electronic' }),
    makeHistory({ id: 'h2', trackId: 'seed-2', artist: 'Artist 1', genre: 'Indie' }),
    makeHistory({ id: 'h3', trackId: 'seed-3', artist: 'Artist 2', genre: 'Jazz' }),
  ];

  const batch1 = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: [],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory: history,
    userPlaylists: [],
    preferredGenres: ['Electronic'],
    dismissedTrackIds: [],
    refreshSeed: 0,
    mixConfig: { targetFeedSize: 10 },
    nowMs: NOW_MS,
  });

  const batch1Ids = batch1.yourFeed.map((i) => i.track.canonicalId ?? i.track.id);
  const recHistory: RecommendationHistoryEntry[] = batch1.yourFeed.map((i) => ({
    canonicalId: i.track.canonicalId ?? i.track.id,
    trackId: i.track.id,
    title: i.track.title,
    artist: i.track.artist,
    genre: i.track.genre,
    recommendedAt: NOW_ISO,
    timesRecommended: 1,
    played: false,
    liked: false,
    skipped: false,
  }));

  const batch2 = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: [],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory: history,
    recommendationHistory: recHistory,
    excludedCanonicalIds: batch1Ids,
    userPlaylists: [],
    preferredGenres: ['Electronic'],
    dismissedTrackIds: [],
    refreshSeed: 1,
    mixConfig: { targetFeedSize: 10 },
    nowMs: NOW_MS + 10_000,
  });

  const batch2Ids = new Set(batch2.yourFeed.map((i) => i.track.canonicalId ?? i.track.id));
  const overlap = batch1Ids.filter((id) => batch2Ids.has(id));
  assert.equal(overlap.length, 0, 'Refreshed batch must exclude tracks from the previous batch');

  // Cooldown decay gradually drops back to 0 (no permanent exclusion)
  const freshIgnoredPenalty = computeRecommendationCooldownPenalty(
    recHistory[0],
    NOW_MS + 60_000,
    DEFAULT_RECOMMENDATION_MIX_CONFIG,
  );
  const laterIgnoredPenalty = computeRecommendationCooldownPenalty(
    recHistory[0],
    NOW_MS + 36 * 3_600_000,
    DEFAULT_RECOMMENDATION_MIX_CONFIG,
  );
  const expiredIgnoredPenalty = computeRecommendationCooldownPenalty(
    recHistory[0],
    NOW_MS + 8 * 24 * 3_600_000,
    DEFAULT_RECOMMENDATION_MIX_CONFIG,
  );
  assert.ok(freshIgnoredPenalty > laterIgnoredPenalty);
  assert.equal(expiredIgnoredPenalty, 0);

  // Liked track returns sooner than skipped track
  const likedPenalty = computeRecommendationCooldownPenalty(
    { ...recHistory[0], liked: true, skipped: false },
    NOW_MS + 30 * 3_600_000,
    DEFAULT_RECOMMENDATION_MIX_CONFIG,
  );
  const skippedPenalty = computeRecommendationCooldownPenalty(
    { ...recHistory[0], liked: false, skipped: true },
    NOW_MS + 30 * 3_600_000,
    DEFAULT_RECOMMENDATION_MIX_CONFIG,
  );
  assert.equal(likedPenalty, 0);
  assert.ok(skippedPenalty > 10);

  // Refresh seed rotates provider search queries
  const q0 = buildSeedSearchQueries({
    topArtists: [{ name: 'Auralis' }, { name: 'Kora' }, { name: 'Vesper' }],
    topGenres: [{ name: 'Synthwave' }, { name: 'Ambient' }],
    preferredGenres: ['Electronic'],
    refreshSeed: 0,
  });
  const q1 = buildSeedSearchQueries({
    topArtists: [{ name: 'Auralis' }, { name: 'Kora' }, { name: 'Vesper' }],
    topGenres: [{ name: 'Synthwave' }, { name: 'Ambient' }],
    preferredGenres: ['Electronic'],
    refreshSeed: 1,
  });
  assert.notDeepEqual(q0, q1);
});

// ============================================================================
// 4. Limited listening history & missing metadata resilience
// ============================================================================
test('Handles limited history and missing artist or genre metadata without crashing or fake clusters', () => {
  const catalog = [
    makeTrack({ id: 'm-1', title: 'Untitled One', artist: '', genre: '' }),
    makeTrack({ id: 'm-2', title: 'Untitled Two', artist: 'Unknown Artist', genre: 'Music' }),
    makeTrack({ id: 'm-3', title: 'No Genre Song', artist: 'Solo Act', genre: 'Uncategorized' }),
    makeTrack({ id: 'm-4', title: 'Normal Song', artist: 'Real Band', genre: 'Indie' }),
    makeTrack({ id: 'm-5', title: 'Another Normal', artist: 'Other Band', genre: 'Folk' }),
  ];

  const bundle = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: [],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory: [makeHistory({ id: 'only-one', trackId: 'm-4', artist: 'Real Band', genre: 'Indie' })],
    userPlaylists: [],
    preferredGenres: [],
    dismissedTrackIds: [],
    nowMs: NOW_MS,
  });

  assert.equal(bundle.isDiscoveryFallback, true);
  assert.equal(bundle.yourFeed.length, 5);
  assert.ok(bundle.yourFeed.every((item) => item.reason.length > 0));
  assert.ok(bundle.preferences.topGenres.every((g) => g.name.toLowerCase() !== 'uncategorized'));
  assert.ok(bundle.preferences.topArtists.every((a) => a.name.toLowerCase() !== 'unknown artist'));
});

// ============================================================================
// 5. Cross-section deduplication & newly discovered track feedback evaluation
// ============================================================================
test('Eliminates cross-section duplicates when catalog is adequate and evaluates discovered tracks via feedback', () => {
  const catalog = Array.from({ length: 28 }, (_, i) =>
    makeTrack({
      id: `cs-${i}`,
      title: `Catalog Song ${i}`,
      artist: `Creator ${i}`,
      genre: ['Electronic', 'Ambient', 'Lo-Fi'][i % 3],
      plays: 30000 - i * 800,
    }),
  );

  const likedDiscovery = makeTrack({
    id: 'disc-liked',
    title: 'Liked Discovery',
    artist: 'Fresh Talent',
    genre: 'Electronic',
    plays: 500,
  });
  const skippedDiscovery = makeTrack({
    id: 'disc-skipped',
    title: 'Skipped Discovery',
    artist: 'Skip Act',
    genre: 'Electronic',
    plays: 500,
  });

  const recHistory: RecommendationHistoryEntry[] = [
    {
      canonicalId: 'canon:trk:disc-liked',
      trackId: 'disc-liked',
      title: 'Liked Discovery',
      artist: 'Fresh Talent',
      genre: 'Electronic',
      recommendedAt: new Date(NOW_MS - 48 * 3_600_000).toISOString(),
      timesRecommended: 1,
      played: true,
      liked: true,
      skipped: false,
    },
    {
      canonicalId: 'canon:trk:disc-skipped',
      trackId: 'disc-skipped',
      title: 'Skipped Discovery',
      artist: 'Skip Act',
      genre: 'Electronic',
      recommendedAt: new Date(NOW_MS - 2 * 3_600_000).toISOString(),
      timesRecommended: 1,
      played: false,
      liked: false,
      skipped: true,
    },
  ];

  const bundle = buildRecommendations({
    enabled: true,
    catalogTracks: [...catalog, likedDiscovery, skippedDiscovery],
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: [],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory: [
      makeHistory({ id: 'h1', trackId: 'cs-0', artist: 'Creator 0', genre: 'Electronic' }),
      makeHistory({ id: 'h2', trackId: 'cs-1', artist: 'Creator 1', genre: 'Ambient' }),
      makeHistory({ id: 'h3', trackId: 'cs-2', artist: 'Creator 2', genre: 'Lo-Fi' }),
    ],
    recommendationHistory: recHistory,
    userPlaylists: [],
    preferredGenres: ['Electronic'],
    dismissedTrackIds: [],
    mixConfig: { targetFeedSize: 10 },
    nowMs: NOW_MS,
  });

  // Cross-section overlap check across yourFeed, recentlyDiscovered, similarTracks, and trendingTracks
  const feedIds = new Set(bundle.yourFeed.map((i) => buildNormalizedTrackSignature(i.track)));
  const trendingOverlap = bundle.trendingTracks.filter((i) =>
    feedIds.has(buildNormalizedTrackSignature(i.track)),
  );
  const similarOverlap = bundle.similarTracks.filter((i) =>
    feedIds.has(buildNormalizedTrackSignature(i.track)),
  );
  const discoveredOverlap = bundle.recentlyDiscovered.filter((i) =>
    feedIds.has(buildNormalizedTrackSignature(i.track)),
  );

  assert.equal(trendingOverlap.length, 0, 'Trending section should not repeat Your Feed tracks');
  assert.equal(similarOverlap.length, 0, 'Similar section should not repeat Your Feed tracks');
  assert.equal(discoveredOverlap.length, 0, 'Recently Discovered should not repeat Your Feed tracks');

  // Skipped discovery artist is recorded in skipCounts and liked discovery artist receives affinity boost
  assert.ok(bundle.preferences.skipCounts['disc-skipped'] >= 1);
  assert.ok(bundle.preferences.topArtists.some((a) => a.name === 'Fresh Talent'));
});

// ============================================================================
// 6. Multi-account isolation & Supabase recommendation_history RLS migration
// ============================================================================
test('Isolates recommendation history per user scope, merges without duplicates, and enforces owner-only RLS in SQL', () => {
  assert.equal(normalizeRecommendationScope(null), 'guest');
  assert.equal(normalizeRecommendationScope('user-alpha-123'), 'user-alpha-123');
  assert.notEqual(
    getRecommendationHistoryStorageKey('user-alpha-123'),
    getRecommendationHistoryStorageKey('user-beta-456'),
  );
  assert.notEqual(
    getRecommendationHistoryStorageKey('user-alpha-123'),
    getRecommendationHistoryStorageKey(null),
  );

  const merged = mergeRecommendationHistoryEntries(
    [
      {
        canonicalId: 'canon:trk:abc',
        trackId: 'audius:abc',
        title: 'Echoes',
        artist: 'Nova',
        recommendedAt: '2026-12-20T01:00:00.000Z',
        timesRecommended: 1,
        played: false,
        liked: true,
        skipped: false,
      },
    ],
    [
      {
        canonicalId: 'canon:trk:abc',
        trackId: 'jiosaavn:abc',
        title: 'Echoes',
        artist: 'Nova',
        recommendedAt: '2026-12-21T01:00:00.000Z',
        timesRecommended: 3,
        played: true,
        liked: false,
        skipped: false,
      },
    ],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].timesRecommended, 3);
  assert.equal(merged[0].played, true);
  assert.equal(merged[0].liked, true);
  assert.equal(merged[0].recommendedAt, '2026-12-21T01:00:00.000Z');

  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261221000100_recommendation_history.sql',
  );
  assert.ok(fs.existsSync(migrationPath), 'recommendation_history migration must exist');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.recommendation_history/i);
  assert.match(sql, /UNIQUE\s*\(\s*user_id\s*,\s*canonical_track_id\s*\)/i);
  assert.match(sql, /ALTER TABLE public\.recommendation_history ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /auth\.uid\(\)\s*=\s*user_id/i);
  assert.doesNotMatch(sql, /service_role/i);
});
