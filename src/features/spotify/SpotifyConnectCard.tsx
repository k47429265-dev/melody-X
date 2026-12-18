import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, Loader2, LogOut, Sparkles } from 'lucide-react';
import { musicApiClient } from '../../services/music/client/MusicApiClient';

export interface SpotifyAccountStatus {
  readonly connected: boolean;
  readonly configured: boolean;
  readonly callbackUrl: string;
  readonly user: {
    readonly id: string;
    readonly displayName: string;
    readonly product: string;
    readonly isPremium: boolean;
    readonly country: string | null;
  } | null;
}

interface SpotifyConnectCardProps {
  readonly onConnectionChanged?: (status: SpotifyAccountStatus) => void;
  readonly compact?: boolean;
}

export function SpotifyConnectCard({
  onConnectionChanged,
  compact = false,
}: SpotifyConnectCardProps) {
  const [status, setStatus] = useState<SpotifyAccountStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const refreshStatus = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const next = await musicApiClient.getSpotifyAuthStatus(signal);
        if (signal?.aborted) return;
        setStatus(next);
        onConnectionChanged?.(next);
      } catch {
        // Ignore transient status lookup failures
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [onConnectionChanged],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refreshStatus(controller.signal);
    return () => controller.abort();
  }, [refreshStatus]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setError(null);
        void refreshStatus();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setError(
          typeof event.data.error === 'string' && event.data.error
            ? event.data.error
            : 'Spotify authentication failed. Please try again.',
        );
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [refreshStatus, stopPolling]);

  const handleConnect = async () => {
    setError(null);
    setConnecting(true);

    try {
      const { url } = await musicApiClient.getSpotifyAuthUrl();
      const popup = window.open(
        url,
        'melodyx-spotify-oauth',
        'width=540,height=720,scrollbars=yes,resizable=yes',
      );
      if (!popup) {
        setConnecting(false);
        setError('Popups were blocked by your browser. Allow popups for this site and try again.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (popup.closed) {
          stopPolling();
          popupRef.current = null;
          setConnecting(false);
          void refreshStatus();
        }
      }, 400);
    } catch (err) {
      setConnecting(false);
      setError(
        err instanceof Error ? err.message : 'Unable to start Spotify authentication.',
      );
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      await musicApiClient.logoutSpotify();
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect Spotify.');
    } finally {
      setDisconnecting(false);
    }
  };

  const clientCallbackUri =
    typeof window !== 'undefined'
      ? `${window.location.origin}/auth/callback`
      : status?.callbackUrl ?? '';

  const handleCopyCallback = async () => {
    if (!clientCallbackUri || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(clientCallbackUri);
      setCopiedUri(true);
      window.setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      // Ignore clipboard rejection
    }
  };

  return (
    <div
      className={`rounded-2xl border border-emerald-500/25 bg-[var(--bg-surface)] ${
        compact ? 'p-4' : 'p-5'
      } space-y-3`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
            <h3 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
              Spotify Account &amp; Web Playback SDK
            </h3>
            {status?.connected && status.user && (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                <span>
                  {status.user.displayName}
                  {status.user.isPremium ? ' · Premium' : ' · Free'}
                </span>
              </span>
            )}
          </div>
          <p className="text-[12px] text-[var(--text-secondary)]">
            Connect Spotify via official OAuth to browse your private/collaborative playlists, inspect audio features &amp; IDs, and unlock interactive Web Playback SDK streaming (Premium).
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {loading ? (
            <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Checking...</span>
            </span>
          ) : status?.connected ? (
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              disabled={disconnecting}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-rose-400/50 hover:text-rose-200 disabled:opacity-50"
            >
              {disconnecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="h-3.5 w-3.5" />
              )}
              <span>Disconnect</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting || (status !== null && !status.configured)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-[12px] font-semibold text-neutral-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {connecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>{connecting ? 'Connecting...' : 'Connect Spotify'}</span>
            </button>
          )}
        </div>
      </div>

      {status && !status.configured && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-[12px] text-amber-200 space-y-1.5">
          <p className="font-medium">
            Server credentials required: add <code className="font-mono">SPOTIFY_CLIENT_ID</code> and{' '}
            <code className="font-mono">SPOTIFY_CLIENT_SECRET</code> in Settings &gt; Secrets.
          </p>
          {clientCallbackUri && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-100/90">
              <span>Callback URL:</span>
              <code className="rounded bg-black/30 px-1.5 py-0.5 font-mono break-all">
                {clientCallbackUri}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyCallback()}
                className="inline-flex items-center gap-1 rounded border border-amber-400/30 px-2 py-0.5 hover:bg-amber-500/20"
              >
                <Copy className="h-3 w-3" />
                <span>{copiedUri ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!compact && status?.configured && clientCallbackUri && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span>OAuth Callback URI:</span>
            <code className="font-mono text-[var(--text-secondary)] break-all">
              {clientCallbackUri}
            </code>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyCallback()}
              className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
            >
              <Copy className="h-3 w-3" />
              <span>{copiedUri ? 'Copied' : 'Copy'}</span>
            </button>
            <a
              href="https://developer.spotify.com/dashboard"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
            >
              <span>Spotify Dashboard</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-[12px] text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}
