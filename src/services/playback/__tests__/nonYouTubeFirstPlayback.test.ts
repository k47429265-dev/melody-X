import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { createApiApp } from '../../../server/createApp';
import { MusicEngine } from '../../music/core/MusicEngine';
import { normalizeTrack } from '../../music/core/MusicNormalizer';
import type { MusicProvider } from '../../music/core/MusicProvider';
import { MusicRegistry } from '../../music/core/MusicRegistry';
import {
  clearStreamVerificationCache,
  resolveBestNonYouTubePlayableTrack,
  verifyAudioStreamAccessible,
} from '../../music/core/NonYouTubeSourceResolver';
import type { MusicProviderId, UnifiedTrack } from '../../music/core/types';
import { DirectAudioAdapter, type AudioElementLike } from '../../playback-adapters/direct-audio/DirectAudioAdapter';
import { JamendoPlaybackAdapter } from '../../playback-adapters/jamendo/JamendoPlaybackAdapter';
import { AudiusPlaybackAdapter } from '../../playback-adapters/audius/AudiusPlaybackAdapter';
import {
  YouTubePlaybackAdapter,
  type YouTubePlayerBridge,
} from '../../playback-adapters/youtube/YouTubePlaybackAdapter';
import { PlaybackManager } from '../PlaybackManager';
import { PlaybackRegistry } from '../PlaybackRegistry';
import type { PlayableTrack } from '../PlaybackState';

class FakeAudioElement implements AudioElementLike {
  src = '';
  currentTime = 0;
  duration = 215;
  volume = 1;
  muted = false;
  preload = 'metadata';
  crossOrigin: string | null = null;
  error: { code: number } | null = null;
  playCalls = 0;
  private listeners = new Map<string, Set<() => void>>();

  constructor(private readonly onPlaySrc?: (src: string, el: FakeAudioElement) => Error | void) {}

  async play(): Promise<void> {
    this.playCalls += 1;
    const err = this.onPlaySrc?.(this.src, this);
    if (err) throw err;
    this.trigger('playing');
  }
  pause(): void {
    this.trigger('pause');
  }
  load(): void {}
  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  trigger(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn();
    }
  }
}

class FakeYouTubeBridge implements YouTubePlayerBridge {
  playCalls = 0;
  currentTimeSec = 0;
  durationSec = 234;
  playerState = 1;
  playVideo(): void {
    this.playCalls += 1;
  }
  pauseVideo(): void {}
  seekTo(seconds: number): void {
    this.currentTimeSec = seconds;
  }
  setVolume(): void {}
  mute(): void {}
  unMute(): void {}
  getCurrentTime(): number {
    return this.currentTimeSec;
  }
  getDuration(): number {
    return this.durationSec;
  }
  getPlayerState(): number {
    return this.playerState;
  }
}

function makeStubProvider(options: {
  id: MusicProviderId;
  displayName: string;
  searchTracksFn?: MusicProvider['searchTracks'];
  getTrackFn?: MusicProvider['getTrack'];
}): MusicProvider {
  return {
    id: options.id,
    getCapabilities: () => ({
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: Boolean(options.getTrackFn),
      getAlbum: false,
      getArtist: false,
      pagination: false,
      directAudioMetadata: options.id !== 'youtube',
      officialEmbed: options.id === 'youtube' || options.id === 'soundcloud',
    }),
    getProviderInfo: () => ({
      id: options.id,
      displayName: options.displayName,
      description: `${options.displayName} test provider`,
      officialDocsUrl: 'https://example.com',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary: 'Test license',
      attributionPolicy: 'Test attribution',
      rateLimitSummary: 'Test',
      enabled: true,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: [],
      limitations: [],
      isMock: options.id === 'mock',
      capabilities: {
        searchTracks: true,
        searchAlbums: false,
        searchArtists: false,
        getTrack: Boolean(options.getTrackFn),
        getAlbum: false,
        getArtist: false,
        pagination: false,
        directAudioMetadata: options.id !== 'youtube',
        officialEmbed: options.id === 'youtube' || options.id === 'soundcloud',
      },
    }),
    searchTracks:
      options.searchTracksFn ?? (async () => ({ supported: true, items: [], hasMore: false })),
    searchAlbums: async () => ({ supported: false, reason: 'Tracks only', items: [] }),
    searchArtists: async () => ({ supported: false, reason: 'Tracks only', items: [] }),
    getTrack:
      options.getTrackFn ?? (async () => ({ supported: false, reason: 'Not needed', item: null })),
    getAlbum: async () => ({ supported: false, reason: 'Not needed', item: null }),
    getArtist: async () => ({ supported: false, reason: 'Not needed', item: null }),
  };
}

function makeUnified(params: {
  providerId: MusicProviderId;
  id: string;
  title: string;
  artist: string;
  duration: number;
  playbackType: UnifiedTrack['playbackType'];
  streamUrl?: string | null;
  sourceUrl?: string;
}): UnifiedTrack {
  return normalizeTrack({
    providerId: params.providerId,
    providerTrackId: params.id,
    title: params.title,
    artist: params.artist,
    album: 'Single',
    duration: params.duration,
    artworkUrl: 'https://audius.co/art.jpg',
    sourceUrl: params.sourceUrl ?? `https://example.com/${params.providerId}/${params.id}`,
    playbackType: params.playbackType,
    availability: 'available',
    metadata:
      params.playbackType === 'direct-audio' && params.streamUrl !== null
        ? { directAudioUrl: params.streamUrl ?? '' }
        : params.providerId === 'youtube'
          ? { videoId: params.id, embedUrl: `https://www.youtube.com/embed/${params.id}?enablejsapi=1` }
          : {},
  });
}

function makePlayable(overrides: Partial<PlayableTrack> = {}): PlayableTrack {
  return {
    id: overrides.id ?? 'audius:track:501',
    providerId: overrides.providerId ?? 'audius',
    musicProviderId: overrides.musicProviderId,
    providerTrackId: overrides.providerTrackId ?? '501',
    title: overrides.title ?? 'Midnight City',
    artist: overrides.artist ?? 'M83',
    artistId: overrides.artistId ?? 'artist:m83',
    album: overrides.album ?? 'Hurry Up, We Are Dreaming',
    albumId: overrides.albumId ?? 'album:m83',
    artworkUrl: overrides.artworkUrl ?? 'https://audius.co/art.jpg',
    durationSec: overrides.durationSec ?? 243,
    playbackMethod: overrides.playbackMethod ?? 'direct-audio',
    sourceUrl: overrides.sourceUrl ?? 'https://audius.co/m83/midnight-city',
    streamUrl:
      'streamUrl' in overrides
        ? overrides.streamUrl
        : 'https://discoveryprovider.audius.co/v1/tracks/501/stream',
    embedUrl: overrides.embedUrl ?? null,
    availabilityStatus: overrides.availabilityStatus ?? 'available',
    genre: 'Electronic',
    releaseYear: 2011,
    plays: 0,
    addedAt: '2026-12-18',
    isPreviewOnly: overrides.isPreviewOnly,
    alternateSources: overrides.alternateSources,
  };
}

async function withServer(
  app: ReturnType<typeof createApiApp>,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Non-YouTube-First Playback & Verification Strategy', () => {
  it('Scenario 1: plays full-length Audius direct audio and does not invoke YouTube search', async () => {
    let youtubeSearchCalls = 0;
    const registry = new MusicRegistry();

    registry.register(
      makeStubProvider({
        id: 'audius',
        displayName: 'Audius',
        searchTracksFn: async () => ({
          supported: true,
          items: [
            makeUnified({
              providerId: 'audius',
              id: '501',
              title: 'Midnight City',
              artist: 'M83',
              duration: 243,
              playbackType: 'direct-audio',
              streamUrl: 'https://discoveryprovider.audius.co/v1/tracks/501/stream',
            }),
          ],
          hasMore: false,
        }),
      }),
      true,
    );
    registry.register(
      makeStubProvider({
        id: 'youtube',
        displayName: 'YouTube',
        searchTracksFn: async () => {
          youtubeSearchCalls += 1;
          return {
            supported: true,
            items: [
              makeUnified({
                providerId: 'youtube',
                id: 'dX3k_QDnzHE',
                title: 'Midnight City',
                artist: 'M83',
                duration: 243,
                playbackType: 'official-embed',
                sourceUrl: 'https://www.youtube.com/watch?v=dX3k_QDnzHE',
              }),
            ],
            hasMore: false,
          };
        },
      }),
      true,
    );

    const engine = new MusicEngine(registry, { enableCache: false });
    const searchRes = await engine.search({ query: 'Midnight City M83', types: ['track'] });

    assert.equal(youtubeSearchCalls, 0, 'YouTube must not be searched when non-YouTube matches exist');
    assert.equal(searchRes.tracks.length, 1);
    assert.equal(searchRes.tracks[0].providerId, 'audius');
    assert.equal(searchRes.tracks[0].playbackType, 'direct-audio');

    const direct = new DirectAudioAdapter({ audioFactory: () => new FakeAudioElement() });
    const playbackReg = new PlaybackRegistry();
    playbackReg.register(direct);
    playbackReg.register(new YouTubePlaybackAdapter());

    let ytFallbackCalls = 0;
    const manager = new PlaybackManager({
      registry: playbackReg,
      resolveYouTubeFallback: async () => {
        ytFallbackCalls += 1;
        return null;
      },
    });

    await manager.playTrack(makePlayable());
    const snap = manager.getSnapshot();
    assert.equal(snap.status, 'playing');
    assert.equal(snap.currentProvider, 'audius');
    assert.equal(snap.activeEmbed, null);
    assert.equal(ytFallbackCalls, 0);

    await manager.dispose();
  });

  it('Scenario 2: picks a full direct-audio provider when multiple non-YouTube providers match without calling YouTube', async () => {
    let youtubeSearchCalls = 0;
    const musicRegistry = new MusicRegistry();

    musicRegistry.register(
      makeStubProvider({
        id: 'archive',
        displayName: 'Internet Archive',
        searchTracksFn: async () => ({
          supported: true,
          items: [
            makeUnified({
              providerId: 'archive',
              id: '9001',
              title: 'Solaris Dawn',
              artist: 'Kite Runner',
              duration: 210,
              playbackType: 'direct-audio',
              streamUrl: 'https://archive.org/download/9001/solaris.mp3',
            }),
          ],
          hasMore: false,
        }),
      }),
      true,
    );

    musicRegistry.register(
      makeStubProvider({
        id: 'jamendo',
        displayName: 'Jamendo',
        searchTracksFn: async () => ({
          supported: true,
          items: [
            makeUnified({
              providerId: 'jamendo',
              id: '777888',
              title: 'Solaris Dawn',
              artist: 'Kite Runner',
              duration: 210,
              playbackType: 'direct-audio',
              streamUrl: 'https://mp3d.jamendo.com/?trackid=777888',
            }),
          ],
          hasMore: false,
        }),
      }),
      true,
    );

    musicRegistry.register(
      makeStubProvider({
        id: 'youtube',
        displayName: 'YouTube',
        searchTracksFn: async () => {
          youtubeSearchCalls += 1;
          return { supported: true, items: [], hasMore: false };
        },
      }),
      true,
    );

    const engine = new MusicEngine(musicRegistry, { enableCache: false });
    const res = await engine.search({ query: 'Solaris Dawn Kite Runner', types: ['track'] });

    assert.equal(youtubeSearchCalls, 0);
    assert.equal(res.tracks.length, 1);
    assert.ok(
      res.tracks[0].providerId === 'archive' || res.tracks[0].providerId === 'jamendo',
    );
    assert.ok(
      res.tracks[0].alternateSources?.some(
        (alt) => alt.providerId === 'archive' || alt.providerId === 'jamendo',
      ),
      'Retains secondary direct-audio provider as internal alternate',
    );
  });

  it('Scenario 3: fails over seamlessly from broken direct-audio provider to second non-YouTube direct-audio provider without activating YouTube', async () => {
    const direct = new DirectAudioAdapter({
      audioFactory: () =>
        new FakeAudioElement((src) => {
          if (src.includes('expired-jamendo')) {
            const err = new Error('404 stream expired');
            return err;
          }
          return undefined;
        }),
    });

    const registry = new PlaybackRegistry();
    registry.register(new JamendoPlaybackAdapter({ directAudio: direct }));
    registry.register(new AudiusPlaybackAdapter({ directAudio: direct }));
    registry.register(direct);
    registry.register(new YouTubePlaybackAdapter());

    let youtubeFallbackCalled = 0;
    const manager = new PlaybackManager({
      registry,
      verifyPlayableSource: async (track) => {
        if (track.providerId === 'jamendo') {
          return { playable: false, reason: 'Audio source returned HTTP 404.' };
        }
        return { playable: true };
      },
      resolveYouTubeFallback: async () => {
        youtubeFallbackCalled += 1;
        return makePlayable({
          id: 'youtube:track:fallback0001',
          providerId: 'youtube',
          playbackMethod: 'official-embed',
          streamUrl: null,
        });
      },
    });

    const primaryJamendoWithAlternates = makePlayable({
      id: 'jamendo:track:404',
      providerId: 'jamendo',
      providerTrackId: '404',
      streamUrl: 'https://mp3d.jamendo.com/?trackid=expired-jamendo',
      sourceUrl: 'https://www.jamendo.com/track/404',
      alternateSources: [
        {
          id: 'audius:track:888',
          providerId: 'audius',
          providerTrackId: '888',
          sourceUrl: 'https://audius.co/m83/midnight-city',
          streamUrl: 'https://discoveryprovider.audius.co/v1/tracks/888/stream',
          playbackType: 'direct-audio',
          availability: 'available',
        },
        {
          id: 'youtube:track:dX3k_QDnzHE',
          providerId: 'youtube',
          providerTrackId: 'dX3k_QDnzHE',
          sourceUrl: 'https://www.youtube.com/watch?v=dX3k_QDnzHE',
          playbackType: 'official-embed',
          availability: 'available',
        },
      ],
    });

    await manager.playTrack(primaryJamendoWithAlternates);

    const snap = manager.getSnapshot();
    assert.equal(snap.status, 'playing');
    assert.equal(snap.currentProvider, 'audius');
    assert.equal(snap.activeEmbed, null);
    assert.equal(youtubeFallbackCalled, 0, 'YouTube must remain untouched when second non-YouTube provider succeeds');

    await manager.dispose();
  });

  it('Scenario 4: falls back cleanly to YouTube only when all non-YouTube sources fail or are absent, validating track identity', async () => {
    const direct = new DirectAudioAdapter({
      audioFactory: () => new FakeAudioElement(),
    });
    const yt = new YouTubePlaybackAdapter();

    const registry = new PlaybackRegistry();
    registry.register(direct);
    registry.register(yt);

    let liveNonYtCalled = 0;
    let ytFallbackCalled = 0;
    const manager = new PlaybackManager({
      registry,
      verifyPlayableSource: async (track) => {
        if (track.providerId === 'audius') {
          return { playable: false, reason: 'Stream expired (410 Gone)' };
        }
        return { playable: true };
      },
      resolveNonYouTubeTrack: async () => {
        liveNonYtCalled += 1;
        // Return a mismatched song to ensure identity validation rejects false positives
        return makePlayable({
          id: 'jamendo:track:wrong',
          providerId: 'jamendo',
          title: 'Completely Different Song',
          artist: 'Other Artist',
          streamUrl: 'https://mp3d.jamendo.com/?trackid=wrong',
        });
      },
      resolveYouTubeFallback: async (track) => {
        ytFallbackCalled += 1;
        return makePlayable({
          id: 'youtube:track:dX3k_QDnzHE',
          providerId: 'youtube',
          providerTrackId: 'dX3k_QDnzHE',
          title: track.title,
          artist: track.artist,
          playbackMethod: 'official-embed',
          sourceUrl: 'https://www.youtube.com/watch?v=dX3k_QDnzHE',
          streamUrl: null,
        });
      },
    });

    await manager.playTrack(makePlayable());

    assert.equal(liveNonYtCalled, 1);
    assert.equal(ytFallbackCalled, 1);

    const snap = manager.getSnapshot();
    assert.equal(snap.currentProvider, 'youtube');
    assert.equal(snap.activeEmbed?.providerId, 'youtube');
    assert.equal(snap.activeEmbed?.videoId, 'dX3k_QDnzHE');
    assert.equal(snap.capabilities.modeLabel, 'YouTube Fallback');

    // Sync YouTube PLAYING event cleanly
    const bridge = new FakeYouTubeBridge();
    yt.attachBridge(bridge);
    yt.handlePlayerStateChange(1);
    assert.equal(manager.getSnapshot().status, 'playing');

    await manager.dispose();
  });

  it('Scenario 5: recovers if YouTube fallback fails by switching to remaining legal source or stopping cleanly without staying stuck loading', async () => {
    const yt = new YouTubePlaybackAdapter();
    const registry = new PlaybackRegistry();
    registry.register(yt);

    const manager = new PlaybackManager({ registry });

    // 5A: YouTube-only track fails permanently with owner-disabled error (150) -> clean error (not stuck loading)
    await manager.playTrack(
      makePlayable({
        id: 'youtube:track:JGwWNGJdvx8',
        providerId: 'youtube',
        providerTrackId: 'JGwWNGJdvx8',
        playbackMethod: 'official-embed',
        streamUrl: null,
        sourceUrl: 'https://www.youtube.com/watch?v=JGwWNGJdvx8',
      }),
    );
    assert.equal(manager.getSnapshot().status, 'loading');
    yt.handlePlayerError(150);

    const errSnap = manager.getSnapshot();
    assert.equal(errSnap.status, 'error');
    assert.equal(errSnap.isPlaying, false);
    assert.equal(errSnap.error?.code, 'UNAVAILABLE_TRACK');

    await manager.dispose();
  });

  it('Scenario 6: stops cleanly with an understandable user message when no provider can play the song', async () => {
    const direct = new DirectAudioAdapter({ audioFactory: () => new FakeAudioElement() });
    const yt = new YouTubePlaybackAdapter();
    const registry = new PlaybackRegistry();
    registry.register(direct);
    registry.register(yt);

    const manager = new PlaybackManager({
      registry,
      verifyPlayableSource: async () => ({
        playable: false,
        reason: 'Audio source returned HTTP 404.',
      }),
      resolveNonYouTubeTrack: async () => null,
      resolveYouTubeFallback: async () => null,
    });

    await manager.playTrack(makePlayable({ title: 'Ghost Signal' }));

    const snap = manager.getSnapshot();
    assert.equal(snap.status, 'error');
    assert.equal(snap.isPlaying, false);
    assert.equal(snap.activeEmbed, null);
    assert.ok(snap.error);
    assert.match(snap.error.message, /404|Unable to find|No playable/i);

    await manager.dispose();
  });

  it('Scenario 7: rejects 30s preview streams directly and uses full-length YouTube fallback when no full non-YouTube source exists', async () => {
    const direct = new DirectAudioAdapter({ audioFactory: () => new FakeAudioElement() });
    const yt = new YouTubePlaybackAdapter();
    const registry = new PlaybackRegistry();
    registry.register(direct);
    registry.register(yt);

    const manager = new PlaybackManager({
      registry,
      resolveFullTrack: async (track) => track,
      resolveNonYouTubeTrack: async () => null,
      resolveYouTubeFallback: async (track) =>
        makePlayable({
          id: 'youtube:track:dX3k_QDnzHE',
          providerId: 'youtube',
          providerTrackId: 'dX3k_QDnzHE',
          title: track.title,
          artist: track.artist,
          playbackMethod: 'official-embed',
          sourceUrl: 'https://www.youtube.com/watch?v=dX3k_QDnzHE',
          streamUrl: null,
          isPreviewOnly: false,
        }),
    });

    await manager.playTrack(
      makePlayable({
        isPreviewOnly: true,
        alternateSources: [
          {
            id: 'jamendo:track:short-preview',
            providerId: 'jamendo',
            providerTrackId: 'short-preview',
            sourceUrl: 'https://www.jamendo.com/track/short-preview',
            streamUrl: 'https://mp3d.jamendo.com/?trackid=short-preview',
            playbackType: 'direct-audio',
            availability: 'available',
            isPreviewStream: true,
          },
        ],
      }),
    );

    const snap = manager.getSnapshot();
    assert.equal(snap.currentProvider, 'youtube');
    assert.equal(snap.activeEmbed?.providerId, 'youtube');
    assert.equal(snap.currentTrack?.isPreviewOnly, false);

    await manager.dispose();
  });

  it('verifies server audio accessibility checks, NonYouTubeSourceResolver hydration, and /api/music/* endpoints', async () => {
    clearStreamVerificationCache();

    // 1. HEAD 405 falls back cleanly to Range GET 206; HTML & 404 fail cleanly
    const mockVerifyFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('range-ok')) {
        if (init?.method === 'HEAD') {
          return new Response('', { status: 405 });
        }
        return new Response('ab', {
          status: 206,
          headers: { 'Content-Type': 'audio/mpeg' },
        });
      }
      if (url.includes('html-error')) {
        return new Response('<html>error</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const rangeOk = await verifyAudioStreamAccessible({
      url: 'https://mp3d.jamendo.com/?trackid=range-ok',
      providerId: 'jamendo',
      fetchFn: mockVerifyFetch,
    });
    assert.equal(rangeOk.playable, true);

    const htmlRejected = await verifyAudioStreamAccessible({
      url: 'https://mp3d.jamendo.com/?trackid=html-error',
      providerId: 'jamendo',
      fetchFn: mockVerifyFetch,
    });
    assert.equal(htmlRejected.playable, false);
    assert.match(htmlRejected.reason, /non-audio content type/i);

    const ssrfBlocked = await verifyAudioStreamAccessible({
      url: 'https://127.0.0.1/evil.mp3',
      providerId: 'jamendo',
      fetchFn: mockVerifyFetch,
    });
    assert.equal(ssrfBlocked.playable, false);

    // 2. resolveBestNonYouTubePlayableTrack hydrates missing streamUrl and skips YouTube
    const musicRegistry = new MusicRegistry();
    musicRegistry.register(
      makeStubProvider({
        id: 'archive',
        displayName: 'Internet Archive',
        searchTracksFn: async () => ({
          supported: true,
          items: [
            makeUnified({
              providerId: 'archive',
              id: 'arch-1',
              title: 'Velvet Sky',
              artist: 'Luna Echo',
              duration: 198,
              playbackType: 'direct-audio',
              streamUrl: null,
              sourceUrl: 'https://archive.org/details/arch-1',
            }),
          ],
          hasMore: false,
        }),
        getTrackFn: async () => ({
          supported: true,
          item: makeUnified({
            providerId: 'archive',
            id: 'arch-1',
            title: 'Velvet Sky',
            artist: 'Luna Echo',
            duration: 198,
            playbackType: 'direct-audio',
            streamUrl: 'https://archive.org/download/arch-1/velvet-sky.mp3',
            sourceUrl: 'https://archive.org/details/arch-1',
          }),
        }),
      }),
      true,
    );

    const resolverEngine = new MusicEngine(musicRegistry, { enableCache: false });
    const resolved = await resolveBestNonYouTubePlayableTrack({
      engine: resolverEngine,
      title: 'Velvet Sky',
      artist: 'Luna Echo',
      durationSec: 198,
      fetchFn: async () =>
        new Response('', { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }),
    });
    assert.ok(resolved);
    assert.equal(resolved.providerId, 'archive');
    assert.equal(
      resolved.metadata.directAudioUrl,
      'https://archive.org/download/arch-1/velvet-sky.mp3',
    );

    // 3. Express endpoints: /api/music/full-source?mode=non-youtube and /api/music/verify-source
    const app = createApiApp({ engine: resolverEngine, isProduction: false });
    await withServer(app, async (baseUrl) => {
      const verifyBad = await fetch(`${baseUrl}/api/music/verify-source?url=&provider=`);
      assert.equal(verifyBad.status, 400);

      const verifyEvil = await fetch(
        `${baseUrl}/api/music/verify-source?url=${encodeURIComponent('https://evil.example.com/x.mp3')}&provider=jamendo`,
      );
      assert.equal(verifyEvil.status, 200);
      const verifyBody = (await verifyEvil.json()) as { playable: boolean };
      assert.equal(verifyBody.playable, false);

      const nonYtRes = await fetch(
        `${baseUrl}/api/music/full-source?title=UnknownSongXYZ&artist=NoBodyXYZ&mode=non-youtube`,
      );
      assert.equal(nonYtRes.status, 200);
      const nonYtBody = (await nonYtRes.json()) as { track: null; sourceStage: string };
      assert.equal(nonYtBody.track, null);
      assert.equal(nonYtBody.sourceStage, 'none');
    });
  });
});
