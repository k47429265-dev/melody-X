import type { ProviderId } from '../../core/types/music';
import type { ActivePlaybackMode } from './PlaybackState';

export type EqualizerPresetId =
  | 'flat'
  | 'bass-boost'
  | 'treble-boost'
  | 'vocal'
  | 'classical'
  | 'custom';

export interface EqualizerBandSpec {
  readonly frequencyHz: number;
  readonly label: string;
  readonly filterType: BiquadFilterType;
}

export const EQUALIZER_BAND_SPECS: readonly EqualizerBandSpec[] = [
  { frequencyHz: 60, label: '60 Hz', filterType: 'lowshelf' },
  { frequencyHz: 230, label: '230 Hz', filterType: 'peaking' },
  { frequencyHz: 910, label: '910 Hz', filterType: 'peaking' },
  { frequencyHz: 3600, label: '3.6 kHz', filterType: 'peaking' },
  { frequencyHz: 14000, label: '14 kHz', filterType: 'highshelf' },
];

export const MIN_EQ_GAIN_DB = -12;
export const MAX_EQ_GAIN_DB = 12;

export const EQUALIZER_PRESETS: Record<
  EqualizerPresetId,
  { readonly label: string; readonly bands: readonly number[] }
> = {
  flat: { label: 'Flat', bands: [0, 0, 0, 0, 0] },
  'bass-boost': { label: 'Bass Boost', bands: [6, 4, 0, 0, 1] },
  'treble-boost': { label: 'Treble Boost', bands: [0, 0, 1, 4, 6] },
  vocal: { label: 'Vocal', bands: [-2, 1, 4, 3, -1] },
  classical: { label: 'Classical', bands: [3, 1, -1, 2, 4] },
  custom: { label: 'Custom', bands: [0, 0, 0, 0, 0] },
};

export interface EqualizerSettings {
  readonly enabled: boolean;
  readonly preset: EqualizerPresetId;
  readonly bands: readonly number[];
}

export const DEFAULT_EQUALIZER_SETTINGS: EqualizerSettings = {
  enabled: false,
  preset: 'flat',
  bands: [0, 0, 0, 0, 0],
};

export function clampBandGain(gainDb: number): number {
  if (!Number.isFinite(gainDb)) return 0;
  return Math.round(Math.min(Math.max(gainDb, MIN_EQ_GAIN_DB), MAX_EQ_GAIN_DB) * 10) / 10;
}

export interface EqualizerSupportReport {
  readonly supported: boolean;
  readonly reason: string;
}

/**
 * Honest capability assessment for the 5-band Equalizer.
 * Never claims DSP works on embedded iframes (YouTube/SoundCloud/Archive embed),
 * external links, simulated demo playback, or unsupported mobile audio engines.
 */
export function checkEqualizerSupport(params: {
  playbackMode: ActivePlaybackMode;
  providerId: ProviderId | null;
  platform?: 'web' | 'android';
  webAudioAvailable?: boolean;
  corsPermitted?: boolean;
}): EqualizerSupportReport {
  const platform = params.platform ?? 'web';

  if (platform === 'android') {
    return {
      supported: false,
      reason:
        'Native multi-band equalizer DSP is not exposed by the standard Expo Audio player on Android. Preferences are saved for Web playback.',
    };
  }

  const hasWebAudio =
    params.webAudioAvailable ??
    (typeof window !== 'undefined' &&
      Boolean(
        window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext,
      ));

  if (!hasWebAudio) {
    return {
      supported: false,
      reason: 'Web Audio API is unavailable in this browser environment.',
    };
  }

  if (params.playbackMode === 'official-embed') {
    return {
      supported: false,
      reason:
        'Equalizer is unavailable for embedded media players because browser security isolates third-party iframe audio.',
    };
  }

  if (params.playbackMode === 'mock-demo') {
    return {
      supported: false,
      reason:
        'Equalizer requires a streaming audio track or offline download to apply real-time audio processing.',
    };
  }

  if (params.playbackMode === 'external-link' || params.playbackMode === 'unavailable') {
    return {
      supported: false,
      reason: 'Equalizer is unavailable when playback occurs outside the in-app audio engine.',
    };
  }

  if (params.corsPermitted === false) {
    return {
      supported: false,
      reason:
        'This stream host omits CORS headers required by Web Audio processing; playback continues directly without EQ.',
    };
  }

  return {
    supported: true,
    reason: 'Active via Web Audio API 5-band BiquadFilterNode chain.',
  };
}

/**
 * Real Web Audio API 5-band parametric equalizer for HTMLAudioElement streams.
 * Lazily initializes an AudioContext only when enabled and safely handles
 * cross-origin / autoplay suspension without silencing audio.
 */
export class WebAudioEqualizer {
  private context: AudioContext | null = null;
  private filters: BiquadFilterNode[] = [];
  private attachedElements = new WeakSet<HTMLAudioElement>();
  private settings: EqualizerSettings = { ...DEFAULT_EQUALIZER_SETTINGS };

  applySettings(settings: EqualizerSettings): void {
    this.settings = {
      enabled: settings.enabled,
      preset: settings.preset,
      bands: settings.bands.map(clampBandGain),
    };
    this.syncFilterGains();
  }

  getSettings(): EqualizerSettings {
    return this.settings;
  }

  /**
   * Attaches the 5-band filter graph to a CORS-enabled HTMLAudioElement.
   * Returns true if attached successfully, false if Web Audio is unavailable or fails.
   */
  attachAudioElement(element: HTMLAudioElement): boolean {
    if (!this.settings.enabled) return false;
    if (this.attachedElements.has(element)) {
      this.syncFilterGains();
      return true;
    }

    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext
        : undefined;

    if (!AudioCtx) return false;

    try {
      if (!this.context) {
        this.context = new AudioCtx();
        this.filters = EQUALIZER_BAND_SPECS.map((spec) => {
          const filter = this.context!.createBiquadFilter();
          filter.type = spec.filterType;
          filter.frequency.value = spec.frequencyHz;
          filter.Q.value = 1.0;
          filter.gain.value = 0;
          return filter;
        });

        for (let i = 0; i < this.filters.length - 1; i += 1) {
          this.filters[i].connect(this.filters[i + 1]);
        }
        this.filters[this.filters.length - 1].connect(this.context.destination);
      }

      if (this.context.state === 'suspended') {
        void this.context.resume().catch(() => {});
      }

      const source = this.context.createMediaElementSource(element);
      source.connect(this.filters[0]);
      this.attachedElements.add(element);
      this.syncFilterGains();
      return true;
    } catch {
      return false;
    }
  }

  private syncFilterGains(): void {
    if (this.filters.length !== EQUALIZER_BAND_SPECS.length) return;
    for (let i = 0; i < this.filters.length; i += 1) {
      const targetGain = this.settings.enabled ? clampBandGain(this.settings.bands[i] ?? 0) : 0;
      this.filters[i].gain.value = targetGain;
    }
  }

  async dispose(): Promise<void> {
    if (this.context) {
      try {
        await this.context.close();
      } catch {
        // Ignore close errors
      }
      this.context = null;
      this.filters = [];
    }
  }
}

export const webAudioEqualizer = new WebAudioEqualizer();
