import { type AdapterEvent, PlaybackEventBus } from '../../playback/PlaybackEvents';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import {
  type ActivePlaybackMode,
  type PlayableTrack,
  type PlaybackControlsCapability,
} from '../../playback/PlaybackState';

const DEMO_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: true,
  canSeek: true,
  canSetVolume: true,
  canMute: true,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Preview Playback',
  limitationNote:
    'Built-in preview catalog track (simulated timeline — search the catalog for live streaming audio).',
};

/**
 * Transparent local simulation adapter for Phase 2 mock catalog tracks.
 * Preserves all Phase 2 demo interactions without claiming mock items are live streams.
 */
export class DemoSimulationAdapter implements PlaybackAdapter {
  public readonly id = 'demo-simulation';
  public readonly displayName = 'Local Demo Simulation';
  public readonly supportedModes: readonly ActivePlaybackMode[] = ['mock-demo'];

  private readonly bus = new PlaybackEventBus<AdapterEvent>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private positionSec = 0;
  private durationSec = 180;
  private running = false;

  canHandle(track: PlayableTrack): boolean {
    return track.playbackMethod === 'placeholder' || track.providerId === 'placeholder';
  }

  getCapabilities(): PlaybackControlsCapability {
    return DEMO_CAPABILITIES;
  }

  subscribe(listener: (event: AdapterEvent) => void): () => void {
    return this.bus.subscribe(listener);
  }

  async load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void> {
    await this.stop();
    this.positionSec = options.startPositionSec ?? 0;
    this.durationSec = track.durationSec > 0 ? track.durationSec : 180;

    this.bus.emit({ type: 'embed', embed: null });
    this.bus.emit({ type: 'capabilities', capabilities: DEMO_CAPABILITIES });
    this.bus.emit({ type: 'duration', durationSec: this.durationSec });
    this.bus.emit({ type: 'progress', positionSec: this.positionSec });

    if (options.autoPlay) {
      await this.play();
    } else {
      this.bus.emit({ type: 'status', status: 'paused' });
    }
  }

  async play(): Promise<void> {
    if (this.running) return;
    if (this.positionSec >= this.durationSec) {
      this.positionSec = 0;
    }
    this.running = true;
    this.bus.emit({ type: 'status', status: 'playing' });
    this.startTimer();
  }

  async pause(): Promise<void> {
    this.running = false;
    this.clearTimer();
    this.bus.emit({ type: 'status', status: 'paused' });
  }

  async resume(): Promise<void> {
    await this.play();
  }

  async seek(seconds: number): Promise<void> {
    this.positionSec = Math.min(Math.max(0, seconds), this.durationSec);
    this.bus.emit({ type: 'progress', positionSec: this.positionSec });
  }

  async setVolume(): Promise<void> {
    // Stored in PlaybackManager state
  }

  async setMuted(): Promise<void> {
    // Stored in PlaybackManager state
  }

  async stop(): Promise<void> {
    this.running = false;
    this.clearTimer();
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.bus.clear();
  }

  private startTimer(): void {
    this.clearTimer();
    this.timer = setInterval(() => {
      if (!this.running) return;
      this.positionSec += 0.5;
      if (this.positionSec >= this.durationSec) {
        this.positionSec = this.durationSec;
        this.running = false;
        this.clearTimer();
        this.bus.emit({ type: 'progress', positionSec: this.durationSec });
        this.bus.emit({ type: 'ended' });
        return;
      }
      this.bus.emit({ type: 'progress', positionSec: this.positionSec });
    }, 500);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
