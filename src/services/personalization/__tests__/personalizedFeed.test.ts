import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ListeningHistoryTracker } from '../../../features/history/listeningTracker';
import type { PlayableTrack } from '../../playback/PlaybackState';
import {
  buildRecommendations,
  computeUserMusicPreferences,
  extractRecentlyPlayedTracks,
} from '../../recommendations/RecommendationEngine';
import {
  buildSeedSearchQueries,
  isRecommendationCacheFresh,
} from '../../recommendations/usePersonalizedFeed';
import type { RecordedPlaybackEvent } from '../../stats/ListeningStatsEngine';
import { mergeCloudAndLocalLibrary } from '../../supabase/sync';
import type { CloudLibrarySnapshot, ListeningHistoryEntry } from '../../supabase/types';

function makeTrack(overrides: Partial<PlayableTrack> = {}): PlayableTrack {
  return {
    id: overrides.id ?? 'jamendo:101',
    title: overrides.title ?? 'Midnight Pulse',
    artist: overrides.artist ?? 'Auralis',
    artistId: overrides.artistId ?? 'art-auralis',
    album: overrides.album ?? 'Neon Horizon',
    albumId: overrides.albumId ?? 'alb-neon',
    durationSec: overrides.durationSec ?? 210,
    genre: overrides.genre ?? 'Electronic',
    releaseYear: overrides.releaseYear ?? 2025,
    plays: overrides.plays ?? 5000,
    artworkUrl: overrides.artworkUrl ?? 'https://img.example.com/neon.jpg',
    addedAt: overrides.addedAt ?? '2026-01-01T00:00:00.000Z',
    providerId: overrides.providerId ?? 'jamendo',
    musicProviderId: overrides.musicProviderId ?? 'jamendo',
    providerTrackId: overrides.providerTrackId ?? overrides.id ?? '101',
    playbackMethod: overrides.playbackMethod ?? 'direct-audio',
    sourceUrl: overrides.sourceUrl ?? 'https://jamendo.com/track/101',
    availabilityStatus: overrides.availabilityStatus ?? 'available',
    ...overrides,
  };
}

function makeHistoryEntry(overrides: Partial<ListeningHistoryEntry> = {}): ListeningHistoryEntry {
  return {
    id: overrides.id ?? `hist-${Math.random().toString(36).slice(2, 8)}`,
    trackId: overrides.trackId ?? 'jamendo:101',
    providerId: overrides.providerId ?? 'jamendo',
    providerTrackId: overrides.providerTrackId ?? '101',
    playedAt: overrides.playedAt ?? '2026-12-19T12:00:00.000Z',
    durationPlayed: overrides.durationPlayed ?? 95,
    title: overrides.title ?? 'Midnight Pulse',
    artist: overrides.artist ?? 'Auralis',
    album: overrides.album ?? 'Neon Horizon',
    artworkUrl: overrides.artworkUrl ?? 'https://img.example.com/neon.jpg',
    genre: overrides.genre ?? 'Electronic',
    totalDurationSec: overrides.totalDurationSec ?? 210,
    completed: overrides.completed ?? false,
    skipped: overrides.skipped ?? false,
  };
}

// ============================================================================
// 1. LISTENING TRACKER: MEANINGFUL TRACKING, BUFFERING/SEEK/PAUSE & REPLAYS
// ============================================================================
test('ListeningHistoryTracker ignores clicks, pauses, buffering, and seek jumps; records rich metadata on 30s', () => {
  const tracker = new ListeningHistoryTracker();
  const recorded: ListeningHistoryEntry[] = [];
  const updated: ListeningHistoryEntry[] = [];
  const events: RecordedPlaybackEvent[] = [];

  tracker.configure({
    onRecordLocal: (entry) => recorded.push(entry),
    onUpdateLocal: (entry) => updated.push(entry),
    onRecordPlaybackEvent: (ev) => events.push(ev),
    getAuthenticatedUserId: () => null,
  });

  const track = makeTrack({ id: 'jiosaavn:js-1', providerId: 'jiosaavn', musicProviderId: 'jiosaavn', providerTrackId: 'js-1', genre: 'Indie Pop', durationSec: 200 });

  // Initial play click
  tracker.observePlayback({ track, isPlaying: true, positionSec: 0, durationSec: 200, status: 'playing' });
  // Buffering stall must not count
  tracker.observePlayback({ track, isPlaying: false, positionSec: 12, durationSec: 200, status: 'buffering' });
  // Pause must not count
  tracker.observePlayback({ track, isPlaying: false, positionSec: 12, durationSec: 200, status: 'paused' });
  // Big seek jump (+60s) must not count
  tracker.observePlayback({ track, isPlaying: true, positionSec: 72, durationSec: 200, status: 'playing' });
  assert.equal(recorded.length, 0);

  // Genuine forward playback ticks summing to 30 seconds
  for (let i = 1; i <= 10; i += 1) {
    tracker.observePlayback({
      track,
      isPlaying: true,
      positionSec: 72 + i * 3,
      durationSec: 200,
      status: 'playing',
    });
  }

  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].trackId, 'jiosaavn:js-1');
  assert.equal(recorded[0].providerId, 'jiosaavn');
  assert.equal(recorded[0].genre, 'Indie Pop');
  assert.equal(recorded[0].totalDurationSec, 200);
  assert.equal(recorded[0].completed, false);
  assert.equal(recorded[0].skipped, false);

  // Duplicate ticks at same position must NOT emit duplicates
  tracker.observePlayback({ track, isPlaying: true, positionSec: 102, durationSec: 200, status: 'playing' });
  tracker.observePlayback({ track, isPlaying: true, positionSec: 105, durationSec: 200, status: 'playing' });
  assert.equal(recorded.length, 1);

  // Track completion updates same entry ID with completed: true (no duplicate row)
  tracker.observePlayback({ track, isPlaying: false, positionSec: 200, durationSec: 200, status: 'ended' });
  assert.equal(recorded.length, 1);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].id, recorded[0].id);
  assert.equal(updated[0].completed, true);

  // Replaying same track after end starts a new distinct session
  tracker.observePlayback({ track, isPlaying: true, positionSec: 0, durationSec: 200, status: 'playing' });
  for (let i = 1; i <= 10; i += 1) {
    tracker.observePlayback({
      track,
      isPlaying: true,
      positionSec: i * 3,
      durationSec: 200,
      status: 'playing',
    });
  }
  assert.equal(recorded.length, 2);
  assert.notEqual(recorded[0].id, recorded[1].id);
  assert.ok(events.some((e) => e.outcome === 'completed'));
});

test('ListeningHistoryTracker records skip event (not history) when switched early across providers', () => {
  const tracker = new ListeningHistoryTracker();
  const recorded: ListeningHistoryEntry[] = [];
  const events: RecordedPlaybackEvent[] = [];

  tracker.configure({
    onRecordLocal: (entry) => recorded.push(entry),
    onRecordPlaybackEvent: (ev) => events.push(ev),
    getAuthenticatedUserId: () => null,
  });

  const trackA = makeTrack({ id: 'audius:a1', providerId: 'audius', musicProviderId: 'audius', providerTrackId: 'a1' });
  const trackB = makeTrack({ id: 'youtube:yt1', providerId: 'youtube', musicProviderId: 'youtube', providerTrackId: 'yt1', playbackMethod: 'official-embed' });

  tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: 0, durationSec: 180, status: 'playing' });
  tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: 4, durationSec: 180, status: 'playing' });
  tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: 8, durationSec: 180, status: 'playing' });

  // Switch early before 30s threshold
  tracker.observePlayback({ track: trackB, isPlaying: true, positionSec: 0, durationSec: 180, status: 'playing' });

  assert.equal(recorded.length, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].outcome, 'skipped');
  assert.equal(events[0].trackId, 'audius:a1');
});

// ============================================================================
// 2. RECENTLY PLAYED: ORDERING, DEDUPLICATION & CROSS-DEVICE HYDRATION
// ============================================================================
test('extractRecentlyPlayedTracks sorts newest first, deduplicates across providers, skips skipped rows, and hydrates metadata', () => {
  const history: ListeningHistoryEntry[] = [
    makeHistoryEntry({
      id: 'h-old',
      trackId: 'archive:old-1',
      providerId: 'internet-archive',
      providerTrackId: 'old-1',
      title: 'Solar Echo',
      artist: 'Nova',
      album: 'Orbit',
      artworkUrl: 'https://img.example.com/orbit.jpg',
      genre: 'Ambient',
      playedAt: '2026-12-18T10:00:00.000Z',
    }),
    makeHistoryEntry({
      id: 'h-dup-older',
      trackId: 'jamendo:mp-1',
      providerId: 'jamendo',
      title: 'Midnight Pulse',
      artist: 'Auralis',
      playedAt: '2026-12-19T08:00:00.000Z',
    }),
    makeHistoryEntry({
      id: 'h-dup-newer',
      trackId: 'youtube:mp-1',
      providerId: 'youtube',
      title: 'Midnight Pulse (Official Audio)',
      artist: 'Auralis - Topic',
      playedAt: '2026-12-20T09:00:00.000Z',
    }),
    makeHistoryEntry({
      id: 'h-skipped',
      trackId: 'jamendo:skip-1',
      title: 'Skipped Song',
      artist: 'Other',
      skipped: true,
      playedAt: '2026-12-20T10:00:00.000Z',
    }),
  ];

  // Empty live catalog verifies full metadata hydration from listening_history itself
  const recent = extractRecentlyPlayedTracks(history, [], 10);

  assert.equal(recent.length, 2);
  assert.equal(recent[0].title, 'Midnight Pulse');
  assert.equal(recent[1].title, 'Solar Echo');
  assert.equal(recent[1].artist, 'Nova');
  assert.equal(recent[1].artworkUrl, 'https://img.example.com/orbit.jpg');
  assert.equal(recent[1].genre, 'Ambient');
  assert.equal(recent.some((t) => t.title === 'Skipped Song'), false);
});

// ============================================================================
// 3. RECOMMENDATION ENGINE: WEIGHTING, SKIPS, OVERLAP & NEW-USER FALLBACK
// ============================================================================
test('New users receive popular discovery fallback and transition smoothly to personalized feed', () => {
  const catalog = [
    makeTrack({ id: 't1', title: 'Hit One', artist: 'Pop Star', genre: 'Pop', plays: 100000 }),
    makeTrack({ id: 't2', title: 'Hit Two', artist: 'Indie Act', genre: 'Indie', plays: 80000 }),
    makeTrack({ id: 't3', title: 'Hit Three', artist: 'Synth Duo', genre: 'Electronic', plays: 60000 }),
    makeTrack({ id: 't4', title: 'Hit Four', artist: 'Synth Duo', genre: 'Electronic', plays: 40000 }),
  ];

  const newUserFeed = buildRecommendations({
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
    preferredGenres: [],
    dismissedTrackIds: [],
  });

  assert.equal(newUserFeed.isDiscoveryFallback, true);
  assert.equal(newUserFeed.isPersonalized, false);
  assert.ok(newUserFeed.yourFeed.length > 0);
  assert.equal(newUserFeed.yourFeed[0].track.id, 't1');

  // After 3 meaningful listens to Synth Duo (Electronic), feed transitions to personalized
  const personalizedFeed = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: ['t3'],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: ['t3'],
    listeningHistory: [
      makeHistoryEntry({ id: 'h1', trackId: 't3', artist: 'Synth Duo', genre: 'Electronic', completed: true, playedAt: '2026-12-20T01:00:00Z' }),
      makeHistoryEntry({ id: 'h2', trackId: 't3', artist: 'Synth Duo', genre: 'Electronic', completed: true, playedAt: '2026-12-20T02:00:00Z' }),
      makeHistoryEntry({ id: 'h3', trackId: 't3', artist: 'Synth Duo', genre: 'Electronic', playedAt: '2026-12-20T03:00:00Z' }),
    ],
    userPlaylists: [],
    preferredGenres: [],
    dismissedTrackIds: [],
  });

  assert.equal(personalizedFeed.isPersonalized, true);
  assert.equal(personalizedFeed.isDiscoveryFallback, false);
  // t4 (same artist/genre, NOT in recently played or favorites) must rank first!
  assert.equal(personalizedFeed.yourFeed[0].track.id, 't4');
});

test('RecommendationEngine penalizes skipped tracks, boosts replays/likes, avoids Recently Played overlap, and prevents duplicates', () => {
  const catalog = [
    makeTrack({ id: 'recent-1', title: 'Just Played', artist: 'Lumen', genre: 'Ambient', plays: 50000 }),
    makeTrack({ id: 'liked-1', title: 'Loved Track', artist: 'Kora', genre: 'Synthwave', plays: 40000 }),
    makeTrack({ id: 'match-kora', title: 'Kora B-Side', artist: 'Kora', genre: 'Synthwave', plays: 10000 }),
    makeTrack({ id: 'match-kora-dup', title: 'Kora B-Side (Official Audio)', artist: 'Kora - Topic', genre: 'Synthwave', plays: 12000, providerId: 'youtube', musicProviderId: 'youtube', playbackMethod: 'official-embed' }),
    makeTrack({ id: 'skipped-heavy', title: 'Always Skipped', artist: 'Kora', genre: 'Synthwave', plays: 90000 }),
    makeTrack({ id: 'other-1', title: 'Fresh Pick A', artist: 'Vesper', genre: 'Chill', plays: 30000 }),
    makeTrack({ id: 'other-2', title: 'Fresh Pick B', artist: 'Echo', genre: 'Jazz', plays: 28000 }),
    makeTrack({ id: 'other-3', title: 'Fresh Pick C', artist: 'Drift', genre: 'Folk', plays: 25000 }),
    makeTrack({ id: 'other-4', title: 'Fresh Pick D', artist: 'Sol', genre: 'Rock', plays: 22000 }),
  ];

  const skipEvents: RecordedPlaybackEvent[] = [
    {
      id: 'sk-1',
      trackId: 'skipped-heavy',
      title: 'Always Skipped',
      artist: 'Kora',
      album: 'Neon',
      genre: 'Synthwave',
      providerId: 'jamendo',
      outcome: 'skipped',
      durationPlayedSec: 5,
      trackDurationSec: 200,
      timestamp: '2026-12-20T01:00:00Z',
    },
    {
      id: 'sk-2',
      trackId: 'skipped-heavy',
      title: 'Always Skipped',
      artist: 'Kora',
      album: 'Neon',
      genre: 'Synthwave',
      providerId: 'jamendo',
      outcome: 'skipped',
      durationPlayedSec: 4,
      trackDurationSec: 200,
      timestamp: '2026-12-20T02:00:00Z',
    },
    {
      id: 'sk-3',
      trackId: 'skipped-heavy',
      title: 'Always Skipped',
      artist: 'Kora',
      album: 'Neon',
      genre: 'Synthwave',
      providerId: 'jamendo',
      outcome: 'skipped',
      durationPlayedSec: 3,
      trackDurationSec: 200,
      timestamp: '2026-12-20T03:00:00Z',
    },
  ];

  const bundle = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: [],
    favoriteTrackIds: ['liked-1'],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: ['recent-1'],
    listeningHistory: [
      makeHistoryEntry({ id: 'h1', trackId: 'recent-1', title: 'Just Played', artist: 'Lumen', genre: 'Ambient', playedAt: '2026-12-20T04:00:00Z' }),
      makeHistoryEntry({ id: 'h2', trackId: 'liked-1', title: 'Loved Track', artist: 'Kora', genre: 'Synthwave', completed: true, playedAt: '2026-12-20T03:00:00Z' }),
      makeHistoryEntry({ id: 'h3', trackId: 'liked-1', title: 'Loved Track', artist: 'Kora', genre: 'Synthwave', completed: true, playedAt: '2026-12-20T02:00:00Z' }),
    ],
    playbackEvents: skipEvents,
    userPlaylists: [],
    preferredGenres: ['Synthwave'],
    dismissedTrackIds: [],
  });

  // Top recommendation is Kora B-Side (same liked/replayed artist & genre, not skipped)
  assert.equal(bundle.yourFeed[0].track.title, 'Kora B-Side');

  // Heavily skipped song must rank strictly below Kora B-Side
  const bSideIdx = bundle.yourFeed.findIndex((i) => i.track.id === 'match-kora' || i.track.id === 'match-kora-dup');
  const skipIdx = bundle.yourFeed.findIndex((i) => i.track.id === 'skipped-heavy');
  assert.ok(bSideIdx !== -1);
  assert.ok(skipIdx === -1 || skipIdx > bSideIdx);

  // Recently played track avoided from Your Feed
  assert.equal(bundle.yourFeed.some((i) => i.track.id === 'recent-1'), false);

  // Zero duplicate canonical tracks in Your Feed
  const canonicals = bundle.yourFeed.map((i) => i.track.canonicalId ?? i.track.id);
  assert.equal(new Set(canonicals).size, canonicals.length);

  // Reasons must remain provider-free
  for (const item of bundle.yourFeed) {
    assert.doesNotMatch(
      item.reason,
      /youtube|soundcloud|jamendo|archive|audius|openverse|wikimedia|jiosaavn|spotify|provider/i,
    );
  }

  // Profile captures replayed & skipped tracks
  const profile = computeUserMusicPreferences({
    listeningHistory: [
      makeHistoryEntry({ id: 'h2', trackId: 'liked-1', title: 'Loved Track', artist: 'Kora', genre: 'Synthwave', completed: true }),
      makeHistoryEntry({ id: 'h3', trackId: 'liked-1', title: 'Loved Track', artist: 'Kora', genre: 'Synthwave', completed: true }),
    ],
    playbackEvents: skipEvents,
    catalogTracks: catalog,
    favoriteTrackIds: ['liked-1'],
  });
  assert.ok(profile.replayedTrackIds.length >= 1);
  assert.ok(profile.skippedTrackIds.includes('skipped-heavy'));
  assert.equal(profile.topArtists[0].name, 'Kora');
});

// ============================================================================
// 4. CROSS-DEVICE SYNC, CACHE HELPERS & SUPABASE MIGRATION / RLS
// ============================================================================
test('mergeCloudAndLocalLibrary preserves extended listening_history metadata from Supabase', () => {
  const cloud: CloudLibrarySnapshot = {
    playlists: [],
    favorites: [],
    savedAlbums: [],
    followedArtists: [],
    listeningHistory: [
      {
        id: 'cloud-h1',
        user_id: 'user-1',
        track_id: 'audius:sync-1',
        provider_id: 'audius',
        provider_track_id: 'sync-1',
        played_at: '2026-12-20T05:00:00.000Z',
        duration_played: 185,
        title: 'Cloud Sync Song',
        artist: 'Remote Artist',
        album: 'Remote Album',
        artwork_url: 'https://img.example.com/remote.jpg',
        genre: 'Lo-Fi',
        total_duration_sec: 190,
        completed: true,
        skipped: false,
      },
    ],
    preferences: null,
  };

  const merged = mergeCloudAndLocalLibrary(
    {
      favoriteTrackIds: [],
      savedAlbumIds: [],
      followedArtistIds: [],
      userPlaylists: [],
      listeningHistory: [],
    },
    cloud,
  );

  assert.equal(merged.listeningHistory.length, 1);
  assert.equal(merged.listeningHistory[0].title, 'Cloud Sync Song');
  assert.equal(merged.listeningHistory[0].artist, 'Remote Artist');
  assert.equal(merged.listeningHistory[0].album, 'Remote Album');
  assert.equal(merged.listeningHistory[0].genre, 'Lo-Fi');
  assert.equal(merged.listeningHistory[0].totalDurationSec, 190);
  assert.equal(merged.listeningHistory[0].completed, true);
  assert.equal(merged.listeningHistory[0].skipped, false);
});

test('buildSeedSearchQueries and isRecommendationCacheFresh behave correctly', () => {
  const queries = buildSeedSearchQueries({
    topArtists: [{ name: 'Auralis' }, { name: 'Kora' }],
    topGenres: [{ name: 'Synthwave' }],
    preferredGenres: ['Electronic'],
  });
  assert.deepEqual(queries, ['Auralis', 'Kora', 'Synthwave songs']);

  const future = new Date(Date.now() + 60_000).toISOString();
  const past = new Date(Date.now() - 60_000).toISOString();
  assert.equal(isRecommendationCacheFresh(future), true);
  assert.equal(isRecommendationCacheFresh(past), false);
  assert.equal(isRecommendationCacheFresh(null), false);
});

test('Supabase migration extends listening_history and enforces strict owner-only RLS on new tables', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261220000200_personalized_home_feed.sql',
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');

  assert.match(sql, /ALTER TABLE public\.listening_history/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS title TEXT/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS artist TEXT/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS album TEXT/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS artwork_url TEXT/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS genre TEXT/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS total_duration_sec INTEGER/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS completed BOOLEAN/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS skipped BOOLEAN/);

  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.user_music_preferences/);
  assert.match(sql, /ALTER TABLE public\.user_music_preferences ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.recommendation_cache/);
  assert.match(sql, /ALTER TABLE public\.recommendation_cache ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /auth\.uid\(\) = user_id/);
  assert.doesNotMatch(sql, /service_role/i);
});

test('HomeScreen places Recently Played before Your Feed with Refresh button and no provider labels', () => {
  const homePath = path.resolve(process.cwd(), 'src/screens/HomeScreen.tsx');
  const content = fs.readFileSync(homePath, 'utf8');

  const recentIdx = content.indexOf('home-recently-played-heading');
  const feedIdx = content.indexOf('home-your-feed-heading');
  assert.ok(recentIdx > 0, 'Recently Played heading must exist');
  assert.ok(feedIdx > recentIdx, 'Recently Played must appear before Your Feed');
  assert.match(content, /Refresh/);
  assert.doesNotMatch(content, /ProviderBadge|formatProviderLabel|getMusicProviderLabel/);
});
