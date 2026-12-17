export type AudioInterruptionType =
  | 'interruption-began'
  | 'interruption-ended'
  | 'becoming-noisy'
  | 'duck'
  | 'unduck';

export interface AudioInterruptionEvent {
  readonly type: AudioInterruptionType;
  /** True when the OS (e.g. Android AudioFocus) signals it is safe to resume. */
  readonly shouldResume?: boolean;
  readonly reason?: string;
}

export interface AudioInterruptionState {
  readonly wasPlayingBeforeInterruption: boolean;
  readonly volumeBeforeDuck: number | null;
}

/**
 * Pure state-machine helper for handling Web and Android audio focus interruptions
 * (incoming phone call, unplugged headphones / Bluetooth disconnect, temporary
 * navigation prompt ducking) without leaving PlaybackManager in an inconsistent state.
 */
export function resolveInterruptionAction(
  event: AudioInterruptionEvent,
  current: {
    isPlaying: boolean;
    volume: number;
    state: AudioInterruptionState;
  },
): {
  action: 'pause' | 'resume' | 'set-volume' | 'none';
  targetVolume?: number;
  nextState: AudioInterruptionState;
} {
  switch (event.type) {
    case 'interruption-began':
      if (current.isPlaying) {
        return {
          action: 'pause',
          nextState: {
            ...current.state,
            wasPlayingBeforeInterruption: true,
          },
        };
      }
      return {
        action: 'none',
        nextState: {
          ...current.state,
          wasPlayingBeforeInterruption: false,
        },
      };

    case 'becoming-noisy':
      // Android ACTION_AUDIO_BECOMING_NOISY (e.g. headphones unplugged):
      // always pause and do NOT auto-resume unexpectedly.
      return {
        action: current.isPlaying ? 'pause' : 'none',
        nextState: {
          ...current.state,
          wasPlayingBeforeInterruption: false,
        },
      };

    case 'interruption-ended':
      if (event.shouldResume && current.state.wasPlayingBeforeInterruption) {
        return {
          action: 'resume',
          nextState: {
            ...current.state,
            wasPlayingBeforeInterruption: false,
          },
        };
      }
      return {
        action: 'none',
        nextState: {
          ...current.state,
          wasPlayingBeforeInterruption: false,
        },
      };

    case 'duck': {
      const savedVol =
        current.state.volumeBeforeDuck !== null
          ? current.state.volumeBeforeDuck
          : current.volume;
      const ducked = Math.min(savedVol, Math.max(0.15, Number((savedVol * 0.35).toFixed(2))));
      return {
        action: 'set-volume',
        targetVolume: ducked,
        nextState: {
          ...current.state,
          volumeBeforeDuck: savedVol,
        },
      };
    }

    case 'unduck':
      if (current.state.volumeBeforeDuck !== null) {
        return {
          action: 'set-volume',
          targetVolume: current.state.volumeBeforeDuck,
          nextState: {
            ...current.state,
            volumeBeforeDuck: null,
          },
        };
      }
      return { action: 'none', nextState: current.state };
  }
}
