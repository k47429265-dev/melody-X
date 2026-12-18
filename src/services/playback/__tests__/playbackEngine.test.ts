import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildOfficialArchiveEmbedUrl,
  buildOfficialSoundCloudEmbedUrl,
  buildOfficialYouTubeEmbedUrl,
  extractValidYouTubeVideoId,
  validateAuthorizedDirectAudioUrl,
  validateSafeExternalPlaybackUrl,
} from '../MediaUrlValidator';
import { PlaybackManager } from '../PlaybackManager';
import { PlaybackQueue } from '../PlaybackQueue';
import { PlaybackRegistry } from '../PlaybackRegistry';
import type { PlayableTrack } from '../PlaybackState';
import { ArchivePlaybackAdapter } from '../../playback-adapters/archive/ArchivePlaybackAdapter';
import {
  type AudioElementLike,
  DirectAudioAdapter,
} from '../../playback-adapters/direct-audio/DirectAudioAdapter';
import { JamendoPlaybackAdapter } from '../../playback-adapters/jamendo/JamendoPlaybackAdapter';
import { SoundCloudPlaybackAdapter } from '../../playback-adapters/soundcloud/SoundCloudPlaybackAdapter';
import { YouTubePlaybackAdapter } from '../../playback-adapters/youtube/YouTubePlaybackAdapter';

class FakeAudioElement implements AudioElementLike {
  src = '';
  currentTime = 0;
  duration = 200;
  volume = 1;
  muted = false;
  preload = 'metadata';
  crossOrigin: string | null = null;
  error: { code: number } | null = null;

  playCalls = 0;
  pauseCalls = 0;
  loadCalls = 0;
  playRejectWith: Error | null = null;

  private listeners = new Map<string, Set<() => void>>();

  async play(): Promise<void> {
    this.playCalls += 1;
    if (this.playRejectWith) {
      throw this.playRejectWith;
    }
    this.trigger('playing');
  }

  pause(): void {
    this.pauseCalls += 1;
    this.trigger('pause');
  }

  load(): void {
    this.loadCalls += 1;
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }

  addEventListener(type: string, listener: () => void): void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  trigger(type: string): void {
    const handlers = this.listeners.get(type);
    if (!handlers) return;
    for (const fn of [...handlers]) {
      fn();
    }
  }
}

function makeTrack(overrides: Partial<PlayableTrack> = {}): PlayableTrack {
  return {
    id: overrides.id ?? 'jamendo:track:100',
    providerId: overrides.providerId ?? 'jamendo',
    providerTrackId: overrides.providerTrackId ?? '100',
    title: overrides.title ?? 'Violet Horizon',
    artist: overrides.artist ?? 'Soren Vale',
    artistId: overrides.artistId ?? 'art-1',
    album: overrides.album ?? 'Violet Horizon',
    albumId: overrides.albumId ?? 'alb-1',
    artworkUrl: null,
    durationSec: overrides.durationSec ?? 200,
    playbackMethod: overrides.playbackMethod ?? 'direct-audio',
    sourceUrl: overrides.sourceUrl ?? 'https://www.jamendo.com/track/100',
    streamUrl:
      'streamUrl' in overrides
        ? overrides.streamUrl
        : 'https://mp3d.jamendo.com/?trackid=100',
    embedUrl: overrides.embedUrl ?? null,
    availabilityStatus: overrides.availabilityStatus ?? 'available',
    genre: 'Electronic',
    releaseYear: 2026,
    plays: 0,
    addedAt: '2026-12-15',
    alternateSources: overrides.alternateSources,
  };
}

describe('Phase 4 Unified Audio Playback Engine', () => {
  describe('1. Media URL Validation & Compliance', () => {
    it('enforces official provider host allowlists and rejects unsafe URLs', () => {
      assert.equal(
        validateAuthorizedDirectAudioUrl(
          'http://archive.org/download/DWK123/track.mp3',
          'internet-archive',
        ),
        'https://archive.org/download/DWK123/track.mp3',
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl(
          'https://evil.example.com/fake.mp3',
          'internet-archive',
        ),
        null,
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl(
          'https://127.0.0.1/internal.mp3',
          'jamendo',
        ),
        null,
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl(
          'https://mp3d.jamendo.com/?trackid=555',
          'jamendo',
        ),
        'https://mp3d.jamendo.com/?trackid=555',
      );
      assert.equal(validateSafeExternalPlaybackUrl('javascript:alert(1)'), null);
      assert.equal(validateSafeExternalPlaybackUrl('http://169.254.169.254/latest'), null);
    });

    it('validates official YouTube, SoundCloud, and Archive embed URLs', () => {
      const videoId = extractValidYouTubeVideoId(
        null,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      );
      assert.equal(videoId, 'dQw4w9WgXcQ');
      assert.ok(buildOfficialYouTubeEmbedUrl('dQw4w9WgXcQ')?.includes('youtube.com/embed/dQw4w9WgXcQ'));
      assert.equal(buildOfficialYouTubeEmbedUrl('bad/../../id'), null);

      assert.ok(
        buildOfficialSoundCloudEmbedUrl('https://soundcloud.com/artist/track-1')?.startsWith(
          'https://w.soundcloud.com/player/?url=',
        ),
      );
      assert.equal(
        buildOfficialSoundCloudEmbedUrl('https://not-soundcloud.example/track'),
        null,
      );

      assert.equal(
        buildOfficialArchiveEmbedUrl('DWK123'),
        'https://archive.org/embed/DWK123',
      );
    });
  });

  describe('2. Direct Audio Lifecycle, Controls & Session Cleanup', () => {
    it('supports play, pause, resume, seek, volume, mute, and cleans up previous sessions on track switch', async () => {
      const createdAudios: FakeAudioElement[] = [];
      const direct = new DirectAudioAdapter({
        audioFactory: () => {
          const el = new FakeAudioElement();
          createdAudios.push(el);
          return el;
        },
      });
      const jamendo = new JamendoPlaybackAdapter({ directAudio: direct });

      const registry = new PlaybackRegistry();
      registry.register(jamendo);
      const manager = new PlaybackManager({ registry });

      const t1 = makeTrack({ id: 'jamendo:track:1', providerTrackId: '1' });
      const t2 = makeTrack({
        id: 'jamendo:track:2',
        providerTrackId: '2',
        streamUrl: 'https://mp3d.jamendo.com/?trackid=2',
      });

      await manager.playTrack(t1, [t1, t2]);
      assert.equal(manager.getSnapshot().status, 'playing');
      assert.equal(createdAudios.length, 1);

      await manager.pause();
      assert.equal(manager.getSnapshot().status, 'paused');

      await manager.resume();
      assert.equal(manager.getSnapshot().status, 'playing');

      await manager.seekTo(75);
      assert.equal(manager.getSnapshot().positionSec, 75);
      assert.equal(createdAudios[0].currentTime, 75);

      await manager.setVolume(0.4);
      assert.equal(createdAudios[0].volume, 0.4);

      await manager.toggleMute();
      assert.equal(createdAudios[0].muted, true);

      // Switching to next track must pause & release first audio session
      await manager.nextTrack();
      assert.equal(createdAudios.length, 2);
      assert.equal(createdAudios[0].src, '', 'Previous audio src must be cleared');
      assert.ok(createdAudios[0].pauseCalls >= 1, 'Previous audio session must be paused');
      assert.equal(manager.getSnapshot().currentTrack?.id, 'jamendo:track:2');
      assert.equal(manager.getSnapshot().status, 'playing');

      await manager.dispose();
    });

    it('classifies expired stream URLs, network errors, and browser autoplay blocks', async () => {
      let currentAudio: FakeAudioElement | null = null;
      const direct = new DirectAudioAdapter({
        audioFactory: () => {
          currentAudio = new FakeAudioElement();
          return currentAudio;
        },
      });
      const registry = new PlaybackRegistry();
      registry.register(new JamendoPlaybackAdapter({ directAudio: direct }));
      const manager = new PlaybackManager({ registry });

      const track = makeTrack();
      await manager.playTrack(track);

      // Network error (HTMLMediaElement code 2)
      currentAudio!.error = { code: 2 };
      currentAudio!.trigger('error');
      assert.equal(manager.getSnapshot().status, 'error');
      assert.equal(manager.getSnapshot().error?.code, 'NETWORK_ERROR');

      // Expired / unsupported media stream (HTMLMediaElement code 4)
      currentAudio!.error = { code: 4 };
      currentAudio!.trigger('error');
      assert.equal(manager.getSnapshot().error?.code, 'MEDIA_URL_EXPIRED');

      // Browser autoplay restriction
      const blockedDirect = new DirectAudioAdapter({
        audioFactory: () => {
          const el = new FakeAudioElement();
          const err = new Error('play() failed because user did not interact');
          err.name = 'NotAllowedError';
          el.playRejectWith = err;
          return el;
        },
      });
      const blockedRegistry = new PlaybackRegistry();
      blockedRegistry.register(new JamendoPlaybackAdapter({ directAudio: blockedDirect }));
      const blockedManager = new PlaybackManager({ registry: blockedRegistry });

      await blockedManager.playTrack(track);
      assert.equal(blockedManager.getSnapshot().error?.code, 'AUTOPLAY_BLOCKED');
      assert.equal(blockedManager.getSnapshot().error?.requiresUserGesture, true);

      await manager.dispose();
      await blockedManager.dispose();
    });
  });

  describe('3. Queue Operations, Track Completion, Repeat Modes & Shuffle', () => {
    it('manages add, play-next, remove, reorder, clear, and skips unavailable tracks', () => {
      const t1 = makeTrack({ id: 't1', title: 'Track 1' });
      const t2 = makeTrack({
        id: 't2',
        title: 'Unavailable Track',
        availabilityStatus: 'unavailable',
      });
      const t3 = makeTrack({ id: 't3', title: 'Track 3' });
      const t4 = makeTrack({ id: 't4', title: 'Track 4' });

      const q = new PlaybackQueue([t1, t2, t3], 0);
      q.addToQueue(t4);
      assert.equal(q.getTracks().length, 4);

      const tNext = makeTrack({ id: 'tNext', title: 'Play Next' });
      q.playNext(tNext);
      assert.equal(q.getTracks()[1].id, 'tNext');

      // Reorder tNext to index 3
      assert.equal(q.reorder(1, 3), true);
      assert.equal(q.getTracks()[3].id, 'tNext');

      // Next from index 0 should skip unavailable t2 at index 1 and land on t3 (index 2)
      const next = q.next({ skipUnavailable: true });
      assert.equal(next?.id, 't3');

      // Remove index 0 shifts currentIndex cleanly
      q.removeAt(0);
      assert.equal(q.getCurrentTrack()?.id, 't3');

      q.clear();
      assert.equal(q.getTracks().length, 0);
      assert.equal(q.getCurrentTrack(), null);
    });

    it('respects repeat-one, repeat-all, repeat-off on track completion and shuffle', async () => {
      let activeAudio: FakeAudioElement | null = null;
      const direct = new DirectAudioAdapter({
        audioFactory: () => {
          activeAudio = new FakeAudioElement();
          return activeAudio;
        },
      });
      const registry = new PlaybackRegistry();
      registry.register(new JamendoPlaybackAdapter({ directAudio: direct }));
      const manager = new PlaybackManager({ registry });

      const t1 = makeTrack({ id: 'j1', providerTrackId: '1' });
      const t2 = makeTrack({
        id: 'j2',
        providerTrackId: '2',
        streamUrl: 'https://mp3d.jamendo.com/?trackid=2',
      });

      await manager.playQueue([t1, t2], 0);
      manager.setRepeatMode('one');
      activeAudio!.currentTime = 199;
      activeAudio!.trigger('ended');
      // Wait microtask tick for async nextTrack
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(manager.getSnapshot().currentTrack?.id, 'j1');
      assert.equal(manager.getSnapshot().positionSec, 0);

      // Repeat off stops at end of last track
      manager.setRepeatMode('off');
      await manager.selectQueueIndex(1, true);
      activeAudio!.trigger('ended');
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(manager.getSnapshot().status, 'ended');

      // Shuffle toggle
      assert.equal(manager.toggleShuffle(), true);
      assert.equal(manager.getSnapshot().isShuffled, true);

      await manager.dispose();
    });
  });

  describe('4. Multi-Provider Adapters, Embeds, External-Only & Source Switching', () => {
    it('resolves Internet Archive direct audio or falls back to official Archive embed', async () => {
      const direct = new DirectAudioAdapter({
        audioFactory: () => new FakeAudioElement(),
      });
      const archiveDirect = new ArchivePlaybackAdapter({
        directAudio: direct,
        resolveTrack: async (id) => ({
          id: `archive:track:${id}`,
          providerId: 'archive',
          providerTrackId: id,
          title: 'Archive Jazz',
          artist: 'ProleteR',
          artistId: null,
          album: 'LP',
          albumId: null,
          artworkUrl: null,
          duration: 210,
          releaseDate: null,
          genre: null,
          sourceUrl: `https://archive.org/details/${id}`,
          playbackType: 'direct-audio',
          availability: 'available',
          explicit: false,
          metadata: {
            directAudioUrl: `https://archive.org/download/${id}/song.mp3`,
          },
        }),
      });

      const registry = new PlaybackRegistry();
      registry.register(archiveDirect);
      const manager = new PlaybackManager({ registry });

      const archiveTrack = makeTrack({
        id: 'archive:track:DWK123',
        providerId: 'internet-archive',
        providerTrackId: 'DWK123',
        streamUrl: null,
        sourceUrl: 'https://archive.org/details/DWK123',
      });

      await manager.playTrack(archiveTrack);
      assert.equal(manager.getSnapshot().status, 'playing');
      assert.equal(manager.getSnapshot().durationSec, 210);
      assert.equal(manager.getSnapshot().capabilities.canSeek, true);

      // Now test Archive official embed fallback when no MP3 exists
      const archiveEmbedOnly = new ArchivePlaybackAdapter({
        directAudio: direct,
        resolveTrack: async () => null,
      });
      const embedRegistry = new PlaybackRegistry();
      embedRegistry.register(archiveEmbedOnly);
      const embedManager = new PlaybackManager({ registry: embedRegistry });

      await embedManager.playTrack(archiveTrack);
      assert.equal(embedManager.getSnapshot().activeEmbed?.providerId, 'archive');
      assert.equal(embedManager.getSnapshot().capabilities.canSeek, false);

      await manager.dispose();
      await embedManager.dispose();
    });

    it('handles YouTube official embed, SoundCloud widget, external-only, unsupported providers, and alternate source switching', async () => {
      const yt = new YouTubePlaybackAdapter();
      const sc = new SoundCloudPlaybackAdapter();
      const direct = new DirectAudioAdapter({
        audioFactory: () => new FakeAudioElement(),
      });
      const jamendo = new JamendoPlaybackAdapter({ directAudio: direct });

      const registry = new PlaybackRegistry();
      registry.register(yt);
      registry.register(sc);
      registry.register(jamendo);

      const manager = new PlaybackManager({ registry });

      // YouTube embed (YouTube-only track with no non-YouTube direct audio alternates)
      const ytTrack = makeTrack({
        id: 'youtube:track:dQw4w9WgXcQ',
        providerId: 'youtube',
        providerTrackId: 'dQw4w9WgXcQ',
        playbackMethod: 'official-embed',
        streamUrl: null,
        sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      });

      await manager.playTrack(ytTrack);
      assert.equal(manager.getSnapshot().activeEmbed?.providerId, 'youtube');
      assert.equal(manager.getSnapshot().activeEmbed?.videoId, 'dQw4w9WgXcQ');
      // Before IFrame API bridge attaches, seek is honestly disabled
      assert.equal(manager.getSnapshot().capabilities.canSeek, false);

      // Owner-disabled embed error (150)
      yt.handlePlayerError(150);
      assert.equal(manager.getSnapshot().status, 'error');
      assert.equal(manager.getSnapshot().error?.code, 'UNAVAILABLE_TRACK');

      // Explicit alternate source switching from Jamendo direct-audio to SoundCloud widget
      const switchableTrack = makeTrack({
        id: 'jamendo:track:909',
        providerId: 'jamendo',
        providerTrackId: '909',
        streamUrl: 'https://mp3d.jamendo.com/?trackid=909',
        alternateSources: [
          {
            id: 'soundcloud:track:777',
            providerId: 'soundcloud',
            providerTrackId: '777',
            sourceUrl: 'https://soundcloud.com/artist/track-777',
            playbackType: 'official-embed',
            availability: 'available',
          },
        ],
      });
      await manager.playTrack(switchableTrack);
      assert.equal(manager.getSnapshot().status, 'playing');
      await manager.switchAlternateSource(switchableTrack.alternateSources![0]);
      assert.equal(manager.getSnapshot().activeEmbed?.providerId, 'soundcloud');

      // SoundCloud widget
      const scTrack = makeTrack({
        id: 'soundcloud:track:777',
        providerId: 'soundcloud',
        providerTrackId: '777',
        playbackMethod: 'official-embed',
        streamUrl: null,
        sourceUrl: 'https://soundcloud.com/artist/track-777',
      });
      await manager.playTrack(scTrack);
      assert.equal(manager.getSnapshot().activeEmbed?.providerId, 'soundcloud');

      // External-only track
      const externalTrack = makeTrack({
        id: 'ext:1',
        playbackMethod: 'external-link',
        sourceUrl: 'https://archive.org/details/ext-only',
      });
      await manager.playTrack(externalTrack);
      assert.equal(manager.getSnapshot().status, 'external');
      assert.equal(manager.getSnapshot().capabilities.canPlayPause, false);

      // Unsupported provider
      const emptyManager = new PlaybackManager({ registry: new PlaybackRegistry() });
      await emptyManager.playTrack(makeTrack());
      assert.equal(emptyManager.getSnapshot().status, 'error');
      assert.equal(emptyManager.getSnapshot().error?.code, 'UNSUPPORTED_PROVIDER');

      await manager.dispose();
      await emptyManager.dispose();
    });
  });
});
