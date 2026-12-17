import { ArrowDown, ArrowUp, Trash2, X } from 'lucide-react';
import {
  formatDuration,
  useNavigationStore,
  usePlayerStore,
} from '../../core';
import { Artwork } from '../ui/Artwork';

export function QueueDrawer() {
  const isQueueOpen = useNavigationStore((s) => s.isQueueOpen);
  const setQueueOpen = useNavigationStore((s) => s.setQueueOpen);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const status = usePlayerStore((s) => s.status);
  const contextLabel = usePlayerStore((s) => s.contextLabel);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  if (!isQueueOpen) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button
        type="button"
        aria-label="Close queue backdrop"
        onClick={() => setQueueOpen(false)}
        className="flex-1 bg-black/55 backdrop-blur-[2px]"
      />
      <aside
        aria-label="Playback queue"
        className="flex h-full w-full max-w-[400px] flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)]"
      >
        <div className="flex h-16 items-center justify-between border-b border-[var(--border-subtle)] px-5">
          <div className="min-w-0">
            <h2 className="font-display text-[15px] font-semibold text-[var(--text-primary)] truncate">
              Playback Queue
            </h2>
            <p className="text-[12px] text-[var(--text-muted)] truncate">
              {contextLabel} · {queue.length} {queue.length === 1 ? 'track' : 'tracks'} ·{' '}
              <span className="capitalize">{status}</span>
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {queue.length > 0 && (
              <button
                type="button"
                onClick={clearQueue}
                className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              aria-label="Close queue"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4">
          {queue.length === 0 ? (
            <p className="px-3 py-8 text-center text-[13px] text-[var(--text-muted)]">
              Your playback queue is empty. Select a track from Home, Explore, or Search to begin.
            </p>
          ) : (
            <ul className="space-y-1">
              {queue.map((track, idx) => {
                const isCurrent = idx === currentIndex;
                return (
                  <li
                    key={`${track.id}-${idx}`}
                    className={`group flex items-center gap-1.5 rounded-xl px-2 py-2 transition-colors ${
                      isCurrent
                        ? 'bg-[var(--accent-soft)]'
                        : 'hover:bg-[var(--bg-surface-elevated)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectQueueIndex(idx, true)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none"
                    >
                      <Artwork
                        src={track.artworkUrl}
                        alt={`${track.album} artwork`}
                        size="xs"
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className={`truncate text-[13px] font-medium ${
                            isCurrent ? 'text-[var(--accent-text)]' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {track.title}
                        </p>
                        <p className="truncate text-[11px] text-[var(--text-muted)]">
                          {track.artist}
                          {track.album && track.album !== 'Single' ? ` · ${track.album}` : ''}
                        </p>
                      </div>
                    </button>

                    <span className="font-mono-tabular text-[11px] text-[var(--text-muted)] shrink-0 mr-1">
                      {track.durationSec > 0 ? formatDuration(track.durationSec) : '--:--'}
                    </span>

                    <div className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => reorderQueue(idx, idx - 1)}
                        aria-label={`Move ${track.title} up in queue`}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-25 disabled:pointer-events-none"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === queue.length - 1}
                        onClick={() => reorderQueue(idx, idx + 1)}
                        aria-label={`Move ${track.title} down in queue`}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-25 disabled:pointer-events-none"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromQueue(idx)}
                        aria-label={`Remove ${track.title} from queue`}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[#DC2626]/15 hover:text-[#EF4444]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
