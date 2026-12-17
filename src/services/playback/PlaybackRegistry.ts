import type { PlaybackAdapter } from './PlaybackProvider';
import type { PlayableTrack } from './PlaybackState';

/**
 * Central registry for playback adapters.
 * Keeps PlaybackManager decoupled from provider-specific implementations.
 */
export class PlaybackRegistry {
  private readonly adapters: PlaybackAdapter[] = [];

  register(adapter: PlaybackAdapter): void {
    const existingIndex = this.adapters.findIndex((a) => a.id === adapter.id);
    if (existingIndex >= 0) {
      this.adapters[existingIndex] = adapter;
    } else {
      this.adapters.push(adapter);
    }
  }

  unregister(adapterId: string): boolean {
    const idx = this.adapters.findIndex((a) => a.id === adapterId);
    if (idx === -1) return false;
    this.adapters.splice(idx, 1);
    return true;
  }

  getById(adapterId: string): PlaybackAdapter | undefined {
    return this.adapters.find((a) => a.id === adapterId);
  }

  getAll(): readonly PlaybackAdapter[] {
    return [...this.adapters];
  }

  /**
   * Resolves the highest-priority registered adapter able to handle `track`.
   */
  resolveForTrack(track: PlayableTrack): PlaybackAdapter | null {
    for (const adapter of this.adapters) {
      if (adapter.canHandle(track)) {
        return adapter;
      }
    }
    return null;
  }
}
