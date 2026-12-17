import type { RepeatMode } from '../../core/types/music';
import type { PlayableTrack } from './PlaybackState';

const REPEAT_ORDER: readonly RepeatMode[] = ['off', 'all', 'one'];

function fisherYatesShuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

export function isTrackPlayableInQueue(track: PlayableTrack): boolean {
  return (
    track.availabilityStatus !== 'unavailable' &&
    track.availabilityStatus !== 'region-restricted'
  );
}

/**
 * Pure, testable playback queue manager supporting add, play-next, remove,
 * reorder, clear, shuffle, repeat modes, and graceful skipping of unavailable tracks.
 */
export class PlaybackQueue {
  private items: PlayableTrack[] = [];
  private currentIndex = -1;
  private isShuffled = false;
  private repeatMode: RepeatMode = 'all';
  private contextLabel = 'Queue';

  constructor(initialTracks: readonly PlayableTrack[] = [], initialIndex = 0) {
    if (initialTracks.length > 0) {
      this.items = [...initialTracks];
      this.currentIndex = Math.min(Math.max(0, initialIndex), initialTracks.length - 1);
    }
  }

  getTracks(): readonly PlayableTrack[] {
    return this.items;
  }

  getCurrentIndex(): number {
    return this.currentIndex;
  }

  getCurrentTrack(): PlayableTrack | null {
    if (this.currentIndex < 0 || this.currentIndex >= this.items.length) {
      return null;
    }
    return this.items[this.currentIndex] ?? null;
  }

  getRepeatMode(): RepeatMode {
    return this.repeatMode;
  }

  getIsShuffled(): boolean {
    return this.isShuffled;
  }

  getContextLabel(): string {
    return this.contextLabel;
  }

  setQueue(
    tracks: readonly PlayableTrack[],
    startIndex = 0,
    options?: { shuffle?: boolean; contextLabel?: string },
  ): PlayableTrack | null {
    if (tracks.length === 0) {
      this.clear();
      return null;
    }

    const shouldShuffle = options?.shuffle ?? false;
    this.items = shouldShuffle ? fisherYatesShuffle(tracks) : [...tracks];
    this.currentIndex = shouldShuffle
      ? 0
      : Math.min(Math.max(0, startIndex), this.items.length - 1);
    if (shouldShuffle) {
      this.isShuffled = true;
    }
    if (options?.contextLabel) {
      this.contextLabel = options.contextLabel;
    }
    return this.getCurrentTrack();
  }

  replaceCurrentTrack(updated: PlayableTrack): void {
    if (this.currentIndex < 0 || this.currentIndex >= this.items.length) return;
    this.items = this.items.map((item, idx) =>
      idx === this.currentIndex ? updated : item,
    );
  }

  addToQueue(track: PlayableTrack): void {
    this.items = [...this.items, track];
    if (this.currentIndex === -1) {
      this.currentIndex = 0;
    }
  }

  playNext(track: PlayableTrack): void {
    if (this.items.length === 0) {
      this.items = [track];
      this.currentIndex = 0;
      return;
    }
    const copy = [...this.items];
    copy.splice(this.currentIndex + 1, 0, track);
    this.items = copy;
  }

  removeAt(index: number): { removedCurrent: boolean; currentTrack: PlayableTrack | null } {
    if (index < 0 || index >= this.items.length) {
      return { removedCurrent: false, currentTrack: this.getCurrentTrack() };
    }
    const removedCurrent = index === this.currentIndex;
    const nextItems = this.items.filter((_, idx) => idx !== index);
    this.items = nextItems;

    if (nextItems.length === 0) {
      this.currentIndex = -1;
      return { removedCurrent, currentTrack: null };
    }

    if (index < this.currentIndex) {
      this.currentIndex -= 1;
    } else if (removedCurrent) {
      this.currentIndex = Math.min(this.currentIndex, nextItems.length - 1);
    }

    return { removedCurrent, currentTrack: this.getCurrentTrack() };
  }

  reorder(fromIndex: number, toIndex: number): boolean {
    if (
      fromIndex < 0 ||
      fromIndex >= this.items.length ||
      toIndex < 0 ||
      toIndex >= this.items.length ||
      fromIndex === toIndex
    ) {
      return false;
    }

    const copy = [...this.items];
    const [moved] = copy.splice(fromIndex, 1);
    copy.splice(toIndex, 0, moved);
    this.items = copy;

    if (this.currentIndex === fromIndex) {
      this.currentIndex = toIndex;
    } else if (fromIndex < this.currentIndex && toIndex >= this.currentIndex) {
      this.currentIndex -= 1;
    } else if (fromIndex > this.currentIndex && toIndex <= this.currentIndex) {
      this.currentIndex += 1;
    }
    return true;
  }

  clear(): void {
    this.items = [];
    this.currentIndex = -1;
  }

  skipTo(index: number): PlayableTrack | null {
    if (index < 0 || index >= this.items.length) return null;
    this.currentIndex = index;
    return this.getCurrentTrack();
  }

  /**
   * Advances to the next playable track, respecting shuffle, repeat modes,
   * and skipping unavailable tracks safely without infinite loops.
   */
  next(options?: { fromTrackEnd?: boolean; skipUnavailable?: boolean }): PlayableTrack | null {
    if (this.items.length === 0) return null;
    const skipUnavailable = options?.skipUnavailable ?? true;

    if (options?.fromTrackEnd && this.repeatMode === 'one') {
      return this.getCurrentTrack();
    }

    if (this.isShuffled && this.items.length > 1) {
      const candidates = this.items
        .map((track, idx) => ({ track, idx }))
        .filter(
          ({ track, idx }) =>
            idx !== this.currentIndex && (!skipUnavailable || isTrackPlayableInQueue(track)),
        );
      if (candidates.length === 0) {
        return null;
      }
      const picked = candidates[Math.floor(Math.random() * candidates.length)];
      this.currentIndex = picked.idx;
      return picked.track;
    }

    const total = this.items.length;
    for (let step = 1; step <= total; step += 1) {
      const rawNext = this.currentIndex + step;
      if (rawNext >= total) {
        if (this.repeatMode === 'off') {
          return null;
        }
      }
      const candidateIdx = rawNext % total;
      const candidate = this.items[candidateIdx];
      if (!skipUnavailable || isTrackPlayableInQueue(candidate)) {
        this.currentIndex = candidateIdx;
        return candidate;
      }
    }

    return null;
  }

  previous(options?: { skipUnavailable?: boolean }): PlayableTrack | null {
    if (this.items.length === 0) return null;
    const skipUnavailable = options?.skipUnavailable ?? true;
    const total = this.items.length;

    for (let step = 1; step <= total; step += 1) {
      const rawPrev = this.currentIndex - step;
      if (rawPrev < 0) {
        if (this.repeatMode === 'off') {
          this.currentIndex = 0;
          return this.getCurrentTrack();
        }
      }
      const candidateIdx = ((rawPrev % total) + total) % total;
      const candidate = this.items[candidateIdx];
      if (!skipUnavailable || isTrackPlayableInQueue(candidate)) {
        this.currentIndex = candidateIdx;
        return candidate;
      }
    }

    return this.getCurrentTrack();
  }

  toggleShuffle(): boolean {
    this.isShuffled = !this.isShuffled;
    return this.isShuffled;
  }

  setRepeatMode(mode: RepeatMode): void {
    this.repeatMode = mode;
  }

  cycleRepeatMode(): RepeatMode {
    const idx = REPEAT_ORDER.indexOf(this.repeatMode);
    this.repeatMode = REPEAT_ORDER[(idx + 1) % REPEAT_ORDER.length] ?? 'off';
    return this.repeatMode;
  }
}
