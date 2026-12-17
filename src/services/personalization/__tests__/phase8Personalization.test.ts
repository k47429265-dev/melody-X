import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  CURATED_PLAYLISTS,
  MOCK_ALBUMS,
  MOCK_ARTISTS,
  MOCK_TRACKS,
  resolvePlaylistTracks,
} from '../../../core/data/mockCatalog';
import { parseLibraryJson } from '../../../core/store/libraryStore';
import type { PlayableTrack } from '../../playback/PlaybackState';
import { buildRecommendations } from '../../recommendations/RecommendationEngine';
import {
  fetchAuthorizedLyricsFromLrclib,
  getActiveLyricLineIndex,
  parseSyncedLrc,
} from '../../lyrics/LyricsService';
import {
  checkEqualizerSupport,
  clampBandGain,
  EQUALIZER_BAND_SPECS,
  EQUALIZER_PRESETS,
} from '../../playback/WebAudioEqualizer';
import {
  buildDeviceSessionSnapshot,
  detectSessionConflicts,
  prepareManualSessionRestore,
} from '../../continuity/PlaybackSessionSync';
import { evaluateSmartPlaylist } from '../../playlists/SmartPlaylistEngine';
import {
  exportPlaylistToJson,
  exportPlaylistToM3u,
  parseAndValidateImportedPlaylistJson,
} from '../../playlists/PlaylistPortability';
import {
  checkOfflineEligibility,
  OfflineDownloadManager,
  type OfflineTrackWithRights,
} from '../../offline/OfflineDownloadManager';
import {
  computeListeningStats,
  exportListeningStatsCsv,
  type RecordedPlaybackEvent,
} from '../../stats/ListeningStatsEngine';
import { ListeningHistoryTracker } from '../../../features/history/listeningTracker';
import { buildPersonalDataExportJson } from '../../supabase/personalizationDb';
import { DEFAULT_EQUALIZER_SETTINGS } from '../../playback/WebAudioEqualizer';
import { DEFAULT_SMART_PLAYLISTS } from '../personalizationStore';

const sampleArchiveTrack: OfflineTrackWithRights = {
  ...MOCK_TRACKS[0],
  id: 'archive:DWK123:01',
  title: 'Open Archive Etude',
  artist: 'Public Domain Ensemble',
  album: 'Archive Sessions',
  genre: 'Classical',
  providerId: 'internet-archive',
  playbackMethod: 'direct-audio',
  availabilityStatus: 'available',
  streamUrl: 'https://archive.org/download/DWK123/track01.mp3',
  sourceUrl: 'https://archive.org/details/DWK123',
  rights: {
    category: 'public-domain',
    verificationStatus: 'verified',
    licenseId: 'pdm-1.0',
    licenseName: 'Public Domain Mark 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
    attributionRequired: false,
    attributionText: null,
    commercialUse: true,
    derivativesAllowed: true,
    shareAlikeRequired: false,
    playbackPermission: 'direct-stream-allowed',
    redistributionPermission: 'allowed',
    notice: 'Public domain recording on Internet Archive.',
  },
};

const sampleYoutubeTrack: OfflineTrackWithRights = {
  ...MOCK_TRACKS[1],
  id: 'youtube:abc12345678',
  providerId: 'youtube',
  playbackMethod: 'official-embed',
  availabilityStatus: 'available',
  streamUrl: 'https://www.youtube.com/watch?v=abc12345678',
  embedUrl: 'https://www.youtube-nocookie.com/embed/abc12345678',
};

const sampleSoundCloudTrack: OfflineTrackWithRights = {
  ...MOCK_TRACKS[2],
  id: 'soundcloud:998877',
  providerId: 'soundcloud',
  playbackMethod: 'official-embed',
  availabilityStatus: 'available',
  streamUrl: 'https://soundcloud.com/artist/track',
};

// ============================================================================
// 1. Smart Music Recommendations
// ============================================================================
test('RecommendationEngine builds explainable recommendations, respects dismissals, refresh seed, and privacy opt-out', () => {
  const disabled = buildRecommendations({
    enabled: false,
    catalogTracks: MOCK_TRACKS,
    catalogArtists: MOCK_ARTISTS,
    catalogAlbums: MOCK_ALBUMS,
    discoveredTracks: [],
    favoriteTrackIds: [MOCK_TRACKS[0].id],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory: [],
    userPlaylists: [],
    preferredGenres: ['Synthwave'],
    dismissedTrackIds: [],
  });

  assert.equal(disabled.enabled, false);
  assert.equal(disabled.recommendedForYou.length, 0);
  assert.equal(disabled.discoverNewArtists.length, 0);

  const followedId = MOCK_ARTISTS[0].id;
  const dismissedId = MOCK_TRACKS[3].id;

  const bundleA = buildRecommendations({
    enabled: true,
    catalogTracks: MOCK_TRACKS,
    catalogArtists: MOCK_ARTISTS,
    catalogAlbums: MOCK_ALBUMS,
    discoveredTracks: [sampleArchiveTrack],
    favoriteTrackIds: [MOCK_TRACKS[0].id],
    savedAlbumIds: [MOCK_ALBUMS[0].id],
    followedArtistIds: [followedId],
    recentlyPlayedTrackIds: [MOCK_TRACKS[0].id],
    listeningHistory: [
      {
        id: 'h1',
        trackId: MOCK_TRACKS[0].id,
        providerId: 'placeholder',
        providerTrackId: MOCK_TRACKS[0].id,
        playedAt: new Date().toISOString(),
        durationPlayed: 95,
        title: MOCK_TRACKS[0].title,
        artist: MOCK_TRACKS[0].artist,
        album: MOCK_TRACKS[0].album,
        artworkUrl: MOCK_TRACKS[0].artworkUrl,
      },
    ],
    userPlaylists: [CURATED_PLAYLISTS[0]],
    preferredGenres: ['Ambient', 'Classical'],
    dismissedTrackIds: [dismissedId],
    activeTrack: MOCK_TRACKS[0],
    refreshSeed: 0,
  });

  assert.equal(bundleA.enabled, true);
  assert.ok(bundleA.recommendedForYou.length > 0);
  assert.ok(bundleA.recommendedForYou.every((item) => item.reason.length > 5));
  assert.ok(bundleA.recommendedForYou.every((item) => item.track.id !== dismissedId));
  assert.ok(bundleA.discoverNewArtists.every((item) => item.artist.id !== followedId));
  assert.equal(bundleA.anchorTrackTitle, MOCK_TRACKS[0].title);
  assert.equal(bundleA.recentlyDiscovered[0]?.track.id, sampleArchiveTrack.id);

  const bundleB = buildRecommendations({
    enabled: true,
    catalogTracks: MOCK_TRACKS,
    catalogArtists: MOCK_ARTISTS,
    catalogAlbums: MOCK_ALBUMS,
    discoveredTracks: [sampleArchiveTrack],
    favoriteTrackIds: [MOCK_TRACKS[0].id],
    savedAlbumIds: [MOCK_ALBUMS[0].id],
    followedArtistIds: [followedId],
    recentlyPlayedTrackIds: [MOCK_TRACKS[0].id],
    listeningHistory: [],
    userPlaylists: [CURATED_PLAYLISTS[0]],
    preferredGenres: ['Ambient'],
    dismissedTrackIds: [dismissedId],
    refreshSeed: 42,
  });

  assert.ok(bundleB.recommendedForYou.length > 0);
});

// ============================================================================
// 2. Authorized Lyrics (LRCLIB + LRC Sync Parser)
// ============================================================================
test('LyricsService parses multi-timestamp LRC, computes active line index, and handles LRCLIB responses honestly', async () => {
  const rawLrc = [
    '[00:05.00]First verse line',
    '[00:12.50][01:02.00]Repeated chorus line',
    '[00:25.250]Bridge line',
  ].join('\n');

  const parsed = parseSyncedLrc(rawLrc);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].timeSec, 5);
  assert.equal(parsed[1].timeSec, 12.5);
  assert.equal(parsed[2].timeSec, 25.25);
  assert.equal(parsed[3].timeSec, 62);
  assert.equal(parsed[3].text, 'Repeated chorus line');

  assert.equal(getActiveLyricLineIndex(parsed, 1), -1);
  assert.equal(getActiveLyricLineIndex(parsed, 6), 0);
  assert.equal(getActiveLyricLineIndex(parsed, 13), 1);
  assert.equal(getActiveLyricLineIndex(parsed, 65), 3);

  // Exact hit with synced lyrics
  const syncedResult = await fetchAuthorizedLyricsFromLrclib(
    { title: 'Test Song', artist: 'Test Artist', durationSec: 180 },
    async () =>
      new Response(
        JSON.stringify({
          trackName: 'Test Song',
          artistName: 'Test Artist',
          syncedLyrics: '[00:01.00]Hello world',
          plainLyrics: 'Hello world',
          instrumental: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  );
  assert.equal(syncedResult.status, 'found');
  assert.equal(syncedResult.sourceName, 'LRCLIB');
  assert.equal(syncedResult.syncedLines.length, 1);

  // 404 exact -> falls back to search -> returns instrumental
  let callCount = 0;
  const instrumentalResult = await fetchAuthorizedLyricsFromLrclib(
    { title: 'Prelude', artist: 'Bach' },
    async () => {
      callCount += 1;
      if (callCount === 1) return new Response('Not found', { status: 404 });
      return new Response(
        JSON.stringify([{ trackName: 'Prelude', artistName: 'Bach', instrumental: true }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  );
  assert.equal(callCount, 2);
  assert.equal(instrumentalResult.status, 'instrumental');

  // Unavailable track never fabricates lyrics
  const unavailable = await fetchAuthorizedLyricsFromLrclib(
    { title: 'Unknown Local Track', artist: 'Nobody' },
    async () => new Response('[]', { status: 404 }),
  );
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.plainLyrics, null);
  assert.equal(unavailable.syncedLines.length, 0);
});

// ============================================================================
// 3. Equalizer Presets, Clamping & Honest Capability Detection
// ============================================================================
test('WebAudioEqualizer clamps gains safely and reports honest platform/provider support', () => {
  assert.equal(EQUALIZER_BAND_SPECS.length, 5);
  assert.equal(EQUALIZER_PRESETS.flat.bands.length, 5);
  assert.equal(clampBandGain(25), 12);
  assert.equal(clampBandGain(-99), -12);
  assert.equal(clampBandGain(Number.NaN), 0);

  const webDirect = checkEqualizerSupport({
    playbackMode: 'direct-audio',
    providerId: 'internet-archive',
    platform: 'web',
    webAudioAvailable: true,
    corsPermitted: true,
  });
  assert.equal(webDirect.supported, true);

  const ytEmbed = checkEqualizerSupport({
    playbackMode: 'official-embed',
    providerId: 'youtube',
    platform: 'web',
    webAudioAvailable: true,
  });
  assert.equal(ytEmbed.supported, false);
  assert.match(ytEmbed.reason, /embedded/i);
  assert.doesNotMatch(ytEmbed.reason, /YouTube/i);

  const scEmbed = checkEqualizerSupport({
    playbackMode: 'official-embed',
    providerId: 'soundcloud',
    platform: 'web',
    webAudioAvailable: true,
  });
  assert.equal(scEmbed.supported, false);

  const demoMode = checkEqualizerSupport({
    playbackMode: 'mock-demo',
    providerId: 'placeholder',
    platform: 'web',
    webAudioAvailable: true,
  });
  assert.equal(demoMode.supported, false);

  const androidMode = checkEqualizerSupport({
    playbackMode: 'direct-audio',
    providerId: 'internet-archive',
    platform: 'android',
    webAudioAvailable: false,
  });
  assert.equal(androidMode.supported, false);
  assert.match(androidMode.reason, /Android/i);

  const corsBlocked = checkEqualizerSupport({
    playbackMode: 'direct-audio',
    providerId: 'internet-archive',
    platform: 'web',
    webAudioAvailable: true,
    corsPermitted: false,
  });
  assert.equal(corsBlocked.supported, false);
});

// ============================================================================
// 4. Cross-Device Playback Continuity (Never Auto-Plays)
// ============================================================================
test('PlaybackSessionSync detects other device sessions and prepares safe non-autoplay restore payload', () => {
  const desktopSession = buildDeviceSessionSnapshot({
    deviceId: 'web-desktop-1',
    deviceName: 'Unified Music Web',
    platform: 'web',
    playback: {
      currentTrack: MOCK_TRACKS[0],
      positionSec: 84.4,
      durationSec: 240,
      queue: MOCK_TRACKS.slice(0, 5),
      currentIndex: 0,
      contextLabel: 'Midnight Mix',
      volume: 0.72,
      repeatMode: 'all',
      isShuffled: true,
      isPlaying: true,
    },
  });

  const phoneSession = buildDeviceSessionSnapshot({
    deviceId: 'android-pixel-9',
    deviceName: 'Android Phone',
    platform: 'android',
    playback: {
      currentTrack: MOCK_TRACKS[2],
      positionSec: 42,
      durationSec: 210,
      queue: MOCK_TRACKS.slice(2, 6),
      currentIndex: 0,
      contextLabel: 'Commute Queue',
      volume: 0.85,
      repeatMode: 'off',
      isShuffled: false,
      isPlaying: true,
    },
  });

  const conflicts = detectSessionConflicts([desktopSession, phoneSession], 'web-desktop-1');
  assert.equal(conflicts.hasOtherActiveSession, true);
  assert.equal(conflicts.otherSessions.length, 1);
  assert.equal(conflicts.mostRecentOther?.deviceId, 'android-pixel-9');

  const restore = prepareManualSessionRestore(phoneSession);
  assert.ok(restore);
  assert.equal(restore.autoPlay, false);
  assert.equal(restore.startPositionSec, 42);
  assert.equal(restore.queue[0]?.id, MOCK_TRACKS[2].id);
  assert.match(restore.contextLabel, /Android Phone/);
});

// ============================================================================
// 5. Smart Playlists & Playlist Portability (JSON / M3U8)
// ============================================================================
test('SmartPlaylistEngine evaluates rule-based playlists accurately', () => {
  assert.ok(DEFAULT_SMART_PLAYLISTS.length >= 3);
  const openLicenseDef = {
    id: 'smart-open-license',
    name: 'Open-License Direct Audio',
    description: 'Verified open-license audio tracks',
    ruleType: 'open-license' as const,
    maxTracks: 20,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const openTracks = evaluateSmartPlaylist(openLicenseDef, {
    catalogTracks: MOCK_TRACKS,
    discoveredTracks: [sampleArchiveTrack, sampleYoutubeTrack],
    favoriteTrackIds: [MOCK_TRACKS[0].id],
    recentlyPlayedTrackIds: [MOCK_TRACKS[1].id],
    listeningHistory: [],
  });
  assert.equal(openTracks.length, 1);
  assert.equal(openTracks[0].id, sampleArchiveTrack.id);

  const favByGenre = evaluateSmartPlaylist(
    {
      id: 'smart-custom',
      name: 'Fav Genre',
      description: 'Test',
      ruleType: 'favorites-by-genre',
      genreFilter: MOCK_TRACKS[0].genre,
      maxTracks: 10,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      catalogTracks: MOCK_TRACKS,
      discoveredTracks: [],
      favoriteTrackIds: [MOCK_TRACKS[0].id, MOCK_TRACKS[5].id],
      recentlyPlayedTrackIds: [],
      listeningHistory: [],
    },
  );
  assert.ok(favByGenre.some((t) => t.id === MOCK_TRACKS[0].id));
});

test('PlaylistPortability exports JSON/M3U8 and strictly validates imported JSON', () => {
  const samplePlaylist = CURATED_PLAYLISTS[0];
  const resolved = MOCK_TRACKS.slice(0, 3);

  const json = exportPlaylistToJson(samplePlaylist, resolved);
  const parsedValidation = parseAndValidateImportedPlaylistJson(json, MOCK_TRACKS);
  assert.equal(parsedValidation.valid, true);
  assert.equal(parsedValidation.matchedTrackIds.length, 3);
  assert.equal(parsedValidation.skippedCount, 0);

  const m3u = exportPlaylistToM3u(samplePlaylist, resolved);
  assert.match(m3u, /^#EXTM3U/);
  assert.match(m3u, /#EXTINF:/);

  // Reject unsafe artwork URLs and handle unmatched tracks cleanly
  const maliciousImport = JSON.stringify({
    name: 'Imported Mix',
    artworkUrl: 'javascript:alert(1)',
    tracks: [{ id: MOCK_TRACKS[0].id }, { id: 'does-not-exist', title: 'Ghost', artist: 'None' }],
  });
  const checked = parseAndValidateImportedPlaylistJson(maliciousImport, MOCK_TRACKS);
  assert.equal(checked.valid, true);
  assert.equal(checked.artworkUrl, null);
  assert.deepEqual(checked.matchedTrackIds, [MOCK_TRACKS[0].id]);
  assert.equal(checked.skippedCount, 1);

  // Reject malformed JSON and oversized payloads
  assert.equal(parseAndValidateImportedPlaylistJson('{bad json', MOCK_TRACKS).valid, false);
  assert.equal(
    parseAndValidateImportedPlaylistJson('a'.repeat(260_000), MOCK_TRACKS).valid,
    false,
  );
});

// ============================================================================
// 6. Authorized Offline Eligibility & Download Manager
// ============================================================================
test('OfflineDownloadManager strictly enforces provider/license eligibility and manages local blobs', async () => {
  // Permitted: Internet Archive public domain direct audio
  const archiveCheck = checkOfflineEligibility(sampleArchiveTrack);
  assert.equal(archiveCheck.eligible, true);
  assert.equal(archiveCheck.allowlistedProvider, 'internet-archive');

  // Strictly blocked: YouTube, SoundCloud, Demo placeholder, Prohibited redistribution, Unverified Audius, Non-allowlisted host
  assert.equal(checkOfflineEligibility(sampleYoutubeTrack).eligible, false);
  assert.equal(checkOfflineEligibility(sampleSoundCloudTrack).eligible, false);
  assert.equal(checkOfflineEligibility(MOCK_TRACKS[0]).eligible, false);

  const prohibitedTrack: OfflineTrackWithRights = {
    ...sampleArchiveTrack,
    rights: {
      ...sampleArchiveTrack.rights!,
      category: 'provider-restricted',
      redistributionPermission: 'prohibited',
      licenseName: 'All Rights Reserved',
    },
  };
  assert.equal(checkOfflineEligibility(prohibitedTrack).eligible, false);

  const unverifiedAudius: OfflineTrackWithRights = {
    ...sampleArchiveTrack,
    providerId: 'audius',
    streamUrl: 'https://discoveryprovider.audius.co/v1/tracks/123/stream',
    rights: undefined,
  };
  assert.equal(checkOfflineEligibility(unverifiedAudius).eligible, false);

  const badHostTrack: OfflineTrackWithRights = {
    ...sampleArchiveTrack,
    streamUrl: 'http://127.0.0.1:8080/internal.mp3',
  };
  assert.equal(checkOfflineEligibility(badHostTrack).eligible, false);

  // Download lifecycle with memory backend (Node environment has no indexedDB)
  const manager = new OfflineDownloadManager();
  await assert.rejects(() => manager.downloadTrack(sampleYoutubeTrack), /prohibited/i);

  const audioBytes = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 10]); // ID3 header bytes
  const downloaded = await manager.downloadTrack(
    sampleArchiveTrack,
    async () => new Response(audioBytes, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
  );
  assert.equal(downloaded.trackId, sampleArchiveTrack.id);
  assert.equal(downloaded.sizeBytes, audioBytes.byteLength);
  assert.equal(await manager.isDownloaded(sampleArchiveTrack.id), true);
  assert.equal(await manager.getTotalStorageBytes(), audioBytes.byteLength);

  const playableOffline = await manager.getOfflinePlayableTrack(sampleArchiveTrack.id);
  assert.ok(playableOffline);
  assert.equal(playableOffline.playbackMethod, 'direct-audio');

  await manager.removeDownload(sampleArchiveTrack.id);
  assert.equal(await manager.isDownloaded(sampleArchiveTrack.id), false);
  assert.equal(await manager.getTotalStorageBytes(), 0);
});

// ============================================================================
// 7. Truthful Listening Stats & Privacy-Respecting Tracker
// ============================================================================
test('ListeningHistoryTracker respects privacy opt-out and separates completed, meaningful, skipped, and failed events', () => {
  const tracker = new ListeningHistoryTracker();
  const recordedHistory: Array<{ trackId: string }> = [];
  const recordedEvents: RecordedPlaybackEvent[] = [];
  let trackingEnabled = false;

  tracker.configure({
    onRecordLocal: (entry) => recordedHistory.push({ trackId: entry.trackId }),
    onRecordPlaybackEvent: (evt) => recordedEvents.push(evt),
    isTrackingEnabled: () => trackingEnabled,
    getAuthenticatedUserId: () => null,
  });

  const trackA: PlayableTrack = { ...MOCK_TRACKS[0], durationSec: 120 };
  const trackB: PlayableTrack = { ...MOCK_TRACKS[1], durationSec: 120 };

  // Privacy disabled: records nothing
  tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: 0, durationSec: 120, status: 'playing' });
  for (let sec = 4; sec <= 40; sec += 4) {
    tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: sec, durationSec: 120, status: 'playing' });
  }
  assert.equal(recordedHistory.length, 0);
  assert.equal(recordedEvents.length, 0);

  // Enable tracking: skip trackA after 6 seconds -> recorded as 'skipped', NOT genuine history
  trackingEnabled = true;
  tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: 0, durationSec: 120, status: 'playing' });
  tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: 3, durationSec: 120, status: 'playing' });
  tracker.observePlayback({ track: trackA, isPlaying: true, positionSec: 6, durationSec: 120, status: 'playing' });
  tracker.observePlayback({ track: trackB, isPlaying: true, positionSec: 0, durationSec: 120, status: 'playing' });

  assert.equal(recordedHistory.length, 0);
  assert.equal(recordedEvents.length, 1);
  assert.equal(recordedEvents[0].outcome, 'skipped');

  // Error on trackB -> recorded as 'failed', NOT genuine history
  tracker.observePlayback({ track: trackB, isPlaying: false, positionSec: 0, durationSec: 120, status: 'error' });
  assert.equal(recordedHistory.length, 0);
  assert.equal(recordedEvents[1]?.outcome, 'failed');

  // Compute stats strictly from recorded data (zero genuine plays -> 0 total plays)
  const emptyStats = computeListeningStats({
    listeningHistory: [],
    playbackEvents: recordedEvents,
    catalogTracks: MOCK_TRACKS,
    catalogAlbums: MOCK_ALBUMS,
    userPlaylists: [],
  });
  assert.equal(emptyStats.totalRecordedPlays, 0);
  assert.equal(emptyStats.skippedCount, 1);
  assert.equal(emptyStats.failedCount, 1);

  // Genuine listen on trackA (>= 30s) + completion
  const genuineStats = computeListeningStats({
    listeningHistory: [
      {
        id: 'hist-1',
        trackId: trackA.id,
        providerId: 'placeholder',
        providerTrackId: trackA.id,
        playedAt: '2026-12-15T10:00:00.000Z',
        durationPlayed: 118,
        title: trackA.title,
        artist: trackA.artist,
        album: trackA.album,
        artworkUrl: trackA.artworkUrl,
      },
    ],
    playbackEvents: [
      ...recordedEvents,
      {
        id: 'evt-comp',
        trackId: trackA.id,
        title: trackA.title,
        artist: trackA.artist,
        album: trackA.album,
        genre: trackA.genre,
        providerId: 'placeholder',
        outcome: 'completed',
        durationPlayedSec: 118,
        trackDurationSec: 120,
        timestamp: '2026-12-15T10:00:05.000Z',
      },
    ],
    catalogTracks: MOCK_TRACKS,
    catalogAlbums: MOCK_ALBUMS,
    userPlaylists: [CURATED_PLAYLISTS[0]],
  });

  assert.equal(genuineStats.totalRecordedPlays, 1);
  assert.equal(genuineStats.totalListeningTimeSec, 118);
  assert.equal(genuineStats.completedCount, 1);
  assert.equal(genuineStats.topTracks[0]?.id, trackA.id);

  const csv = exportListeningStatsCsv(genuineStats);
  assert.match(csv, /^Section,Name,Subtitle,PlayCount,TotalDurationSec/);
  assert.match(csv, /Top Track/);
});

// ============================================================================
// 8. Personal Data Export & Phase 8 SQL Migration RLS Verification
// ============================================================================
test('Personal data export schema and Phase 8 SQL migration enforce strict auth.uid() RLS', () => {
  const exportedJson = buildPersonalDataExportJson({
    personalization: {
      recommendationsEnabled: true,
      listeningHistoryEnabled: true,
      playbackSyncEnabled: true,
      preferredGenres: ['Ambient'],
      dismissedTrackIds: ['trk-1'],
      equalizer: DEFAULT_EQUALIZER_SETTINGS,
      smartPlaylists: [...DEFAULT_SMART_PLAYLISTS],
      deviceId: 'web-test',
      deviceName: 'Test Browser',
      deviceSessions: [],
      discoveredTracks: [],
    },
    library: {
      favoriteTrackIds: ['trk-1'],
      savedAlbumIds: [],
      followedArtistIds: [],
      userPlaylists: [],
      listeningHistory: [],
      playbackEvents: [],
      recentSearches: ['ambient'],
    },
  });

  const parsed = JSON.parse(exportedJson) as { schema: string; privacyNotice: string };
  assert.equal(parsed.schema, 'unified-music-personal-data-v1');
  assert.match(parsed.privacyNotice, /No third-party tracking/i);

  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261215000500_phase8_personalization.sql',
  );
  assert.ok(fs.existsSync(migrationPath), 'Phase 8 SQL migration file must exist');
  const sql = fs.readFileSync(migrationPath, 'utf8');

  for (const table of [
    'user_personalization_settings',
    'dismissed_recommendations',
    'playback_sessions',
    'smart_playlists',
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`, 'i'));
    assert.match(
      sql,
      new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'),
    );
  }
  assert.match(sql, /auth\.uid\(\)\s*=\s*user_id/i);
});

test('Deduplicates duplicate track IDs (e.g., trk-01) in persisted library data and playlist resolution', () => {
  const parsed = parseLibraryJson(
    JSON.stringify({
      favoriteTrackIds: ['trk-01', 'trk-04', 'trk-01'],
      savedAlbumIds: ['alb-violet-horizon', 'alb-violet-horizon'],
      followedArtistIds: ['art-soren-vale', 'art-soren-vale'],
      recentlyPlayedTrackIds: ['trk-01', 'trk-04', 'trk-01', 'trk-07'],
      userPlaylists: [
        {
          id: 'pl-dup-test',
          name: 'Dup Test',
          description: '',
          ownerMode: 'guest',
          artworkUrl: null,
          trackIds: ['trk-01', 'trk-04', 'trk-01'],
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'pl-dup-test',
          name: 'Dup Playlist Id',
          description: '',
          ownerMode: 'guest',
          artworkUrl: null,
          trackIds: ['trk-02'],
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    }),
  );

  assert.deepEqual(parsed.favoriteTrackIds, ['trk-01', 'trk-04']);
  assert.deepEqual(parsed.savedAlbumIds, ['alb-violet-horizon']);
  assert.deepEqual(parsed.followedArtistIds, ['art-soren-vale']);
  assert.deepEqual(parsed.recentlyPlayedTrackIds, ['trk-01', 'trk-04', 'trk-07']);
  assert.equal(parsed.userPlaylists.length, 1);
  assert.deepEqual(parsed.userPlaylists[0].trackIds, ['trk-01', 'trk-04']);

  const resolved = resolvePlaylistTracks(['trk-01', 'trk-04', 'trk-01']);
  assert.deepEqual(
    resolved.map((t) => t.id),
    ['trk-01', 'trk-04'],
  );
});

