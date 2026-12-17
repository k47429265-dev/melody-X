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
  readonly onRecordPlaybackEvent?: (event: RecordedPlaybackEvent) => void;
  readonly isTrackingEnabled?: () => boolean;
  readonly getAuthenticatedUserId: () => string | null;
}

interface ActiveTrackSession {
  readonly track: PlayableTrack;
  readonly startedAt: string;
  lastPositionSec: number;
  accumulatedSec: number;
  durationSec: number;
  recorded: boolean;
  completedRecorded: boolean;
  failureRecorded: boolean;
}

/**
 * Tracks active playback progress against the meaningful-listen threshold,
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
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      trackId: active.track.id,
      title: active.track.title,
      artist: active.track.artist,
      album: active.track.album,
      genre: active.track.genre || 'Uncategorized',
      providerId: active.track.musicProviderId ?? active.track.providerId,
      outcome,
      durationPlayedSec: Math.max(0, Math.round(active.accumulatedSec)),
      trackDurationSec: Math.max(0, Math.round(active.durationSec || active.track.durationSec || 0)),
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Called on PlaybackManager state updates (playing/paused/ended/error/position ticks).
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
      if (this.session && !this.session.recorded && !this.session.failureRecorded && this.session.accumulatedSec >= 1) {
        this.emitPlaybackEvent(this.session, 'skipped');
      }
      this.session = null;
      return null;
    }

    // Track changed — finalize prior session accurately as skipped if switched early
    if (!this.session || this.session.track.id !== track.id) {
      if (
        this.session &&
        !this.session.recorded &&
        !this.session.failureRecorded &&
        this.session.accumulatedSec >= 1
      ) {
        this.emitPlaybackEvent(this.session, 'skipped');
      }

      this.session = {
        track,
        startedAt: new Date().toISOString(),
        lastPositionSec: Math.max(0, positionSec),
        accumulatedSec: 0,
        durationSec: durationSec > 0 ? durationSec : track.durationSec,
        recorded: false,
        completedRecorded: false,
        failureRecorded: false,
      };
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

    // Completed playback event
    if (status === 'ended' && !this.session.completedRecorded) {
      this.session.completedRecorded = true;
      if (this.session.accumulatedSec >= 3) {
        this.emitPlaybackEvent(this.session, 'completed');
      }
      if (!this.session.recorded && this.session.accumulatedSec >= MIN_SHORT_TRACK_THRESHOLD_SEC) {
        this.session.recorded = true;
        return this.commitSessionEntry(this.session, false);
      }
      return null;
    }

    if (!isPlaying) {
      this.session.lastPositionSec = Math.max(0, positionSec);
      return null;
    }

    // Count realistic forward playback delta (ignore manual seek jumps > 5s)
    const delta = positionSec - this.session.lastPositionSec;
    if (delta > 0 && delta <= 5) {
      this.session.accumulatedSec += delta;
    }
    this.session.lastPositionSec = Math.max(0, positionSec);

    const effectiveDuration = this.session.durationSec > 0 ? this.session.durationSec : track.durationSec;

    // Detect near-complete playback (>= 90% of track)
    if (
      !this.session.completedRecorded &&
      effectiveDuration >= 10 &&
      positionSec >= effectiveDuration * 0.9 &&
      this.session.accumulatedSec >= getMeaningfulListenThresholdSec(effectiveDuration)
    ) {
      this.session.completedRecorded = true;
      this.emitPlaybackEvent(this.session, 'completed');
    }

    if (this.session.recorded) {
      return null;
    }

    const threshold = getMeaningfulListenThresholdSec(effectiveDuration);

    if (this.session.accumulatedSec >= threshold) {
      this.session.recorded = true;
      return this.commitSessionEntry(this.session, !this.session.completedRecorded);
    }

    return null;
  }

  private commitSessionEntry(
    active: ActiveTrackSession,
    emitMeaningfulEvent = true,
  ): ListeningHistoryEntry {
    const ref = parseProviderEntityRef(active.track.id, active.track.providerId);
    const entry: ListeningHistoryEntry = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      trackId: active.track.id,
      providerId: active.track.musicProviderId ?? active.track.providerId ?? ref.providerId,
      providerTrackId: active.track.providerTrackId ?? ref.providerEntityId,
      playedAt: active.startedAt,
      durationPlayed: Math.max(1, Math.round(active.accumulatedSec)),
      title: active.track.title,
      artist: active.track.artist,
      album: active.track.album,
      artworkUrl: active.track.artworkUrl,
    };

    if (emitMeaningfulEvent) {
      this.emitPlaybackEvent(active, 'meaningful');
    }

    this.hooks?.onRecordLocal(entry);

    const userId = this.hooks?.getAuthenticatedUserId() ?? null;
    if (userId) {
      this.pendingCloudBatch.push(entry);
      if (this.pendingCloudBatch.length >= HISTORY_BATCH_SIZE) {
        void this.flushCloudBatch(userId);
      } else {
        this.scheduleFlush(userId);
      }
    }

    return entry;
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
