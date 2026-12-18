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
  getPlayerState?: () => number;
}

const YOUTUBE_EMBED_UNBOUND_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: true,
  canPrevious: true,
  modeLabel: 'YouTube Fallback',
  limitationNote:
    'Connecting to the official YouTube fallback player because no direct-audio stream was available.',
};

const YOUTUBE_EMBED_BOUND_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: true,
  canSeek: true,
  canSetVolume: true,
  canMute: true,
  canNext: true,
  canPrevious: true,
  modeLabel: 'YouTube Fallback',
  limitationNote:
    'Playing via the official YouTube fallback embed because no direct-audio stream was available.',
};

const YOUTUBE_READY_TIMEOUT_MS = 12_000;
const YOUTUBE_AUTOPLAY_CONFIRM_MS = 1_800;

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
  private readyWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private autoplayGuardTimer: ReturnType<typeof setTimeout> | null = null;
  private currentTrack: PlayableTrack | null = null;
  private desiredOptions: PlaybackLoadOptions | null = null;
  private hasObservedPlaybackStart = false;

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
    this.clearReadyWatchdog();
    this.clearAutoplayGuard();
    this.bridge = bridge;
    this.bus.emit({
      type: 'capabilities',
      capabilities: YOUTUBE_EMBED_BOUND_CAPABILITIES,
    });

    try {
      const initialDuration = bridge.getDuration();
      if (Number.isFinite(initialDuration) && initialDuration > 0) {
        this.bus.emit({ type: 'duration', durationSec: initialDuration });
      }
    } catch {
      // Ignore bridge timing error
    }

    if (this.desiredOptions) {
      try {
        bridge.setVolume(Math.round(this.desiredOptions.volume * 100));
        if (this.desiredOptions.isMuted) {
          bridge.mute();
        } else {
          bridge.unMute();
        }
        if (
          typeof this.desiredOptions.startPositionSec === 'number' &&
          this.desiredOptions.startPositionSec > 0
        ) {
          bridge.seekTo(this.desiredOptions.startPositionSec, true);
        }
      } catch {
        // Ignore bridge initialization timing errors
      }
    }

    let currentState = -1;
    try {
      if (typeof bridge.getPlayerState === 'function') {
        currentState = bridge.getPlayerState();
      }
    } catch {
      currentState = -1;
    }

    if (currentState === 1) {
      this.hasObservedPlaybackStart = true;
      this.bus.emit({ type: 'status', status: 'playing' });
    } else if (this.desiredOptions?.autoPlay) {
      try {
        bridge.playVideo();
      } catch {
        // Autoplay guard below will transition cleanly to paused if blocked
      }

      // If the browser blocks autoplay in an iframe, exit "loading" cleanly into "paused"
      // rather than leaving the player bar stuck spinning or falsely marking it as playing.
      this.autoplayGuardTimer = setTimeout(() => {
        this.autoplayGuardTimer = null;
        if (!this.bridge || this.hasObservedPlaybackStart) return;
        let polledState = -1;
        try {
          if (typeof this.bridge.getPlayerState === 'function') {
            polledState = this.bridge.getPlayerState();
          }
        } catch {
          polledState = -1;
        }
        if (polledState === 1) {
          this.hasObservedPlaybackStart = true;
          this.bus.emit({ type: 'status', status: 'playing' });
        } else if (polledState !== 3) {
          this.bus.emit({ type: 'status', status: 'paused' });
        }
      }, YOUTUBE_AUTOPLAY_CONFIRM_MS);
    } else {
      this.bus.emit({ type: 'status', status: 'paused' });
    }

    this.startProgressPolling();
  }

  detachBridge(): void {
    this.stopProgressPolling();
    this.clearAutoplayGuard();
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
        this.clearAutoplayGuard();
        this.bus.emit({ type: 'ended' });
        break;
      case 1:
        this.clearReadyWatchdog();
        this.clearAutoplayGuard();
        this.hasObservedPlaybackStart = true;
        this.emitLatestDuration();
        this.bus.emit({ type: 'status', status: 'playing' });
        break;
      case 2:
        this.clearAutoplayGuard();
        this.bus.emit({ type: 'status', status: 'paused' });
        break;
      case 3:
        this.clearAutoplayGuard();
        this.bus.emit({ type: 'status', status: 'buffering' });
        break;
      case 5:
        this.clearReadyWatchdog();
        this.clearAutoplayGuard();
        this.emitLatestDuration();
        this.bus.emit({ type: 'status', status: 'paused' });
        break;
    }
  }

  handlePlayerError(ytErrorCode: number): void {
    this.clearAllTimers();
    this.stopProgressPolling();
    const isRestricted =
      ytErrorCode === 100 || ytErrorCode === 101 || ytErrorCode === 150;
    this.bus.emit({
      type: 'error',
      error: createPlaybackError({
        code: isRestricted ? 'UNAVAILABLE_TRACK' : 'EMBED_ERROR',
        message: isRestricted
          ? 'Embedded playback is not permitted for this YouTube video. Trying another available source or open externally.'
          : 'Unable to play this YouTube video in the embedded player right now.',
        providerId: 'youtube',
        retryable: !isRestricted,
        externalUrl: this.currentTrack?.sourceUrl,
      }),
    });
  }

  handleApiLoadFailure(message?: string): void {
    this.clearAllTimers();
    this.stopProgressPolling();
    this.bus.emit({
      type: 'error',
      error: createPlaybackError({
        code: 'EMBED_ERROR',
        message:
          message ||
          'Unable to load the YouTube embedded player. Try another source or retry.',
        providerId: 'youtube',
        retryable: true,
        externalUrl: this.currentTrack?.sourceUrl,
      }),
    });
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    await this.stop();
    this.currentTrack = track;
    this.desiredOptions = { ...options };
    this.hasObservedPlaybackStart = false;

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
          message: 'Unable to verify a playable YouTube embed for this track.',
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

    this.readyWatchdogTimer = setTimeout(() => {
      this.readyWatchdogTimer = null;
      if (!this.bridge && this.currentTrack?.id === track.id) {
        this.handleApiLoadFailure(
          'YouTube player did not respond in time. Try another available source or retry.',
        );
      }
    }, YOUTUBE_READY_TIMEOUT_MS);
  }

  async play(): Promise<void> {
    if (this.desiredOptions) {
      this.desiredOptions = { ...this.desiredOptions, autoPlay: true };
    }
    this.bridge?.playVideo();
  }

  async pause(): Promise<void> {
    this.clearAutoplayGuard();
    if (this.desiredOptions) {
      this.desiredOptions = { ...this.desiredOptions, autoPlay: false };
    }
    this.bridge?.pauseVideo();
  }

  async resume(): Promise<void> {
    if (this.desiredOptions) {
      this.desiredOptions = { ...this.desiredOptions, autoPlay: true };
    }
    this.bridge?.playVideo();
  }

  async seek(seconds: number): Promise<void> {
    if (this.desiredOptions) {
      this.desiredOptions = { ...this.desiredOptions, startPositionSec: seconds };
    }
    this.bridge?.seekTo(seconds, true);
    this.bus.emit({ type: 'progress', positionSec: seconds });
  }

  async setVolume(volume: number): Promise<void> {
    const clamped = Math.min(Math.max(volume, 0), 1);
    if (this.desiredOptions) {
      this.desiredOptions = { ...this.desiredOptions, volume: clamped };
    }
    this.bridge?.setVolume(Math.round(clamped * 100));
  }

  async setMuted(muted: boolean): Promise<void> {
    if (this.desiredOptions) {
      this.desiredOptions = { ...this.desiredOptions, isMuted: muted };
    }
    if (!this.bridge) return;
    if (muted) {
      this.bridge.mute();
    } else {
      this.bridge.unMute();
    }
  }

  async stop(): Promise<void> {
    this.clearAllTimers();
    this.stopProgressPolling();
    try {
      this.bridge?.pauseVideo();
    } catch {
      // Ignore bridge teardown errors
    }
    this.bridge = null;
    this.currentTrack = null;
    this.desiredOptions = null;
    this.hasObservedPlaybackStart = false;
    this.bus.emit({ type: 'embed', embed: null });
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.bus.clear();
  }

  private emitLatestDuration(): void {
    if (!this.bridge) return;
    try {
      const dur = this.bridge.getDuration();
      if (Number.isFinite(dur) && dur > 0) {
        this.bus.emit({ type: 'duration', durationSec: dur });
      }
    } catch {
      // Ignore transient getDuration errors
    }
  }

  private clearReadyWatchdog(): void {
    if (this.readyWatchdogTimer) {
      clearTimeout(this.readyWatchdogTimer);
      this.readyWatchdogTimer = null;
    }
  }

  private clearAutoplayGuard(): void {
    if (this.autoplayGuardTimer) {
      clearTimeout(this.autoplayGuardTimer);
      this.autoplayGuardTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearReadyWatchdog();
    this.clearAutoplayGuard();
  }

  private startProgressPolling(): void {
    this.stopProgressPolling();
    this.pollTimer = setInterval(() => {
      if (!this.bridge) return;
      try {
        const pos = this.bridge.getCurrentTime();
        const dur = this.bridge.getDuration();
        if (Number.isFinite(pos) && pos >= 0) {
          this.bus.emit({
            type: 'progress',
            positionSec: pos,
            durationSec: Number.isFinite(dur) && dur > 0 ? dur : undefined,
          });
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 400);
  }

  private stopProgressPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
