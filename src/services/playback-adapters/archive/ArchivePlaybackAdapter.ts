import { musicApiClient } from '../../music/client/MusicApiClient';
import type { UnifiedTrack } from '../../music/core/types';
import {
  buildOfficialArchiveEmbedUrl,
  validateAuthorizedDirectAudioUrl,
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
import { DirectAudioAdapter } from '../direct-audio/DirectAudioAdapter';

export type ArchiveTrackResolver = (
  providerTrackId: string,
  signal?: AbortSignal,
) => Promise<UnifiedTrack | null>;

const ARCHIVE_EMBED_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Embedded Player',
  limitationNote:
    'This recording is playing through an embedded media player. Use the embedded controls inside the expanded player.',
};

async function defaultArchiveResolver(
  providerTrackId: string,
  signal?: AbortSignal,
): Promise<UnifiedTrack | null> {
  const res = await musicApiClient.getTrack('archive', providerTrackId, signal);
  return res.supported ? res.item : null;
}

export interface ArchivePlaybackAdapterOptions {
  readonly directAudio?: DirectAudioAdapter;
  readonly resolveTrack?: ArchiveTrackResolver;
}

/**
 * Internet Archive playback adapter.
 * Resolves authorized open-licensed MP3/OGG stream URLs via `/api/music/track/archive/:id`
 * and plays them via HTML5 Direct Audio, or cleanly falls back to Archive's official
 * embed iframe when no direct browser-playable file exists.
 */
export class ArchivePlaybackAdapter implements PlaybackAdapter {
  public readonly id = 'archive-playback';
  public readonly displayName = 'Internet Archive';
  public readonly supportedModes: readonly ActivePlaybackMode[] = [
    'direct-audio',
    'official-embed',
  ];

  private readonly directAudio: DirectAudioAdapter;
  private readonly resolveTrack: ArchiveTrackResolver;
  private readonly bus = new PlaybackEventBus<AdapterEvent>();

  private activeMode: 'direct' | 'embed' | null = null;
  private abortController: AbortController | null = null;
  private directUnsub: (() => void) | null = null;

  constructor(options: ArchivePlaybackAdapterOptions = {}) {
    this.directAudio =
      options.directAudio ??
      new DirectAudioAdapter({
        id: 'archive-direct-audio',
        displayName: 'Internet Archive Direct Audio',
      });
    this.resolveTrack = options.resolveTrack ?? defaultArchiveResolver;
  }

  canHandle(track: PlayableTrack): boolean {
    return (
      track.providerId === 'internet-archive' &&
      (track.playbackMethod === 'direct-audio' ||
        track.playbackMethod === 'official-embed')
    );
  }

  getCapabilities(): PlaybackControlsCapability {
    if (this.activeMode === 'embed') {
      return ARCHIVE_EMBED_CAPABILITIES;
    }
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

    let candidateStreamUrl = track.streamUrl ?? null;
    let candidateEmbedUrl = track.embedUrl ?? null;
    let resolvedDuration = track.durationSec;

    const identifier =
      track.providerTrackId ?? track.id.replace(/^archive:track:/, '').trim();

    if (!candidateStreamUrl && identifier) {
      try {
        const resolved = await this.resolveTrack(identifier, controller.signal);
        if (controller.signal.aborted) return;

        if (resolved) {
          const metaStream =
            typeof resolved.metadata.directAudioUrl === 'string'
              ? resolved.metadata.directAudioUrl
              : null;
          const metaEmbed =
            typeof resolved.metadata.embedUrl === 'string'
              ? resolved.metadata.embedUrl
              : null;
          candidateStreamUrl = metaStream;
          candidateEmbedUrl = metaEmbed ?? candidateEmbedUrl;
          if (resolved.duration && resolved.duration > 0) {
            resolvedDuration = resolved.duration;
            this.bus.emit({ type: 'duration', durationSec: resolved.duration });
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        // If metadata lookup failed, fall through to official embed if identifier is valid
        const fallbackEmbed = buildOfficialArchiveEmbedUrl(identifier);
        if (!fallbackEmbed) {
          this.bus.emit({
            type: 'error',
            error: createPlaybackError({
              code: 'NETWORK_ERROR',
              message:
                err instanceof Error
                  ? err.message
                  : 'Unable to load audio stream metadata for this track.',
              providerId: 'internet-archive',
              retryable: true,
              externalUrl: track.sourceUrl,
            }),
          });
          return;
        }
        candidateEmbedUrl = fallbackEmbed;
      }
    }

    if (controller.signal.aborted) return;

    const validatedDirect = validateAuthorizedDirectAudioUrl(
      candidateStreamUrl,
      'internet-archive',
    );

    if (validatedDirect) {
      this.activeMode = 'direct';
      this.bus.emit({ type: 'embed', embed: null });
      this.bus.emit({
        type: 'capabilities',
        capabilities: {
          ...FULL_DIRECT_AUDIO_CAPABILITIES,
          modeLabel: 'Streaming Audio',
        },
      });
      this.directUnsub = this.directAudio.subscribe((evt) => this.bus.emit(evt));
      await this.directAudio.loadValidatedUrl(
        { ...track, durationSec: resolvedDuration },
        validatedDirect,
        options,
      );
      return;
    }

    const validatedEmbed = buildOfficialArchiveEmbedUrl(
      candidateEmbedUrl ?? identifier,
    );
    if (validatedEmbed) {
      this.activeMode = 'embed';
      this.bus.emit({
        type: 'capabilities',
        capabilities: ARCHIVE_EMBED_CAPABILITIES,
      });
      this.bus.emit({
        type: 'embed',
        embed: {
          providerId: 'archive',
          embedUrl: validatedEmbed,
          trackTitle: track.title,
          sourceUrl: track.sourceUrl,
        },
      });
      this.bus.emit({ type: 'status', status: 'playing' });
      return;
    }

    this.bus.emit({
      type: 'error',
      error: createPlaybackError({
        code: 'MEDIA_URL_INVALID',
        message: 'Unable to find a playable audio stream for this track right now.',
        providerId: 'internet-archive',
        retryable: false,
        externalUrl: track.sourceUrl,
      }),
    });
  }

  async play(): Promise<void> {
    if (this.activeMode === 'direct') {
      await this.directAudio.play();
    }
  }

  async pause(): Promise<void> {
    if (this.activeMode === 'direct') {
      await this.directAudio.pause();
    }
  }

  async resume(): Promise<void> {
    if (this.activeMode === 'direct') {
      await this.directAudio.resume();
    }
  }

  async seek(seconds: number): Promise<void> {
    if (this.activeMode === 'direct') {
      await this.directAudio.seek(seconds);
    }
  }

  async setVolume(volume: number): Promise<void> {
    if (this.activeMode === 'direct') {
      await this.directAudio.setVolume(volume);
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    if (this.activeMode === 'direct') {
      await this.directAudio.setMuted(muted);
    }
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
    this.activeMode = null;
    this.bus.emit({ type: 'embed', embed: null });
    await this.directAudio.stop();
  }

  async dispose(): Promise<void> {
    await this.stop();
    await this.directAudio.dispose();
    this.bus.clear();
  }
}
