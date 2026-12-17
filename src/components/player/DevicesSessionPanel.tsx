import { useEffect, useState } from 'react';
import { Laptop, RefreshCw, Smartphone, Trash2, PlayCircle } from 'lucide-react';
import { formatDuration, usePlayerStore } from '../../core';
import { useAuthStore } from '../../features/authentication/authStore';
import {
  detectSessionConflicts,
  prepareManualSessionRestore,
} from '../../services/continuity/PlaybackSessionSync';
import {
  usePersonalizationStore,
  type PlaybackDeviceSession,
} from '../../services/personalization/personalizationStore';
import {
  deleteCloudPlaybackSession,
  fetchCloudPlaybackSessions,
} from '../../services/supabase/personalizationDb';

export function DevicesSessionPanel() {
  const deviceId = usePersonalizationStore((s) => s.deviceId);
  const deviceName = usePersonalizationStore((s) => s.deviceName);
  const playbackSyncEnabled = usePersonalizationStore((s) => s.playbackSyncEnabled);
  const setPlaybackSyncEnabled = usePersonalizationStore((s) => s.setPlaybackSyncEnabled);
  const setDeviceName = usePersonalizationStore((s) => s.setDeviceName);
  const deviceSessions = usePersonalizationStore((s) => s.deviceSessions);
  const setDeviceSessions = usePersonalizationStore((s) => s.setDeviceSessions);
  const removeDeviceSession = usePersonalizationStore((s) => s.removeDeviceSession);

  const user = useAuthStore((s) => s.user);
  const restoreSession = usePlayerStore((s) => s.restoreSession);

  const [editingName, setEditingName] = useState(deviceName);
  const [refreshing, setRefreshing] = useState(false);
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);

  const refreshCloudSessions = async () => {
    if (!user?.id || !playbackSyncEnabled) return;
    setRefreshing(true);
    try {
      const cloud = await fetchCloudPlaybackSessions(user.id);
      if (cloud.length > 0) {
        setDeviceSessions(cloud);
      }
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (user?.id && playbackSyncEnabled) {
      void refreshCloudSessions();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, playbackSyncEnabled]);

  const conflictReport = detectSessionConflicts(deviceSessions, deviceId);

  const handleRestore = (session: PlaybackDeviceSession) => {
    const payload = prepareManualSessionRestore(session);
    if (!payload) return;
    restoreSession(payload);
    setRestoredNotice(
      `Restored "${session.currentTrack?.title}" at ${formatDuration(session.positionSec)} from ${session.deviceName}. Press Play when ready.`,
    );
  };

  const handleDisconnect = (targetDeviceId: string) => {
    removeDeviceSession(targetDeviceId);
    if (user?.id) {
      void deleteCloudPlaybackSession(user.id, targetDeviceId);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-[13px] font-medium text-[var(--text-primary)]">
            Cross-Device Continuity
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            Syncs track position, queue & preferences
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={playbackSyncEnabled}
          onClick={() => setPlaybackSyncEnabled(!playbackSyncEnabled)}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            playbackSyncEnabled
              ? 'bg-[var(--accent)]'
              : 'bg-[var(--bg-surface-elevated)] border border-[var(--border-strong)]'
          }`}
        >
          <span className="sr-only">Toggle playback continuity sync</span>
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              playbackSyncEnabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {/* This device */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2">
        <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--text-primary)]">
          <Laptop className="h-4 w-4 text-[var(--accent-text)]" />
          <span>This Device</span>
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={editingName}
            onChange={(e) => setEditingName(e.target.value)}
            maxLength={60}
            aria-label="Device name"
            className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setDeviceName(editingName)}
            className="rounded-lg bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)]"
          >
            Save
          </button>
        </div>
      </div>

      {restoredNotice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-[12px] text-emerald-200">
          {restoredNotice}
        </div>
      )}

      {/* Other synced devices */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-medium text-[var(--text-muted)]">
            Other Synced Devices ({conflictReport.otherSessions.length})
          </p>
          {user?.id && (
            <button
              type="button"
              onClick={() => void refreshCloudSessions()}
              disabled={refreshing}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-text)] hover:underline disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
        </div>

        {conflictReport.otherSessions.length === 0 ? (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-[12px] text-[var(--text-muted)] leading-relaxed">
            {user
              ? 'No other active device sessions found. Sign in on another browser or Android client to sync playback position and queue.'
              : 'Sign in with a Unified Music account to synchronize playback sessions across your devices.'}
          </div>
        ) : (
          <div className="space-y-2 max-h-[210px] overflow-y-auto pr-1">
            {conflictReport.otherSessions.map((session) => (
              <div
                key={session.deviceId}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {session.platform === 'android' ? (
                      <Smartphone className="h-4 w-4 text-[var(--accent-text)] shrink-0" />
                    ) : (
                      <Laptop className="h-4 w-4 text-[var(--accent-text)] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                        {session.deviceName}
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] truncate">
                        {session.currentTrack?.title ?? 'No active track'} ·{' '}
                        {formatDuration(session.positionSec)}
                      </p>
                    </div>
                  </div>
                  {session.isActive && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 shrink-0">
                      Active
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleRestore(session)}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    <PlayCircle className="h-3.5 w-3.5" />
                    <span>Restore Position & Queue</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDisconnect(session.deviceId)}
                    aria-label={`Remove ${session.deviceName} session`}
                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
        Restoring loads your queue and timestamp in paused state—audio never auto-starts remotely. Live remote control of embedded players is not supported.
      </p>
    </div>
  );
}
