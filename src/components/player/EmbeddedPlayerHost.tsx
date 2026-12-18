import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getPlaybackController, useNavigationStore, usePlayerStore } from '../../core';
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
const YT_IFRAME_API_TIMEOUT_MS = 10_000;

function loadOfficialYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiLoadPromise) return ytApiLoadPromise;

  ytApiLoadPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finishOk = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const finishErr = (reason: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ytApiLoadPromise = null;
      reject(new Error(reason));
    };

    const timer = setTimeout(() => {
      finishErr('Timed out loading YouTube IFrame Player API.');
    }, YT_IFRAME_API_TIMEOUT_MS);

    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      finishOk();
    };

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]',
    );
    if (existing) {
      if (window.YT?.Player) {
        finishOk();
        return;
      }
      existing.addEventListener('error', () =>
        finishErr('Failed to load YouTube IFrame Player API script.'),
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.addEventListener('error', () =>
      finishErr('Failed to load YouTube IFrame Player API script.'),
    );
    document.head.appendChild(script);
  });

  return ytApiLoadPromise;
}

interface StageGeometry {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly mode: 'expanded' | 'mobile-player' | 'desktop-dock';
}

function findActiveStageElement(isExpanded: boolean): {
  element: HTMLElement | null;
  mode: StageGeometry['mode'];
} {
  if (typeof document === 'undefined') {
    return { element: null, mode: 'desktop-dock' };
  }

  if (isExpanded) {
    const expanded = document.querySelector<HTMLElement>('[data-embed-stage="expanded"]');
    if (expanded) {
      const rect = expanded.getBoundingClientRect();
      if (rect.width >= 100 && rect.height >= 100) {
        return { element: expanded, mode: 'expanded' };
      }
    }
  }

  const mobileStage = document.querySelector<HTMLElement>('[data-embed-stage="mobile-player"]');
  if (mobileStage) {
    const rect = mobileStage.getBoundingClientRect();
    if (rect.width >= 100 && rect.height >= 100) {
      return { element: mobileStage, mode: 'mobile-player' };
    }
  }

  return { element: null, mode: 'desktop-dock' };
}

/**
 * Policy-compliant persistent host for official provider embedded players
 * (YouTube IFrame API, SoundCloud Widget, and Internet Archive official embed).
 * Aligns seamlessly into ExpandedPlayer center stage, mobile MiniPlayer stage,
 * or docked desktop stage above the bottom music player without hiding the iframe
 * or reloading it during view transitions.
 */
export function EmbeddedPlayerHost() {
  const activeEmbed = usePlayerStore((s) => s.activeEmbed);
  const isExpanded = useNavigationStore((s) => s.isExpandedPlayerOpen);

  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const scIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [stageGeometry, setStageGeometry] = useState<StageGeometry | null>(null);

  const activeProviderId = activeEmbed?.providerId ?? null;
  const activeVideoId = activeEmbed?.videoId ?? null;
  const activeEmbedUrl = activeEmbed?.embedUrl ?? null;
  const activeTrackTitle = activeEmbed?.trackTitle ?? 'Embedded Player';

  const measureAndSyncStage = useCallback(() => {
    if (!activeProviderId) {
      setStageGeometry(null);
      return;
    }

    const { element, mode } = findActiveStageElement(isExpanded);
    let next: StageGeometry;

    if (!element) {
      const dockWidth = 256;
      const dockHeight = 200;
      const playerBar =
        typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>('section[aria-label="Music player"]')
          : null;
      const playerRect = playerBar?.getBoundingClientRect();
      const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const viewportH = typeof window !== 'undefined' ? window.innerHeight : 720;

      const top =
        playerRect && playerRect.height > 0
          ? Math.max(16, Math.round(playerRect.top - dockHeight - 12))
          : Math.max(16, Math.round(viewportH - dockHeight - 96));
      const left =
        playerRect && playerRect.width > 0
          ? Math.max(16, Math.round(playerRect.right - dockWidth - 16))
          : Math.max(16, Math.round(viewportW - dockWidth - 16));

      next = {
        top,
        left,
        width: dockWidth,
        height: dockHeight,
        mode: 'desktop-dock',
      };
    } else {
      const rect = element.getBoundingClientRect();
      next = {
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        width: Math.max(200, Math.round(rect.width)),
        height: Math.max(200, Math.round(rect.height)),
        mode,
      };
    }

    setStageGeometry((prev) =>
      prev &&
      prev.top === next.top &&
      prev.left === next.left &&
      prev.width === next.width &&
      prev.height === next.height &&
      prev.mode === next.mode
        ? prev
        : next,
    );
  }, [activeProviderId, isExpanded]);

  useLayoutEffect(() => {
    if (!activeProviderId) {
      setStageGeometry(null);
      return;
    }

    let rafId = 0;
    const scheduleMeasure = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measureAndSyncStage);
    };

    measureAndSyncStage();
    // Re-measure right after initial layout/font settles
    scheduleMeasure();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(scheduleMeasure)
        : null;

    const { element } = findActiveStageElement(isExpanded);
    if (element && resizeObserver) {
      resizeObserver.observe(element);
    }
    const playerBar = document.querySelector<HTMLElement>('section[aria-label="Music player"]');
    if (playerBar && resizeObserver) {
      resizeObserver.observe(playerBar);
    }
    if (resizeObserver && document.body) {
      resizeObserver.observe(document.body);
    }

    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(scheduleMeasure)
        : null;
    if (mutationObserver && document.body) {
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-embed-stage', 'class'],
      });
    }

    window.addEventListener('resize', scheduleMeasure, { passive: true });
    window.addEventListener('scroll', scheduleMeasure, { capture: true, passive: true });

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
      window.removeEventListener('scroll', scheduleMeasure, true);
    };
  }, [activeProviderId, isExpanded, measureAndSyncStage]);

  useEffect(() => {
    if (activeProviderId !== 'youtube' || !activeVideoId) {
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
        mountNode.style.width = '100%';
        mountNode.style.height = '100%';
        ytContainerRef.current.appendChild(mountNode);

        ytPlayer = new window.YT.Player(mountNode, {
          videoId: activeVideoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            fs: 1,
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
      .catch((err) => {
        if (!cancelled) {
          youtubeAdapter.handleApiLoadFailure(
            err instanceof Error ? err.message : undefined,
          );
        }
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
  }, [activeProviderId, activeVideoId]);

  useEffect(() => {
    if (activeProviderId !== 'soundcloud' || !activeEmbedUrl || !scIframeRef.current) {
      return;
    }
    const { soundcloudAdapter } = getPlaybackController();
    soundcloudAdapter.attachIframe(scIframeRef.current);
    return () => {
      soundcloudAdapter.detachIframe();
    };
  }, [activeProviderId, activeEmbedUrl]);

  if (!activeEmbed || !activeEmbedUrl) return null;

  const zIndexClass =
    stageGeometry?.mode === 'expanded'
      ? 'z-[51]'
      : stageGeometry?.mode === 'mobile-player'
        ? 'z-[35]'
        : 'z-20';

  const frameStyle = stageGeometry
    ? {
        top: `${stageGeometry.top}px`,
        left: `${stageGeometry.left}px`,
        width: `${stageGeometry.width}px`,
        height: `${stageGeometry.height}px`,
      }
    : {
        bottom: '96px',
        right: '16px',
        width: '256px',
        height: '200px',
      };

  return (
    <div
      aria-label={`${activeTrackTitle} player frame`}
      data-testid="integrated-embed-host"
      style={frameStyle}
      className={`fixed ${zIndexClass} overflow-hidden rounded-xl bg-black ring-1 ring-white/10 transition-[top,left,width,height] duration-150 ease-out`}
    >
      {activeEmbed.providerId === 'youtube' ? (
        <div ref={ytContainerRef} className="h-full w-full" />
      ) : activeEmbed.providerId === 'soundcloud' ? (
        <iframe
          ref={scIframeRef}
          title={activeTrackTitle}
          src={activeEmbed.embedUrl}
          allow="autoplay"
          className="h-full w-full border-0"
        />
      ) : activeEmbed.providerId === 'spotify' ? (
        <iframe
          title={activeTrackTitle}
          src={activeEmbed.embedUrl}
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
          className="h-full w-full border-0"
        />
      ) : (
        <iframe
          title={activeTrackTitle}
          src={activeEmbed.embedUrl}
          allow="autoplay"
          className="h-full w-full border-0"
        />
      )}
    </div>
  );
}
