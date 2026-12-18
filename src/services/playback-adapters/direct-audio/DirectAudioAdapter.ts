import {
  classifyMediaElementError,
  createPlaybackError,
  isAutoplayBlockedError,
} from '../../playback/PlaybackError';
import { type AdapterEvent, PlaybackEventBus } from '../../playback/PlaybackEvents';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import {
  type ActivePlaybackMode,
  FULL_DIRECT_AUDIO_CAPABILITIES,
  type PlayableTrack,
  type PlaybackControlsCapability,
} from '../../playback/PlaybackState';
import { webAudioEqualizer } from '../../playback/WebAudioEqualizer';

/**
 * Minimal subset of HTMLAudioElement used by DirectAudioAdapter.
 * Allows deterministic unit testing without a full browser DOM.
 */
export interface AudioElementLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  volume: number;
  muted: boolean;
  preload: string;
  crossOrigin: string | null;
  readonly error: { readonly code: number } | null;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute?(name: string): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface DirectAudioAdapterOptions {
  readonly id?: string;
  readonly displayName?: string;
  readonly audioFactory?: () => AudioElementLike;
}

function defaultWebAudioFactory(): AudioElementLike {
  if (typeof Audio === 'undefined') {
    throw new Error('HTML5 Audio is unavailable in this runtime.');
  }
  const el = new Audio();
  el.preload = 'metadata';
  return el;
}

/**
 * Authorized Direct Audio playback adapter for Web (HTML5 Audio).
 * Guarantees single-track cleanup, buffering/error reporting, autoplay-block
 * handling, optional Web Audio equalizer attachment, seek, volume, and mute support.
 */
export class DirectAudioAdapter implements PlaybackAdapter {
  public readonly id: string;
  public readonly displayName: string;
  public readonly supportedModes: readonly ActivePlaybackMode[] = ['direct-audio'];

  private readonly audioFactory: () => AudioElementLike;
  private readonly bus = new PlaybackEventBus<AdapterEvent>();

  private audio: AudioElementLike | null = null;
  private cleanupListeners: (() => void) | null = null;
  private loadWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private currentTrack: PlayableTrack | null = null;
  private corsFallbackAttempted = false;

  constructor(options: DirectAudioAdapterOptions = {}) {
    this.id = options.id ?? 'direct-audio';
    this.displayName = options.displayName ?? 'HTML5 Direct Audio';
    this.audioFactory = options.audioFactory ?? defaultWebAudioFactory;
  }

  canHandle(track: PlayableTrack): boolean {
    return track.playbackMethod === 'direct-audio' && Boolean(track.streamUrl);
  }

  getCapabilities(): PlaybackControlsCapability {
    return FULL_DIRECT_AUDIO_CAPABILITIES;
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    return this.bus.subscribe(listener);
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    await this.stop();
    this.currentTrack = track;

    if (!track.streamUrl) {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'MEDIA_URL_INVALID',
          message: 'No authorized audio stream URL was supplied for this track.',
          providerId: track.providerId,
          retryable: false,
          externalUrl: track.sourceUrl,
        }),
      });
      return;
    }

    await this.loadValidatedUrl(track, track.streamUrl, options);
  }

  /**
   * Loads an already provider-validated direct audio URL into a clean audio session.
   */
  async loadValidatedUrl(
    track: PlayableTrack,
    validatedUrl: string,
    options: PlaybackLoadOptions,
  ): Promise<void> {
    await this.stop();
    this.currentTrack = track;
    this.corsFallbackAttempted = false;

    let audio: AudioElementLike;
    try {
      audio = this.audioFactory();
    } catch {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'UNSUPPORTED_PROVIDER',
          message: 'Direct HTML5 audio playback is not available in this environment.',
          providerId: track.providerId,
          retryable: false,
          externalUrl: track.sourceUrl,
        }),
      });
      return;
    }

    this.audio = audio;
    audio.volume = Math.min(Math.max(options.volume, 0), 1);
    audio.muted = options.isMuted;

    // Enable CORS mode only when EQ is active or playing local/blob URLs so Web Audio DSP can attach
    const isBlobOrLocal =
      validatedUrl.startsWith('blob:') || validatedUrl.startsWith('/');
    const eqEnabled = webAudioEqualizer.getSettings().enabled;
    if (eqEnabled && !isBlobOrLocal) {
      audio.crossOrigin = 'anonymous';
    }

    const clearWatchdog = () => {
      if (this.loadWatchdogTimer) {
        clearTimeout(this.loadWatchdogTimer);
        this.loadWatchdogTimer = null;
      }
    };

    const onLoadStart = () => this.bus.emit({ type: 'status', status: 'loading' });
    const onWaiting = () => this.bus.emit({ type: 'status', status: 'buffering' });
    const onPlaying = () => {
      clearWatchdog();
      this.bus.emit({ type: 'status', status: 'playing' });
    };
    const onCanPlay = () => {
      clearWatchdog();
    };
    const onPause = () => {
      clearWatchdog();
      // Avoid emitting paused after ended or after stop() cleared this.audio
      if (!this.audio) return;
      if (
        Number.isFinite(audio.duration) &&
        audio.duration > 0 &&
        audio.currentTime >= audio.duration - 0.1
      ) {
        return;
      }
      this.bus.emit({ type: 'status', status: 'paused' });
    };
    const onMetadata = () => {
      clearWatchdog();
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        this.bus.emit({ type: 'duration', durationSec: audio.duration });
      }
    };
    const onTimeUpdate = () => {
      clearWatchdog();
      const dur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : undefined;
      this.bus.emit({
        type: 'progress',
        positionSec: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        durationSec: dur,
      });
    };
    const onEnded = () => {
      clearWatchdog();
      this.bus.emit({ type: 'ended' });
    };
    const onError = () => {
      clearWatchdog();
      if (!this.audio) return;
      // If crossOrigin='anonymous' caused a load failure on a remote stream lacking CORS headers,
      // transparently fall back to direct non-CORS playback so listening is never interrupted.
      if (audio.crossOrigin === 'anonymous' && !this.corsFallbackAttempted) {
        this.corsFallbackAttempted = true;
        audio.crossOrigin = null;
        audio.removeAttribute?.('crossorigin');
        audio.src = validatedUrl;
        audio.load();
        if (options.autoPlay) {
          void audio.play().catch(() => {});
        }
        return;
      }
      const err = classifyMediaElementError(
        audio.error?.code,
        this.currentTrack?.providerId,
        this.currentTrack?.sourceUrl,
      );
      this.bus.emit({ type: 'error', error: err });
    };

    const bindings: readonly [string, () => void][] = [
      ['loadstart', onLoadStart],
      ['waiting', onWaiting],
      ['canplay', onCanPlay],
      ['playing', onPlaying],
      ['pause', onPause],
      ['loadedmetadata', onMetadata],
      ['durationchange', onMetadata],
      ['timeupdate', onTimeUpdate],
      ['ended', onEnded],
      ['error', onError],
    ];

    for (const [evt, fn] of bindings) {
      audio.addEventListener(evt, fn);
    }

    this.cleanupListeners = () => {
      clearWatchdog();
      for (const [evt, fn] of bindings) {
        audio.removeEventListener(evt, fn);
      }
    };

    audio.src = validatedUrl;
    audio.load();

    if (options.startPositionSec && options.startPositionSec > 0) {
      try {
        audio.currentTime = options.startPositionSec;
      } catch {
        // Ignore seek before metadata ready
      }
    }

    if (options.autoPlay) {
      this.loadWatchdogTimer = setTimeout(() => {
        this.loadWatchdogTimer = null;
        if (this.audio === audio) {
          this.bus.emit({
            type: 'error',
            error: createPlaybackError({
              code: 'NETWORK_ERROR',
              message: 'Audio stream timed out while loading. Trying next available source.',
              providerId: track.providerId,
              retryable: true,
              externalUrl: track.sourceUrl,
            }),
          });
        }
      }, 10_000);
      await this.play();
    } else {
      this.bus.emit({ type: 'status', status: 'paused' });
    }
  }

  async play(): Promise<void> {
    if (!this.audio) return;
    try {
      if (
        typeof HTMLAudioElement !== 'undefined' &&
        this.audio instanceof HTMLAudioElement &&
        webAudioEqualizer.getSettings().enabled &&
        (this.audio.crossOrigin === 'anonymous' ||
          this.audio.src.startsWith('blob:') ||
          this.audio.src.startsWith(window.location.origin))
      ) {
        webAudioEqualizer.attachAudioElement(this.audio);
      }
      await this.audio.play();
      this.bus.emit({ type: 'status', status: 'playing' });
    } catch (err) {
      if (isAutoplayBlockedError(err)) {
        this.bus.emit({
          type: 'error',
          error: createPlaybackError({
            code: 'AUTOPLAY_BLOCKED',
            message: 'Browser blocked automatic audio playback. Click Play to start listening.',
            providerId: this.currentTrack?.providerId,
            retryable: true,
            requiresUserGesture: true,
            externalUrl: this.currentTrack?.sourceUrl,
          }),
        });
        return;
      }

      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'NETWORK_ERROR',
          message: 'Unable to start audio stream. Check connectivity or try again.',
          providerId: this.currentTrack?.providerId,
          retryable: true,
          externalUrl: this.currentTrack?.sourceUrl,
        }),
      });
    }
  }

  async pause(): Promise<void> {
    if (!this.audio) return;
    this.audio.pause();
    this.bus.emit({ type: 'status', status: 'paused' });
  }

  async resume(): Promise<void> {
    await this.play();
  }

  async seek(seconds: number): Promise<void> {
    if (!this.audio) return;
    const dur =
      Number.isFinite(this.audio.duration) && this.audio.duration > 0
        ? this.audio.duration
        : seconds;
    const clamped = Math.min(Math.max(0, seconds), dur);
    this.audio.currentTime = clamped;
    this.bus.emit({ type: 'progress', positionSec: clamped });
  }

  async setVolume(volume: number): Promise<void> {
    if (!this.audio) return;
    this.audio.volume = Math.min(Math.max(volume, 0), 1);
  }

  async setMuted(muted: boolean): Promise<void> {
    if (!this.audio) return;
    this.audio.muted = muted;
  }

  async stop(): Promise<void> {
    if (this.cleanupListeners) {
      this.cleanupListeners();
      this.cleanupListeners = null;
    }
    if (this.audio) {
      const target = this.audio;
      this.audio = null;
      try {
        target.pause();
        target.removeAttribute?.('src');
        target.src = '';
        target.load();
      } catch {
        // Ignore teardown errors
      }
    }
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.bus.clear();
  }
}
