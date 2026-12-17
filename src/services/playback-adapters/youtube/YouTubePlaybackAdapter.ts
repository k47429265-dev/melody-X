import {
  buildOfficialYouTubeEmbedUrl,
  extractValidYouTubeVideoId,
} from '../../playback/MediaUrlValidator';
import { createPlaybackError } from '../../playback/PlaybackError';
import { type AdapterEvent, PlaybackEventBus } from '../../playback/PlaybackEvents';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import {
  type ActivePlaybackMode,
  type PlayableTrack,
  type PlaybackControlsCapability,
} from '../../playback/PlaybackState';

export interface YouTubePlayerBridge {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(volume0To100: number): void;
  mute(): void;
  unMute(): void;
  getCurrentTime(): number;
  getDuration(): number;
}

const YOUTUBE_EMBED_UNBOUND_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Embedded Player',
  limitationNote:
    'Playback uses an embedded player. Controls become active once the player finishes loading.',
};

const YOUTUBE_EMBED_BOUND_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: true,
  canSeek: true,
  canSetVolume: true,
  canMute: true,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Embedded Player',
  limitationNote:
    'Playback is delivered via an embedded media player. Regional and licensing policies apply.',
};

/**
 * Official YouTube Embedded Playback Adapter.
 * Strictly mounts YouTube's official iframe embed (zero audio extraction,
 * zero ad/restriction circumvention).
 */
export class YouTubePlaybackAdapter implements PlaybackAdapter {
  public readonly id = 'youtube-embed-playback';
  public readonly displayName = 'YouTube Official Embed';
  public readonly supportedModes: readonly ActivePlaybackMode[] = ['official-embed'];

  private readonly bus = new PlaybackEventBus<AdapterEvent>();
  private bridge: YouTubePlayerBridge | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private currentTrack: PlayableTrack | null = null;
  private desiredOptions: PlaybackLoadOptions | null = null;

  canHandle(track: PlayableTrack): boolean {
    return track.providerId === 'youtube' && track.playbackMethod === 'official-embed';
  }

  getCapabilities(): PlaybackControlsCapability {
    return this.bridge
      ? YOUTUBE_EMBED_BOUND_CAPABILITIES
      : YOUTUBE_EMBED_UNBOUND_CAPABILITIES;
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    return this.bus.subscribe(listener);
  }

  /**
   * Called by EmbeddedPlayerHost when YouTube's official YT.Player finishes initializing.
   */
  attachBridge(bridge: YouTubePlayerBridge): void {
    this.bridge = bridge;
    this.bus.emit({
      type: 'capabilities',
      capabilities: YOUTUBE_EMBED_BOUND_CAPABILITIES,
    });

    if (this.desiredOptions) {
      try {
        bridge.setVolume(Math.round(this.desiredOptions.volume * 100));
        if (this.desiredOptions.isMuted) {
          bridge.mute();
        } else {
          bridge.unMute();
        }
        if (this.desiredOptions.autoPlay) {
          bridge.playVideo();
        }
      } catch {
        // Ignore bridge initialization timing errors
      }
    }

    this.startProgressPolling();
  }

  detachBridge(): void {
    this.stopProgressPolling();
    this.bridge = null;
    this.bus.emit({
      type: 'capabilities',
      capabilities: YOUTUBE_EMBED_UNBOUND_CAPABILITIES,
    });
  }

  /**
   * Handles official YT.PlayerState codes from EmbeddedPlayerHost.
   * -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
   */
  handlePlayerStateChange(ytState: number): void {
    switch (ytState) {
      case 0:
        this.bus.emit({ type: 'ended' });
        break;
      case 1:
        this.bus.emit({ type: 'status', status: 'playing' });
        break;
      case 2:
        this.bus.emit({ type: 'status', status: 'paused' });
        break;
      case 3:
        this.bus.emit({ type: 'status', status: 'buffering' });
        break;
    }
  }

  handlePlayerError(ytErrorCode: number): void {
    const isRestricted = ytErrorCode === 101 || ytErrorCode === 150;
    this.bus.emit({
      type: 'error',
      error: createPlaybackError({
        code: isRestricted ? 'UNAVAILABLE_TRACK' : 'EMBED_ERROR',
        message: isRestricted
          ? 'Embedded playback is not permitted for this track. You can open it on its external page.'
          : 'Unable to play this track in the embedded player right now.',
        providerId: 'youtube',
        retryable: !isRestricted,
        externalUrl: this.currentTrack?.sourceUrl,
      }),
    });
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    await this.stop();
    this.currentTrack = track;
    this.desiredOptions = options;

    const videoId = extractValidYouTubeVideoId(
      track.providerTrackId ?? track.id,
      track.sourceUrl,
      track.embedUrl,
    );
    const embedUrl = videoId ? buildOfficialYouTubeEmbedUrl(videoId) : null;

    if (!videoId || !embedUrl) {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'MEDIA_URL_INVALID',
          message: 'Unable to verify a playable media stream for this track.',
          providerId: 'youtube',
          retryable: false,
          externalUrl: track.sourceUrl,
        }),
      });
      return;
    }

    this.bus.emit({
      type: 'capabilities',
      capabilities: YOUTUBE_EMBED_UNBOUND_CAPABILITIES,
    });
    this.bus.emit({
      type: 'embed',
      embed: {
        providerId: 'youtube',
        embedUrl,
        videoId,
        trackTitle: track.title,
        sourceUrl: track.sourceUrl,
      },
    });
    this.bus.emit({ type: 'status', status: 'loading' });
  }

  async play(): Promise<void> {
    this.bridge?.playVideo();
  }

  async pause(): Promise<void> {
    this.bridge?.pauseVideo();
  }

  async resume(): Promise<void> {
    this.bridge?.playVideo();
  }

  async seek(seconds: number): Promise<void> {
    this.bridge?.seekTo(seconds, true);
    this.bus.emit({ type: 'progress', positionSec: seconds });
  }

  async setVolume(volume: number): Promise<void> {
    this.bridge?.setVolume(Math.round(Math.min(Math.max(volume, 0), 1) * 100));
  }

  async setMuted(muted: boolean): Promise<void> {
    if (!this.bridge) return;
    if (muted) {
      this.bridge.mute();
    } else {
      this.bridge.unMute();
    }
  }

  async stop(): Promise<void> {
    this.stopProgressPolling();
    try {
      this.bridge?.pauseVideo();
    } catch {
      // Ignore bridge teardown errors
    }
    this.bridge = null;
    this.desiredOptions = null;
    this.bus.emit({ type: 'embed', embed: null });
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.bus.clear();
  }

  private startProgressPolling(): void {
    this.stopProgressPolling();
    this.pollTimer = setInterval(() => {
      if (!this.bridge) return;
      try {
        const pos = this.bridge.getCurrentTime();
        const dur = this.bridge.getDuration();
        if (Number.isFinite(pos)) {
          this.bus.emit({
            type: 'progress',
            positionSec: pos,
            durationSec: Number.isFinite(dur) && dur > 0 ? dur : undefined,
          });
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 500);
  }

  private stopProgressPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
