import type { PlayableTrack, PlaybackStatus } from '../../services/playback/PlaybackState';
import type { RecordedPlaybackEvent } from '../../services/stats/ListeningStatsEngine';
import {
  insertListeningHistoryBatch,
  parseProviderEntityRef,
} from '../../services/supabase/database';
import { normalizeSupabaseError } from '../../services/supabase/errors';
import { cloudSyncEngine } from '../../services/supabase/sync';
import type { ListeningHistoryEntry } from '../../services/supabase/types';

/**
 * Meaningful Listening Threshold Rule (Phase 5 & Phase 8):
 * A track is recorded in listening history ONLY after genuine playback occurs:
 * - Standard tracks (>= 60s): at least 30 seconds of active playback.
 * - Short tracks (< 60s): at least 50% of the track duration (minimum 5 seconds).
 * Merely clicking a track and skipping or pausing before reaching this threshold
 * records a 'skipped' analytics event (never a genuine listen) and does NOT
 * pollute listening history.
 * Respects user privacy settings (`isTrackingEnabled`).
 */
export const STANDARD_LISTEN_THRESHOLD_SEC = 30;
export const SHORT_TRACK_BOUNDARY_SEC = 60;
export const MIN_SHORT_TRACK_THRESHOLD_SEC = 5;
export const HISTORY_BATCH_SIZE = 5;
export const HISTORY_FLUSH_INTERVAL_MS = 15_000;

export function getMeaningfulListenThresholdSec(trackDurationSec: number): number {
  if (!Number.isFinite(trackDurationSec) || trackDurationSec <= 0) {
    return STANDARD_LISTEN_THRESHOLD_SEC;
  }
  if (trackDurationSec < SHORT_TRACK_BOUNDARY_SEC) {
    return Math.max(MIN_SHORT_TRACK_THRESHOLD_SEC, Math.floor(trackDurationSec * 0.5));
  }
  return STANDARD_LISTEN_THRESHOLD_SEC;
}

export interface ListeningTrackerHooks {
  readonly onRecordLocal: (entry: ListeningHistoryEntry) => void;
  readonly onUpdateLocal?: (entry: ListeningHistoryEntry) => void;
  readonly onRecordPlaybackEvent?: (event: RecordedPlaybackEvent) => void;
  readonly onBatchFlushed?: (userId: string) => void;
  readonly isTrackingEnabled?: () => boolean;
  readonly getAuthenticatedUserId: () => string | null;
}

interface ActiveTrackSession {
  readonly sessionId: string;
  readonly historyEntryId: string;
  readonly track: PlayableTrack;
  readonly startedAt: string;
  lastPositionSec: number;
  accumulatedSec: number;
  durationSec: number;
  recorded: boolean;
  completedRecorded: boolean;
  failureRecorded: boolean;
  skipRecorded: boolean;
  endedOnce: boolean;
}

function createSessionId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Tracks active playback progress against the meaningful-listen threshold,
 * excludes pauses/buffering/seek jumps, prevents duplicate writes on re-renders,
 * emits accurate completed/meaningful/skipped/failed playback outcome events,
 * and batches cloud listening_history writes to prevent excessive DB traffic.
 */
export class ListeningHistoryTracker {
  private session: ActiveTrackSession | null = null;
  private pendingCloudBatch: ListeningHistoryEntry[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private hooks: ListeningTrackerHooks | null = null;

  configure(hooks: ListeningTrackerHooks): void {
    this.hooks = hooks;
  }

  private isEnabled(): boolean {
    return this.hooks?.isTrackingEnabled ? this.hooks.isTrackingEnabled() : true;
  }

  private emitPlaybackEvent(
    active: ActiveTrackSession,
    outcome: RecordedPlaybackEvent['outcome'],
  ): void {
    if (!this.isEnabled()) return;
    this.hooks?.onRecordPlaybackEvent?.({
      id: createSessionId('evt'),
      trackId: active.track.id,
      title: active.track.title,
      artist: active.track.artist,
      album: active.track.album,
      genre: active.track.genre || 'Uncategorized',
      providerId: active.track.musicProviderId ?? active.track.providerId,
      outcome,
      durationPlayedSec: Math.max(0, Math.round(active.accumulatedSec)),
      trackDurationSec: Math.max(
        0,
        Math.round(active.durationSec || active.track.durationSec || 0),
      ),
      timestamp: new Date().toISOString(),
    });
  }

  private buildHistoryEntry(
    active: ActiveTrackSession,
    options?: { completed?: boolean; skipped?: boolean },
  ): ListeningHistoryEntry {
    const ref = parseProviderEntityRef(active.track.id, active.track.providerId);
    const totalDuration = Math.max(
      0,
      Math.round(active.durationSec || active.track.durationSec || 0),
    );
    return {
      id: active.historyEntryId,
      trackId: active.track.id,
      providerId: active.track.musicProviderId ?? active.track.providerId ?? ref.providerId,
      providerTrackId: active.track.providerTrackId ?? ref.providerEntityId,
      playedAt: active.startedAt,
      durationPlayed: Math.max(1, Math.round(active.accumulatedSec)),
      title: active.track.title,
      artist: active.track.artist,
      album: active.track.album,
      artworkUrl: active.track.artworkUrl,
      genre: active.track.genre || 'Uncategorized',
      totalDurationSec: totalDuration > 0 ? totalDuration : undefined,
      completed: Boolean(options?.completed ?? active.completedRecorded),
      skipped: Boolean(options?.skipped ?? false),
    };
  }

  private createFreshSession(
    track: PlayableTrack,
    positionSec: number,
    durationSec: number,
  ): ActiveTrackSession {
    return {
      sessionId: createSessionId('sess'),
      historyEntryId: createSessionId('hist'),
      track,
      startedAt: new Date().toISOString(),
      lastPositionSec: Math.max(0, positionSec),
      accumulatedSec: 0,
      durationSec: durationSec > 0 ? durationSec : track.durationSec,
      recorded: false,
      completedRecorded: false,
      failureRecorded: false,
      skipRecorded: false,
      endedOnce: false,
    };
  }

  private finalizePreviousSessionAsSkippedIfNeeded(prev: ActiveTrackSession | null): void {
    if (
      prev &&
      !prev.recorded &&
      !prev.failureRecorded &&
      !prev.skipRecorded &&
      prev.accumulatedSec >= 1
    ) {
      prev.skipRecorded = true;
      this.emitPlaybackEvent(prev, 'skipped');
    }
  }

  /**
   * Called on PlaybackManager state updates (playing/paused/buffering/ended/error/position ticks).
   */
  observePlayback(params: {
    track: PlayableTrack | null;
    isPlaying: boolean;
    positionSec: number;
    durationSec: number;
    status?: PlaybackStatus;
  }): ListeningHistoryEntry | null {
    const { track, isPlaying, positionSec, durationSec, status } = params;

    if (!this.isEnabled()) {
      this.session = null;
      return null;
    }

    if (!track) {
      this.finalizePreviousSessionAsSkippedIfNeeded(this.session);
      this.session = null;
      return null;
    }

    // Track changed — finalize prior session accurately as skipped if switched early
    if (!this.session || this.session.track.id !== track.id) {
      this.finalizePreviousSessionAsSkippedIfNeeded(this.session);
      this.session = this.createFreshSession(track, positionSec, durationSec);
      return null;
    }

    // Handle explicit replay of the same track (e.g. repeat-one restarting near 0s)
    const restartedAfterEnd = this.session.endedOnce && isPlaying && positionSec <= 3;
    const replayedFromStart =
      (this.session.recorded || this.session.completedRecorded) &&
      isPlaying &&
      this.session.lastPositionSec > 15 &&
      positionSec <= 3;
    if (restartedAfterEnd || replayedFromStart) {
      this.session = this.createFreshSession(track, positionSec, durationSec);
      return null;
    }

    if (durationSec > 0) {
      this.session.durationSec = durationSec;
    }

    // Failed playback event (recorded once per track attempt, never counted as a listen)
    if (status === 'error' && !this.session.failureRecorded) {
      this.session.failureRecorded = true;
      this.emitPlaybackEvent(this.session, 'failed');
      return null;
    }

    // Ignore buffering/loading states so stalled time is never counted as active playback
    if (status === 'loading' || status === 'buffering') {
      return null;
    }

    // Completed playback event
    if (status === 'ended' && !this.session.completedRecorded) {
      this.session.completedRecorded = true;
      this.session.endedOnce = true;
      if (this.session.accumulatedSec >= 3) {
        this.emitPlaybackEvent(this.session, 'completed');
      }
      if (!this.session.recorded && this.session.accumulatedSec >= MIN_SHORT_TRACK_THRESHOLD_SEC) {
        this.session.recorded = true;
        return this.commitSessionEntry(this.session, false, true);
      }
      if (this.session.recorded) {
        return this.updateSessionEntry(this.session, true);
      }
      return null;
    }

    if (status === 'ended') {
      this.session.endedOnce = true;
      return null;
    }

    if (!isPlaying) {
      this.session.lastPositionSec = Math.max(0, positionSec);
      return null;
    }

    // Count realistic forward playback delta (ignore manual seek jumps > 5s and backward seeks)
    const delta = positionSec - this.session.lastPositionSec;
    if (delta > 0 && delta <= 5) {
      this.session.accumulatedSec += delta;
    }
    this.session.lastPositionSec = Math.max(0, positionSec);

    const effectiveDuration =
      this.session.durationSec > 0 ? this.session.durationSec : track.durationSec;

    // Detect near-complete playback (>= 90% of track)
    if (
      !this.session.completedRecorded &&
      effectiveDuration >= 10 &&
      positionSec >= effectiveDuration * 0.9 &&
      this.session.accumulatedSec >= getMeaningfulListenThresholdSec(effectiveDuration)
    ) {
      this.session.completedRecorded = true;
      this.emitPlaybackEvent(this.session, 'completed');
      if (this.session.recorded) {
        return this.updateSessionEntry(this.session, true);
      }
    }

    if (this.session.recorded) {
      return null;
    }

    const threshold = getMeaningfulListenThresholdSec(effectiveDuration);

    if (this.session.accumulatedSec >= threshold) {
      this.session.recorded = true;
      return this.commitSessionEntry(
        this.session,
        !this.session.completedRecorded,
        this.session.completedRecorded,
      );
    }

    return null;
  }

  private commitSessionEntry(
    active: ActiveTrackSession,
    emitMeaningfulEvent = true,
    completed = false,
  ): ListeningHistoryEntry {
    const entry = this.buildHistoryEntry(active, { completed, skipped: false });

    if (emitMeaningfulEvent) {
      this.emitPlaybackEvent(active, 'meaningful');
    }

    this.hooks?.onRecordLocal(entry);

    const userId = this.hooks?.getAuthenticatedUserId() ?? null;
    if (userId) {
      const existingIdx = this.pendingCloudBatch.findIndex((item) => item.id === entry.id);
      if (existingIdx !== -1) {
        this.pendingCloudBatch[existingIdx] = entry;
      } else {
        this.pendingCloudBatch.push(entry);
      }
      if (this.pendingCloudBatch.length >= HISTORY_BATCH_SIZE) {
        void this.flushCloudBatch(userId);
      } else {
        this.scheduleFlush(userId);
      }
    }

    return entry;
  }

  private updateSessionEntry(
    active: ActiveTrackSession,
    completed: boolean,
  ): ListeningHistoryEntry {
    const updated = this.buildHistoryEntry(active, { completed, skipped: false });
    if (this.hooks?.onUpdateLocal) {
      this.hooks.onUpdateLocal(updated);
    } else {
      this.hooks?.onRecordLocal(updated);
    }

    const pendingIdx = this.pendingCloudBatch.findIndex((item) => item.id === updated.id);
    if (pendingIdx !== -1) {
      this.pendingCloudBatch[pendingIdx] = updated;
    }

    return updated;
  }

  private scheduleFlush(userId: string): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushCloudBatch(userId);
    }, HISTORY_FLUSH_INTERVAL_MS);
  }

  async flushCloudBatch(userIdOverride?: string): Promise<number> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const userId = userIdOverride ?? this.hooks?.getAuthenticatedUserId() ?? null;
    if (!userId || this.pendingCloudBatch.length === 0) {
      return 0;
    }

    const batch = [...this.pendingCloudBatch];
    this.pendingCloudBatch = [];

    try {
      await insertListeningHistoryBatch(userId, batch);
      this.hooks?.onBatchFlushed?.(userId);
      return batch.length;
    } catch (err) {
      const normalized = normalizeSupabaseError(err);
      if (normalized.retryable) {
        cloudSyncEngine.enqueueMutation(userId, 'history_batch', {
          entries: batch,
        });
      }
      return 0;
    }
  }

  getPendingBatchCount(): number {
    return this.pendingCloudBatch.length;
  }

  reset(): void {
    this.session = null;
    this.pendingCloudBatch = [];
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

export const listeningHistoryTracker = new ListeningHistoryTracker();
