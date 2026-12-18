import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Heart,
  Laptop,
  ListMusic,
  Loader2,
  Mic2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  formatDuration,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import { musicApiClient } from '../../services/music/client/MusicApiClient';
import type { SpotifyAudioFeaturesResult } from '../../services/music/providers/spotify/spotify.types';
import {
  checkOfflineEligibility,
  offlineDownloadManager,
} from '../../services/offline/OfflineDownloadManager';
import {
  extractValidSpotifyTrackId,
  sanitizeSafeCssArtworkUrl,
  sanitizeSafeImageUrl,
  validateSafeExternalPlaybackUrl,
} from '../../services/playback/MediaUrlValidator';
import { Artwork } from '../ui/Artwork';
import { DevicesSessionPanel } from './DevicesSessionPanel';
import { EqualizerPanel } from './EqualizerPanel';
import { LyricsPanel } from './LyricsPanel';

type PlayerInspectorTab = 'queue' | 'lyrics' | 'eq' | 'devices';

export function ExpandedPlayer() {
  const [activeTab, setActiveTab] = useState<PlayerInspectorTab>('queue');
  const [isDownloaded, setIsDownloaded] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState<string | null>(null);
  const [spotifyFeatures, setSpotifyFeatures] =
    useState<SpotifyAudioFeaturesResult | null>(null);
  const [copiedSpotifyId, setCopiedSpotifyId] = useState(false);

  const isOpen = useNavigationStore((s) => s.isExpandedPlayerOpen);
  const setExpandedPlayerOpen = useNavigationStore((s) => s.setExpandedPlayerOpen);
  const setQueueOpen = useNavigationStore((s) => s.setQueueOpen);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openAddToPlaylistModal = useNavigationStore((s) => s.openAddToPlaylistModal);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const toggleFavoriteTrack = useLibraryStore((s) => s.toggleFavoriteTrack);
  const uiDesign = usePreferencesStore((s) => s.uiDesign);
  const reducedMotion = usePreferencesStore((s) => s.reducedMotion);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const status = usePlayerStore((s) => s.status);
  const playbackMode = usePlayerStore((s) => s.playbackMode);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const positionSec = usePlayerStore((s) => s.positionSec);
  const durationSec = usePlayerStore((s) => s.durationSec);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const isShuffled = usePlayerStore((s) => s.isShuffled);
  const contextLabel = usePlayerStore((s) => s.contextLabel);
  const capabilities = usePlayerStore((s) => s.capabilities);
  const activeEmbed = usePlayerStore((s) => s.activeEmbed);
  const error = usePlayerStore((s) => s.error);

  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const previousTrack = usePlayerStore((s) => s.previousTrack);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const cycleRepeatMode = usePlayerStore((s) => s.cycleRepeatMode);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const retryCurrentTrack = usePlayerStore((s) => s.retryCurrentTrack);

  const currentTrack = queue[currentIndex] ?? null;
  const currentSpotifyId = currentTrack
    ? extractValidSpotifyTrackId(
        currentTrack.spotifyTrackId ??
          (currentTrack.providerId === 'spotify' ? currentTrack.providerTrackId : null),
        currentTrack.sourceUrl,
        currentTrack.embedUrl,
      )
    : null;

  useEffect(() => {
    let active = true;
    setDownloadMessage(null);
    if (!currentTrack) {
      setIsDownloaded(false);
      return;
    }
    void offlineDownloadManager.isDownloaded(currentTrack.id).then((saved) => {
      if (active) setIsDownloaded(saved);
    });
    return () => {
      active = false;
    };
  }, [currentTrack]);

  useEffect(() => {
    setSpotifyFeatures(null);
    setCopiedSpotifyId(false);
    if (!isOpen || !currentSpotifyId) return;

    const controller = new AbortController();
    void musicApiClient
      .getSpotifyAudioFeatures(currentSpotifyId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setSpotifyFeatures(res);
        }
      })
      .catch(() => {
        // Gracefully omit audio features if unavailable or offline
      });

    return () => controller.abort();
  }, [isOpen, currentSpotifyId]);

  if (!isOpen || !currentTrack) return null;

  const offlineCheck = checkOfflineEligibility(currentTrack);

  const handleDownloadClick = async () => {
    if (!offlineCheck.eligible) {
      setDownloadMessage(offlineCheck.reason);
      return;
    }
    if (isDownloaded) {
      await offlineDownloadManager.removeDownload(currentTrack.id);
      setIsDownloaded(false);
      setDownloadMessage('Removed from offline storage.');
      return;
    }
    setDownloadBusy(true);
    setDownloadMessage(null);
    try {
      await offlineDownloadManager.downloadTrack(currentTrack);
      setIsDownloaded(true);
      setDownloadMessage('Saved for authorized offline playback.');
    } catch (err) {
      setDownloadMessage(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadBusy(false);
    }
  };

  const isFavorite = favoriteTrackIds.includes(currentTrack.id);
  const effectiveDuration = durationSec > 0 ? durationSec : currentTrack.durationSec;
  const progressPct =
    effectiveDuration > 0
      ? Math.min(100, (positionSec / effectiveDuration) * 100)
      : 0;
  const effectiveVolume = isMuted ? 0 : volume;
  const isBusy = status === 'loading' || status === 'buffering';
  const isLocalTrack = currentTrack.providerId === 'placeholder';

  const isVinylActive = uiDesign === 'editorial-vinyl' || uiDesign === 'cairn';
  const isGlassActive =
    uiDesign === 'liquid-glass' || uiDesign === 'aether' || uiDesign === 'lucidbloom';
  const isTurntableSpinning = isPlaying && !isBusy && !reducedMotion;

  const safeBackdropArtUrl = sanitizeSafeCssArtworkUrl(currentTrack.artworkUrl);
  const safeVinylLabelArtUrl = sanitizeSafeImageUrl(currentTrack.artworkUrl, { allowBlob: true });
  const safeErrorExternalUrl = validateSafeExternalPlaybackUrl(error?.externalUrl);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Expanded music player"
      className="fixed inset-0 z-50 flex flex-col bg-[var(--bg-canvas)] app-ambient app-grid-stage overflow-y-auto"
    >
      {/* Liquid Glass ambient blurred artwork backdrop */}
      {isGlassActive && safeBackdropArtUrl && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 overflow-hidden"
        >
          <div
            className="absolute -inset-24 scale-110 opacity-30 blur-3xl"
            style={{
              backgroundImage: `url("${safeBackdropArtUrl}")`,
              backgroundSize: 'cover',
              backgroundPosition: 'center',
            }}
          />
          <div className="absolute inset-0 bg-[var(--bg-canvas)]/70 backdrop-blur-2xl" />
        </div>
      )}

      {/* Top sheet header */}
      <div className="relative z-10 flex items-center justify-between px-4 sm:px-8 h-16 shrink-0 border-b border-[var(--border-subtle)] backdrop-blur-md">
        <button
          type="button"
          onClick={() => setExpandedPlayerOpen(false)}
          aria-label="Collapse player"
          className="design-control flex h-11 w-11 items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <ChevronDown className="h-5 w-5" />
        </button>

        <div className="text-center min-w-0">
          <p className="text-[11px] font-medium tracking-[0.04em] text-[var(--text-muted)]">
            Playing from {contextLabel}
          </p>
          <p className="text-[13px] font-medium text-[var(--text-primary)] truncate">
            {currentTrack.album}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setExpandedPlayerOpen(false);
            setQueueOpen(true);
          }}
          aria-label="Open queue"
          className="design-control flex h-11 w-11 items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <ListMusic className="h-5 w-5" />
        </button>
      </div>

      {/* Main split body */}
      <div className="relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center gap-10 px-6 py-8 lg:grid lg:grid-cols-[minmax(0,1fr)_370px] lg:items-center lg:gap-12">
        <div className="flex flex-col items-center">
          {activeEmbed ? (
            <div className="w-full max-w-[440px] space-y-2.5">
              <div
                data-embed-stage="expanded"
                aria-label={`${currentTrack.title} embedded player stage`}
                className="w-full aspect-video min-h-[220px] rounded-2xl border border-[var(--border-subtle)] bg-black/50 shadow-2xl shadow-black/50"
              />
              {activeEmbed.providerId === 'youtube' && (
                <p className="text-center text-[11px] font-medium text-[var(--text-muted)]">
                  YouTube Fallback · No direct-audio source was available for this track
                </p>
              )}
              {activeEmbed.providerId === 'spotify' && (
                <p className="text-center text-[11px] font-medium text-[var(--text-muted)]">
                  Official Spotify Embed · Connect Spotify Premium in Sources for interactive Web Playback
                </p>
              )}
            </div>
          ) : isVinylActive ? (
            <div className="relative flex w-full max-w-[360px] sm:max-w-[420px] items-center justify-center py-2">
              {/* Positioning wrapper for Vinyl Disc peeking out behind the album sleeve */}
              <div
                aria-hidden="true"
                className={`hidden sm:flex absolute right-14 z-0 transition-transform duration-500 ease-out ${
                  isPlaying && !isBusy ? 'translate-x-10' : 'translate-x-2'
                }`}
              >
                <div
                  className={`relative flex h-56 w-56 sm:h-64 sm:w-64 shrink-0 items-center justify-center rounded-full border border-white/15 bg-gradient-to-br from-neutral-800 via-neutral-950 to-neutral-900 shadow-2xl ${
                    isTurntableSpinning ? 'vinyl-disc-spin' : 'vinyl-disc-spin vinyl-disc-paused'
                  }`}
                >
                  {/* Concentric vinyl grooves */}
                  <div className="absolute inset-3 rounded-full border border-white/[0.06]" />
                  <div className="absolute inset-7 rounded-full border border-white/[0.05]" />
                  <div className="absolute inset-11 rounded-full border border-white/[0.06]" />
                  <div className="absolute inset-16 rounded-full border border-white/[0.05]" />
                  {/* Center label */}
                  <div className="relative flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border-2 border-white/20 bg-[var(--accent)] shadow-inner">
                    {safeVinylLabelArtUrl && (
                      <img
                        src={safeVinylLabelArtUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover opacity-80"
                      />
                    )}
                    <div className="absolute h-3.5 w-3.5 rounded-full border border-white/30 bg-neutral-950" />
                  </div>
                </div>
              </div>

              {/* Animated Tonearm on upper-right rim */}
              <svg
                aria-hidden="true"
                viewBox="0 0 80 140"
                className={`pointer-events-none hidden sm:block absolute -top-2 -right-3 z-20 h-32 w-20 origin-[56px_20px] transition-transform duration-500 ease-out ${
                  isPlaying && !isBusy ? 'rotate-[22deg]' : 'rotate-[-4deg]'
                }`}
              >
                <circle cx="56" cy="20" r="11" fill="currentColor" className="text-[var(--surface-card-elevated)] stroke-[var(--border-strong)]" strokeWidth="2" />
                <circle cx="56" cy="20" r="4" fill="currentColor" className="text-[var(--accent)]" />
                <path
                  d="M56 20 L48 86 L34 114"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="text-[var(--text-secondary)]"
                />
                <rect
                  x="27"
                  y="110"
                  width="11"
                  height="16"
                  rx="2.5"
                  transform="rotate(24 32 118)"
                  fill="currentColor"
                  className="text-[var(--text-primary)]"
                />
              </svg>

              {/* Album Sleeve */}
              <div className="relative z-10 sm:-translate-x-10 transition-transform duration-500 ease-out">
                <Artwork
                  src={currentTrack.artworkUrl}
                  alt={`${currentTrack.album} cover art`}
                  size="xl"
                  priority
                  className="shadow-2xl shadow-black/60"
                />
              </div>
            </div>
          ) : (
            <Artwork
              src={currentTrack.artworkUrl}
              alt={`${currentTrack.album} cover art`}
              size="xl"
              priority
              className="shadow-2xl shadow-black/50"
            />
          )}

          <div className="mt-7 w-full max-w-[440px]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-display text-2xl sm:text-[26px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] truncate">
                  {currentTrack.title}
                </h2>
                <p className="mt-1 text-[14px] text-[var(--text-secondary)] truncate">
                  {isLocalTrack ? (
                    <button
                      type="button"
                      onClick={() => openArtist(currentTrack.artistId)}
                      className="hover:text-[var(--text-primary)] hover:underline"
                    >
                      {currentTrack.artist}
                    </button>
                  ) : (
                    <span>{currentTrack.artist}</span>
                  )}
                  <span aria-hidden="true" className="mx-2 text-[var(--text-muted)]">
                    ·
                  </span>
                  {isLocalTrack ? (
                    <button
                      type="button"
                      onClick={() => openAlbum(currentTrack.albumId)}
                      className="hover:text-[var(--text-primary)] hover:underline"
                    >
                      {currentTrack.album}
                    </button>
                  ) : (
                    <span>{currentTrack.album}</span>
                  )}
                </p>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleDownloadClick()}
                  disabled={downloadBusy}
                  aria-label={
                    isDownloaded
                      ? 'Remove offline download'
                      : offlineCheck.eligible
                        ? 'Download for offline playback'
                        : 'Offline download unavailable'
                  }
                  title={
                    isDownloaded
                      ? 'Downloaded for offline playback (click to remove)'
                      : offlineCheck.eligible
                        ? `Download (${offlineCheck.licenseSummary})`
                        : offlineCheck.reason
                  }
                  className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                    isDownloaded
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : offlineCheck.eligible
                        ? 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)]/45 hover:bg-[var(--bg-surface-elevated)]'
                  }`}
                >
                  {downloadBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : isDownloaded ? (
                    <Check className="h-5 w-5" />
                  ) : (
                    <Download className="h-5 w-5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => toggleFavoriteTrack(currentTrack.id)}
                  aria-label={isFavorite ? 'Remove from favorites' : 'Save to favorites'}
                  aria-pressed={isFavorite}
                  className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                    isFavorite
                      ? 'text-[var(--accent-text)] bg-[var(--accent-soft)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Heart className={`h-5 w-5 ${isFavorite ? 'fill-current' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => openAddToPlaylistModal(currentTrack.id)}
                  aria-label="Add to playlist"
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                >
                  <Plus className="h-5 w-5" />
                </button>
              </div>
            </div>

            {downloadMessage && (
              <p className="mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)]">
                {downloadMessage}
              </p>
            )}

            {/* Playback mode */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
              <span>{capabilities.modeLabel}</span>
              {currentSpotifyId && (
                <button
                  type="button"
                  onClick={() => {
                    if (typeof navigator !== 'undefined' && navigator.clipboard) {
                      void navigator.clipboard.writeText(currentSpotifyId);
                      setCopiedSpotifyId(true);
                      window.setTimeout(() => setCopiedSpotifyId(false), 1600);
                    }
                  }}
                  title="Copy Spotify Track ID"
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono-tabular text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                >
                  <span>Spotify ID: {currentSpotifyId}</span>
                  <Copy className="h-3 w-3" />
                  {copiedSpotifyId && <span>Copied</span>}
                </button>
              )}
            </div>

            {spotifyFeatures?.available && spotifyFeatures.features && (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1 font-medium text-emerald-300">
                  <Activity className="h-3.5 w-3.5" />
                  <span>Audio Features</span>
                </span>
                {spotifyFeatures.features.tempo != null && (
                  <span className="font-mono-tabular">
                    BPM {Math.round(spotifyFeatures.features.tempo)}
                  </span>
                )}
                {spotifyFeatures.features.energy != null && (
                  <span className="font-mono-tabular">
                    Energy {Math.round(spotifyFeatures.features.energy * 100)}%
                  </span>
                )}
                {spotifyFeatures.features.danceability != null && (
                  <span className="font-mono-tabular">
                    Dance {Math.round(spotifyFeatures.features.danceability * 100)}%
                  </span>
                )}
                {spotifyFeatures.features.valence != null && (
                  <span className="font-mono-tabular">
                    Mood {Math.round(spotifyFeatures.features.valence * 100)}%
                  </span>
                )}
              </div>
            )}

            {capabilities.limitationNote && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                {capabilities.limitationNote}
              </p>
            )}

            {/* Playback error / external notice callout */}
            {error && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-[12px] text-amber-200 space-y-2.5"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  <p className="leading-relaxed">{error.message}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {error.retryable && (
                    <button
                      type="button"
                      onClick={retryCurrentTrack}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 px-3 py-1.5 text-[12px] font-medium text-amber-100 hover:bg-amber-500/30"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>{error.requiresUserGesture ? 'Start Playback' : 'Retry'}</span>
                    </button>
                  )}
                  {safeErrorExternalUrl && (
                    <a
                      href={safeErrorExternalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 px-3 py-1.5 text-[12px] font-medium text-amber-100 hover:bg-amber-500/20"
                    >
                      <span>Open External Page</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Seek scrubber */}
            <div className="mt-6">
              <input
                type="range"
                aria-label="Seek track position"
                disabled={!capabilities.canSeek || effectiveDuration <= 0}
                min={0}
                max={Math.max(1, Math.floor(effectiveDuration))}
                step={1}
                value={Math.floor(positionSec)}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="obsidian-slider h-5 w-full disabled:opacity-40 disabled:cursor-not-allowed"
                style={{
                  backgroundImage: `linear-gradient(to right, var(--slider-fill) ${progressPct}%, var(--slider-track) ${progressPct}%)`,
                  backgroundSize: '100% 4px',
                  backgroundRepeat: 'no-repeat',
                  backgroundPosition: 'center',
                }}
              />
              <div className="mt-1 flex items-center justify-between font-mono-tabular text-[12px] text-[var(--text-muted)]">
                <span>{formatDuration(positionSec)}</span>
                <span>
                  {effectiveDuration > 0 ? formatDuration(effectiveDuration) : '--:--'}
                </span>
              </div>
            </div>

            {/* Transport controls */}
            <div className="mt-5 flex items-center justify-between">
              <button
                type="button"
                onClick={toggleShuffle}
                aria-label={isShuffled ? 'Disable shuffle' : 'Enable shuffle'}
                aria-pressed={isShuffled}
                className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                  isShuffled
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Shuffle className="h-5 w-5" strokeWidth={1.8} />
              </button>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={previousTrack}
                  disabled={!capabilities.canPrevious}
                  aria-label="Previous track"
                  className="flex h-12 w-12 items-center justify-center rounded-xl text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] disabled:opacity-35 disabled:pointer-events-none"
                >
                  <SkipBack className="h-5 w-5 fill-current" />
                </button>

                <button
                  type="button"
                  onClick={togglePlayPause}
                  disabled={!capabilities.canPlayPause}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  className="design-btn-primary flex h-14 w-14 items-center justify-center rounded-full active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
                >
                  {isBusy ? (
                    <Loader2 className="h-6 w-6 animate-spin" />
                  ) : isPlaying ? (
                    <Pause className="h-6 w-6 fill-current" />
                  ) : (
                    <Play className="h-6 w-6 fill-current ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={nextTrack}
                  disabled={!capabilities.canNext}
                  aria-label="Next track"
                  className="flex h-12 w-12 items-center justify-center rounded-xl text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] disabled:opacity-35 disabled:pointer-events-none"
                >
                  <SkipForward className="h-5 w-5 fill-current" />
                </button>
              </div>

              <button
                type="button"
                onClick={cycleRepeatMode}
                aria-label={`Repeat mode: ${repeatMode}`}
                aria-pressed={repeatMode !== 'off'}
                className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                  repeatMode !== 'off'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {repeatMode === 'one' ? (
                  <Repeat1 className="h-5 w-5" strokeWidth={1.8} />
                ) : (
                  <Repeat className="h-5 w-5" strokeWidth={1.8} />
                )}
              </button>
            </div>

            {/* Volume row */}
            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={toggleMute}
                disabled={!capabilities.canMute}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none"
              >
                {isMuted || effectiveVolume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <input
                type="range"
                aria-label="Volume"
                disabled={!capabilities.canSetVolume}
                min={0}
                max={1}
                step={0.01}
                value={effectiveVolume}
                onChange={(e) => setVolume(Number(e.target.value))}
                className="obsidian-slider h-4 flex-1 disabled:opacity-35 disabled:cursor-not-allowed"
                style={{
                  backgroundImage: `linear-gradient(to right, var(--slider-fill) ${effectiveVolume * 100}%, var(--slider-track) ${effectiveVolume * 100}%)`,
                  backgroundSize: '100% 4px',
                  backgroundRepeat: 'no-repeat',
                  backgroundPosition: 'center',
                }}
              />
              <span className="font-mono-tabular w-9 text-right text-[11px] text-[var(--text-muted)]">
                {capabilities.canSetVolume ? `${Math.round(effectiveVolume * 100)}%` : '--'}
              </span>
            </div>
          </div>
        </div>

        {/* Right Inspector Column: Queue | Lyrics | Equalizer | Devices */}
        <div className="design-card p-4 sm:p-5">
          <div
            role="tablist"
            aria-label="Player inspector panels"
            className="design-control grid grid-cols-4 gap-1 border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-1 mb-4"
          >
            {(
              [
                { id: 'queue', label: 'Queue', icon: ListMusic },
                { id: 'lyrics', label: 'Lyrics', icon: Mic2 },
                { id: 'eq', label: 'EQ', icon: Sliders },
                { id: 'devices', label: 'Devices', icon: Laptop },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12px] font-medium transition-colors ${
                    selected
                      ? 'bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {activeTab === 'queue' && (
            <>
              <div className="flex items-baseline justify-between">
                <h3 className="font-display text-[15px] font-semibold text-[var(--text-primary)]">
                  Up Next
                </h3>
                <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                  {queue.length} tracks
                </span>
              </div>
              <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                Unified Playback Engine · Status: <span className="capitalize">{status}</span>
              </p>

              <ul className="mt-4 max-h-[380px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
                {queue.map((track, idx) => {
                  const isCurrent = idx === currentIndex;
                  return (
                    <li key={`${track.id}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => selectQueueIndex(idx, true)}
                        className={`flex w-full items-center gap-3 py-2.5 text-left transition-colors rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                          isCurrent
                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="font-mono-tabular w-5 text-[12px] text-[var(--text-muted)]">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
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
                          <p className="truncate text-[12px] text-[var(--text-muted)]">
                            {track.artist}
                            {track.album && track.album !== 'Single' ? ` · ${track.album}` : ''}
                          </p>
                        </div>
                        <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                          {track.durationSec > 0 ? formatDuration(track.durationSec) : '--:--'}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          {activeTab === 'lyrics' && (
            <LyricsPanel
              track={currentTrack}
              positionSec={positionSec}
              onSeekTo={seekTo}
              canSeek={capabilities.canSeek}
            />
          )}

          {activeTab === 'eq' && (
            <EqualizerPanel
              playbackMode={playbackMode}
              providerId={currentTrack.providerId}
            />
          )}

          {activeTab === 'devices' && <DevicesSessionPanel />}
        </div>
      </div>
    </div>
  );
}
