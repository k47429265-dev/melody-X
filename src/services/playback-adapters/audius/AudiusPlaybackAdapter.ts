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

export type AudiusTrackResolver = (
  providerTrackId: string,
  signal?: AbortSignal,
) => Promise<UnifiedTrack | null>;

async function defaultAudiusResolver(
  providerTrackId: string,
  signal?: AbortSignal,
): Promise<UnifiedTrack | null> {
  const res = await musicApiClient.getTrack('audius', providerTrackId, signal);
  return res.supported ? res.item : null;
}

export interface AudiusPlaybackAdapterOptions {
  readonly directAudio?: DirectAudioAdapter;
  readonly resolveTrack?: AudiusTrackResolver;
}

/**
 * Audius authorized direct audio playback adapter.
 * Validates stream endpoints strictly against `*.audius.co` and respects gated track restrictions.
 */
export class AudiusPlaybackAdapter implements PlaybackAdapter {
  public readonly id = 'audius-playback';
  public readonly displayName = 'Audius';
  public readonly supportedModes: readonly ActivePlaybackMode[] = ['direct-audio'];

  private readonly directAudio: DirectAudioAdapter;
  private readonly resolveTrack: AudiusTrackResolver;
  private readonly bus = new PlaybackEventBus<AdapterEvent>();

  private abortController: AbortController | null = null;
  private directUnsub: (() => void) | null = null;

  constructor(options: AudiusPlaybackAdapterOptions = {}) {
    this.directAudio =
      options.directAudio ??
      new DirectAudioAdapter({
        id: 'audius-direct-audio',
        displayName: 'Audius Direct Audio',
      });
    this.resolveTrack = options.resolveTrack ?? defaultAudiusResolver;
  }

  canHandle(track: PlayableTrack): boolean {
    return track.providerId === 'audius' && track.playbackMethod === 'direct-audio';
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
      track.providerTrackId ?? track.id.replace(/^audius:track:/, '').trim();

    if (!streamUrl && trackId) {
      try {
        const resolved = await this.resolveTrack(trackId, controller.signal);
        if (controller.signal.aborted) return;
        if (resolved?.availability === 'requires-auth') {
          this.bus.emit({
            type: 'error',
            error: createPlaybackError({
              code: 'UNAVAILABLE_TRACK',
              message:
                'This track is access-restricted and requires listening on its external page.',
              providerId: 'audius',
              retryable: false,
              externalUrl: resolved.sourceUrl ?? track.sourceUrl,
            }),
          });
          return;
        }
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
                : 'Unable to load audio stream for this track.',
            providerId: 'audius',
            retryable: true,
            externalUrl: track.sourceUrl,
          }),
        });
        return;
      }
    }

    if (controller.signal.aborted) return;

    const validated = validateAuthorizedDirectAudioUrl(streamUrl, 'audius');
    if (!validated) {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'MEDIA_URL_INVALID',
          message: 'Unable to load a playable audio stream for this track right now.',
          providerId: 'audius',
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
