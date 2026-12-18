import { useMemo, useState, type FormEvent } from 'react';
import { Check, Plus, X } from 'lucide-react';
import {
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../../core';
import { buildLiveTrackMap } from '../../services/music/charts/catalogLookup';
import { useLatestCharts } from '../../services/music/charts/useLatestCharts';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { Artwork } from '../ui/Artwork';

export function AddToPlaylistModal() {
  const trackId = useNavigationStore((s) => s.addToPlaylistTrackId);
  const openAddToPlaylistModal = useNavigationStore((s) => s.openAddToPlaylistModal);

  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const addTrackToPlaylist = useLibraryStore((s) => s.addTrackToPlaylist);
  const removeTrackFromPlaylist = useLibraryStore((s) => s.removeTrackFromPlaylist);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);

  const queue = usePlayerStore((s) => s.queue);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const recordDiscoveredTrack = usePersonalizationStore((s) => s.recordDiscoveredTrack);
  const { data: latestCharts } = useLatestCharts();

  const [newName, setNewName] = useState('');

  const track = useMemo(() => {
    if (!trackId) return null;
    const map = buildLiveTrackMap(discoveredTracks, queue, latestCharts);
    return map.get(trackId) ?? null;
  }, [discoveredTracks, latestCharts, queue, trackId]);

  if (!trackId || !track) return null;

  const handleCreateQuick = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    recordDiscoveredTrack(track);
    createPlaylist(trimmed, '', [track.id]);
    setNewName('');
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-to-playlist-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex min-w-0 items-center gap-3">
            <Artwork src={track.artworkUrl} alt={track.album} size="xs" />
            <div className="min-w-0">
              <h2
                id="add-to-playlist-title"
                className="font-display text-[15px] font-semibold text-[var(--text-primary)] truncate"
              >
                Add to Playlist
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)] truncate">
                {track.title} · {track.artist}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openAddToPlaylistModal(null)}
            aria-label="Close add to playlist modal"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Existing user playlists */}
        <div className="mt-4 max-h-60 overflow-y-auto space-y-1.5">
          {userPlaylists.length === 0 ? (
            <p className="py-4 text-center text-[13px] text-[var(--text-muted)]">
              Create your first playlist below to save this track.
            </p>
          ) : (
            userPlaylists.map((playlist) => {
              const containsTrack = playlist.trackIds.includes(track.id);
              return (
                <button
                  key={playlist.id}
                  type="button"
                  onClick={() => {
                    recordDiscoveredTrack(track);
                    if (containsTrack) {
                      removeTrackFromPlaylist(playlist.id, track.id);
                    } else {
                      addTrackToPlaylist(playlist.id, track.id);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                      {playlist.name}
                    </p>
                    <p className="text-[12px] text-[var(--text-muted)]">
                      {playlist.trackIds.length}{' '}
                      {playlist.trackIds.length === 1 ? 'track' : 'tracks'}
                    </p>
                  </div>
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                      containsTrack
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                        : 'border-[var(--border-strong)] text-[var(--text-muted)]'
                    }`}
                  >
                    {containsTrack ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Quick create new playlist */}
        <form
          onSubmit={handleCreateQuick}
          className="mt-4 flex items-center gap-2 border-t border-[var(--border-subtle)] pt-4"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New playlist name..."
            aria-label="New playlist name"
            className="h-10 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!newName.trim()}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Create</span>
          </button>
        </form>
      </div>
    </div>
  );
}
