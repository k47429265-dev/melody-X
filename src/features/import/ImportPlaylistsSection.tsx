import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  History,
  ListMusic,
  Loader2,
  LogOut,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Youtube,
} from 'lucide-react';
import { Artwork } from '../../components/ui/Artwork';
import { useLibraryStore, useNavigationStore } from '../../core';
import type { ImportSourceProvider } from '../../core/types/music';
import { getActiveCloudUserId } from '../../features/favorites/libraryCloudBridge';
import {
  importSingleExternalPlaylist,
  previewExternalPlaylistTracks,
  previewMatchTracks,
  type ExternalPlaylistCandidate,
  type PlaylistImportProgress,
  type PlaylistImportSummary,
  type PreviewTrackItem,
} from '../../services/import/PlaylistImportService';
import type { ImportTrackMatchResult } from '../../services/import/TrackMatchingEngine';
import { musicApiClient } from '../../services/music/client/MusicApiClient';
import {
  fetchProviderImportHistory,
  markConnectedMusicAccountDisconnected,
  upsertConnectedMusicAccount,
} from '../../services/supabase/importDb';
import type { ProviderImportHistoryRow } from '../../services/supabase/types';

interface AccountStatus {
  readonly connected: boolean;
  readonly configured: boolean;
  readonly callbackUrl: string;
  readonly accountId: string | null;
  readonly displayName: string | null;
  readonly handleOrTier: string | null;
  readonly avatarUrl: string | null;
  readonly scopes: readonly string[];
}

interface PreviewState {
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly matching: boolean;
  readonly error: string | null;
  readonly items: readonly PreviewTrackItem[];
  readonly totalEstimate: number | null;
  readonly hasMore: boolean;
  readonly nextCursor: string | number | null;
  readonly unavailableCount: number;
  readonly matchResults: ReadonlyMap<number, ImportTrackMatchResult>;
  readonly matchesChecked: boolean;
}

const EMPTY_ACCOUNT: AccountStatus = {
  connected: false,
  configured: true,
  callbackUrl: '',
  accountId: null,
  displayName: null,
  handleOrTier: null,
  avatarUrl: null,
  scopes: [],
};

const EMPTY_PREVIEW: PreviewState = {
  loading: false,
  loadingMore: false,
  matching: false,
  error: null,
  items: [],
  totalEstimate: null,
  hasMore: false,
  nextCursor: null,
  unavailableCount: 0,
  matchResults: new Map(),
  matchesChecked: false,
};

function getSourceLabel(source: ImportSourceProvider): string {
  return source === 'spotify' ? 'Spotify' : 'YouTube';
}

function formatDuration(seconds: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '—';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatScopeLabel(scope: string): string {
  if (scope === 'https://www.googleapis.com/auth/youtube.readonly') {
    return 'youtube.readonly';
  }
  return scope;
}

function formatRelativeTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(time).toLocaleDateString();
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
  const activeCloudUserId = getActiveCloudUserId();

  const [selectedSource, setSelectedSource] = useState<ImportSourceProvider>('spotify');
  const [spotifyStatus, setSpotifyStatus] = useState<AccountStatus>(EMPTY_ACCOUNT);
  const [googleStatus, setGoogleStatus] = useState<AccountStatus>(EMPTY_ACCOUNT);

  const [statusLoading, setStatusLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [playlists, setPlaylists] = useState<ExternalPlaylistCandidate[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [duplicateMode, setDuplicateMode] = useState<'update' | 'skip'>('update');
  const [error, setError] = useState<string | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const [expandedPreviewId, setExpandedPreviewId] = useState<string | null>(null);
  const [previewMap, setPreviewMap] = useState<Record<string, PreviewState>>({});

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<PlaylistImportProgress | null>(null);
  const [summaries, setSummaries] = useState<PlaylistImportSummary[]>([]);

  const [historyRows, setHistoryRows] = useState<readonly ProviderImportHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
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

  const loadImportHistory = useCallback(async () => {
    const uid = getActiveCloudUserId();
    if (!uid) {
      setHistoryRows([]);
      return;
    }
    setHistoryLoading(true);
    try {
      const rows = await fetchProviderImportHistory(uid, 15);
      setHistoryRows(rows);
    } catch {
      // Non-blocking history read
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const syncConnectedAccountMetadata = useCallback(
    async (
      source: ImportSourceProvider,
      status: AccountStatus,
    ) => {
      const uid = getActiveCloudUserId();
      if (!uid || !status.connected || !status.accountId) return;
      await upsertConnectedMusicAccount({
        userId: uid,
        provider: source,
        providerAccountId: status.accountId,
        displayName: status.displayName ?? `${getSourceLabel(source)} Account`,
        handle: source === 'youtube' ? status.handleOrTier : null,
        avatarUrl: status.avatarUrl,
        accountTier: source === 'spotify' ? status.handleOrTier : null,
        grantedScopes: status.scopes,
        status: 'connected',
      }).catch(() => {});
    },
    [],
  );

  const loadStatuses = useCallback(async () => {
    setStatusLoading(true);
    try {
      const [sp, gg] = await Promise.allSettled([
        musicApiClient.getSpotifyAuthStatus(),
        musicApiClient.getGoogleAuthStatus(),
      ]);

      if (sp.status === 'fulfilled') {
        const nextSpotify: AccountStatus = {
          connected: sp.value.connected,
          configured: sp.value.configured,
          callbackUrl: sp.value.callbackUrl,
          accountId: sp.value.user?.id ?? null,
          displayName: sp.value.user?.displayName ?? null,
          handleOrTier: sp.value.user?.isPremium
            ? 'Premium'
            : sp.value.user?.product
              ? sp.value.user.product.charAt(0).toUpperCase() + sp.value.user.product.slice(1)
              : null,
          avatarUrl: null,
          scopes: sp.value.scopes ?? [],
        };
        setSpotifyStatus(nextSpotify);
        if (nextSpotify.connected) {
          void syncConnectedAccountMetadata('spotify', nextSpotify);
        }
      }
      if (gg.status === 'fulfilled') {
        const nextGoogle: AccountStatus = {
          connected: gg.value.connected,
          configured: gg.value.configured,
          callbackUrl: gg.value.callbackUrl,
          accountId: gg.value.user?.id ?? null,
          displayName: gg.value.user?.displayName ?? null,
          handleOrTier: gg.value.user?.channelHandle ?? null,
          avatarUrl: gg.value.user?.avatarUrl ?? null,
          scopes: gg.value.scopes ?? [],
        };
        setGoogleStatus(nextGoogle);
        if (nextGoogle.connected) {
          void syncConnectedAccountMetadata('youtube', nextGoogle);
        }
      }
    } finally {
      setStatusLoading(false);
    }
  }, [syncConnectedAccountMetadata]);

  const loadPlaylistsForSource = useCallback(async (source: ImportSourceProvider) => {
    setPlaylistsLoading(true);
    setError(null);
    setSelectedIds(new Set());
    setExpandedPreviewId(null);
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
        } while (pageToken && guard < 10);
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
    void loadImportHistory();
  }, [loadStatuses, loadImportHistory]);

  useEffect(() => {
    if (activeAccount.connected) {
      void loadPlaylistsForSource(selectedSource);
    } else {
      setPlaylists([]);
      setSelectedIds(new Set());
      setExpandedPreviewId(null);
      setError(null);
    }
  }, [activeAccount.connected, selectedSource, loadPlaylistsForSource]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; error?: string } | null;
      if (!data?.type) return;

      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        popupRef.current = null;
        setConnecting(false);
        setError(null);
        void loadStatuses().then(() => {
          if (selectedSource === 'spotify') {
            void loadPlaylistsForSource('spotify');
          }
        });
      } else if (data.type === 'GOOGLE_OAUTH_AUTH_SUCCESS') {
        popupRef.current = null;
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
        popupRef.current = null;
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
          popupRef.current = null;
          setConnecting(false);
          // Re-check auth status in case the callback finished without postMessage
          void loadStatuses();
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
    const uid = getActiveCloudUserId();
    try {
      if (selectedSource === 'spotify') {
        await musicApiClient.logoutSpotify();
        setSpotifyStatus((prev) => ({
          ...EMPTY_ACCOUNT,
          configured: prev.configured,
          callbackUrl: prev.callbackUrl,
        }));
      } else {
        await musicApiClient.logoutGoogle();
        setGoogleStatus((prev) => ({
          ...EMPTY_ACCOUNT,
          configured: prev.configured,
          callbackUrl: prev.callbackUrl,
        }));
      }
      if (uid) {
        await markConnectedMusicAccountDisconnected(uid, selectedSource).catch(() => {});
      }
      setPlaylists([]);
      setSelectedIds(new Set());
      setExpandedPreviewId(null);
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

  const handleTogglePreview = async (pl: ExternalPlaylistCandidate) => {
    const key = `${pl.source}:${pl.id}`;
    if (expandedPreviewId === key) {
      setExpandedPreviewId(null);
      return;
    }
    setExpandedPreviewId(key);
    const existing = previewMap[key];
    if (existing && (existing.items.length > 0 || existing.loading)) {
      return;
    }

    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    setPreviewMap((prev) => ({
      ...prev,
      [key]: { ...EMPTY_PREVIEW, loading: true },
    }));

    try {
      const page = await previewExternalPlaylistTracks({
        source: pl.source,
        playlistId: pl.id,
        pageSize: 20,
        startPosition: 0,
        signal: controller.signal,
      });
      setPreviewMap((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          loadingMore: false,
          matching: false,
          error: null,
          items: page.items,
          totalEstimate: page.totalEstimate,
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
          unavailableCount: page.unavailableCount,
          matchResults: new Map(),
          matchesChecked: false,
        },
      }));
    } catch (err) {
      if (controller.signal.aborted) return;
      setPreviewMap((prev) => ({
        ...prev,
        [key]: {
          ...EMPTY_PREVIEW,
          error: err instanceof Error ? err.message : 'Unable to preview playlist tracks.',
        },
      }));
    }
  };

  const handleLoadMorePreview = async (pl: ExternalPlaylistCandidate) => {
    const key = `${pl.source}:${pl.id}`;
    const current = previewMap[key];
    if (!current || !current.hasMore || current.loadingMore) return;

    setPreviewMap((prev) => ({
      ...prev,
      [key]: { ...current, loadingMore: true, error: null },
    }));

    try {
      const page = await previewExternalPlaylistTracks({
        source: pl.source,
        playlistId: pl.id,
        cursor: current.nextCursor,
        pageSize: 25,
        startPosition: current.items.length,
      });
      setPreviewMap((prev) => {
        const latest = prev[key] ?? current;
        return {
          ...prev,
          [key]: {
            ...latest,
            loadingMore: false,
            items: [...latest.items, ...page.items],
            totalEstimate: page.totalEstimate ?? latest.totalEstimate,
            hasMore: page.hasMore,
            nextCursor: page.nextCursor,
            unavailableCount: latest.unavailableCount + page.unavailableCount,
          },
        };
      });
    } catch (err) {
      setPreviewMap((prev) => ({
        ...prev,
        [key]: {
          ...(prev[key] ?? current),
          loadingMore: false,
          error: err instanceof Error ? err.message : 'Unable to load more tracks.',
        },
      }));
    }
  };

  const handleCheckPreviewMatches = async (pl: ExternalPlaylistCandidate) => {
    const key = `${pl.source}:${pl.id}`;
    const current = previewMap[key];
    if (!current || current.items.length === 0 || current.matching) return;

    setPreviewMap((prev) => ({
      ...prev,
      [key]: { ...current, matching: true, error: null },
    }));

    try {
      const unchecked = current.items.filter(
        (t) => !t.unavailable && !current.matchResults.has(t.position),
      );
      const newMatches = await previewMatchTracks({
        tracks: unchecked,
        allowYouTubeFallback: true,
      });
      setPreviewMap((prev) => {
        const latest = prev[key] ?? current;
        const merged = new Map(latest.matchResults);
        for (const [pos, res] of newMatches.entries()) {
          merged.set(pos, res);
        }
        return {
          ...prev,
          [key]: {
            ...latest,
            matching: false,
            matchResults: merged,
            matchesChecked: true,
          },
        };
      });
    } catch (err) {
      setPreviewMap((prev) => ({
        ...prev,
        [key]: {
          ...(prev[key] ?? current),
          matching: false,
          error: err instanceof Error ? err.message : 'Unable to check track matches.',
        },
      }));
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

  const runImportCandidates = async (targets: readonly ExternalPlaylistCandidate[]) => {
    if (targets.length === 0 || importing) return;
    setImporting(true);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;

    const completed: PlaylistImportSummary[] = [];
    for (let idx = 0; idx < targets.length; idx += 1) {
      if (controller.signal.aborted) break;
      const summary = await importSingleExternalPlaylist({
        candidate: targets[idx],
        currentIndex: idx + 1,
        totalPlaylists: targets.length,
        allowYouTubeFallback: true,
        duplicateMode,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      completed.push(summary);
      setSummaries((prev) => {
        const rest = prev.filter(
          (item) =>
            !(
              item.source === summary.source &&
              item.sourcePlaylistId === summary.sourcePlaylistId
            ),
        );
        return [...completed, ...rest.filter((r) => !completed.some((c) => c.source === r.source && c.sourcePlaylistId === r.sourcePlaylistId))];
      });
    }

    abortRef.current = null;
    setImporting(false);
    void loadImportHistory();
  };

  const handleStartImport = async () => {
    await runImportCandidates(selectedPlaylists);
  };

  const handleRetrySummary = async (summary: PlaylistImportSummary) => {
    const candidate = playlists.find(
      (p) => p.source === summary.source && p.id === summary.sourcePlaylistId,
    );
    if (!candidate) return;
    await runImportCandidates([candidate]);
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
          Connect Spotify or YouTube Music to preview tracks, check playable matches, and import
          your playlists into Melody X while preserving order and unavailable item reports.
        </p>
      </div>

      {!activeCloudUserId && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-[12px] text-[var(--text-secondary)]">
          <Clock className="h-4 w-4 shrink-0 mt-0.5 text-[var(--accent)]" />
          <span>
            You are browsing as a guest. Imported playlists will be saved on this device; sign in
            to sync imported playlists, match reports, and import history to your cloud library.
          </span>
        </div>
      )}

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
            <p className="text-[15px] font-semibold text-[var(--text-primary)]">YouTube Music</p>
            <p className="truncate text-[12px] text-[var(--text-secondary)]">
              {googleStatus.connected
                ? `Connected${googleStatus.displayName ? ` · ${googleStatus.displayName}` : ''}`
                : 'Google OAuth · Read-only playlists'}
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
          <div className="flex items-start gap-3 min-w-0 flex-1">
            {activeAccount.connected && activeAccount.avatarUrl && (
              <img
                src={activeAccount.avatarUrl}
                alt={activeAccount.displayName ?? 'Connected account'}
                className="h-11 w-11 shrink-0 rounded-full object-cover border border-[var(--border-subtle)]"
                referrerPolicy="no-referrer"
              />
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                  {activeAccount.connected
                    ? activeAccount.displayName || `${getSourceLabel(selectedSource)} Account`
                    : `Connect your ${getSourceLabel(selectedSource)} account`}
                </p>
                {activeAccount.connected && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                    Connected
                    {activeAccount.handleOrTier ? ` · ${activeAccount.handleOrTier}` : ''}
                  </span>
                )}
              </div>
              <p className="text-[12px] text-[var(--text-secondary)]">
                {selectedSource === 'spotify'
                  ? 'Uses official read-only scopes (playlist-read-private, playlist-read-collaborative). Audio is never extracted from Spotify.'
                  : 'Uses official Google OAuth with YouTube read-only access (youtube.readonly). No Gmail access is requested.'}
              </p>
              {activeAccount.connected && activeAccount.scopes.length > 0 && (
                <p className="text-[11px] text-[var(--text-muted)]">
                  Permissions: {activeAccount.scopes.map(formatScopeLabel).join(', ')}
                </p>
              )}
            </div>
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
                  <span>Connect {getSourceLabel(selectedSource)}</span>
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
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[12px] text-rose-100">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-300" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() =>
                activeAccount.connected
                  ? void loadPlaylistsForSource(selectedSource)
                  : void loadStatuses()
              }
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-rose-400/30 px-3 text-[11px] font-medium text-rose-100 hover:bg-rose-500/20"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Retry</span>
            </button>
          </div>
        )}
      </div>

      {/* Step 2 & 3: Playlist Selection & Track Preview */}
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
                {/* Duplicate handling selector */}
                <div
                  role="group"
                  aria-label="Already imported playlists behavior"
                  className="inline-flex rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5"
                >
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => setDuplicateMode('update')}
                    className={`rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors ${
                      duplicateMode === 'update'
                        ? 'bg-[var(--bg-surface-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                    }`}
                  >
                    Update existing
                  </button>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => setDuplicateMode('skip')}
                    className={`rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors ${
                      duplicateMode === 'skip'
                        ? 'bg-[var(--bg-surface-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                    }`}
                  >
                    Skip existing
                  </button>
                </div>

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
                Create or follow playlists in {getSourceLabel(selectedSource)} and refresh this
                list.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              {playlists.map((pl) => {
                const key = `${pl.source}:${pl.id}`;
                const isSelected = selectedIds.has(pl.id);
                const isExpanded = expandedPreviewId === key;
                const existingMelodyId = importedLookup.get(key);
                const preview = previewMap[key];

                const previewMatched = preview
                  ? Array.from(preview.matchResults.values()).filter((r) => r.status === 'matched')
                      .length
                  : 0;
                const previewReview = preview
                  ? Array.from(preview.matchResults.values()).filter(
                      (r) => r.status === 'needs_review',
                    ).length
                  : 0;
                const previewUnmatched = preview
                  ? Array.from(preview.matchResults.values()).filter(
                      (r) => r.status === 'unmatched',
                    ).length
                  : 0;

                return (
                  <div key={key}>
                    <div
                      className={`flex flex-wrap sm:flex-nowrap items-center gap-3 px-4 py-3 transition-colors ${
                        isSelected
                          ? 'bg-[var(--accent-soft)]/45'
                          : 'hover:bg-[var(--bg-surface-elevated)]'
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

                      <div className="flex items-center gap-2 ml-auto">
                        <button
                          type="button"
                          onClick={() => void handleTogglePreview(pl)}
                          className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] px-3 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>Preview</span>
                          {isExpanded ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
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
                    </div>

                    {/* Expandable Track Preview & Match Check Drawer */}
                    {isExpanded && preview && (
                      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-4 py-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)] font-mono-tabular">
                            <span>
                              Showing {preview.items.length}
                              {preview.totalEstimate ? ` of ${preview.totalEstimate}` : ''} tracks
                            </span>
                            {preview.unavailableCount > 0 && (
                              <span className="text-amber-300">
                                Unavailable: {preview.unavailableCount}
                              </span>
                            )}
                            {preview.matchesChecked && (
                              <>
                                <span className="text-[var(--accent)]">
                                  Matched: {previewMatched}
                                </span>
                                {previewReview > 0 && (
                                  <span className="text-amber-300">
                                    Review: {previewReview}
                                  </span>
                                )}
                                <span className="text-rose-300">
                                  Unmatched: {previewUnmatched}
                                </span>
                              </>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleCheckPreviewMatches(pl)}
                            disabled={
                              preview.loading ||
                              preview.matching ||
                              preview.items.length === 0
                            }
                            className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 text-[11px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/20 disabled:opacity-50"
                          >
                            {preview.matching ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span>Checking matches...</span>
                              </>
                            ) : (
                              <>
                                <Sparkles className="h-3 w-3" />
                                <span>
                                  {preview.matchesChecked ? 'Recheck Matches' : 'Check Matches'}
                                </span>
                              </>
                            )}
                          </button>
                        </div>

                        {preview.loading ? (
                          <div className="flex items-center justify-center gap-2 py-6 text-[12px] text-[var(--text-secondary)]">
                            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                            <span>Loading tracks...</span>
                          </div>
                        ) : preview.error ? (
                          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-[12px] text-rose-100">
                            {preview.error}
                          </div>
                        ) : preview.items.length === 0 ? (
                          <p className="py-4 text-center text-[12px] text-[var(--text-muted)]">
                            This playlist appears to be empty.
                          </p>
                        ) : (
                          <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                            {preview.items.map((track) => {
                              const match = preview.matchResults.get(track.position);
                              return (
                                <div
                                  key={`${track.position}:${track.sourceTrackId}`}
                                  className="flex items-center gap-3 px-3 py-2 text-[12px]"
                                >
                                  <span className="w-6 shrink-0 text-right font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                    {track.position + 1}
                                  </span>
                                  <Artwork src={track.artworkUrl} alt={track.title} size="xs" />
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate font-medium text-[var(--text-primary)]">
                                      {track.title}
                                    </p>
                                    <p className="truncate text-[11px] text-[var(--text-secondary)]">
                                      {track.artist || 'Unknown artist'}
                                      {track.album ? ` · ${track.album}` : ''}
                                    </p>
                                  </div>

                                  {track.unavailable ? (
                                    <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                                      {track.unavailableReason ?? 'Unavailable'}
                                    </span>
                                  ) : match ? (
                                    <span
                                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                        match.status === 'matched'
                                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                          : match.status === 'needs_review'
                                            ? 'bg-amber-500/15 text-amber-200'
                                            : 'bg-rose-500/15 text-rose-200'
                                      }`}
                                    >
                                      {match.status === 'matched'
                                        ? 'Matched'
                                        : match.status === 'needs_review'
                                          ? 'Review'
                                          : 'Unmatched'}
                                    </span>
                                  ) : null}

                                  <span className="w-10 shrink-0 text-right font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                    {formatDuration(track.durationSec)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {preview.hasMore && !preview.loading && (
                          <div className="flex justify-center">
                            <button
                              type="button"
                              onClick={() => void handleLoadMorePreview(pl)}
                              disabled={preview.loadingMore}
                              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
                            >
                              {preview.loadingMore && (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              )}
                              <span>Load more tracks</span>
                            </button>
                          </div>
                        )}
                      </div>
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
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                      {item.sourcePlaylistName}
                    </p>
                    <span className="rounded-full bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-[10px] font-medium capitalize text-[var(--text-secondary)]">
                      {item.action}
                    </span>
                  </div>
                  {item.error ? (
                    <p className="text-[12px] text-rose-300">{item.error}</p>
                  ) : item.skipped ? (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      Skipped because this playlist is already in your library.
                    </p>
                  ) : (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      {item.matchedCount} matched · {item.needsReviewCount} to review ·{' '}
                      {item.unmatchedCount} unmatched · {item.duplicateCount} duplicates
                      {item.unavailableCount > 0 ? ` · ${item.unavailableCount} unavailable` : ''}
                      {item.cloudSaved ? ' · Synced to cloud' : ' · Saved locally'}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {item.error && (
                    <button
                      type="button"
                      onClick={() => void handleRetrySummary(item)}
                      disabled={importing}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Retry</span>
                    </button>
                  )}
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
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Step 6: Recent Import History */}
      {activeCloudUserId && (historyRows.length > 0 || historyLoading) && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[var(--text-muted)]" />
              <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Import History
              </h3>
            </div>
            <button
              type="button"
              onClick={() => void loadImportHistory()}
              disabled={historyLoading}
              className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              {historyLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            {historyRows.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[12px]"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-semibold text-[var(--text-primary)]">
                      {row.source_playlist_name}
                    </p>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {getSourceLabel(row.source)} · {row.action}
                    </span>
                  </div>
                  {row.error_message ? (
                    <p className="truncate text-[11px] text-rose-300">{row.error_message}</p>
                  ) : (
                    <p className="text-[11px] text-[var(--text-secondary)]">
                      {row.matched_count} matched · {row.needs_review_count} review ·{' '}
                      {row.unmatched_count} unmatched
                      {row.duplicate_count > 0 ? ` · ${row.duplicate_count} dup` : ''}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {formatRelativeTime(row.created_at)}
                  </span>
                  {row.playlist_id && (
                    <button
                      type="button"
                      onClick={() => openPlaylist(row.playlist_id!)}
                      className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                    >
                      Open
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
