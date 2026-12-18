import { useCallback, useEffect, useState } from 'react';
import {
  Download,
  ExternalLink,
  ListMusic,
  Loader2,
  Play,
  RefreshCw,
  Search,
} from 'lucide-react';
import { unifiedTrackToDemoTrack } from '../../components/music/UnifiedResultCards';
import { Artwork } from '../../components/ui/Artwork';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { useLibraryStore, useNavigationStore, usePlayerStore } from '../../core';
import { musicApiClient } from '../../services/music/client/MusicApiClient';
import type {
  NormalizedSpotifyPlaylistDetail,
  NormalizedSpotifyPlaylistSummary,
} from '../../services/music/providers/spotify/SpotifyProvider';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { validateSafeExternalPlaybackUrl } from '../../services/playback/MediaUrlValidator';
import { type SpotifyAccountStatus, SpotifyConnectCard } from './SpotifyConnectCard';

export function SpotifyPlaylistsSection() {
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);
  const updatePlaylistArtwork = useLibraryStore((s) => s.updatePlaylistArtwork);
  const openPlaylist = useNavigationStore((s) => s.openPlaylist);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const recordDiscoveredTrack = usePersonalizationStore((s) => s.recordDiscoveredTrack);

  const [accountStatus, setAccountStatus] = useState<SpotifyAccountStatus | null>(null);
  const [playlists, setPlaylists] = useState<readonly NormalizedSpotifyPlaylistSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [playlistInput, setPlaylistInput] = useState('');
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [selectedPlaylist, setSelectedPlaylist] =
    useState<NormalizedSpotifyPlaylistDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);

  const loadUserPlaylists = useCallback(async (signal?: AbortSignal) => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await musicApiClient.getUserSpotifyPlaylists(signal);
      if (signal?.aborted) return;
      setPlaylists(res.playlists);
    } catch (err) {
      if (signal?.aborted) return;
      setListError(err instanceof Error ? err.message : 'Unable to load Spotify playlists.');
    } finally {
      if (!signal?.aborted) setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    if (!accountStatus?.connected) {
      setPlaylists([]);
      return;
    }
    const controller = new AbortController();
    void loadUserPlaylists(controller.signal);
    return () => controller.abort();
  }, [accountStatus?.connected, loadUserPlaylists]);

  const loadPlaylistDetail = async (idOrUrl: string) => {
    const clean = idOrUrl.trim();
    if (!clean) return;
    setLoadingDetail(true);
    setDetailError(null);
    setImportMessage(null);
    try {
      const res = await musicApiClient.getSpotifyPlaylistDetail(clean);
      setSelectedPlaylist(res.playlist);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Unable to load Spotify playlist.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handlePlaySpotifyPlaylist = (detail: NormalizedSpotifyPlaylistDetail) => {
    if (detail.tracks.length === 0) return;
    const playableTracks = detail.tracks.map((t) => {
      const playable = unifiedTrackToDemoTrack(t);
      recordDiscoveredTrack(playable);
      return playable;
    });
    playQueue(playableTracks, 0, { contextLabel: detail.name });
  };

  const handleImportSpotifyPlaylist = (detail: NormalizedSpotifyPlaylistDetail) => {
    if (detail.tracks.length === 0) return;
    const playableTracks = detail.tracks.map((t) => {
      const playable = unifiedTrackToDemoTrack(t);
      recordDiscoveredTrack(playable);
      return playable;
    });

    const created = createPlaylist(
      detail.name,
      detail.description || `Imported from Spotify (${detail.ownerName})`,
      playableTracks.map((t) => t.id),
      Boolean(detail.isPublic),
    );
    if (detail.artworkUrl) {
      updatePlaylistArtwork(created.id, detail.artworkUrl);
    }
    setImportMessage(
      `Imported "${created.name}" (${playableTracks.length} tracks) into Your Playlists.`,
    );
    openPlaylist(created.id);
  };

  return (
    <section aria-labelledby="spotify-playlists-heading" className="space-y-4">
      <SectionHeader
        headingId="spotify-playlists-heading"
        title="Spotify Playlists"
        subtitle="Browse your connected Spotify library or load any public Spotify playlist URL or ID"
      />

      <SpotifyConnectCard compact onConnectionChanged={setAccountStatus} />

      {/* Public Playlist Lookup by URL or ID */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadPlaylistDetail(playlistInput);
        }}
        className="flex flex-col sm:flex-row gap-2.5"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-muted)]" />
          <input
            type="text"
            value={playlistInput}
            onChange={(e) => setPlaylistInput(e.target.value)}
            placeholder="Paste Spotify Playlist URL, URI, or ID (e.g. https://open.spotify.com/playlist/...)"
            aria-label="Spotify playlist URL or ID"
            className="w-full h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-10 pr-3.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-emerald-400/60 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={loadingDetail || !playlistInput.trim()}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
        >
          {loadingDetail ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ListMusic className="h-4 w-4 text-emerald-400" />
          )}
          <span>Load Playlist</span>
        </button>
      </form>

      {detailError && (
        <p role="alert" className="text-[12px] text-rose-300">
          {detailError}
        </p>
      )}
      {importMessage && (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-[12px] text-emerald-200">
          {importMessage}
        </p>
      )}

      {/* Selected Playlist Tracks Preview */}
      {selectedPlaylist && (
        <div className="rounded-2xl border border-emerald-500/30 bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <Artwork
                src={selectedPlaylist.artworkUrl}
                alt={`${selectedPlaylist.name} cover`}
                size="md"
              />
              <div className="min-w-0">
                <h3 className="truncate font-display text-[17px] font-semibold text-[var(--text-primary)]">
                  {selectedPlaylist.name}
                </h3>
                <p className="text-[12px] text-[var(--text-secondary)]">
                  By {selectedPlaylist.ownerName} · {selectedPlaylist.tracks.length} loaded tracks
                </p>
                {selectedPlaylist.description && (
                  <p className="mt-1 line-clamp-2 text-[12px] text-[var(--text-muted)]">
                    {selectedPlaylist.description}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={selectedPlaylist.tracks.length === 0}
                onClick={() => handlePlaySpotifyPlaylist(selectedPlaylist)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 text-[12px] font-semibold text-neutral-950 hover:bg-emerald-400 disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Play Queue</span>
              </button>
              <button
                type="button"
                disabled={selectedPlaylist.tracks.length === 0}
                onClick={() => handleImportSpotifyPlaylist(selectedPlaylist)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-emerald-400/50 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5 text-emerald-400" />
                <span>Import to Melody X</span>
              </button>
              {validateSafeExternalPlaybackUrl(selectedPlaylist.externalUrl) && (
                <a
                  href={validateSafeExternalPlaybackUrl(selectedPlaylist.externalUrl)!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span>Spotify</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>

          <ul className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70">
            {selectedPlaylist.tracks.map((track, idx) => (
              <li
                key={`${track.id}-${idx}`}
                className="flex items-center justify-between gap-3 px-3.5 py-2 text-[12px]"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-[var(--text-primary)]">
                    {track.title}
                  </p>
                  <p className="truncate text-[11px] text-[var(--text-muted)]">
                    {track.artist}
                    {typeof track.metadata.spotifyId === 'string'
                      ? ` · ID: ${track.metadata.spotifyId}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const queue = selectedPlaylist.tracks.map((item) => {
                      const playable = unifiedTrackToDemoTrack(item);
                      recordDiscoveredTrack(playable);
                      return playable;
                    });
                    playQueue(queue, idx, { contextLabel: selectedPlaylist.name });
                  }}
                  aria-label={`Play ${track.title}`}
                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                >
                  <Play className="h-3 w-3 fill-current" />
                  <span>Play</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* User's Connected Spotify Playlists Grid */}
      {accountStatus?.connected && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-[12px] font-medium text-[var(--text-secondary)]">
              Your Spotify Account Playlists ({playlists.length})
            </p>
            <button
              type="button"
              onClick={() => void loadUserPlaylists()}
              disabled={loadingList}
              className="inline-flex items-center gap-1 text-[12px] text-[var(--accent-text)] hover:underline disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loadingList ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {listError && (
            <p className="text-[12px] text-rose-300">{listError}</p>
          )}

          {loadingList && playlists.length === 0 ? (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-[12px] text-[var(--text-muted)]">
              Loading your Spotify playlists...
            </div>
          ) : playlists.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {playlists.map((pl) => (
                <div
                  key={pl.id}
                  className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 hover:border-emerald-400/40"
                >
                  <Artwork src={pl.artworkUrl} alt={pl.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <h4 className="truncate font-display text-[14px] font-semibold text-[var(--text-primary)]">
                      {pl.name}
                    </h4>
                    <p className="truncate text-[11px] text-[var(--text-muted)]">
                      {pl.trackCount} tracks · {pl.ownerName}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadPlaylistDetail(pl.id)}
                    className="rounded-lg bg-emerald-500/15 px-3 py-1.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 shrink-0"
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
