import { useMemo, useState } from 'react';
import { ArrowLeft, Clock, Play, Trash2 } from 'lucide-react';
import {
  formatDuration,
  getTrackById,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../../core';
import { Artwork } from '../../components/ui/Artwork';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import {
  cleanDisplayTitle,
  computeCanonicalTrackId,
} from '../../services/music/core/CanonicalTrackIdentity';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { useAuthStore } from '../authentication/authStore';
import { STANDARD_LISTEN_THRESHOLD_SEC } from './listeningTracker';

export function RecentlyPlayedScreen() {
  const goBack = useNavigationStore((s) => s.goBack);
  const navigate = useNavigationStore((s) => s.navigate);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const clearListeningHistory = useLibraryStore((s) => s.clearListeningHistory);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const mode = useAuthStore((s) => s.mode);

  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const unifiedHistoryItems = useMemo(() => {
    const discoveredById = new Map(discoveredTracks.map((t) => [t.id, t]));
    const discoveredByCanon = new Map(
      discoveredTracks.map((t) => [
        t.canonicalId ??
          computeCanonicalTrackId({
            id: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album,
            isrc: t.isrc,
          }),
        t,
      ]),
    );

    const grouped = new Map<
      string,
      {
        id: string;
        canonicalId: string;
        title: string;
        artist: string;
        album: string | null;
        artworkUrl: string | null;
        playedAt: string;
        durationPlayed: number;
        playCount: number;
        playable: ReturnType<typeof getTrackById> | (typeof discoveredTracks)[number] | null;
      }
    >();

    for (const entry of listeningHistory) {
      const catalogTrack = getTrackById(entry.trackId);
      const discovered = discoveredById.get(entry.trackId);
      const rawTitle = entry.title ?? catalogTrack?.title ?? discovered?.title ?? entry.trackId;
      const title = cleanDisplayTitle(rawTitle);
      const artist = entry.artist ?? catalogTrack?.artist ?? discovered?.artist ?? 'Unknown Artist';
      const album = entry.album ?? catalogTrack?.album ?? discovered?.album ?? null;
      const canonicalId = computeCanonicalTrackId({
        id: entry.trackId,
        canonicalId: catalogTrack?.canonicalId ?? discovered?.canonicalId,
        title,
        artist,
        album,
        isrc: catalogTrack?.isrc ?? discovered?.isrc,
      });

      const playable =
        catalogTrack ?? discovered ?? discoveredByCanon.get(canonicalId) ?? null;

      const existing = grouped.get(canonicalId);
      if (!existing) {
        grouped.set(canonicalId, {
          id: entry.id,
          canonicalId,
          title,
          artist,
          album,
          artworkUrl:
            entry.artworkUrl ?? catalogTrack?.artworkUrl ?? discovered?.artworkUrl ?? null,
          playedAt: entry.playedAt,
          durationPlayed: entry.durationPlayed,
          playCount: 1,
          playable,
        });
      } else {
        existing.playCount += 1;
        existing.durationPlayed += entry.durationPlayed;
        if (!existing.artworkUrl) {
          existing.artworkUrl =
            entry.artworkUrl ?? catalogTrack?.artworkUrl ?? discovered?.artworkUrl ?? null;
        }
        if (!existing.playable && playable) {
          existing.playable = playable;
        }
      }
    }

    return Array.from(grouped.values());
  }, [listeningHistory, discoveredTracks]);

  return (
    <div className="space-y-8 max-w-4xl">
      <div className="hidden md:flex">
        <button
          type="button"
          onClick={goBack}
          className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back</span>
        </button>
      </div>

      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-6">
        <div>
          <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
            Recently Played
          </h1>
          <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
            Tracks played for at least {STANDARD_LISTEN_THRESHOLD_SEC}s (or 50% for short tracks).{' '}
            {mode === 'authenticated'
              ? 'Synced with your cloud account.'
              : 'Saved locally in Guest Mode.'}
          </p>
        </div>

        {listeningHistory.length > 0 && (
          <button
            type="button"
            onClick={() => setConfirmClearOpen(true)}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#EF4444]/30 bg-[#DC2626]/10 px-4 text-[13px] font-medium text-[#FCA5A5] hover:bg-[#DC2626]/20 whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear History</span>
          </button>
        )}
      </header>

      {unifiedHistoryItems.length === 0 ? (
        <EmptyState
          icon={<Clock className="h-5 w-5" />}
          title="No listening history yet"
          description="Listen to any song past the 30-second threshold and it will appear here automatically."
          actionLabel="Discover Music"
          onAction={() => navigate('search')}
        />
      ) : (
        <div className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          {unifiedHistoryItems.map((item) => {
            const playedDate = new Date(item.playedAt);

            return (
              <div
                key={item.canonicalId}
                className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-[var(--bg-surface-elevated)] transition-colors"
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <Artwork src={item.artworkUrl} alt={item.title} size="xs" />
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                      {item.title}
                    </p>
                    <p className="truncate text-[12px] text-[var(--text-secondary)]">
                      {item.artist}
                      {item.album && item.album !== 'Single' && (
                        <>
                          <span aria-hidden="true" className="mx-1.5 text-[var(--text-muted)]">
                            ·
                          </span>
                          <span>{item.album}</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <div className="hidden sm:block text-right">
                    <p className="font-mono-tabular text-[12px] text-[var(--text-secondary)]">
                      {item.playCount > 1 ? `${item.playCount} plays · ` : ''}
                      {formatDuration(item.durationPlayed)} played
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {Number.isNaN(playedDate.getTime())
                        ? ''
                        : playedDate.toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                    </p>
                  </div>

                  {item.playable && (
                    <button
                      type="button"
                      onClick={() => playTrack(item.playable!, undefined, 'Recently Played')}
                      aria-label={`Play ${item.title}`}
                      className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] transition-colors"
                    >
                      <Play className="h-4 w-4 fill-current" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmClearOpen}
        title="Clear listening history?"
        description={
          mode === 'authenticated'
            ? 'This will remove your listening history from this device and your cloud account.'
            : 'This will remove your local listening history from this device.'
        }
        confirmLabel="Clear History"
        destructive
        onConfirm={() => {
          clearListeningHistory();
          setConfirmClearOpen(false);
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
