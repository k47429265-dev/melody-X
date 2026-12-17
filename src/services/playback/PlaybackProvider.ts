import type { AdapterEventListener } from './PlaybackEvents';
import type {
  ActivePlaybackMode,
  PlayableTrack,
  PlaybackControlsCapability,
} from './PlaybackState';

export interface PlaybackLoadOptions {
  readonly autoPlay: boolean;
  readonly volume: number;
  readonly isMuted: boolean;
  readonly startPositionSec?: number;
}

/**
 * Shared adapter interface implemented by every playback engine
 * (Direct Audio, Internet Archive, Jamendo, YouTube Official Embed,
 * SoundCloud Official Widget, Demo Simulation).
 */
export interface PlaybackAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly supportedModes: readonly ActivePlaybackMode[];

  /**
   * Returns true if this adapter can handle playback for the given track.
   */
  canHandle(track: PlayableTrack): boolean;

  /**
   * Reports accurate control capabilities for the given track so the UI
   * disables unsupported controls honestly.
   */
  getCapabilities(track: PlayableTrack): PlaybackControlsCapability;

  /**
   * Loads and initializes playback for the track (may asynchronously resolve
   * authorized stream metadata or embed config).
   */
  load(track: PlayableTrack, options: PlaybackLoadOptions): Promise<void>;

  play(): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(seconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;

  subscribe(listener: AdapterEventListener): () => void;
}
