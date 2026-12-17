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

export type OpenverseTrackResolver = (
  providerTrackId: string,
  signal?: AbortSignal,
) => Promise<UnifiedTrack | null>;

async function defaultOpenverseResolver(
  providerTrackId: string,
  signal?: AbortSignal,
): Promise<UnifiedTrack | null> {
  const res = await musicApiClient.getTrack('openverse', providerTrackId, signal);
  return res.supported ? res.item : null;
}

export interface OpenversePlaybackAdapterOptions {
  readonly directAudio?: DirectAudioAdapter;
  readonly resolveTrack?: OpenverseTrackResolver;
}

/**
 * Openverse Creative Commons audio playback adapter.
 * Validates upstream direct audio URLs against approved open-audio hosts.
 */
export class OpenversePlaybackAdapter implements PlaybackAdapter {
  public readonly id = 'openverse-playback';
  public readonly displayName = 'Openverse Audio';
  public readonly supportedModes: readonly ActivePlaybackMode[] = ['direct-audio'];

  private readonly directAudio: DirectAudioAdapter;
  private readonly resolveTrack: OpenverseTrackResolver;
  private readonly bus = new PlaybackEventBus<AdapterEvent>();

  private abortController: AbortController | null = null;
  private directUnsub: (() => void) | null = null;

  constructor(options: OpenversePlaybackAdapterOptions = {}) {
    this.directAudio =
      options.directAudio ??
      new DirectAudioAdapter({
        id: 'openverse-direct-audio',
        displayName: 'Openverse Direct Audio',
      });
    this.resolveTrack = options.resolveTrack ?? defaultOpenverseResolver;
  }

  canHandle(track: PlayableTrack): boolean {
    return track.providerId === 'openverse' && track.playbackMethod === 'direct-audio';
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
      track.providerTrackId ?? track.id.replace(/^openverse:track:/, '').trim();

    if (!streamUrl && trackId) {
      try {
        const resolved = await this.resolveTrack(trackId, controller.signal);
        if (controller.signal.aborted) return;
        if (resolved && typeof resolved.metadata.directAudioUrl === 'string') {
          streamUrl = resolved.metadata.directAudioUrl;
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
                : 'Unable to load audio metadata for this track.',
            providerId: 'openverse',
            retryable: true,
            externalUrl: track.sourceUrl,
          }),
        });
        return;
      }
    }

    if (controller.signal.aborted) return;

    const validated = validateAuthorizedDirectAudioUrl(streamUrl, 'openverse');
    if (!validated) {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'MEDIA_URL_INVALID',
          message:
            'This audio file cannot be streamed in-app. Open its external page to listen directly.',
          providerId: 'openverse',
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
