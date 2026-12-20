import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CheckSquare,
  Copy,
  Download,
  ExternalLink,
  ListMusic,
  Loader2,
  LogOut,
  RefreshCw,
  Square,
  Youtube,
} from 'lucide-react';
import { Artwork } from '../../components/ui/Artwork';
import { useLibraryStore, useNavigationStore } from '../../core';
import type { ImportSourceProvider } from '../../core/types/music';
import {
  importSingleExternalPlaylist,
  type ExternalPlaylistCandidate,
  type PlaylistImportProgress,
  type PlaylistImportSummary,
} from '../../services/import/PlaylistImportService';
import { musicApiClient } from '../../services/music/client/MusicApiClient';

interface AccountStatus {
  readonly connected: boolean;
  readonly configured: boolean;
  readonly callbackUrl: string;
  readonly displayName: string | null;
}

function getSourceLabel(source: ImportSourceProvider): string {
  return source === 'spotify' ? 'Spotify' : 'YouTube';
}

function SpotifyGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.59 14.42a.75.75 0 0 1-1.03.25c-2.82-1.72-6.37-2.11-10.55-1.16a.75.75 0 0 1-.33-1.46c4.58-1.04 8.5-.6 11.66 1.33.36.22.47.68.25 1.04Zm1.47-3.27a.94.94 0 0 1-1.29.31c-3.23-1.99-8.15-2.56-11.96-1.4a.94.94 0 0 1-.55-1.8c4.36-1.32 9.78-.68 13.49 1.6.44.27.58.85.31 1.29Zm.13-3.41C14.32 7.45 7.93 7.24 4.23 8.36a1.12 1.12 0 1 1-.65-2.15c4.25-1.29 11.31-1.04 15.77 1.61a1.12 1.12 0 0 1-1.16 1.92Z" />
    </svg>
  );
}

export function ImportPlaylistsSection() {
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const openPlaylist = useNavigationStore((s) => s.openPlaylist);

  const [selectedSource, setSelectedSource] = useState<ImportSourceProvider>('spotify');
  const [spotifyStatus, setSpotifyStatus] = useState<AccountStatus>({
    connected: false,
    configured: true,
    callbackUrl: '',
    displayName: null,
  });
  const [googleStatus, setGoogleStatus] = useState<AccountStatus>({
    connected: false,
    configured: true,
    callbackUrl: '',
    displayName: null,
  });

  const [statusLoading, setStatusLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [playlists, setPlaylists] = useState<ExternalPlaylistCandidate[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<PlaylistImportProgress | null>(null);
  const [summaries, setSummaries] = useState<PlaylistImportSummary[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const popupRef = useRef<Window | null>(null);

  const activeAccount = selectedSource === 'spotify' ? spotifyStatus : googleStatus;

  const importedLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const pl of userPlaylists) {
      if (pl.source && pl.sourcePlaylistId) {
        map.set(`${pl.source}:${pl.sourcePlaylistId}`, pl.id);
      }
    }
    return map;
  }, [userPlaylists]);

  const loadStatuses = useCallback(async () => {
    setStatusLoading(true);
    try {
      const [sp, gg] = await Promise.allSettled([
        musicApiClient.getSpotifyAuthStatus(),
        musicApiClient.getGoogleAuthStatus(),
      ]);

      if (sp.status === 'fulfilled') {
        setSpotifyStatus({
          connected: sp.value.connected,
          configured: sp.value.configured,
          callbackUrl: sp.value.callbackUrl,
          displayName: sp.value.user?.displayName ?? null,
        });
      }
      if (gg.status === 'fulfilled') {
        setGoogleStatus({
          connected: gg.value.connected,
          configured: gg.value.configured,
          callbackUrl: gg.value.callbackUrl,
          displayName: gg.value.user?.displayName ?? null,
        });
      }
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadPlaylistsForSource = useCallback(async (source: ImportSourceProvider) => {
    setPlaylistsLoading(true);
    setError(null);
    setSelectedIds(new Set());
    try {
      if (source === 'spotify') {
        const res = await musicApiClient.getUserSpotifyPlaylists();
        const items: ExternalPlaylistCandidate[] = res.playlists.map((pl) => ({
          id: pl.id,
          source: 'spotify',
          name: pl.name,
          description: pl.description,
          artworkUrl: pl.artworkUrl,
          ownerName: pl.ownerName,
          trackCount: pl.trackCount,
          visibilityLabel: pl.isPublic === false ? 'Private' : 'Public',
          externalUrl: pl.externalUrl,
        }));
        setPlaylists(items);
      } else {
        const collected: ExternalPlaylistCandidate[] = [];
        let pageToken: string | undefined;
        let guard = 0;
        do {
          const page = await musicApiClient.getUserYouTubePlaylistsPage({
            pageToken,
            maxResults: 50,
          });
          for (const pl of page.playlists) {
            collected.push({
              id: pl.id,
              source: 'youtube',
              name: pl.name,
              description: pl.description,
              artworkUrl: pl.artworkUrl,
              ownerName: pl.ownerName,
              trackCount: pl.trackCount,
              visibilityLabel:
                pl.privacyStatus === 'private'
                  ? 'Private'
                  : pl.privacyStatus === 'unlisted'
                    ? 'Unlisted'
                    : 'Public',
              externalUrl: pl.externalUrl,
            });
          }
          pageToken = page.nextPageToken ?? undefined;
          guard += 1;
        } while (pageToken && guard < 5);
        setPlaylists(collected);
      }
    } catch (err) {
      setPlaylists([]);
      setError(
        err instanceof Error
          ? err.message
          : `Unable to load your ${getSourceLabel(source)} playlists.`,
      );
    } finally {
      setPlaylistsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatuses();
  }, [loadStatuses]);

  useEffect(() => {
    if (activeAccount.connected) {
      void loadPlaylistsForSource(selectedSource);
    } else {
      setPlaylists([]);
      setSelectedIds(new Set());
      setError(null);
    }
  }, [activeAccount.connected, selectedSource, loadPlaylistsForSource]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (!data?.type) return;

      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        setConnecting(false);
        setError(null);
        void loadStatuses().then(() => {
          if (selectedSource === 'spotify') {
            void loadPlaylistsForSource('spotify');
          }
        });
      } else if (data.type === 'GOOGLE_OAUTH_AUTH_SUCCESS') {
        setConnecting(false);
        setError(null);
        void loadStatuses().then(() => {
          if (selectedSource === 'youtube') {
            void loadPlaylistsForSource('youtube');
          }
        });
      } else if (
        data.type === 'OAUTH_AUTH_ERROR' ||
        data.type === 'GOOGLE_OAUTH_AUTH_ERROR'
      ) {
        setConnecting(false);
        setError(data.error || 'Authorization was cancelled or failed.');
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [loadStatuses, loadPlaylistsForSource, selectedSource]);

  const handleConnect = async () => {
    setConnecting(true);
    setError(null);
    try {
      const auth =
        selectedSource === 'spotify'
          ? await musicApiClient.getSpotifyAuthUrl('import')
          : await musicApiClient.getGoogleAuthUrl();

      const popup = window.open(
        auth.url,
        `melodyx-${selectedSource}-oauth`,
        'width=520,height=700,menubar=no,toolbar=no,status=no',
      );
      popupRef.current = popup;
      if (!popup) {
        setConnecting(false);
        setError('Popup window was blocked. Allow popups for this site and try again.');
        return;
      }

      const pollTimer = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(pollTimer);
          setConnecting(false);
        }
      }, 600);
    } catch (err) {
      setConnecting(false);
      setError(
        err instanceof Error
          ? err.message
          : `Unable to start ${getSourceLabel(selectedSource)} sign-in.`,
      );
    }
  };

  const handleDisconnect = async () => {
    setError(null);
    try {
      if (selectedSource === 'spotify') {
        await musicApiClient.logoutSpotify();
        setSpotifyStatus((prev) => ({ ...prev, connected: false, displayName: null }));
      } else {
        await musicApiClient.logoutGoogle();
        setGoogleStatus((prev) => ({ ...prev, connected: false, displayName: null }));
      }
      setPlaylists([]);
      setSelectedIds(new Set());
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Unable to disconnect ${getSourceLabel(selectedSource)}.`,
      );
    }
  };

  const handleCopyCallback = async () => {
    const url = activeAccount.callbackUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCallback(true);
      window.setTimeout(() => setCopiedCallback(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const toggleSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === playlists.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(playlists.map((p) => p.id)));
    }
  };

  const selectedPlaylists = useMemo(
    () => playlists.filter((p) => selectedIds.has(p.id)),
    [playlists, selectedIds],
  );

  const selectedTrackTotal = useMemo(
    () => selectedPlaylists.reduce((sum, p) => sum + p.trackCount, 0),
    [selectedPlaylists],
  );

  const handleStartImport = async () => {
    if (selectedPlaylists.length === 0 || importing) return;
    setImporting(true);
    setError(null);
    setSummaries([]);
    const controller = new AbortController();
    abortRef.current = controller;

    const completed: PlaylistImportSummary[] = [];
    for (let idx = 0; idx < selectedPlaylists.length; idx += 1) {
      if (controller.signal.aborted) break;
      const summary = await importSingleExternalPlaylist({
        candidate: selectedPlaylists[idx],
        currentIndex: idx + 1,
        totalPlaylists: selectedPlaylists.length,
        allowYouTubeFallback: true,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      completed.push(summary);
      setSummaries([...completed]);
    }

    abortRef.current = null;
    setImporting(false);
  };

  const handleCancelImport = () => {
    abortRef.current?.abort();
  };

  const progressPercent = useMemo(() => {
    if (!progress || progress.totalTracks <= 0) return 0;
    return Math.min(100, Math.round((progress.processedTracks / progress.totalTracks) * 100));
  }, [progress]);

  return (
    <section className="space-y-6">
      <div className="space-y-1.5">
        <h2 className="font-display text-[22px] sm:text-[26px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
          Import Playlists
        </h2>
        <p className="text-[13px] sm:text-[14px] text-[var(--text-secondary)] max-w-2xl">
          Bring playlists from Spotify or YouTube into Melody X. We match each song to playable
          full-length Melody X sources and preserve original order and unmatched items.
        </p>
      </div>

      {/* Step 1: Source Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <button
          type="button"
          onClick={() => setSelectedSource('spotify')}
          className={`flex items-center gap-3.5 rounded-[20px] border p-4 text-left transition-all min-h-[76px] ${
            selectedSource === 'spotify'
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)]'
          }`}
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#1DB954]/15 text-[#1DB954]">
            <SpotifyGlyph className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-[var(--text-primary)]">Spotify</p>
            <p className="truncate text-[12px] text-[var(--text-secondary)]">
              {spotifyStatus.connected
                ? `Connected${spotifyStatus.displayName ? ` · ${spotifyStatus.displayName}` : ''}`
                : 'Read-only playlist import'}
            </p>
          </div>
          {spotifyStatus.connected && (
            <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setSelectedSource('youtube')}
          className={`flex items-center gap-3.5 rounded-[20px] border p-4 text-left transition-all min-h-[76px] ${
            selectedSource === 'youtube'
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)]'
          }`}
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-400">
            <Youtube className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-[var(--text-primary)]">YouTube</p>
            <p className="truncate text-[12px] text-[var(--text-secondary)]">
              {googleStatus.connected
                ? `Connected${googleStatus.displayName ? ` · ${googleStatus.displayName}` : ''}`
                : 'Google OAuth · Official API v3'}
            </p>
          </div>
          {googleStatus.connected && (
            <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-[var(--accent)]" />
          )}
        </button>
      </div>

      {/* Connection Card */}
      <div className="rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <p className="text-[15px] font-semibold text-[var(--text-primary)]">
              {activeAccount.connected
                ? `${getSourceLabel(selectedSource)} Account Connected`
                : `Connect your ${getSourceLabel(selectedSource)} account`}
            </p>
            <p className="text-[12px] text-[var(--text-secondary)]">
              {selectedSource === 'spotify'
                ? 'Uses official read-only scopes (playlist-read-private, playlist-read-collaborative). Audio is never extracted from Spotify.'
                : 'Uses official YouTube Data API v3 read-only access (youtube.readonly). Private or deleted videos are reported cleanly.'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {statusLoading ? (
              <Loader2 className="h-4 w-4 animate-spin text-[var(--text-muted)]" />
            ) : activeAccount.connected ? (
              <>
                <button
                  type="button"
                  onClick={() => void loadPlaylistsForSource(selectedSource)}
                  disabled={playlistsLoading || importing}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${playlistsLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  disabled={importing}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-3.5 text-[12px] font-medium text-rose-300 hover:bg-rose-500/10 disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Disconnect</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnect()}
                disabled={connecting || !activeAccount.configured}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-45"
              >
                {connecting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Connecting...</span>
                  </>
                ) : (
                  <>
                    <span>Connect {getSourceLabel(selectedSource)}</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {!activeAccount.configured && (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[12px] text-amber-100 space-y-1.5">
            <p className="font-semibold">
              {selectedSource === 'spotify'
                ? 'Spotify server credentials are not configured yet.'
                : 'Google OAuth server credentials are not configured yet.'}
            </p>
            <p className="text-amber-200/90">
              {selectedSource === 'spotify'
                ? 'Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET on the server to enable Spotify playlist import.'
                : 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server with YouTube Data API v3 enabled to import YouTube playlists.'}
            </p>
          </div>
        )}

        {activeAccount.callbackUrl && !activeAccount.connected && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium text-[var(--text-muted)]">
                OAuth Redirect URI
              </p>
              <p className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                {activeAccount.callbackUrl}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyCallback()}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
            >
              {copiedCallback ? (
                <>
                  <Check className="h-3 w-3 text-[var(--accent)]" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[12px] text-rose-100">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-300" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Step 2 & 3: Playlist Selection List */}
      {activeAccount.connected && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h3 className="text-[16px] font-semibold text-[var(--text-primary)]">
                Available Playlists
              </h3>
              <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                {playlists.length}
              </span>
            </div>

            {playlists.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  disabled={importing}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  {selectedIds.size === playlists.length ? (
                    <CheckSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
                  ) : (
                    <Square className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {selectedIds.size === playlists.length ? 'Clear All' : 'Select All'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleStartImport()}
                  disabled={selectedPlaylists.length === 0 || importing}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
                >
                  <Download className="h-4 w-4" />
                  <span>
                    Import Selected
                    {selectedPlaylists.length > 0
                      ? ` (${selectedPlaylists.length} · ${selectedTrackTotal} tracks)`
                      : ''}
                  </span>
                </button>
              </div>
            )}
          </div>

          {playlistsLoading ? (
            <div className="flex items-center justify-center gap-2.5 rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-12 text-[13px] text-[var(--text-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
              <span>Loading your {getSourceLabel(selectedSource)} playlists...</span>
            </div>
          ) : playlists.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-12 text-center">
              <ListMusic className="h-6 w-6 text-[var(--text-muted)]" />
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                No accessible playlists found
              </p>
              <p className="max-w-sm text-[12px] text-[var(--text-secondary)]">
                Create or follow playlists in {getSourceLabel(selectedSource)} and refresh this list.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {playlists.map((pl) => {
                const isSelected = selectedIds.has(pl.id);
                const existingMelodyId = importedLookup.get(`${pl.source}:${pl.id}`);
                return (
                  <div
                    key={pl.id}
                    className={`flex items-center gap-3.5 px-4 py-3 transition-colors ${
                      isSelected ? 'bg-[var(--accent-soft)]/50' : 'hover:bg-[var(--bg-surface-elevated)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSelection(pl.id)}
                      disabled={importing}
                      aria-label={isSelected ? `Deselect ${pl.name}` : `Select ${pl.name}`}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--accent)] disabled:opacity-50"
                    >
                      {isSelected ? (
                        <CheckSquare className="h-5 w-5" />
                      ) : (
                        <Square className="h-5 w-5 text-[var(--text-muted)]" />
                      )}
                    </button>

                    <Artwork src={pl.artworkUrl} alt={pl.name} size="sm" />

                    <button
                      type="button"
                      onClick={() => toggleSelection(pl.id)}
                      disabled={importing}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                          {pl.name}
                        </p>
                        {existingMelodyId && (
                          <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                            Imported
                          </span>
                        )}
                      </div>
                      {pl.description && (
                        <p className="truncate text-[12px] text-[var(--text-secondary)]">
                          {pl.description}
                        </p>
                      )}
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {pl.trackCount} {pl.trackCount === 1 ? 'track' : 'tracks'} ·{' '}
                        {getSourceLabel(pl.source)} · {pl.visibilityLabel}
                        {pl.ownerName ? ` · ${pl.ownerName}` : ''}
                      </p>
                    </button>

                    {existingMelodyId && (
                      <button
                        type="button"
                        onClick={() => openPlaylist(existingMelodyId)}
                        className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] px-3 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
                      >
                        <span>Open</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Step 4: Live Import Progress */}
      {progress && (
        <div className="rounded-[20px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                {progress.phase === 'completed'
                  ? 'Import complete'
                  : progress.phase === 'cancelled'
                    ? 'Import cancelled'
                    : progress.phase === 'error'
                      ? 'Import encountered an error'
                      : `Importing ${progress.currentPlaylistIndex} of ${progress.totalPlaylists}: ${progress.currentPlaylistName}`}
              </p>
              <p className="text-[12px] text-[var(--text-secondary)]">
                {progress.statusMessage}
              </p>
            </div>
            {importing && (
              <button
                type="button"
                onClick={handleCancelImport}
                className="rounded-full border border-[var(--border-subtle)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface-elevated)]">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
              style={{ width: `${progress.phase === 'completed' ? 100 : progressPercent}%` }}
            />
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-[var(--text-secondary)] font-mono-tabular">
            <span>Matched: {progress.matchedCount}</span>
            <span>Needs review: {progress.needsReviewCount}</span>
            <span>Unmatched: {progress.unmatchedCount}</span>
            <span>Duplicates: {progress.duplicateCount}</span>
            {progress.unavailableCount > 0 && (
              <span>Unavailable: {progress.unavailableCount}</span>
            )}
          </div>
        </div>
      )}

      {/* Step 5: Completed Import Summaries */}
      {summaries.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
            Import Results
          </h3>
          <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            {summaries.map((item) => (
              <div
                key={`${item.source}:${item.sourcePlaylistId}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                    {item.sourcePlaylistName}
                  </p>
                  {item.error ? (
                    <p className="text-[12px] text-rose-300">{item.error}</p>
                  ) : (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      {item.matchedCount} matched · {item.needsReviewCount} to review ·{' '}
                      {item.unmatchedCount} unmatched · {item.duplicateCount} duplicates
                      {item.cloudSaved ? ' · Synced to cloud' : ' · Saved locally'}
                    </p>
                  )}
                </div>
                {item.playlist && (
                  <button
                    type="button"
                    onClick={() => openPlaylist(item.playlist!.id)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-[12px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    <span>Open Playlist</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
