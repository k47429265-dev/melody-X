import type { PlaybackError } from './PlaybackError';
import type {
  ActiveEmbedConfig,
  PlaybackControlsCapability,
  PlaybackSnapshot,
  PlaybackStatus,
} from './PlaybackState';

export type AdapterEvent =
  | { type: 'status'; status: PlaybackStatus }
  | { type: 'progress'; positionSec: number; durationSec?: number }
  | { type: 'duration'; durationSec: number }
  | { type: 'capabilities'; capabilities: PlaybackControlsCapability }
  | { type: 'embed'; embed: ActiveEmbedConfig | null }
  | { type: 'ended' }
  | { type: 'error'; error: PlaybackError };

export type AdapterEventListener = (event: AdapterEvent) => void;
export type PlaybackSnapshotListener = (snapshot: PlaybackSnapshot) => void;

export class PlaybackEventBus<T> {
  private readonly listeners = new Set<(payload: T) => void>();

  subscribe(listener: (payload: T) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(payload: T): void {
    for (const listener of this.listeners) {
      listener(payload);
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
