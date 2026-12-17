import { buildOfficialSoundCloudEmbedUrl } from '../../playback/MediaUrlValidator';
import { createPlaybackError } from '../../playback/PlaybackError';
import { type AdapterEvent, PlaybackEventBus } from '../../playback/PlaybackEvents';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import {
  type ActivePlaybackMode,
  type PlayableTrack,
  type PlaybackControlsCapability,
} from '../../playback/PlaybackState';

const SOUNDCLOUD_WIDGET_ORIGIN = 'https://w.soundcloud.com';

const SOUNDCLOUD_EMBED_UNBOUND_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Embedded Player',
  limitationNote:
    'Uses an embedded media player. Regional rules, artist stream restrictions, and preview limits may apply.',
};

const SOUNDCLOUD_EMBED_BOUND_CAPABILITIES: PlaybackControlsCapability = {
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
 * Official SoundCloud Widget Playback Adapter.
 * Communicates strictly with `https://w.soundcloud.com` via origin-verified `postMessage`.
 */
export class SoundCloudPlaybackAdapter implements PlaybackAdapter {
  public readonly id = 'soundcloud-embed-playback';
  public readonly displayName = 'SoundCloud Official Widget';
  public readonly supportedModes: readonly ActivePlaybackMode[] = ['official-embed'];

  private readonly bus = new PlaybackEventBus<AdapterEvent>();
  private iframeEl: HTMLIFrameElement | null = null;
  private messageListener: ((event: MessageEvent) => void) | null = null;
  private currentTrack: PlayableTrack | null = null;
  private desiredOptions: PlaybackLoadOptions | null = null;
  private widgetReady = false;

  canHandle(track: PlayableTrack): boolean {
    return track.providerId === 'soundcloud' && track.playbackMethod === 'official-embed';
  }

  getCapabilities(): PlaybackControlsCapability {
    return this.widgetReady
      ? SOUNDCLOUD_EMBED_BOUND_CAPABILITIES
      : SOUNDCLOUD_EMBED_UNBOUND_CAPABILITIES;
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    return this.bus.subscribe(listener);
  }

  attachIframe(iframe: HTMLIFrameElement): void {
    this.detachIframe();
    this.iframeEl = iframe;

    if (typeof window === 'undefined') return;

    this.messageListener = (event: MessageEvent) => {
      // Strictly verify origin matches SoundCloud's official widget origin
      if (event.origin !== SOUNDCLOUD_WIDGET_ORIGIN) return;
      if (typeof event.data !== 'string') return;

      let parsed: { method?: string; value?: unknown };
      try {
        parsed = JSON.parse(event.data) as { method?: string; value?: unknown };
      } catch {
        return;
      }

      switch (parsed.method) {
        case 'ready':
          this.widgetReady = true;
          this.bus.emit({
            type: 'capabilities',
            capabilities: SOUNDCLOUD_EMBED_BOUND_CAPABILITIES,
          });
          this.postCommand('addEventListener', 'play');
          this.postCommand('addEventListener', 'pause');
          this.postCommand('addEventListener', 'finish');
          this.postCommand('addEventListener', 'playProgress');
          this.postCommand('addEventListener', 'error');
          if (this.desiredOptions) {
            const vol = this.desiredOptions.isMuted
              ? 0
              : Math.round(this.desiredOptions.volume * 100);
            this.postCommand('setVolume', vol);
            if (this.desiredOptions.autoPlay) {
              this.postCommand('play');
            }
          }
          break;
        case 'play':
          this.bus.emit({ type: 'status', status: 'playing' });
          break;
        case 'pause':
          this.bus.emit({ type: 'status', status: 'paused' });
          break;
        case 'finish':
          this.bus.emit({ type: 'ended' });
          break;
        case 'playProgress': {
          const val = parsed.value as { currentPosition?: number } | undefined;
          if (val && typeof val.currentPosition === 'number') {
            this.bus.emit({
              type: 'progress',
              positionSec: val.currentPosition / 1000,
            });
          }
          break;
        }
        case 'error':
          this.bus.emit({
            type: 'error',
            error: createPlaybackError({
              code: 'EMBED_ERROR',
              message:
                'Unable to play this track right now (it may be restricted or unavailable).',
              providerId: 'soundcloud',
              retryable: false,
              externalUrl: this.currentTrack?.sourceUrl,
            }),
          });
          break;
      }
    };

    window.addEventListener('message', this.messageListener);
  }

  detachIframe(): void {
    if (typeof window !== 'undefined' && this.messageListener) {
      window.removeEventListener('message', this.messageListener);
      this.messageListener = null;
    }
    this.iframeEl = null;
    this.widgetReady = false;
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    await this.stop();
    this.currentTrack = track;
    this.desiredOptions = options;

    const embedUrl = buildOfficialSoundCloudEmbedUrl(track.sourceUrl, track.embedUrl);
    if (!embedUrl) {
      this.bus.emit({
        type: 'error',
        error: createPlaybackError({
          code: 'MEDIA_URL_INVALID',
          message: 'Unable to load embedded playback for this track.',
          providerId: 'soundcloud',
          retryable: false,
          externalUrl: track.sourceUrl,
        }),
      });
      return;
    }

    this.bus.emit({
      type: 'capabilities',
      capabilities: SOUNDCLOUD_EMBED_UNBOUND_CAPABILITIES,
    });
    this.bus.emit({
      type: 'embed',
      embed: {
        providerId: 'soundcloud',
        embedUrl,
        trackTitle: track.title,
        sourceUrl: track.sourceUrl,
      },
    });
    this.bus.emit({ type: 'status', status: 'loading' });
  }

  async play(): Promise<void> {
    this.postCommand('play');
  }

  async pause(): Promise<void> {
    this.postCommand('pause');
  }

  async resume(): Promise<void> {
    this.postCommand('play');
  }

  async seek(seconds: number): Promise<void> {
    this.postCommand('seekTo', Math.max(0, Math.round(seconds * 1000)));
    this.bus.emit({ type: 'progress', positionSec: seconds });
  }

  async setVolume(volume: number): Promise<void> {
    this.postCommand('setVolume', Math.round(Math.min(Math.max(volume, 0), 1) * 100));
  }

  async setMuted(muted: boolean): Promise<void> {
    if (muted) {
      this.postCommand('setVolume', 0);
    } else if (this.desiredOptions) {
      this.postCommand('setVolume', Math.round(this.desiredOptions.volume * 100));
    }
  }

  async stop(): Promise<void> {
    this.postCommand('pause');
    this.detachIframe();
    this.desiredOptions = null;
    this.bus.emit({ type: 'embed', embed: null });
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.bus.clear();
  }

  private postCommand(method: string, value?: unknown): void {
    if (!this.iframeEl?.contentWindow) return;
    try {
      this.iframeEl.contentWindow.postMessage(
        JSON.stringify({ method, value }),
        SOUNDCLOUD_WIDGET_ORIGIN,
      );
    } catch {
      // Ignore postMessage failure if iframe was unmounted
    }
  }
}
