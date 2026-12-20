import {
  AlertTriangle,
  ChevronUp,
  ExternalLink,
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  formatDuration,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import { validateSafeExternalPlaybackUrl } from '../../services/playback/MediaUrlValidator';
import { Artwork } from '../ui/Artwork';

export function MiniPlayer() {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const status = usePlayerStore((s) => s.status);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const positionSec = usePlayerStore((s) => s.positionSec);
  const durationSec = usePlayerStore((s) => s.durationSec);
  const volume = usePlayerStore((s) => s.volume);
  const isMuted = usePlayerStore((s) => s.isMuted);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const isShuffled = usePlayerStore((s) => s.isShuffled);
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
  const dismissError = usePlayerStore((s) => s.dismissError);
  const retryCurrentTrack = usePlayerStore((s) => s.retryCurrentTrack);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const toggleFavoriteTrack = useLibraryStore((s) => s.toggleFavoriteTrack);

  const isQueueOpen = useNavigationStore((s) => s.isQueueOpen);
  const isExpandedPlayerOpen = useNavigationStore((s) => s.isExpandedPlayerOpen);
  const toggleQueue = useNavigationStore((s) => s.toggleQueue);
  const setExpandedPlayerOpen = useNavigationStore((s) => s.setExpandedPlayerOpen);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const uiDesign = usePreferencesStore((s) => s.uiDesign);

  const currentTrack = queue[currentIndex] ?? null;
  if (!currentTrack) return null;

  const safeExternalEmbedUrl = validateSafeExternalPlaybackUrl(activeEmbed?.sourceUrl);
  const safeErrorExternalUrl = validateSafeExternalPlaybackUrl(error?.externalUrl);

  const isFavorite = favoriteTrackIds.includes(currentTrack.id);
  const effectiveDuration = durationSec > 0 ? durationSec : currentTrack.durationSec;
  const progressPct =
    effectiveDuration > 0
      ? Math.min(100, (positionSec / effectiveDuration) * 100)
      : 0;
  const effectiveVolume = isMuted ? 0 : volume;
  const isBusy = status === 'loading' || status === 'buffering';
  const isLocalArtist = currentTrack.providerId === 'placeholder';

  const isYouTubeFallback = activeEmbed?.providerId === 'youtube';

  const statusTag =
    status === 'loading'
      ? 'Loading...'
      : status === 'buffering'
        ? 'Buffering...'
        : status === 'external'
          ? 'External Only'
          : isYouTubeFallback
            ? 'YouTube Fallback'
            : capabilities.modeLabel;

  const playerContainerClass =
    uiDesign === 'liquid-glass'
      ? 'fixed bottom-[calc(68px+env(safe-area-inset-bottom,0px))] left-2.5 right-2.5 z-30 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-player)] backdrop-blur-xl shadow-[0_12px_36px_rgba(0,0,0,0.58)] md:static md:bottom-auto md:left-auto md:right-auto md:mx-3 md:mb-3 md:rounded-[24px] md:border-[var(--specular-border)] md:shadow-2xl md:shadow-black/35'
      : uiDesign === 'aether' || uiDesign === 'lucidbloom'
        ? 'fixed bottom-[calc(68px+env(safe-area-inset-bottom,0px))] left-2.5 right-2.5 z-30 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-player)] backdrop-blur-xl shadow-[0_12px_36px_rgba(0,0,0,0.58)] md:static md:bottom-auto md:left-auto md:right-auto md:rounded-none md:border-x-0 md:border-b-0 md:shadow-none'
        : uiDesign === 'editorial-vinyl' || uiDesign === 'cairn'
          ? 'fixed bottom-[calc(68px+env(safe-area-inset-bottom,0px))] left-2.5 right-2.5 z-30 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)]/95 backdrop-blur-md shadow-[0_12px_36px_rgba(0,0,0,0.58)] md:static md:bottom-auto md:left-auto md:right-auto md:rounded-none md:border-x-0 md:border-b-0 md:shadow-none'
          : 'fixed bottom-[calc(68px+env(safe-area-inset-bottom,0px))] left-2.5 right-2.5 z-30 rounded-2xl border border-[var(--border-strong)]/60 bg-[#0b1311]/92 backdrop-blur-xl shadow-[0_12px_36px_rgba(0,0,0,0.62)] md:static md:bottom-auto md:left-auto md:right-auto md:rounded-none md:border-x-0 md:border-b-0 md:border-t md:border-[var(--border-subtle)] md:bg-[var(--bg-player)] md:shadow-none';

  return (
    <section
      aria-label="Music player"
      className={`${playerContainerClass} overflow-hidden md:overflow-visible`}
    >
      {/* Inline playback error / external-only notice */}
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-[12px] text-amber-200"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="truncate">{error.message}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {error.retryable && (
              <button
                type="button"
                onClick={retryCurrentTrack}
                className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25"
              >
                <RefreshCw className="h-3 w-3" />
                <span>{error.requiresUserGesture ? 'Play Now' : 'Retry'}</span>
              </button>
            )}
            {safeErrorExternalUrl && (
              <a
                href={safeErrorExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 px-2 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/20"
              >
                <span>Open External</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            <button
              type="button"
              onClick={dismissError}
              aria-label="Dismiss playback notice"
              className="flex h-6 w-6 items-center justify-center rounded-md text-amber-200/80 hover:bg-amber-500/20 hover:text-amber-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Mobile integrated embed stage when active & player is collapsed */}
      {activeEmbed && !isExpandedPlayerOpen && (
        <div className="md:hidden border-b border-[var(--border-subtle)] px-3 pt-2.5 pb-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] font-medium text-[var(--text-secondary)]">
              {activeEmbed.providerId === 'youtube'
                ? 'YouTube Official Player'
                : activeEmbed.providerId === 'soundcloud'
                  ? 'SoundCloud Official Player'
                  : 'Embedded Player'}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              {safeExternalEmbedUrl && (
                <a
                  href={safeExternalEmbedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open track source externally"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setExpandedPlayerOpen(true)}
                aria-label="Expand player stage"
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div
            data-embed-stage="mobile-player"
            aria-label={`${activeEmbed.trackTitle} mobile player stage`}
            className="mx-auto h-[200px] w-[280px] max-w-full rounded-xl border border-[var(--border-subtle)] bg-black/50"
          />
        </div>
      )}

      {/* Mobile progress hairline */}
      <div className="h-[2px] w-full bg-[var(--slider-track)] md:hidden">
        <div
          className="h-full bg-[var(--accent)] transition-[width] duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Mobile compact mini-player */}
      <div className="flex md:hidden items-center justify-between gap-2.5 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpandedPlayerOpen(true)}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <Artwork
            src={currentTrack.artworkUrl}
            alt={`${currentTrack.album} cover art`}
            size="xs"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-[var(--text-primary)] truncate">
              {currentTrack.title}
            </p>
            <p className="text-[11px] text-[var(--text-secondary)] truncate">
              {currentTrack.artist}
              {(isBusy || status === 'external' || isYouTubeFallback) && (
                <>
                  <span aria-hidden="true" className="mx-1 text-[var(--text-muted)]">
                    ·
                  </span>
                  <span className="text-[var(--text-muted)]">{statusTag}</span>
                </>
              )}
            </p>
          </div>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={togglePlayPause}
            disabled={!capabilities.canPlayPause}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] transition-transform active:scale-95 disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            {isBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isPlaying ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <Play className="h-4 w-4 fill-current ml-0.5" />
            )}
          </button>
          <button
            type="button"
            onClick={nextTrack}
            disabled={!capabilities.canNext}
            aria-label="Next track"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
          >
            <SkipForward className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Desktop full persistent mini-player */}
      <div className="hidden md:grid h-[84px] grid-cols-[minmax(240px,1fr)_minmax(340px,1.5fr)_minmax(220px,1fr)] items-center gap-6 px-5">
        {/* Left: Artwork, title, artist, source attribution, favorite */}
        <div className="flex min-w-0 items-center gap-3.5">
          <button
            type="button"
            onClick={() => setExpandedPlayerOpen(true)}
            aria-label="Expand now playing view"
            className="group relative rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
          >
            <Artwork
              src={currentTrack.artworkUrl}
              alt={`${currentTrack.album} cover art`}
              size="sm"
            />
            <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/55 opacity-0 transition-opacity group-hover:opacity-100">
              <ChevronUp className="h-4 w-4 text-white" />
            </span>
          </button>

          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setExpandedPlayerOpen(true)}
              className="block max-w-full truncate text-left text-[14px] font-medium text-[var(--text-primary)] hover:underline focus-visible:outline-none"
            >
              {currentTrack.title}
            </button>
            <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
              {isLocalArtist ? (
                <button
                  type="button"
                  onClick={() => openArtist(currentTrack.artistId)}
                  className="hover:text-[var(--text-primary)] hover:underline focus-visible:outline-none"
                >
                  {currentTrack.artist}
                </button>
              ) : (
                <span>{currentTrack.artist}</span>
              )}
              {(isBusy || status === 'external' || isYouTubeFallback) && (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-[var(--text-muted)]">
                    ·
                  </span>
                  <span className="text-[var(--text-muted)]" title={capabilities.limitationNote}>
                    {statusTag}
                  </span>
                </>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={() => toggleFavoriteTrack(currentTrack.id)}
            aria-label={isFavorite ? 'Remove from favorites' : 'Save to favorites'}
            aria-pressed={isFavorite}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
              isFavorite
                ? 'text-[var(--accent-text)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Heart className={`h-4 w-4 ${isFavorite ? 'fill-current' : ''}`} strokeWidth={1.8} />
          </button>
        </div>

        {/* Center: Transport controls + capability-aware seek scrubber */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleShuffle}
              aria-label={isShuffled ? 'Disable shuffle' : 'Enable shuffle'}
              aria-pressed={isShuffled}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                isShuffled
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Shuffle className="h-4 w-4" strokeWidth={1.8} />
            </button>

            <button
              type="button"
              onClick={previousTrack}
              disabled={!capabilities.canPrevious}
              aria-label="Previous track"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
            >
              <SkipBack className="h-4 w-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={togglePlayPause}
              disabled={!capabilities.canPlayPause}
              title={
                !capabilities.canPlayPause
                  ? capabilities.limitationNote ?? 'Playback control unavailable for this track'
                  : undefined
              }
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] transition-all hover:bg-[var(--accent-hover)] active:scale-95 disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="h-4 w-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={nextTrack}
              disabled={!capabilities.canNext}
              aria-label="Next track"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
            >
              <SkipForward className="h-4 w-4 fill-current" />
            </button>

            <button
              type="button"
              onClick={cycleRepeatMode}
              aria-label={`Repeat mode: ${repeatMode}`}
              aria-pressed={repeatMode !== 'off'}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                repeatMode !== 'off'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="h-4 w-4" strokeWidth={1.8} />
              ) : (
                <Repeat className="h-4 w-4" strokeWidth={1.8} />
              )}
            </button>
          </div>

          <div className="flex w-full max-w-[460px] items-center gap-2.5">
            <span className="font-mono-tabular w-9 text-right text-[11px] text-[var(--text-muted)]">
              {formatDuration(positionSec)}
            </span>
            <input
              type="range"
              aria-label="Seek track position"
              disabled={!capabilities.canSeek || effectiveDuration <= 0}
              title={
                !capabilities.canSeek
                  ? 'Seeking is unavailable for the current playback mode'
                  : undefined
              }
              min={0}
              max={Math.max(1, Math.floor(effectiveDuration))}
              step={1}
              value={Math.floor(positionSec)}
              onChange={(e) => seekTo(Number(e.target.value))}
              className="obsidian-slider h-4 flex-1 disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                backgroundImage: `linear-gradient(to right, var(--slider-fill) ${progressPct}%, var(--slider-track) ${progressPct}%)`,
                backgroundSize: '100% 4px',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
              }}
            />
            <span className="font-mono-tabular w-9 text-[11px] text-[var(--text-muted)]">
              {effectiveDuration > 0 ? formatDuration(effectiveDuration) : '--:--'}
            </span>
          </div>
        </div>

        {/* Right: Queue, capability-aware volume, expand */}
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={toggleQueue}
            aria-label="Toggle playback queue"
            aria-pressed={isQueueOpen}
            className={`flex h-9 w-9 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
              isQueueOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ListMusic className="h-4 w-4" strokeWidth={1.8} />
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleMute}
              disabled={!capabilities.canMute}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
            >
              {isMuted || effectiveVolume === 0 ? (
                <VolumeX className="h-4 w-4" strokeWidth={1.8} />
              ) : (
                <Volume2 className="h-4 w-4" strokeWidth={1.8} />
              )}
            </button>
            <input
              type="range"
              aria-label="Volume"
              disabled={!capabilities.canSetVolume}
              title={
                !capabilities.canSetVolume
                  ? 'Volume is controlled inside the embedded player'
                  : undefined
              }
              min={0}
              max={1}
              step={0.01}
              value={effectiveVolume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="obsidian-slider h-4 w-24 disabled:opacity-35 disabled:cursor-not-allowed"
              style={{
                backgroundImage: `linear-gradient(to right, var(--slider-fill) ${effectiveVolume * 100}%, var(--slider-track) ${effectiveVolume * 100}%)`,
                backgroundSize: '100% 4px',
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
              }}
            />
          </div>

          <button
            type="button"
            onClick={() => setExpandedPlayerOpen(true)}
            aria-label="Open full player"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
          >
            <ChevronUp className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </div>
      </div>
    </section>
  );
}
