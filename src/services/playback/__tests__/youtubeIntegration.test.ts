import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PlaybackManager } from '../PlaybackManager';
import { PlaybackRegistry } from '../PlaybackRegistry';
import type { PlayableTrack } from '../PlaybackState';
import {
  type AudioElementLike,
  DirectAudioAdapter,
} from '../../playback-adapters/direct-audio/DirectAudioAdapter';
import { JamendoPlaybackAdapter } from '../../playback-adapters/jamendo/JamendoPlaybackAdapter';
import {
  YouTubePlaybackAdapter,
  type YouTubePlayerBridge,
} from '../../playback-adapters/youtube/YouTubePlaybackAdapter';

class FakeYouTubeBridge implements YouTubePlayerBridge {
  playCalls = 0;
  pauseCalls = 0;
  seekCalls: number[] = [];
  volumeCalls: number[] = [];
  muteCalls = 0;
  unMuteCalls = 0;
  currentTimeSec = 0;
  durationSec = 234;
  playerState = -1;

  playVideo(): void {
    this.playCalls += 1;
  }

  pauseVideo(): void {
    this.pauseCalls += 1;
  }

  seekTo(seconds: number): void {
    this.seekCalls.push(seconds);
    this.currentTimeSec = seconds;
  }

  setVolume(volume0To100: number): void {
    this.volumeCalls.push(volume0To100);
  }

  mute(): void {
    this.muteCalls += 1;
  }

  unMute(): void {
    this.unMuteCalls += 1;
  }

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

class FakeDirectAudio implements AudioElementLike {
  src = '';
  currentTime = 0;
  duration = 210;
  volume = 1;
  muted = false;
  preload = 'metadata';
  crossOrigin: string | null = null;
  error: { code: number } | null = null;
  private listeners = new Map<string, Set<() => void>>();

  async play(): Promise<void> {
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

function makeYouTubeTrack(overrides: Partial<PlayableTrack> = {}): PlayableTrack {
  return {
    id: overrides.id ?? 'youtube:track:JGwWNGJdvx8',
    providerId: 'youtube',
    providerTrackId: overrides.providerTrackId ?? 'JGwWNGJdvx8',
    title: overrides.title ?? 'Shape of You',
    artist: overrides.artist ?? 'Ed Sheeran',
    artistId: overrides.artistId ?? 'artist:ed-sheeran',
    album: overrides.album ?? 'Divide',
    albumId: overrides.albumId ?? 'album:divide',
    artworkUrl: overrides.artworkUrl ?? 'https://i.ytimg.com/vi/JGwWNGJdvx8/hqdefault.jpg',
    durationSec: overrides.durationSec ?? 0,
    playbackMethod: 'official-embed',
    sourceUrl: overrides.sourceUrl ?? 'https://www.youtube.com/watch?v=JGwWNGJdvx8',
    streamUrl: null,
    embedUrl: overrides.embedUrl ?? null,
    availabilityStatus: 'available',
    genre: 'Pop',
    releaseYear: 2017,
    plays: 0,
    addedAt: '2026-12-17',
    alternateSources: overrides.alternateSources,
  };
}

describe('YouTube IFrame Playback & Unified Player Integration', () => {
  it('never marks a track as playing until YouTube emits PLAYING (1), then syncs state, metadata, and transport controls', async () => {
    const yt = new YouTubePlaybackAdapter();
    const registry = new PlaybackRegistry();
    registry.register(yt);
    const manager = new PlaybackManager({ registry, initialVolume: 0.65 });

    const track = makeYouTubeTrack();
    await manager.playTrack(track);

    // 1. Initial load: status is 'loading', never prematurely 'playing'
    let snap = manager.getSnapshot();
    assert.equal(snap.status, 'loading');
    assert.equal(snap.isPlaying, false);
    assert.equal(snap.activeEmbed?.providerId, 'youtube');
    assert.equal(snap.activeEmbed?.videoId, 'JGwWNGJdvx8');
    assert.equal(snap.capabilities.canPlayPause, false);

    // 2. Attach bridge (YT.Player onReady): capabilities activate and duration is synced
    const bridge = new FakeYouTubeBridge();
    bridge.durationSec = 234;
    yt.attachBridge(bridge);

    snap = manager.getSnapshot();
    assert.equal(snap.capabilities.canPlayPause, true);
    assert.equal(snap.capabilities.canSeek, true);
    assert.equal(snap.capabilities.canSetVolume, true);
    assert.equal(snap.capabilities.canMute, true);
    assert.equal(snap.durationSec, 234);
    assert.equal(bridge.volumeCalls[0], 65);
    assert.equal(bridge.playCalls, 1);

    // 3. BUFFERING (3) must NOT mark track as isPlaying: true before playback starts
    yt.handlePlayerStateChange(3);
    snap = manager.getSnapshot();
    assert.equal(snap.status, 'buffering');
    assert.equal(snap.isPlaying, false);

    // 4. PLAYING (1) marks status='playing' and isPlaying=true
    bridge.playerState = 1;
    yt.handlePlayerStateChange(1);
    snap = manager.getSnapshot();
    assert.equal(snap.status, 'playing');
    assert.equal(snap.isPlaying, true);

    // 5. Seek, pause, resume, volume, mute all forward cleanly to YouTube bridge
    await manager.seekTo(82);
    assert.equal(bridge.seekCalls.at(-1), 82);
    assert.equal(manager.getSnapshot().positionSec, 82);

    await manager.pause();
    assert.equal(bridge.pauseCalls, 1);
    yt.handlePlayerStateChange(2);
    assert.equal(manager.getSnapshot().status, 'paused');
    assert.equal(manager.getSnapshot().isPlaying, false);

    await manager.togglePlayPause();
    assert.equal(bridge.playCalls, 2);
    yt.handlePlayerStateChange(1);
    assert.equal(manager.getSnapshot().status, 'playing');

    await manager.setVolume(0.3);
    assert.equal(bridge.volumeCalls.at(-1), 30);

    await manager.toggleMute();
    assert.equal(bridge.muteCalls >= 1, true);
    assert.equal(manager.getSnapshot().isMuted, true);

    await manager.dispose();
  });

  it('handles CUED (5) cleanly and supports queue repeat/shuffle transitions on ENDED (0)', async () => {
    const yt = new YouTubePlaybackAdapter();
    const registry = new PlaybackRegistry();
    registry.register(yt);
    const manager = new PlaybackManager({ registry });

    const t1 = makeYouTubeTrack({ id: 'youtube:track:aaaaaaaaaaa', providerTrackId: 'aaaaaaaaaaa', title: 'Song One' });
    const t2 = makeYouTubeTrack({
      id: 'youtube:track:bbbbbbbbbbb',
      providerTrackId: 'bbbbbbbbbbb',
      title: 'Song Two',
      sourceUrl: 'https://www.youtube.com/watch?v=bbbbbbbbbbb',
    });

    await manager.playQueue([t1, t2], 0);
    const b1 = new FakeYouTubeBridge();
    yt.attachBridge(b1);

    // CUED (5) exits loading into paused
    yt.handlePlayerStateChange(5);
    assert.equal(manager.getSnapshot().status, 'paused');
    assert.equal(manager.getSnapshot().isPlaying, false);

    // Playing then ENDED (0) with repeat='one' restarts at 0 and replays
    yt.handlePlayerStateChange(1);
    manager.setRepeatMode('one');
    yt.handlePlayerStateChange(0);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(manager.getSnapshot().currentTrack?.id, t1.id);
    assert.equal(b1.seekCalls.at(-1), 0);
    assert.ok(b1.playCalls >= 2);

    // Repeat='off' advances from Song One -> Song Two on ENDED (0)
    manager.setRepeatMode('off');
    yt.handlePlayerStateChange(0);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(manager.getSnapshot().currentTrack?.id, t2.id);

    // Shuffle toggle preserved cleanly
    assert.equal(manager.toggleShuffle(), true);
    assert.equal(manager.getSnapshot().isShuffled, true);

    await manager.dispose();
  });

  it('exits loading cleanly if iframe autoplay is blocked rather than remaining stuck on Loading...', async () => {
    const yt = new YouTubePlaybackAdapter();
    const registry = new PlaybackRegistry();
    registry.register(yt);
    const manager = new PlaybackManager({ registry });

    await manager.playTrack(makeYouTubeTrack());
    const bridge = new FakeYouTubeBridge();
    // Simulate mobile browser blocking autoplay: playerState stays -1 after playVideo()
    bridge.playerState = -1;
    yt.attachBridge(bridge);

    // Wait just past YOUTUBE_AUTOPLAY_CONFIRM_MS (1800ms)
    await new Promise((r) => setTimeout(r, 1950));
    const snap = manager.getSnapshot();
    assert.equal(snap.status, 'paused');
    assert.equal(snap.isPlaying, false);
    assert.equal(snap.capabilities.canPlayPause, true);

    // User tapping Play triggers resume() -> playVideo()
    await manager.togglePlayPause();
    assert.equal(bridge.playCalls, 2);

    await manager.dispose();
  });

  it('automatically fails over to another legal playable source when YouTube embed or API fails while keeping song metadata', async () => {
    const yt = new YouTubePlaybackAdapter();
    const direct = new DirectAudioAdapter({
      audioFactory: () => new FakeDirectAudio(),
    });
    const jamendo = new JamendoPlaybackAdapter({ directAudio: direct });

    const registry = new PlaybackRegistry();
    registry.register(yt);
    registry.register(jamendo);

    const manager = new PlaybackManager({ registry });

    const track = makeYouTubeTrack({
      title: 'Shape of You',
      artist: 'Ed Sheeran',
      artworkUrl: 'https://example.com/art.jpg',
      alternateSources: [
        {
          id: 'youtube:track:kXYiU_JCYtU',
          providerId: 'youtube',
          providerTrackId: 'kXYiU_JCYtU',
          sourceUrl: 'https://www.youtube.com/watch?v=kXYiU_JCYtU',
          playbackType: 'official-embed',
          availability: 'available',
        },
      ],
    });

    await manager.playTrack(track);
    assert.equal(manager.getSnapshot().activeEmbed?.providerId, 'youtube');
    assert.equal(manager.getSnapshot().activeEmbed?.videoId, 'JGwWNGJdvx8');

    // Trigger YouTube embed error (e.g. API load failure or embed-disabled 150)
    yt.handleApiLoadFailure('Blocked by client environment');
    await new Promise((r) => setTimeout(r, 25));

    // Fails over cleanly to backup legal source and plays when ready
    let snap = manager.getSnapshot();
    assert.equal(snap.currentTrack?.id, 'youtube:track:kXYiU_JCYtU');
    assert.equal(snap.activeEmbed?.videoId, 'kXYiU_JCYtU');

    const bridge = new FakeYouTubeBridge();
    yt.attachBridge(bridge);
    bridge.playerState = 1;
    yt.handlePlayerStateChange(1);

    snap = manager.getSnapshot();
    assert.equal(snap.status, 'playing');
    assert.equal(snap.isPlaying, true);
    assert.equal(snap.currentTrack?.title, 'Shape of You');
    assert.equal(snap.currentTrack?.artist, 'Ed Sheeran');
    assert.equal(snap.currentTrack?.artworkUrl, 'https://example.com/art.jpg');

    await manager.dispose();
  });

  it('removes the YouTube Video panel from the left sidebar while keeping YouTube playback compliant across desktop dock, mobile, and expanded player views', () => {
    const hostSrc = readFileSync(
      resolve(process.cwd(), 'src/components/player/EmbeddedPlayerHost.tsx'),
      'utf8',
    );
    const sidebarSrc = readFileSync(
      resolve(process.cwd(), 'src/components/layout/Sidebar.tsx'),
      'utf8',
    );
    const miniSrc = readFileSync(
      resolve(process.cwd(), 'src/components/player/MiniPlayer.tsx'),
      'utf8',
    );
    const expandedSrc = readFileSync(
      resolve(process.cwd(), 'src/components/player/ExpandedPlayer.tsx'),
      'utf8',
    );

    // Left sidebar must not render the YouTube Video panel or sidebar embed stage
    assert.equal(sidebarSrc.includes('data-embed-stage'), false);
    assert.equal(sidebarSrc.includes('YouTube Video'), false);
    assert.equal(sidebarSrc.includes('usePlayerStore'), false);
    assert.ok(sidebarSrc.includes('w-[256px]'));

    // Embed host must clean up desktop-sidebar logic and keep >= 200x200px visible YouTube controls
    assert.equal(hostSrc.includes('desktop-sidebar'), false);
    assert.ok(hostSrc.includes('data-embed-stage="expanded"'));
    assert.ok(hostSrc.includes('data-embed-stage="mobile-player"'));
    assert.ok(hostSrc.includes('desktop-dock'));
    assert.ok(hostSrc.includes('Math.max(200'));
    assert.ok(hostSrc.includes('controls: 1'));
    assert.ok(hostSrc.includes('fs: 1'));

    assert.ok(miniSrc.includes('data-embed-stage="mobile-player"'));
    assert.ok(expandedSrc.includes('data-embed-stage="expanded"'));
  });
});
