import { musicApiClient } from '../../music/client/MusicApiClient';
import type { UnifiedTrack } from '../../music/core/types';
import { validateAuthorizedDirectAudioUrl } from '../../playback/MediaUrlValidator';
import { createPlaybackError } from '../../playback/PlaybackError';
import { type AdapterEvent, PlaybackEventBus } from '../../playback/PlaybackEvents';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import {
  type ActivePlaybackMode,
  FULL_DIRECT_AUDIO_CAPABILITIES,
  type PlayableTrack,
  type PlaybackControlsCapability,
} from '../../playback/PlaybackState';
import { DirectAudioAdapter } from '../direct-audio/DirectAudioAdapter';

export type JamendoTrackResolver = (
  providerTrackId: string,
  signal?: AbortSignal,
) => Promise<UnifiedTrack | null>;

async function defaultJamendoResolver(
  providerTrackId: string,
  signal?: AbortSignal,
): Promise<UnifiedTrack | null> {
  const res = await musicApiClient.getTrack('jamendo', providerTrackId, signal);
  return res.supported ? res.item : null;
}

export interface JamendoPlaybackAdapterOptions {
  readonly directAudio?: DirectAudioAdapter;
  readonly resolveTrack?: JamendoTrackResolver;
}

/**
 * Jamendo Creative Commons direct audio playback adapter.
 * Validates all audio stream URLs strictly against official `*.jamendo.com` hosts.
 */
export class JamendoPlaybackAdapter implements PlaybackAdapter {
  public readonly id = 'jamendo-playback';
  public readonly displayName = 'Jamendo';
  public readonly supportedModes: readonly ActivePlaybackMode[] = ['direct-audio'];

  private readonly directAudio: DirectAudioAdapter;
  private readonly resolveTrack: JamendoTrackResolver;
  private readonly bus = new PlaybackEventBus<AdapterEvent>();

  private abortController: AbortController | null = null;
  private directUnsub: (() => void) | null = null;

  constructor(options: JamendoPlaybackAdapterOptions = {}) {
    this.directAudio =
      options.directAudio ??
      new DirectAudioAdapter({
        id: 'jamendo-direct-audio',
        displayName: 'Jamendo Direct Audio',
      });
    this.resolveTrack = options.resolveTrack ?? defaultJamendoResolver;
  }

  canHandle(track: PlayableTrack): boolean {
    return track.providerId === 'jamendo' && track.playbackMethod === 'direct-audio';
  }

  getCapabilities(): PlaybackControlsCapability {
    return {
      ...FULL_DIRECT_AUDIO_CAPABILITIES,
      modeLabel: 'Streaming Audio',
    };
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    return this.bus.subscribe(listener);
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    await this.stop();
    this.bus.emit({ type: 'status', status: 'loading' });

    const controller = new AbortController();
    this.abortController = controller;

    let streamUrl = track.streamUrl ?? null;
    const trackId =
      track.providerTrackId ?? track.id.replace(/^jamendo:track:/, '').trim();

    if (!streamUrl && trackId) {
      try {
        const resolved = await this.resolveTrack(trackId, controller.signal);
        if (controller.signal.aborted) return;
        if (resolved && typeof resolved.metadata.audioStreamUrl === 'string') {
          streamUrl = resolved.metadata.audioStreamUrl;
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        this.bus.emit({
          type: 'error',
          error: createPlaybackError({
            code: 'NETWORK_ERROR',
            message:
              err instanceof Error
                ? err.message
                : 'Unable to load audio stream for this track.',
            providerId: 'jamendo',
            retryable: true,
            externalUrl: track.sourceUrl,
          }),
        });
        return;
      }
    }

    if (controller.signal.aborted) return;

    const validated = validateAuthorizedDirectAudioUrl(streamUrl, 'jamendo');
    if (!validated) {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'MEDIA_URL_INVALID',
          message: 'Unable to load a playable audio stream for this track right now.',
          providerId: 'jamendo',
          retryable: false,
          externalUrl: track.sourceUrl,
        }),
      });
      return;
    }

    this.directUnsub = this.directAudio.subscribe((evt) => this.bus.emit(evt));
    await this.directAudio.loadValidatedUrl(track, validated, options);
  }

  async play(): Promise<void> {
    await this.directAudio.play();
  }

  async pause(): Promise<void> {
    await this.directAudio.pause();
  }

  async resume(): Promise<void> {
    await this.directAudio.resume();
  }

  async seek(seconds: number): Promise<void> {
    await this.directAudio.seek(seconds);
  }

  async setVolume(volume: number): Promise<void> {
    await this.directAudio.setVolume(volume);
  }

  async setMuted(muted: boolean): Promise<void> {
    await this.directAudio.setMuted(muted);
  }

  async stop(): Promise<void> {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.directUnsub) {
      this.directUnsub();
      this.directUnsub = null;
    }
    await this.directAudio.stop();
  }

  async dispose(): Promise<void> {
    await this.stop();
    await this.directAudio.dispose();
    this.bus.clear();
  }
}
