import { useState } from 'react';
import { AlertCircle, CheckCircle2, CloudUpload, X } from 'lucide-react';
import type {
  GuestMigrationProgress,
  GuestMigrationResult,
  GuestMigrationSelection,
} from '../../services/supabase/types';
import { useAuthStore } from './authStore';

export function GuestMigrationModal() {
  const prompt = useAuthStore((s) => s.guestMigrationPrompt);
  const dismissMigrationPrompt = useAuthStore((s) => s.dismissMigrationPrompt);
  const runGuestMigration = useAuthStore((s) => s.runGuestMigration);

  const [selection, setSelection] = useState<GuestMigrationSelection>({
    importPlaylists: true,
    importFavorites: true,
    importSavedAlbums: true,
    importFollowedArtists: true,
    importHistory: true,
  });
  const [progress, setProgress] = useState<GuestMigrationProgress | null>(null);
  const [result, setResult] = useState<GuestMigrationResult | null>(null);
  const [isMigrating, setIsMigrating] = useState(false);

  if (!prompt) return null;

  const { summary } = prompt;
  const nothingSelected =
    (!selection.importPlaylists || summary.playlistsCount === 0) &&
    (!selection.importFavorites || summary.favoritesCount === 0) &&
    (!selection.importSavedAlbums || summary.savedAlbumsCount === 0) &&
    (!selection.importFollowedArtists || summary.followedArtistsCount === 0) &&
    (!selection.importHistory || summary.historyCount === 0);

  const handleImport = async () => {
    setIsMigrating(true);
    const outcome = await runGuestMigration(selection, (p) => setProgress(p));
    setIsMigrating(false);
    if (outcome) {
      setResult(outcome);
    }
  };

  const rows: {
    key: keyof GuestMigrationSelection;
    label: string;
    count: number;
  }[] = [
    { key: 'importPlaylists', label: 'Local Playlists', count: summary.playlistsCount },
    { key: 'importFavorites', label: 'Favorite Tracks', count: summary.favoritesCount },
    { key: 'importSavedAlbums', label: 'Saved Albums', count: summary.savedAlbumsCount },
    { key: 'importFollowedArtists', label: 'Followed Artists', count: summary.followedArtistsCount },
    { key: 'importHistory', label: 'Listening History', count: summary.historyCount },
  ];

  const pct = progress
    ? Math.round((progress.completedSteps / Math.max(1, progress.totalSteps)) * 100)
    : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="guest-migration-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
              <CloudUpload className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="guest-migration-title"
                className="font-display text-[18px] font-semibold text-[var(--text-primary)]"
              >
                Import Guest Library
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)]">
                Existing cloud records are preserved and duplicates are skipped automatically.
              </p>
            </div>
          </div>
          {!isMigrating && (
            <button
              type="button"
              onClick={dismissMigrationPrompt}
              aria-label="Skip guest library import"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {result ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-[13px] text-emerald-100 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>Import Complete</span>
              </div>
              <p className="text-[12px] text-emerald-200">
                Imported {result.playlistsImported} playlist(s), {result.favoritesImported}{' '}
                favorite(s), {result.savedAlbumsImported} album(s), {result.followedArtistsImported}{' '}
                artist(s), and {result.historyImported} history entry/entries.
                {result.skippedDuplicates > 0
                  ? ` Skipped ${result.skippedDuplicates} duplicate item(s).`
                  : ''}
              </p>
            </div>

            {result.failures.length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-[12px] text-amber-200 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold text-amber-100">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>Some items could not be imported:</span>
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {result.failures.slice(0, 5).map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={dismissMigrationPrompt}
                className="inline-flex h-10 items-center rounded-xl bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {rows.map((row) => (
                <label
                  key={row.key}
                  className={`flex items-center justify-between gap-3 px-4 py-3 text-[13px] ${
                    row.count === 0 ? 'opacity-45' : 'cursor-pointer'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      disabled={isMigrating || row.count === 0}
                      checked={selection[row.key] && row.count > 0}
                      onChange={(e) =>
                        setSelection((prev) => ({
                          ...prev,
                          [row.key]: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 rounded accent-[var(--accent)]"
                    />
                    <span className="font-medium text-[var(--text-primary)]">{row.label}</span>
                  </div>
                  <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                    {row.count} new
                  </span>
                </label>
              ))}
            </div>

            {progress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                  <span>{progress.message}</span>
                  <span className="font-mono-tabular">{pct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface-elevated)]">
                  <div
                    className="h-full bg-[var(--accent)] transition-all duration-200"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={isMigrating}
                onClick={dismissMigrationPrompt}
                className="inline-flex h-10 items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              >
                Skip for Now
              </button>
              <button
                type="button"
                disabled={isMigrating || nothingSelected}
                onClick={() => void handleImport()}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                <CloudUpload className="h-4 w-4" />
                <span>{isMigrating ? 'Importing...' : 'Import Selected'}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
