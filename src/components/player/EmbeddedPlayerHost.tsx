import { useEffect, useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { getPlaybackController, useNavigationStore, usePlayerStore } from '../../core';
import { validateSafeExternalPlaybackUrl } from '../../services/playback/MediaUrlValidator';
import type { YouTubePlayerBridge } from '../../services/playback-adapters/youtube/YouTubePlaybackAdapter';

declare global {
  interface Window {
    YT?: {
      Player?: new (
        element: HTMLElement | string,
        config: {
          videoId: string;
          width?: string | number;
          height?: string | number;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YouTubePlayerBridge }) => void;
            onStateChange?: (event: { data: number }) => void;
            onError?: (event: { data: number }) => void;
          };
        },
      ) => YouTubePlayerBridge & { destroy?: () => void };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiLoadPromise: Promise<void> | null = null;

function loadOfficialYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiLoadPromise) return ytApiLoadPromise;

  ytApiLoadPromise = new Promise<void>((resolve) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      resolve();
    };
    const existing = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]',
    );
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.appendChild(script);
    }
  });
  return ytApiLoadPromise;
}

/**
 * Policy-compliant host for official provider embedded players
 * (YouTube IFrame API, SoundCloud Widget, and Internet Archive official embed).
 * Remains visible in a compact floating dock when collapsed so official embeds
 * stay compliant with provider visibility requirements and keep playing cleanly.
 */
export function EmbeddedPlayerHost() {
  const activeEmbed = usePlayerStore((s) => s.activeEmbed);
  const isExpanded = useNavigationStore((s) => s.isExpandedPlayerOpen);
  const setPlaying = usePlayerStore((s) => s.setPlaying);

  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const scIframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (!activeEmbed || activeEmbed.providerId !== 'youtube' || !activeEmbed.videoId) {
      return;
    }

    let cancelled = false;
    let ytPlayer: (YouTubePlayerBridge & { destroy?: () => void }) | null = null;
    const { youtubeAdapter } = getPlaybackController();

    loadOfficialYouTubeIframeApi()
      .then(() => {
        if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;
        ytContainerRef.current.replaceChildren();
        const mountNode = document.createElement('div');
        ytContainerRef.current.appendChild(mountNode);

        ytPlayer = new window.YT.Player(mountNode, {
          videoId: activeEmbed.videoId!,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            ...(typeof window !== 'undefined' && window.location.origin.startsWith('http')
              ? { origin: window.location.origin }
              : {}),
          },
          events: {
            onReady: (e) => {
              if (!cancelled) {
                youtubeAdapter.attachBridge(e.target);
              }
            },
            onStateChange: (e) => {
              if (!cancelled) {
                youtubeAdapter.handlePlayerStateChange(e.data);
              }
            },
            onError: (e) => {
              if (!cancelled) {
                youtubeAdapter.handlePlayerError(e.data);
              }
            },
          },
        });
      })
      .catch(() => {
        // Fallback: user can still interact with official link
      });

    return () => {
      cancelled = true;
      youtubeAdapter.detachBridge();
      try {
        ytPlayer?.destroy?.();
      } catch {
        // Ignore teardown error
      }
    };
  }, [activeEmbed]);

  useEffect(() => {
    if (!activeEmbed || activeEmbed.providerId !== 'soundcloud' || !scIframeRef.current) {
      return;
    }
    const { soundcloudAdapter } = getPlaybackController();
    soundcloudAdapter.attachIframe(scIframeRef.current);
    return () => {
      soundcloudAdapter.detachIframe();
    };
  }, [activeEmbed]);

  if (!activeEmbed) return null;

  const embedHeaderLabel = 'Embedded Player';
  const safeSourceUrl = validateSafeExternalPlaybackUrl(activeEmbed.sourceUrl);

  return (
    <aside
      aria-label={embedHeaderLabel}
      className={`fixed z-[60] overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl shadow-black/60 transition-all ${
        isExpanded
          ? 'bottom-5 right-5 w-[320px] sm:w-[360px]'
          : 'bottom-[152px] md:bottom-[96px] right-4 w-[280px] sm:w-[320px]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2">
        <span className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
          {embedHeaderLabel}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {safeSourceUrl && (
            <a
              href={safeSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${activeEmbed.trackTitle} externally`}
              className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
            >
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <button
            type="button"
            onClick={() => setPlaying(false)}
            aria-label="Pause embedded player"
            className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div className="aspect-video w-full bg-black">
        {activeEmbed.providerId === 'youtube' ? (
          <div ref={ytContainerRef} className="h-full w-full" />
        ) : activeEmbed.providerId === 'soundcloud' ? (
          <iframe
            ref={scIframeRef}
            title={activeEmbed.trackTitle}
            src={activeEmbed.embedUrl}
            allow="autoplay"
            className="h-full w-full border-0"
          />
        ) : (
          <iframe
            title={activeEmbed.trackTitle}
            src={activeEmbed.embedUrl}
            allow="autoplay"
            className="h-full w-full border-0"
          />
        )}
      </div>
    </aside>
  );
}
