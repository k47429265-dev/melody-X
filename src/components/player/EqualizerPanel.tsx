import { AlertCircle, RotateCcw, Sliders } from 'lucide-react';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import type { ActivePlaybackMode } from '../../services/playback/PlaybackState';
import {
  checkEqualizerSupport,
  EQUALIZER_BAND_SPECS,
  EQUALIZER_PRESETS,
  MAX_EQ_GAIN_DB,
  MIN_EQ_GAIN_DB,
  type EqualizerPresetId,
} from '../../services/playback/WebAudioEqualizer';
import type { ProviderId } from '../../core/types/music';

interface EqualizerPanelProps {
  playbackMode: ActivePlaybackMode;
  providerId: ProviderId | null;
}

const PRESET_KEYS: EqualizerPresetId[] = [
  'flat',
  'bass-boost',
  'treble-boost',
  'vocal',
  'classical',
  'custom',
];

export function EqualizerPanel({ playbackMode, providerId }: EqualizerPanelProps) {
  const equalizer = usePersonalizationStore((s) => s.equalizer);
  const setEqualizerEnabled = usePersonalizationStore((s) => s.setEqualizerEnabled);
  const setEqualizerPreset = usePersonalizationStore((s) => s.setEqualizerPreset);
  const setEqualizerBand = usePersonalizationStore((s) => s.setEqualizerBand);
  const resetEqualizer = usePersonalizationStore((s) => s.resetEqualizer);

  const support = checkEqualizerSupport({
    playbackMode,
    providerId,
    platform: 'web',
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-[var(--accent-text)]" />
          <span className="text-[13px] font-medium text-[var(--text-primary)]">
            5-Band Audio Equalizer
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={resetEqualizer}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={equalizer.enabled}
            onClick={() => setEqualizerEnabled(!equalizer.enabled)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              equalizer.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-surface-elevated)] border border-[var(--border-strong)]'
            }`}
          >
            <span className="sr-only">Toggle equalizer</span>
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                equalizer.enabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Honest technical capability callout */}
      <div
        className={`rounded-xl border p-3 text-[12px] leading-relaxed ${
          support.supported
            ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200'
            : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
        }`}
      >
        <div className="flex items-start gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-medium">
              {support.supported
                ? equalizer.enabled
                  ? 'Web Audio Equalizer Active'
                  : 'Web Audio Equalizer Ready (Toggle On)'
                : 'Equalizer Unavailable for Current Track'}
            </p>
            <p className="mt-0.5 text-[11px] opacity-90">{support.reason}</p>
          </div>
        </div>
      </div>

      {/* Presets */}
      <div>
        <p className="text-[11px] font-medium text-[var(--text-muted)] mb-2">Presets</p>
        <div className="flex flex-wrap gap-1.5">
          {PRESET_KEYS.map((key) => {
            const active = equalizer.preset === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setEqualizerPreset(key)}
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {EQUALIZER_PRESETS[key].label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 5-Band gain sliders */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
        {EQUALIZER_BAND_SPECS.map((band, index) => {
          const gain = equalizer.bands[index] ?? 0;
          const pct = ((gain - MIN_EQ_GAIN_DB) / (MAX_EQ_GAIN_DB - MIN_EQ_GAIN_DB)) * 100;
          return (
            <div key={band.frequencyHz} className="flex items-center gap-3">
              <span className="font-mono-tabular w-12 text-[11px] text-[var(--text-secondary)]">
                {band.label}
              </span>
              <input
                type="range"
                aria-label={`${band.label} equalizer gain`}
                min={MIN_EQ_GAIN_DB}
                max={MAX_EQ_GAIN_DB}
                step={0.5}
                value={gain}
                onChange={(e) => setEqualizerBand(index, Number(e.target.value))}
                className="obsidian-slider h-4 flex-1"
                style={{
                  backgroundImage: `linear-gradient(to right, var(--slider-fill) ${pct}%, var(--slider-track) ${pct}%)`,
                  backgroundSize: '100% 4px',
                  backgroundRepeat: 'no-repeat',
                  backgroundPosition: 'center',
                }}
              />
              <span className="font-mono-tabular w-12 text-right text-[11px] text-[var(--text-primary)]">
                {gain > 0 ? `+${gain}` : gain} dB
              </span>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-[var(--text-muted)]">
        Preferences persist across sessions. On Android (Expo Audio), native EQ DSP is not exposed by the standard audio player.
      </p>
    </div>
  );
}
