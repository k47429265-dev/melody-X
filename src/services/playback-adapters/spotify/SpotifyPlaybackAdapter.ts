import { musicApiClient } from '../../music/client/MusicApiClient';
import {
  buildOfficialSpotifyEmbedUrl,
  extractValidSpotifyTrackId,
} from '../../playback/MediaUrlValidator';
import { createPlaybackError } from '../../playback/PlaybackError';
import { type AdapterEvent, PlaybackEventBus } from '../../playback/PlaybackEvents';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import {
  type ActivePlaybackMode,
  FULL_DIRECT_AUDIO_CAPABILITIES,
  type PlayableTrack,
  type PlaybackControlsCapability,
} from '../../playback/PlaybackState';

interface SpotifySdkPlayerInstance {
  addListener(event: string, cb: (payload: unknown) => void): void;
  removeListener(event: string, cb?: (payload: unknown) => void): void;
  connect(): Promise<boolean>;
  disconnect(): void;
  togglePlay(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
}

interface SpotifyPlaybackStatePayload {
  paused?: boolean;
  position?: number;
  duration?: number;
  track_window?: {
    current_track?: {
      id?: string | null;
      duration_ms?: number;
    };
  };
}

declare global {
  interface Window {
    Spotify?: {
      Player?: new (options: {
        name: string;
        getOAuthToken: (cb: (token: string) => void) => void;
        volume?: number;
      }) => SpotifySdkPlayerInstance;
    };
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

const SPOTIFY_SDK_SCRIPT_SRC = 'https://sdk.scdn.co/spotify-player.js';
const SPOTIFY_SDK_TIMEOUT_MS = 10_000;

let sdkLoadPromise: Promise<void> | null = null;

function loadSpotifyWebPlaybackSdk(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Spotify Web Playback SDK requires a browser.'));
  }
  if (window.Spotify?.Player) return Promise.resolve();
  if (sdkLoadPromise) return sdkLoadPromise;

  sdkLoadPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finishOk = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const finishErr = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sdkLoadPromise = null;
      reject(new Error(message));
    };

    const timer = setTimeout(() => {
      finishErr('Timed out loading Spotify Web Playback SDK.');
    }, SPOTIFY_SDK_TIMEOUT_MS);

    const previousReady = window.onSpotifyWebPlaybackSDKReady;
    window.onSpotifyWebPlaybackSDKReady = () => {
      previousReady?.();
      finishOk();
    };

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${SPOTIFY_SDK_SCRIPT_SRC}"]`,
    );
    if (existing) {
      if (window.Spotify?.Player) {
        finishOk();
        return;
      }
      existing.addEventListener('error', () =>
        finishErr('Failed to load Spotify Web Playback SDK script.'),
      );
      return;
    }

    const script = document.createElement('script');
    script.src = SPOTIFY_SDK_SCRIPT_SRC;
    script.async = true;
    script.addEventListener('error', () =>
      finishErr('Failed to load Spotify Web Playback SDK script.'),
    );
    document.head.appendChild(script);
  });

  return sdkLoadPromise;
}

const SPOTIFY_SDK_CAPABILITIES: PlaybackControlsCapability = {
  ...FULL_DIRECT_AUDIO_CAPABILITIES,
  modeLabel: 'Spotify Web Playback',
};

const SPOTIFY_EMBED_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Spotify Official Embed',
  limitationNote:
    'Connect Spotify Premium in Sources for full interactive Web Playback controls, or use the official Spotify player controls directly.',
};

/**
 * Official Spotify playback adapter:
 * 1. Uses Spotify Web Playback SDK (`https://sdk.scdn.co/spotify-player.js`) for full
 *    interactive playback when connected with a Spotify Premium session.
 * 2. Falls back cleanly to the official Spotify Embed (`open.spotify.com/embed/track/{id}`)
 *    when not connected or on a non-Premium account (never using 30s preview clips).
 */
export class SpotifyPlaybackAdapter implements PlaybackAdapter {
  public readonly id = 'spotify-playback';
  public readonly displayName = 'Spotify Official Player';
  public readonly supportedModes: readonly ActivePlaybackMode[] = [
    'official-embed',
    'direct-audio',
  ];

  private readonly bus = new PlaybackEventBus<AdapterEvent>();
  private player: SpotifySdkPlayerInstance | null = null;
  private deviceId: string | null = null;
  private currentLoadToken = 0;
  private usingEmbed = false;
  private isPaused = true;
  private lastKnownPositionSec = 0;
  private lastVolume = 0.78;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  canHandle(track: PlayableTrack): boolean {
    return track.providerId === 'spotify';
  }

  getCapabilities(): PlaybackControlsCapability {
    return this.usingEmbed ? SPOTIFY_EMBED_CAPABILITIES : SPOTIFY_SDK_CAPABILITIES;
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    return this.bus.subscribe(listener);
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    await this.stop();
    const loadToken = ++this.currentLoadToken;
    this.lastVolume = options.isMuted ? 0 : options.volume;
    this.lastKnownPositionSec = options.startPositionSec ?? 0;

    const spotifyTrackId = extractValidSpotifyTrackId(
      track.spotifyTrackId ?? track.providerTrackId ?? track.id,
      track.sourceUrl,
      track.embedUrl,
    );
    const embedUrl = spotifyTrackId ? buildOfficialSpotifyEmbedUrl(spotifyTrackId) : null;

    if (!spotifyTrackId || !embedUrl) {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'MEDIA_URL_INVALID',
          message: 'Unable to validate a Spotify track ID for playback.',
          providerId: 'spotify',
          retryable: false,
          externalUrl: track.sourceUrl,
        }),
      });
      return;
    }

    this.bus.emit({ type: 'status', status: 'loading' });

    try {
      const sdkTokenResult = await musicApiClient.getSpotifySdkToken();
      if (loadToken !== this.currentLoadToken) return;

      if (sdkTokenResult?.accessToken && sdkTokenResult.isPremium) {
        const deviceId = await this.ensureSdkPlayerReady(options.volume, options.isMuted);
        if (loadToken !== this.currentLoadToken) return;

        await musicApiClient.playSpotifyTrack({
          deviceId,
          trackUri: `spotify:track:${spotifyTrackId}`,
          positionMs: Math.round((options.startPositionSec ?? 0) * 1000),
        });
        if (loadToken !== this.currentLoadToken) return;

        this.usingEmbed = false;
        this.isPaused = false;
        this.bus.emit({ type: 'embed', embed: null });
        this.bus.emit({ type: 'capabilities', capabilities: SPOTIFY_SDK_CAPABILITIES });
        this.bus.emit({ type: 'status', status: 'playing' });
        this.startProgressPolling();
        return;
      }
    } catch {
      if (loadToken !== this.currentLoadToken) return;
      // Gracefully fall through to the official Spotify Embed when SDK session or device fails
    }

    this.usingEmbed = true;
    this.isPaused = true;
    this.bus.emit({
      type: 'capabilities',
      capabilities: SPOTIFY_EMBED_CAPABILITIES,
    });
    this.bus.emit({
      type: 'embed',
      embed: {
        providerId: 'spotify',
        embedUrl,
        spotifyTrackId,
        trackTitle: track.title,
        sourceUrl: track.sourceUrl,
      },
    });
    this.bus.emit({ type: 'status', status: 'paused' });
  }

  async play(): Promise<void> {
    if (this.usingEmbed || !this.player) return;
    await this.player.resume();
    this.isPaused = false;
    this.bus.emit({ type: 'status', status: 'playing' });
  }

  async pause(): Promise<void> {
    if (this.usingEmbed || !this.player) return;
    await this.player.pause();
    this.isPaused = true;
    this.bus.emit({ type: 'status', status: 'paused' });
  }

  async resume(): Promise<void> {
    await this.play();
  }

  async seek(seconds: number): Promise<void> {
    if (this.usingEmbed || !this.player) return;
    const targetMs = Math.max(0, Math.round(seconds * 1000));
    await this.player.seek(targetMs);
    this.lastKnownPositionSec = targetMs / 1000;
    this.bus.emit({ type: 'progress', positionSec: this.lastKnownPositionSec });
  }

  async setVolume(volume: number): Promise<void> {
    const clamped = Math.min(Math.max(volume, 0), 1);
    this.lastVolume = clamped;
    if (this.usingEmbed || !this.player) return;
    await this.player.setVolume(clamped);
  }

  async setMuted(muted: boolean): Promise<void> {
    if (this.usingEmbed || !this.player) return;
    await this.player.setVolume(muted ? 0 : this.lastVolume);
  }

  async stop(): Promise<void> {
    this.currentLoadToken += 1;
    this.stopProgressPolling();
    if (this.player) {
      try {
        await this.player.pause();
      } catch {
        // Ignore transient pause failure
      }
    }
    this.usingEmbed = false;
    this.isPaused = true;
    this.lastKnownPositionSec = 0;
    this.bus.emit({ type: 'embed', embed: null });
  }

  async dispose(): Promise<void> {
    await this.stop();
    if (this.player) {
      try {
        this.player.disconnect();
      } catch {
        // Ignore disconnect error
      }
      this.player = null;
      this.deviceId = null;
    }
    this.bus.clear();
  }

  private async ensureSdkPlayerReady(volume: number, isMuted: boolean): Promise<string> {
    if (this.player && this.deviceId) {
      return this.deviceId;
    }

    await loadSpotifyWebPlaybackSdk();
    if (!window.Spotify?.Player) {
      throw new Error('Spotify Web Playback SDK unavailable.');
    }

    return new Promise<string>((resolve, reject) => {
      const player = new window.Spotify!.Player!({
        name: 'Melody X Web Player',
        getOAuthToken: (cb) => {
          musicApiClient
            .getSpotifySdkToken()
            .then((tok) => {
              if (tok?.accessToken) cb(tok.accessToken);
            })
            .catch(() => {});
        },
        volume: isMuted ? 0 : Math.min(Math.max(volume, 0), 1),
      });

      const timer = setTimeout(() => {
        reject(new Error('Timed out waiting for Spotify Web Playback device.'));
      }, SPOTIFY_SDK_TIMEOUT_MS);

      player.addListener('ready', (payload) => {
        clearTimeout(timer);
        const deviceId = (payload as { device_id?: string })?.device_id;
        if (!deviceId) {
          reject(new Error('Spotify SDK did not return a device_id.'));
          return;
        }
        this.player = player;
        this.deviceId = deviceId;
        resolve(deviceId);
      });

      const onSdkError = (payload: unknown) => {
        clearTimeout(timer);
        const message =
          (payload as { message?: string })?.message ||
          'Spotify Web Playback initialization failed.';
        reject(new Error(message));
      };
      player.addListener('initialization_error', onSdkError);
      player.addListener('authentication_error', onSdkError);
      player.addListener('account_error', onSdkError);

      player.addListener('player_state_changed', (rawState) => {
        const state = rawState as SpotifyPlaybackStatePayload | null;
        if (!state) return;

        const durationSec =
          typeof state.duration === 'number' && state.duration > 0
            ? state.duration / 1000
            : undefined;
        const posSec =
          typeof state.position === 'number' && state.position >= 0
            ? state.position / 1000
            : undefined;

        const wasPlaying = !this.isPaused;
        const nowPaused = Boolean(state.paused);
        this.isPaused = nowPaused;

        if (durationSec !== undefined) {
          this.bus.emit({ type: 'duration', durationSec });
        }
        if (posSec !== undefined) {
          if (
            wasPlaying &&
            nowPaused &&
            posSec === 0 &&
            this.lastKnownPositionSec > 2
          ) {
            this.lastKnownPositionSec = 0;
            this.bus.emit({ type: 'ended' });
            return;
          }
          this.lastKnownPositionSec = posSec;
          this.bus.emit({
            type: 'progress',
            positionSec: posSec,
            durationSec,
          });
        }

        this.bus.emit({
          type: 'status',
          status: nowPaused ? 'paused' : 'playing',
        });
      });

      player.connect().then((connected) => {
        if (!connected) {
          clearTimeout(timer);
          reject(new Error('Spotify Web Playback SDK rejected connection.'));
        }
      });
    });
  }

  private startProgressPolling(): void {
    this.stopProgressPolling();
    this.pollTimer = setInterval(() => {
      if (this.usingEmbed || this.isPaused) return;
      this.lastKnownPositionSec += 0.5;
      this.bus.emit({
        type: 'progress',
        positionSec: this.lastKnownPositionSec,
      });
    }, 500);
  }

  private stopProgressPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
