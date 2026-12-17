import { useEffect, useState } from 'react';
import { Download, HardDrive, Play, Search, ShieldCheck, Trash2 } from 'lucide-react';
import {
  formatDuration,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { Artwork } from '../components/ui/Artwork';
import {
  offlineDownloadManager,
  type OfflineDownloadedRecord,
} from '../services/offline/OfflineDownloadManager';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DownloadsScreen() {
  const navigate = useNavigationStore((s) => s.navigate);
  const playTrack = usePlayerStore((s) => s.playTrack);

  const [records, setRecords] = useState<OfflineDownloadedRecord[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [loading, setLoading] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadDownloads = async () => {
    setLoading(true);
    try {
      const list = await offlineDownloadManager.listDownloads();
      setRecords(list);
      setTotalBytes(list.reduce((sum, item) => sum + item.sizeBytes, 0));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDownloads();
    return offlineDownloadManager.subscribe(() => {
      void loadDownloads();
    });
  }, []);

  const handlePlayOffline = async (record: OfflineDownloadedRecord) => {
    const playable = await offlineDownloadManager.getOfflinePlayableTrack(record.trackId);
    if (!playable) {
      setStatusMessage('Offline audio file could not be read from local storage.');
      return;
    }
    playTrack(playable, [playable], 'Offline Downloads');
  };

  const handleRemove = async (trackId: string) => {
    await offlineDownloadManager.removeDownload(trackId);
    setStatusMessage('Removed track from offline storage.');
  };

  const handleClearAll = async () => {
    await offlineDownloadManager.clearAllDownloads();
    setStatusMessage('Cleared all downloaded offline tracks.');
  };

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Offline Downloads
          </h1>
          <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
            Authorized Creative Commons and Public Domain audio stored locally on this device.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => navigate('search')}
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
          >
            <Search className="h-4 w-4 text-[var(--accent-text)]" />
            <span>Find Open-License Audio</span>
          </button>
          {records.length > 0 && (
            <button
              type="button"
              onClick={() => void handleClearAll()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-[13px] font-medium text-rose-200 hover:bg-rose-500/20"
            >
              <Trash2 className="h-4 w-4" />
              <span>Clear All</span>
            </button>
          )}
        </div>
      </header>

      {/* Storage & Compliance Summary */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 flex items-center justify-between">
          <div>
            <p className="text-[12px] font-medium text-[var(--text-muted)]">
              Local Offline Storage Used
            </p>
            <p className="mt-1 font-display text-2xl font-semibold text-[var(--text-primary)]">
              {formatBytes(totalBytes)}
            </p>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              {records.length} {records.length === 1 ? 'track' : 'tracks'} cached in browser IndexedDB
            </p>
          </div>
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
            <HardDrive className="h-5 w-5" />
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-1.5">
          <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Licensing &amp; Offline Rights Policy</span>
          </div>
          <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
            Only verified direct-audio tracks with Public Domain or Creative Commons licenses may be downloaded for offline playback. Streaming-only, embedded, and restricted tracks cannot be cached offline.
          </p>
        </div>
      </div>

      {statusMessage && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-[13px] text-[var(--text-secondary)]">
          {statusMessage}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center text-[13px] text-[var(--text-muted)]">
          Loading local offline storage...
        </div>
      ) : records.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-10 text-center space-y-3">
          <Download className="mx-auto h-8 w-8 text-[var(--text-muted)]" />
          <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
            No Offline Tracks Yet
          </h2>
          <p className="mx-auto max-w-md text-[13px] text-[var(--text-secondary)]">
            Search the catalog for open-license audio tracks, then open the Expanded Player and click the Download icon to save authorized tracks for offline listening.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] divide-y divide-[var(--border-subtle)]">
          {records.map((record) => (
            <div
              key={record.trackId}
              className="flex items-center justify-between gap-4 p-4 hover:bg-[var(--bg-surface-elevated)]/60 transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <Artwork
                  src={record.track.artworkUrl}
                  alt={record.track.title}
                  size="sm"
                />
                <div className="min-w-0">
                  <p className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                    {record.track.title}
                  </p>
                  <p className="text-[12px] text-[var(--text-secondary)] truncate">
                    {record.track.artist}
                    {record.track.album ? ` · ${record.track.album}` : ''}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)] truncate">
                    {record.licenseSummary} · {formatBytes(record.sizeBytes)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="hidden sm:inline font-mono-tabular text-[12px] text-[var(--text-muted)] mr-1">
                  {record.track.durationSec > 0
                    ? formatDuration(record.track.durationSec)
                    : '--:--'}
                </span>
                <button
                  type="button"
                  onClick={() => void handlePlayOffline(record)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-[12px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Play Offline</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRemove(record.trackId)}
                  aria-label={`Remove ${record.track.title} from offline storage`}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] text-[var(--text-muted)] hover:border-rose-500/40 hover:text-rose-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
