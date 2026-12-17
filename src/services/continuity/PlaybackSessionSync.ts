import type { PlaybackSnapshot } from '../playback/PlaybackState';
import type { PlaybackDeviceSession } from '../personalization/personalizationStore';

/**
 * Cross-Device Playback Continuity Engine.
 * Synchronizes active playback metadata, track position, queue snapshot,
 * and playback preferences across devices while strictly respecting browser
 * and platform safety rules:
 * - NEVER auto-starts audio on a restored device without explicit user action.
 * - Detects active sessions from other devices so users can consciously
 *   choose "Resume Position & Queue" or "Disconnect Session".
 * - Never claims real-time remote transport control over third-party embedded players.
 */

export interface SessionConflictReport {
  readonly hasOtherActiveSession: boolean;
  readonly otherSessions: readonly PlaybackDeviceSession[];
  readonly mostRecentOther: PlaybackDeviceSession | null;
}

export interface RestoreSessionPayload {
  readonly queue: PlaybackDeviceSession['queue'];
  readonly startIndex: number;
  readonly startPositionSec: number;
  readonly contextLabel: string;
  readonly volume: number;
  readonly repeatMode: 'off' | 'all' | 'one';
  readonly isShuffled: boolean;
  readonly autoPlay: false;
}

export function buildDeviceSessionSnapshot(params: {
  deviceId: string;
  deviceName: string;
  platform?: 'web' | 'android';
  playback: Pick<
    PlaybackSnapshot,
    | 'currentTrack'
    | 'positionSec'
    | 'durationSec'
    | 'queue'
    | 'currentIndex'
    | 'contextLabel'
    | 'volume'
    | 'repeatMode'
    | 'isShuffled'
    | 'isPlaying'
  >;
}): PlaybackDeviceSession {
  const boundedQueue = params.playback.queue.slice(0, 30);
  const clampedIndex = Math.min(
    Math.max(0, params.playback.currentIndex),
    Math.max(0, boundedQueue.length - 1),
  );

  return {
    deviceId: params.deviceId,
    deviceName: params.deviceName,
    platform: params.platform ?? 'web',
    currentTrack: params.playback.currentTrack,
    positionSec: Math.max(0, Math.round(params.playback.positionSec)),
    durationSec: Math.max(0, Math.round(params.playback.durationSec)),
    queue: boundedQueue,
    currentIndex: clampedIndex,
    contextLabel: params.playback.contextLabel || 'Synced Queue',
    volume: params.playback.volume,
    repeatMode: params.playback.repeatMode,
    isShuffled: params.playback.isShuffled,
    isActive: params.playback.isPlaying,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Inspects synced sessions from other devices to detect concurrent active playback
 * or a recently paused session that the user may choose to restore manually.
 */
export function detectSessionConflicts(
  sessions: readonly PlaybackDeviceSession[],
  currentDeviceId: string,
): SessionConflictReport {
  const otherSessions = sessions
    .filter((s) => s.deviceId !== currentDeviceId && Boolean(s.currentTrack))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const hasOtherActiveSession = otherSessions.some((s) => s.isActive);

  return {
    hasOtherActiveSession,
    otherSessions,
    mostRecentOther: otherSessions[0] ?? null,
  };
}

/**
 * Prepares a safe manual restoration payload from another device's session.
 * Always enforces `autoPlay: false` so audio never starts unexpectedly.
 */
export function prepareManualSessionRestore(
  session: PlaybackDeviceSession,
): RestoreSessionPayload | null {
  if (!session.currentTrack) return null;

  const queue =
    session.queue.length > 0 ? session.queue : [session.currentTrack];
  const idx = queue.findIndex((t) => t.id === session.currentTrack?.id);

  return {
    queue,
    startIndex: idx >= 0 ? idx : Math.min(session.currentIndex, queue.length - 1),
    startPositionSec: Math.max(0, session.positionSec),
    contextLabel: `${session.contextLabel} (from ${session.deviceName})`,
    volume: Math.min(Math.max(session.volume, 0), 1),
    repeatMode: session.repeatMode,
    isShuffled: session.isShuffled,
    autoPlay: false,
  };
}
