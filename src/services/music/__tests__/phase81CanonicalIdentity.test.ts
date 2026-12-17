import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  areTrackRecordsSameRecording,
  cleanDisplayTitle,
  computeCanonicalTrackId,
  deduplicateTrackCollection,
  extractRecordingVariantSignature,
  toCanonicalTrack,
} from '../core/CanonicalTrackIdentity';
import { deduplicateTracks } from '../core/MusicDeduplicator';
import type { UnifiedTrack } from '../core/types';
import { PlaybackManager } from '../../playback/PlaybackManager';
import { PlaybackRegistry } from '../../playback/PlaybackRegistry';
import { createPlaybackError, sanitizePlaybackErrorMessage } from '../../playback/PlaybackError';
import {
  type AdapterEvent,
  type AdapterEventListener,
  PlaybackEventBus,
} from '../../playback/PlaybackEvents';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import type {
  ActivePlaybackMode,
  PlayableTrack,
  PlaybackControlsCapability,
} from '../../playback/PlaybackState';
import { buildRecommendations } from '../../recommendations/RecommendationEngine';
import { computeListeningStats } from '../../stats/ListeningStatsEngine';
import { evaluateSmartPlaylist } from '../../playlists/SmartPlaylistEngine';
import type { Track } from '../../../core/types/music';
import { checkOfflineEligibility } from '../../offline/OfflineDownloadManager';

function makeUnifiedTrack(overrides: Partial<UnifiedTrack> = {}): UnifiedTrack {
  return {
    id: overrides.id ?? 'jamendo:100',
    providerId: overrides.providerId ?? 'jamendo',
    providerTrackId: overrides.providerTrackId ?? '100',
    title: overrides.title ?? 'Midnight Pulse',
    artist: overrides.artist ?? 'Auralis',
    artistId: overrides.artistId ?? null,
    album: overrides.album !== undefined ? overrides.album : 'Neon Horizon',
    albumId: overrides.albumId ?? null,
    duration: overrides.duration !== undefined ? overrides.duration : 210,
    artworkUrl: overrides.artworkUrl !== undefined ? overrides.artworkUrl : 'https://img.example.com/a.jpg',
    releaseDate: overrides.releaseDate ?? '2024-01-01',
    genre: overrides.genre ?? 'Electronic',
    sourceUrl: overrides.sourceUrl !== undefined ? overrides.sourceUrl : 'https://jamendo.com/track/100',
    playbackType: overrides.playbackType ?? 'direct-audio',
    availability: overrides.availability ?? 'available',
    explicit: overrides.explicit ?? false,
    metadata: overrides.metadata ?? {
      streamUrl: 'https://mp3d.jamendo.com/download/track/100/mp32',
    },
    ...overrides,
  };
}

function makeCoreTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: overrides.id ?? 'track-1',
    title: overrides.title ?? 'Midnight Pulse',
    artist: overrides.artist ?? 'Auralis',
    artistId: overrides.artistId ?? 'artist-1',
    album: overrides.album ?? 'Neon Horizon',
    albumId: overrides.albumId ?? 'album-1',
    durationSec: overrides.durationSec ?? 210,
    genre: overrides.genre ?? 'Electronic',
    releaseYear: overrides.releaseYear ?? 2024,
    plays: overrides.plays ?? 100,
    artworkUrl: overrides.artworkUrl ?? 'https://img.example.com/a.jpg',
    addedAt: overrides.addedAt ?? '2025-01-01',
    providerId: overrides.providerId ?? 'jamendo',
    playbackMethod: overrides.playbackMethod ?? 'direct-audio',
    sourceUrl: overrides.sourceUrl ?? null,
    availabilityStatus: overrides.availabilityStatus ?? 'available',
    ...overrides,
  };
}

function makePlayableTrack(overrides: Partial<PlayableTrack> = {}): PlayableTrack {
  return {
    ...makeCoreTrack(overrides),
    playbackMethod: overrides.playbackMethod ?? 'direct-audio',
    availabilityStatus: overrides.availabilityStatus ?? 'available',
    sourceUrl: overrides.sourceUrl ?? 'https://example.com/track',
    ...overrides,
  };
}

// ============================================================================
// 1. DUPLICATE MATCHING ACROSS PROVIDERS
// ============================================================================
test('matches same recording across providers despite formatting, diacritics, Topic suffix, and remaster tags', () => {
  const jamendoTrack = makeUnifiedTrack({
    id: 'jamendo:55',
    providerId: 'jamendo',
    providerTrackId: '55',
    title: 'Café del Mar (Remastered 2023)',
    artist: 'Energy 52',
    album: 'Café del Mar',
    duration: 234,
    playbackType: 'direct-audio',
  });

  const youtubeTrack = makeUnifiedTrack({
    id: 'youtube:yt55',
    providerId: 'youtube',
    providerTrackId: 'yt55',
    title: 'Cafe del Mar (Official Audio)',
    artist: 'Energy 52 - Topic',
    album: null,
    duration: 237, // 3s difference, within 5s tolerance
    playbackType: 'official-embed',
    sourceUrl: 'https://www.youtube.com/watch?v=yt55',
    metadata: { embedUrl: 'https://www.youtube-nocookie.com/embed/yt55' },
  });

  const soundcloudTrack = makeUnifiedTrack({
    id: 'soundcloud:sc55',
    providerId: 'soundcloud',
    providerTrackId: 'sc55',
    title: 'Cafe del Mar [HD]',
    artist: 'Energy 52 Official',
    album: 'Cafe del Mar (Deluxe Edition)',
    duration: 233,
    playbackType: 'official-embed',
    sourceUrl: 'https://soundcloud.com/energy52/cafe-del-mar',
    metadata: { embedUrl: 'https://w.soundcloud.com/player/?url=sc55' },
  });

  assert.equal(areTrackRecordsSameRecording(jamendoTrack, youtubeTrack), true);
  assert.equal(areTrackRecordsSameRecording(jamendoTrack, soundcloudTrack), true);

  const deduped = deduplicateTracks([youtubeTrack, soundcloudTrack, jamendoTrack]);
  assert.equal(deduped.items.length, 1);
  assert.equal(deduped.removedCount, 2);

  // Direct-audio source must win as primary over official-embed sources
  const winner = deduped.items[0];
  assert.equal(winner.providerId, 'jamendo');
  assert.equal(winner.alternateSources?.length, 2);
  assert.ok(winner.canonicalId?.startsWith('canon:'));
  assert.equal(cleanDisplayTitle(youtubeTrack.title), 'Cafe del Mar');
});

test('matches recordings with identical ISRC even when title formatting differs', () => {
  const trackA = makeUnifiedTrack({
    id: 'audius:1',
    providerId: 'audius',
    providerTrackId: '1',
    title: 'Solaris',
    artist: 'Nova Ensemble',
    duration: 205,
    isrc: 'US-ABC-24-00001',
    metadata: { isrc: 'US-ABC-24-00001', streamUrl: 'https://creatornode.audius.co/tracks/1/stream' },
  });

  const trackB = makeUnifiedTrack({
    id: 'youtube:abc',
    providerId: 'youtube',
    providerTrackId: 'abc',
    title: 'Solaris (Official Video)',
    artist: 'Nova Ensemble VEVO',
    duration: 208,
    playbackType: 'official-embed',
    isrc: 'usabc2400001',
    metadata: { isrc: 'usabc2400001', embedUrl: 'https://www.youtube-nocookie.com/embed/abc' },
  });

  assert.equal(areTrackRecordsSameRecording(trackA, trackB), true);
  assert.equal(computeCanonicalTrackId(trackA), computeCanonicalTrackId(trackB));
  assert.match(computeCanonicalTrackId(trackA), /^canon:trk:[0-9a-f]{16}$/);
});

// ============================================================================
// 2. FALSE-POSITIVE PREVENTION (MUST NEVER WRONGLY MERGE)
// ============================================================================
test('never merges same song title by different artists', () => {
  const trackA = makeUnifiedTrack({
    id: 'jamendo:1',
    title: 'Aurora',
    artist: 'Kira Sol',
    duration: 200,
  });
  const trackB = makeUnifiedTrack({
    id: 'archive:2',
    providerId: 'archive',
    providerTrackId: '2',
    title: 'Aurora',
    artist: 'Nadia Vance',
    duration: 200,
  });

  assert.equal(areTrackRecordsSameRecording(trackA, trackB), false);
  const res = deduplicateTracks([trackA, trackB]);
  assert.equal(res.items.length, 2);
  assert.equal(res.removedCount, 0);
});

test('keeps live, remix, acoustic, cover, and instrumental variants strictly separate from studio recording', () => {
  const studio = makeUnifiedTrack({
    id: 'jamendo:studio',
    title: 'Starlight',
    artist: 'Echo Valley',
    duration: 220,
  });
  const live = makeUnifiedTrack({
    id: 'archive:live',
    providerId: 'archive',
    providerTrackId: 'live',
    title: 'Starlight (Live at Red Rocks)',
    artist: 'Echo Valley',
    duration: 222,
  });
  const remixA = makeUnifiedTrack({
    id: 'soundcloud:remixA',
    providerId: 'soundcloud',
    providerTrackId: 'remixA',
    title: 'Starlight (Solstice Remix)',
    artist: 'Echo Valley',
    duration: 221,
  });
  const remixB = makeUnifiedTrack({
    id: 'audius:remixB',
    providerId: 'audius',
    providerTrackId: 'remixB',
    title: 'Starlight (Lunar Remix)',
    artist: 'Echo Valley',
    duration: 221,
  });
  const acoustic = makeUnifiedTrack({
    id: 'youtube:acoustic',
    providerId: 'youtube',
    providerTrackId: 'acoustic',
    title: 'Starlight (Acoustic Version)',
    artist: 'Echo Valley',
    duration: 220,
  });
  const instrumental = makeUnifiedTrack({
    id: 'openverse:inst',
    providerId: 'openverse',
    providerTrackId: 'inst',
    title: 'Starlight (Instrumental)',
    artist: 'Echo Valley',
    duration: 220,
  });
  const cover = makeUnifiedTrack({
    id: 'youtube:cover',
    providerId: 'youtube',
    providerTrackId: 'cover',
    title: 'Starlight (Piano Cover)',
    artist: 'Echo Valley',
    duration: 220,
  });

  assert.equal(extractRecordingVariantSignature({ title: studio.title }), '');
  assert.equal(extractRecordingVariantSignature({ title: live.title }), 'live');
  assert.notEqual(
    extractRecordingVariantSignature({ title: remixA.title }),
    extractRecordingVariantSignature({ title: remixB.title }),
  );

  const deduped = deduplicateTracks([
    studio,
    live,
    remixA,
    remixB,
    acoustic,
    instrumental,
    cover,
  ]);
  assert.equal(deduped.items.length, 7);
  assert.equal(deduped.removedCount, 0);
});

test('does not merge tracks with incompatible durations (> 5s difference) or conflicting ISRCs', () => {
  const shortVersion = makeUnifiedTrack({
    id: 'jamendo:short',
    title: 'Drift',
    artist: 'Milo',
    duration: 180,
  });
  const longVersion = makeUnifiedTrack({
    id: 'archive:long',
    providerId: 'archive',
    providerTrackId: 'long',
    title: 'Drift',
    artist: 'Milo',
    duration: 260,
  });
  assert.equal(areTrackRecordsSameRecording(shortVersion, longVersion), false);

  const isrcA = makeUnifiedTrack({
    id: 'jamendo:ia',
    title: 'Drift',
    artist: 'Milo',
    duration: 180,
    isrc: 'USAAA2400001',
  });
  const isrcB = makeUnifiedTrack({
    id: 'audius:ib',
    providerId: 'audius',
    providerTrackId: 'ib',
    title: 'Drift',
    artist: 'Milo',
    duration: 180,
    isrc: 'USBBB2400002',
  });
  assert.equal(areTrackRecordsSameRecording(isrcA, isrcB), false);
});

// ============================================================================
// 3. CANONICAL MODEL & METADATA CONSISTENCY
// ============================================================================
test('toCanonicalTrack builds unified metadata with prioritized internal sources', () => {
  const youtubeLow = makeUnifiedTrack({
    id: 'youtube:vid1',
    providerId: 'youtube',
    providerTrackId: 'vid1',
    title: 'Night Drive (Official Audio)',
    artist: 'Kora - Topic',
    album: null,
    artworkUrl: null,
    duration: 196,
    playbackType: 'official-embed',
    metadata: { embedUrl: 'https://www.youtube-nocookie.com/embed/vid1' },
  });

  const jamendoBest = makeUnifiedTrack({
    id: 'jamendo:j1',
    providerId: 'jamendo',
    providerTrackId: 'j1',
    title: 'Night Drive',
    artist: 'Kora',
    album: 'Velvet Highway',
    artworkUrl: 'https://img.example.com/velvet.jpg',
    duration: 195,
    playbackType: 'direct-audio',
    metadata: { streamUrl: 'https://mp3d.jamendo.com/download/track/1/mp32' },
  });

  const deduped = deduplicateTracks([youtubeLow, jamendoBest]);
  const canonical = toCanonicalTrack(deduped.items[0]);

  assert.equal(canonical.displayTitle, 'Night Drive');
  assert.equal(canonical.primaryArtist, 'Kora');
  assert.equal(canonical.album, 'Velvet Highway');
  assert.equal(canonical.artworkUrl, 'https://img.example.com/velvet.jpg');
  assert.equal(canonical.sources.length, 2);
  assert.equal(canonical.sources[0].providerId, 'jamendo');
  assert.equal(canonical.sources[0].playbackType, 'direct-audio');
  assert.equal(canonical.sources[1].providerId, 'youtube');
});

// ============================================================================
// 4. SEAMLESS AUTOMATIC PLAYBACK FALLBACK & PROVIDER-AGNOSTIC ERRORS
// ============================================================================
class StubPlaybackAdapter implements PlaybackAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly supportedModes: readonly ActivePlaybackMode[] = ['direct-audio', 'official-embed'];
  readonly providerIds: readonly PlayableTrack['providerId'][];
  readonly loadCalls: PlayableTrack[] = [];
  private readonly bus = new PlaybackEventBus<AdapterEvent>();
  private readonly shouldFailLoad: boolean;

  constructor(
    id: string,
    providerIds: readonly PlayableTrack['providerId'][],
    shouldFailLoad = false,
  ) {
    this.id = id;
    this.displayName = id;
    this.providerIds = providerIds;
    this.shouldFailLoad = shouldFailLoad;
  }

  canHandle(track: PlayableTrack): boolean {
    return this.providerIds.includes(track.providerId);
  }

  getCapabilities(track: PlayableTrack): PlaybackControlsCapability {
    const isEmbed = track.playbackMethod === 'official-embed';
    return {
      canPlayPause: true,
      canSeek: true,
      canSetVolume: true,
      canMute: true,
      canNext: true,
      canPrevious: true,
      modeLabel: isEmbed ? 'Embedded Player' : 'Streaming Audio',
      limitationNote: undefined,
    };
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    this.loadCalls.push(track);
    if (this.shouldFailLoad) {
      throw new Error('Jamendo stream failed to load');
    }
    this.bus.emit({ type: 'duration', durationSec: track.durationSec });
    this.bus.emit({ type: 'status', status: options.autoPlay ? 'playing' : 'paused' });
  }

  async play(): Promise<void> {
    this.bus.emit({ type: 'status', status: 'playing' });
  }

  async pause(): Promise<void> {
    this.bus.emit({ type: 'status', status: 'paused' });
  }

  async resume(): Promise<void> {
    this.bus.emit({ type: 'status', status: 'playing' });
  }

  async seek(positionSec: number): Promise<void> {
    this.bus.emit({ type: 'progress', positionSec, durationSec: 200 });
  }

  async setVolume(): Promise<void> {}
  async setMuted(): Promise<void> {}

  async stop(): Promise<void> {
    this.bus.emit({ type: 'status', status: 'idle' });
  }

  async dispose(): Promise<void> {
    this.bus.clear();
  }

  subscribe(listener: AdapterEventListener): () => void {
    return this.bus.subscribe(listener);
  }

  triggerRuntimeError(message: string): void {
    this.bus.emit({
      type: 'error',
      error: createPlaybackError({
        code: 'NETWORK_ERROR',
        message,
        retryable: true,
      }),
    });
  }
}

test('PlaybackManager automatically falls back to alternate source when primary fails to load', async () => {
  const failingDirect = new StubPlaybackAdapter('jamendo-fail', ['jamendo'], true);
  const workingArchive = new StubPlaybackAdapter('archive-ok', ['internet-archive'], false);
  const registry = new PlaybackRegistry();
  registry.register(failingDirect);
  registry.register(workingArchive);
  const manager = new PlaybackManager({ registry });

  const track = makePlayableTrack({
    id: 'jamendo:broken-1',
    canonicalId: 'canon:trk:midnightpulse',
    title: 'Midnight Pulse',
    artist: 'Auralis',
    album: 'Neon Horizon',
    durationSec: 210,
    artworkUrl: 'https://img.example.com/a.jpg',
    providerId: 'jamendo',
    playbackMethod: 'direct-audio',
    streamUrl: 'https://mp3d.jamendo.com/download/track/broken/mp32',
    availabilityStatus: 'available',
    alternateSources: [
      {
        id: 'archive:arch-1',
        providerId: 'archive',
        providerTrackId: 'arch-1',
        sourceUrl: 'https://archive.org/details/arch-1',
        playbackType: 'direct-audio',
        availability: 'available',
        streamUrl: 'https://archive.org/download/arch-1/song.mp3',
      },
    ],
  });

  await manager.playTrack(track);

  assert.equal(failingDirect.loadCalls.length, 1);
  assert.equal(workingArchive.loadCalls.length, 1);
  const snap = manager.getSnapshot();
  assert.equal(snap.status, 'playing');
  assert.equal(snap.error, null);
  assert.equal(snap.currentTrack?.title, 'Midnight Pulse');
  assert.equal(snap.currentTrack?.canonicalId, 'canon:trk:midnightpulse');
  assert.equal(snap.currentTrack?.providerId, 'internet-archive');
  await manager.dispose();
});

test('PlaybackManager automatically falls back when primary source is unavailable or external-only', async () => {
  const workingAudius = new StubPlaybackAdapter('audius-ok', ['audius'], false);
  const registry = new PlaybackRegistry();
  registry.register(workingAudius);
  const manager = new PlaybackManager({ registry });

  const track = makePlayableTrack({
    id: 'youtube:blocked-1',
    canonicalId: 'canon:trk:starlight',
    title: 'Starlight',
    artist: 'Echo Valley',
    album: 'Pulse',
    durationSec: 198,
    providerId: 'youtube',
    playbackMethod: 'official-embed',
    availabilityStatus: 'region-restricted',
    alternateSources: [
      {
        id: 'audius:aud-99',
        providerId: 'audius',
        providerTrackId: 'aud-99',
        sourceUrl: 'https://audius.co/echovalley/starlight',
        playbackType: 'direct-audio',
        availability: 'available',
        streamUrl: 'https://creatornode.audius.co/tracks/aud-99/stream',
      },
    ],
  });

  await manager.playTrack(track);
  assert.equal(workingAudius.loadCalls.length, 1);
  assert.equal(manager.getSnapshot().status, 'playing');
  assert.equal(manager.getSnapshot().currentTrack?.providerId, 'audius');
  await manager.dispose();
});

test('PlaybackManager runtime adapter error asynchronously fails over to next eligible source', async () => {
  const primaryAdapter = new StubPlaybackAdapter('audius-primary', ['audius'], false);
  const fallbackAdapter = new StubPlaybackAdapter('archive-fallback', ['internet-archive'], false);
  const registry = new PlaybackRegistry();
  registry.register(primaryAdapter);
  registry.register(fallbackAdapter);
  const manager = new PlaybackManager({ registry });

  const track = makePlayableTrack({
    id: 'audius:live-1',
    canonicalId: 'canon:trk:horizon',
    title: 'Horizon',
    artist: 'Sol',
    album: 'Dawn',
    durationSec: 200,
    providerId: 'audius',
    playbackMethod: 'direct-audio',
    streamUrl: 'https://creatornode.audius.co/tracks/1/stream',
    availabilityStatus: 'available',
    alternateSources: [
      {
        id: 'archive:arch-horizon',
        providerId: 'archive',
        providerTrackId: 'arch-horizon',
        sourceUrl: 'https://archive.org/details/arch-horizon',
        playbackType: 'direct-audio',
        availability: 'available',
        streamUrl: 'https://archive.org/download/arch-horizon/horizon.mp3',
      },
    ],
  });

  await manager.playTrack(track);
  assert.equal(manager.getSnapshot().status, 'playing');
  assert.equal(manager.getSnapshot().currentTrack?.providerId, 'audius');

  // Simulate mid-stream failure
  primaryAdapter.triggerRuntimeError('Audius stream dropped mid-playback');

  // Allow queued failover microtask to settle
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(fallbackAdapter.loadCalls.length, 1);
  assert.equal(manager.getSnapshot().status, 'playing');
  assert.equal(manager.getSnapshot().currentTrack?.providerId, 'internet-archive');
  await manager.dispose();
});

test('playback errors and offline eligibility messages never expose provider names', () => {
  const sanitized = sanitizePlaybackErrorMessage(
    'YouTube embed blocked; SoundCloud and Jamendo stream failed on Internet Archive.',
  );
  assert.doesNotMatch(
    sanitized,
    /YouTube|SoundCloud|Jamendo|Internet Archive|Audius|Openverse|Wikimedia/i,
  );

  const err = createPlaybackError({
    code: 'EMBED_ERROR',
    message: 'YouTube owner disabled playback on embedded players.',
  });
  assert.doesNotMatch(err.message, /YouTube/i);

  const ytOffline = checkOfflineEligibility(
    makePlayableTrack({
      id: 'youtube:abc',
      providerId: 'youtube',
      playbackMethod: 'official-embed',
    }),
  );
  assert.equal(ytOffline.eligible, false);
  assert.doesNotMatch(ytOffline.reason, /YouTube|SoundCloud/i);
  assert.match(ytOffline.reason, /prohibited/i);
});

// ============================================================================
// 5. CANONICAL AGGREGATION IN RECOMMENDATIONS, STATS & SMART PLAYLISTS
// ============================================================================
test('RecommendationEngine deduplicates multi-provider tracks and emits provider-free reasons', () => {
  const catalog = [
    makeCoreTrack({
      id: 'local-1',
      title: 'Midnight Pulse',
      artist: 'Auralis',
      genre: 'Electronic',
      durationSec: 210,
      providerId: 'placeholder',
    }),
  ];
  const discovered = [
    makeCoreTrack({
      id: 'youtube:dup-1',
      title: 'Midnight Pulse (Official Audio)',
      artist: 'Auralis - Topic',
      genre: 'Electronic',
      durationSec: 211,
      providerId: 'youtube',
    }),
    makeCoreTrack({
      id: 'jamendo:fresh-2',
      title: 'Velvet Sky',
      artist: 'Auralis',
      genre: 'Electronic',
      durationSec: 205,
      providerId: 'jamendo',
    }),
  ];

  const output = buildRecommendations({
    enabled: true,
    catalogTracks: catalog,
    catalogArtists: [],
    catalogAlbums: [],
    discoveredTracks: discovered,
    favoriteTrackIds: ['local-1'],
    savedAlbumIds: [],
    followedArtistIds: [],
    recentlyPlayedTrackIds: [],
    listeningHistory: [],
    userPlaylists: [],
    preferredGenres: ['Electronic'],
    dismissedTrackIds: [],
  });

  // Duplicate 'youtube:dup-1' must NOT appear in recommendations because 'local-1' is already favored/deduped
  assert.equal(
    output.recommendedForYou.some((r) => r.track.id === 'youtube:dup-1'),
    false,
  );
  // Every recommendation reason must be free of provider names
  for (const item of output.recommendedForYou) {
    assert.doesNotMatch(
      item.reason,
      /youtube|soundcloud|jamendo|archive|audius|openverse|wikimedia|provider/i,
    );
  }
});

test('ListeningStatsEngine rolls up plays of the same song across different providers into one canonical track', () => {
  const catalogTracks = [
    makeCoreTrack({
      id: 'jamendo:t1',
      title: 'Echoes of Dawn',
      artist: 'Lyra',
      album: 'First Light',
      durationSec: 200,
      providerId: 'jamendo',
    }),
    makeCoreTrack({
      id: 'youtube:t1',
      title: 'Echoes of Dawn (Official Audio)',
      artist: 'Lyra - Topic',
      album: 'First Light',
      durationSec: 201,
      providerId: 'youtube',
    }),
  ];

  const stats = computeListeningStats({
    listeningHistory: [
      {
        id: 'h1',
        trackId: 'jamendo:t1',
        providerTrackId: 't1',
        title: 'Echoes of Dawn',
        artist: 'Lyra',
        album: 'First Light',
        artworkUrl: '',
        providerId: 'jamendo',
        playedAt: '2026-01-10T10:00:00.000Z',
        durationPlayed: 190,
      },
      {
        id: 'h2',
        trackId: 'youtube:t1',
        providerTrackId: 't1',
        title: 'Echoes of Dawn (Official Audio)',
        artist: 'Lyra - Topic',
        album: 'First Light',
        artworkUrl: '',
        providerId: 'youtube',
        playedAt: '2026-01-11T10:00:00.000Z',
        durationPlayed: 195,
      },
    ],
    playbackEvents: [],
    catalogTracks,
    catalogAlbums: [],
    userPlaylists: [],
  });

  assert.equal(stats.totalRecordedPlays, 2);
  assert.equal(stats.uniqueTracksPlayed, 1);
  assert.equal(stats.topTracks.length, 1);
  assert.equal(stats.topTracks[0].count, 2);
  assert.equal(stats.topTracks[0].label, 'Echoes of Dawn');
});

test('SmartPlaylistEngine deduplicates cross-provider duplicates in dynamic playlists', () => {
  const t1 = makeCoreTrack({
    id: 'jamendo:a',
    title: 'Solar Wind',
    artist: 'Vesper',
    genre: 'Ambient',
    durationSec: 240,
    providerId: 'jamendo',
  });
  const t2 = makeCoreTrack({
    id: 'youtube:a',
    title: 'Solar Wind (Official Audio)',
    artist: 'Vesper - Topic',
    genre: 'Ambient',
    durationSec: 241,
    providerId: 'youtube',
  });

  const tracks = evaluateSmartPlaylist(
    {
      id: 'sp-ambient',
      name: 'Ambient Favorites',
      description: 'Favorite ambient tracks',
      ruleType: 'favorites-by-genre',
      genreFilter: 'Ambient',
      maxTracks: 20,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      catalogTracks: [t1],
      discoveredTracks: [t2],
      favoriteTrackIds: ['jamendo:a', 'youtube:a'],
      recentlyPlayedTrackIds: ['jamendo:a', 'youtube:a'],
      listeningHistory: [],
    },
  );

  assert.equal(tracks.length, 1);
  assert.equal(deduplicateTrackCollection([t1, t2]).length, 1);
});

// ============================================================================
// 6. UI HYGIENE CHECK — PROVIDER LABELS HIDDEN FROM NORMAL USER SCREENS
// ============================================================================
test('normal user-facing music UI files do not import or render provider badge/label helpers', () => {
  const userFacingFiles = [
    'src/screens/HomeScreen.tsx',
    'src/screens/SearchScreen.tsx',
    'src/screens/AlbumDetailScreen.tsx',
    'src/screens/ArtistDetailScreen.tsx',
    'src/screens/PlaylistsScreen.tsx',
    'src/screens/PlaylistDetailScreen.tsx',
    'src/screens/ListeningStatsScreen.tsx',
    'src/screens/DownloadsScreen.tsx',
    'src/components/music/UnifiedResultCards.tsx',
    'src/components/music/TrackRow.tsx',
    'src/components/player/ExpandedPlayer.tsx',
    'src/components/player/MiniPlayer.tsx',
    'src/components/player/QueueDrawer.tsx',
    'src/components/player/EqualizerPanel.tsx',
    'src/components/player/DevicesSessionPanel.tsx',
    'src/features/history/RecentlyPlayedScreen.tsx',
  ];

  const forbiddenIdentifiers = [
    'ProviderBadge',
    'formatProviderLabel',
    'getMusicProviderLabel',
  ];

  for (const relPath of userFacingFiles) {
    const absPath = path.resolve(process.cwd(), relPath);
    const content = fs.readFileSync(absPath, 'utf8');
    for (const forbidden of forbiddenIdentifiers) {
      assert.equal(
        content.includes(forbidden),
        false,
        `User-facing file ${relPath} must not reference ${forbidden}`,
      );
    }
  }
});

// ============================================================================
// 7. SWITCHABLE UI DESIGN MODES & SETTINGS INTEGRATION
// ============================================================================
test('UI_DESIGNS defines 6 curated design directions + 3 studio modes without altering AppTheme keys', async () => {
  const {
    UI_DESIGNS,
    DESIGN_DIRECTION_IDS,
    CLASSIC_STAGE_IDS,
    THEME_PALETTES,
    usePreferencesStore,
  } = await import('../../../core');

  assert.deepEqual(DESIGN_DIRECTION_IDS, [
    'penumbra',
    'marque',
    'cairn',
    'aether',
    'lucidbloom',
    'cirrus',
  ]);
  assert.deepEqual(CLASSIC_STAGE_IDS, [
    'studio-stage',
    'editorial-vinyl',
    'liquid-glass',
  ]);
  assert.deepEqual(Object.keys(THEME_PALETTES), [
    'dark-violet',
    'dark-obsidian',
    'light',
  ]);

  assert.equal(UI_DESIGNS.cirrus.isDark, false);
  assert.equal(UI_DESIGNS.cairn.useVinylStage, true);
  assert.equal(UI_DESIGNS.aether.useGlassBackdrop, true);
  assert.equal(UI_DESIGNS['editorial-vinyl'].useVinylStage, true);
  assert.equal(UI_DESIGNS['liquid-glass'].useGlassBackdrop, true);

  for (const id of DESIGN_DIRECTION_IDS) {
    usePreferencesStore.getState().setUiDesign(id);
    assert.equal(usePreferencesStore.getState().uiDesign, id);
  }

  usePreferencesStore.getState().resetPreferences();
  assert.equal(usePreferencesStore.getState().uiDesign, 'penumbra');
});

