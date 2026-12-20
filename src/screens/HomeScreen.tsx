import { useMemo, useState } from 'react';
import {
  ChevronRight,
  Clock,
  Compass,
  Laptop,
  MoreVertical,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  formatDuration,
  getTimeOfDayGreeting,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { TrackActionSheet } from '../components/music/TrackActionSheet';
import { Artwork } from '../components/ui/Artwork';
import { LoadingState } from '../components/ui/LoadingState';
import {
  detectSessionConflicts,
  prepareManualSessionRestore,
} from '../services/continuity/PlaybackSessionSync';
import type { PlayableTrack } from '../services/playback/PlaybackState';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';
import { usePersonalizedFeed } from '../services/recommendations/usePersonalizedFeed';

export function HomeScreen() {
  const navigate = useNavigationStore((s) => s.navigate);

  const playbackSyncEnabled = usePersonalizationStore((s) => s.playbackSyncEnabled);
  const deviceId = usePersonalizationStore((s) => s.deviceId);
  const deviceSessions = usePersonalizationStore((s) => s.deviceSessions);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const contextLabel = usePlayerStore((s) => s.contextLabel);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const restoreSession = usePlayerStore((s) => s.restoreSession);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const {
    recentlyPlayed,
    feedItems,
    trendingTracks,
    isPersonalized,
    isLoading,
    isRefreshing,
    error,
    topArtistNames,
    topGenreNames,
    recommendationsEnabled,
    refreshFeed,
  } = usePersonalizedFeed();

  const [dismissedBannerId, setDismissedBannerId] = useState<string | null>(null);
  const [activeSheetTrack, setActiveSheetTrack] = useState<{
    track: PlayableTrack;
    contextQueue: PlayableTrack[];
    contextLabel: string;
  } | null>(null);

  const currentTrack = queue[currentIndex] ?? null;
  const greeting = getTimeOfDayGreeting();

  const continuityConflict = useMemo(
    () =>
      playbackSyncEnabled
        ? detectSessionConflicts(deviceSessions, deviceId)
        : { hasOtherActiveSession: false, otherSessions: [], mostRecentOther: null },
    [playbackSyncEnabled, deviceSessions, deviceId],
  );

  const restoreCandidate = continuityConflict.mostRecentOther;
  const showContinuityBanner =
    Boolean(restoreCandidate?.currentTrack) &&
    restoreCandidate?.deviceId !== dismissedBannerId;

  const feedQueue = useMemo<PlayableTrack[]>(
    () => feedItems.map((item) => item.track),
    [feedItems],
  );

  const isTrackActive = (track: PlayableTrack) =>
    Boolean(
      currentTrack &&
        (currentTrack.id === track.id ||
          (currentTrack.canonicalId &&
            track.canonicalId &&
            currentTrack.canonicalId === track.canonicalId)),
    );

  const feedSubtitle = useMemo(() => {
    if (!recommendationsEnabled) {
      return 'Personalized recommendations are currently turned off in Settings.';
    }
    if (!isPersonalized) {
      return 'Popular discovery picks while we learn your taste.';
    }
    const highlights = [...topArtistNames.slice(0, 2), ...topGenreNames.slice(0, 1)].filter(
      Boolean,
    );
    if (highlights.length > 0) {
      return `Picked from your listening: ${highlights.join(' · ')}`;
    }
    return 'Personalized from your listening history, likes, and replays.';
  }, [recommendationsEnabled, isPersonalized, topArtistNames, topGenreNames]);

  const isFeedQueuePlaying = contextLabel === 'Your Feed' && isPlaying;

  const handlePlayAllFeed = () => {
    if (contextLabel === 'Your Feed' && currentTrack) {
      togglePlayPause();
      return;
    }
    if (feedQueue.length > 0) {
      playQueue(feedQueue, 0, { contextLabel: 'Your Feed' });
    }
  };

  return (
    <div className="space-y-9 sm:space-y-11">
      {/* Cross-Device Continuity Manual Restore Banner */}
      {showContinuityBanner && restoreCandidate && restoreCandidate.currentTrack && (
        <div className="design-card flex flex-wrap items-center justify-between gap-3 border-[var(--accent)]/35 bg-[var(--accent-soft)] p-4">
          <div className="flex items-center gap-3 min-w-0">
            <Laptop className="h-5 w-5 text-[var(--accent)] shrink-0" />
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                Continue from {restoreCandidate.deviceName}
              </p>
              <p className="text-[12px] text-[var(--text-secondary)] truncate">
                {restoreCandidate.currentTrack.title} · {restoreCandidate.currentTrack.artist} at{' '}
                {formatDuration(restoreCandidate.positionSec)}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const payload = prepareManualSessionRestore(restoreCandidate);
                if (payload) {
                  restoreSession(payload);
                  setDismissedBannerId(restoreCandidate.deviceId);
                }
              }}
              className="design-control bg-[var(--accent)] px-3.5 py-2 text-[12px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
            >
              Load Queue
            </button>
            <button
              type="button"
              onClick={() => setDismissedBannerId(restoreCandidate.deviceId)}
              aria-label="Dismiss continuity banner"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Personalized Greeting Header */}
      <header className="min-w-0">
        <h1
          id="home-greeting"
          className="font-display font-display-tight greeting-gradient text-[34px] sm:text-[42px] font-semibold leading-[1.06] tracking-[-0.025em]"
        >
          {greeting}
        </h1>
        <p className="mt-1.5 text-[14px] sm:text-[15px] text-[var(--text-secondary)]">
          Pick up where you left off or explore music chosen for you.
        </p>
      </header>

      {/* ================================================================= */}
      {/* SECTION A: RECENTLY PLAYED (First main content section on Home)    */}
      {/* ================================================================= */}
      <section aria-labelledby="home-recently-played-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="home-recently-played-heading"
              className="flex items-center gap-2.5 text-[21px] sm:text-[23px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              <Clock className="h-5 w-5 text-[var(--accent)] shrink-0" strokeWidth={2} />
              <span>Recently Played</span>
            </h2>
            {recentlyPlayed.length > 0 && (
              <p className="mt-0.5 text-[12px] sm:text-[13px] text-[var(--text-secondary)]">
                Your latest unique listens, updated as you play.
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => navigate('library')}
            className="inline-flex min-h-[44px] items-center gap-0.5 px-1 text-[14px] font-medium text-[var(--accent)] transition-colors hover:text-[var(--accent-hover)] whitespace-nowrap shrink-0"
          >
            <span>See all</span>
            <ChevronRight className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>

        {recentlyPlayed.length === 0 ? (
          <div className="design-card flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 p-5 sm:p-6">
            <div className="flex items-start gap-3.5 min-w-0">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]">
                <Clock className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Your recently played songs will appear here
                </p>
                <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
                  Listen to a song for at least 30 seconds and it will automatically sync here across your devices.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              {trendingTracks.length > 0 ? (
                <button
                  type="button"
                  onClick={() => playTrack(trendingTracks[0], trendingTracks, 'Your Feed')}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] whitespace-nowrap"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Start listening</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate('explore')}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent)]/50 whitespace-nowrap"
                >
                  <Compass className="h-4 w-4 text-[var(--accent)]" />
                  <span>Explore music</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex gap-3.5 sm:gap-4 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 sm:mx-0 sm:px-0 pb-1">
            {recentlyPlayed.map((track, idx) => {
              const active = isTrackActive(track);
              const playing = active && isPlaying;
              return (
                <article
                  key={`${track.canonicalId ?? track.id}-recent-${idx}`}
                  className="group w-[132px] sm:w-[156px] lg:w-[172px] shrink-0 snap-start"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (active) {
                        togglePlayPause();
                      } else {
                        playTrack(track, [...recentlyPlayed], 'Recently Played');
                      }
                    }}
                    aria-label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
                    className="relative block w-full aspect-square overflow-hidden rounded-[16px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-left transition-transform duration-200 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <Artwork
                      src={track.artworkUrl}
                      alt={track.title}
                      size="lg"
                      className="rounded-none border-0 h-full w-full"
                    />
                    <span
                      className={`absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg transition-all duration-200 ${
                        active
                          ? 'opacity-100 scale-100'
                          : 'opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100'
                      }`}
                    >
                      {playing ? (
                        <Pause className="h-3.5 w-3.5 fill-current" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                      )}
                    </span>
                  </button>

                  <div className="mt-2.5 flex items-start justify-between gap-1">
                    <div className="min-w-0 flex-1">
                      <p
                        className={`truncate text-[14px] font-semibold leading-snug ${
                          active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {track.title}
                      </p>
                      <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                        {track.artist}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setActiveSheetTrack({
                          track,
                          contextQueue: [...recentlyPlayed],
                          contextLabel: 'Recently Played',
                        })
                      }
                      aria-label={`More actions for ${track.title}`}
                      className="-mr-2 -mt-1 flex h-9 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                    >
                      <MoreVertical className="h-4 w-4" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* SECTION B: YOUR FEED (Personalized Recommendations)                */}
      {/* ================================================================= */}
      <section aria-labelledby="home-your-feed-heading" className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2
              id="home-your-feed-heading"
              className="flex items-center gap-2.5 text-[21px] sm:text-[23px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              <Sparkles className="h-5 w-5 text-[var(--accent)] shrink-0" strokeWidth={2} />
              <span>Your Feed</span>
            </h2>
            <p className="mt-0.5 text-[12px] sm:text-[13px] text-[var(--text-secondary)]">
              {feedSubtitle}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {feedQueue.length > 0 && recommendationsEnabled && (
              <button
                type="button"
                onClick={handlePlayAllFeed}
                aria-label={isFeedQueuePlaying ? 'Pause Your Feed' : 'Play Your Feed'}
                className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-[12px] sm:text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] whitespace-nowrap"
              >
                {isFeedQueuePlaying ? (
                  <Pause className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                )}
                <span>{isFeedQueuePlaying ? 'Pause' : 'Play all'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void refreshFeed()}
              disabled={isRefreshing || !recommendationsEnabled}
              aria-label="Refresh Your Feed recommendations"
              className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 sm:px-4 text-[12px] sm:text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-[var(--accent)] ${
                  isRefreshing ? 'animate-spin' : ''
                }`}
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Non-blocking inline refresh error when cached items are still displayed */}
        {error && feedItems.length > 0 && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/10 px-4 py-2.5 text-[12px] text-amber-100">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void refreshFeed()}
              className="font-semibold text-[var(--accent)] hover:underline whitespace-nowrap"
            >
              Retry
            </button>
          </div>
        )}

        {!recommendationsEnabled ? (
          <div className="design-card flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 sm:p-6">
            <div className="space-y-1">
              <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                Personalized recommendations are paused
              </p>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Turn recommendations back on in Settings to receive tracks tailored to your listening history.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('settings')}
              className="inline-flex min-h-[42px] items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)]/50 whitespace-nowrap shrink-0"
            >
              Open Settings
            </button>
          </div>
        ) : isLoading ? (
          <LoadingState variant="cards" count={6} />
        ) : error && feedItems.length === 0 ? (
          <div className="design-card flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 sm:p-6">
            <div className="space-y-1">
              <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                Could not load your feed right now
              </p>
              <p className="text-[13px] text-[var(--text-secondary)]">{error}</p>
            </div>
            <button
              type="button"
              onClick={() => void refreshFeed()}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Try again</span>
            </button>
          </div>
        ) : feedItems.length === 0 ? (
          <div className="design-card flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 sm:p-6">
            <div className="space-y-1">
              <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                Building your personalized feed
              </p>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Search for a few favorite artists or hit refresh to discover new music.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('explore')}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--accent)]/50 whitespace-nowrap shrink-0"
            >
              <Compass className="h-4 w-4 text-[var(--accent)]" />
              <span>Discover music</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {feedItems.map((item, idx) => {
              const { track, reason } = item;
              const active = isTrackActive(track);
              const playing = active && isPlaying;
              return (
                <article
                  key={`${track.canonicalId ?? track.id}-feed-${idx}`}
                  className={`group flex items-center gap-3.5 rounded-[18px] border p-2.5 sm:p-3 transition-colors ${
                    active
                      ? 'border-[var(--accent)]/45 bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (active) {
                        togglePlayPause();
                      } else {
                        playTrack(track, feedQueue, 'Your Feed');
                      }
                    }}
                    aria-label={playing ? `Pause ${track.title}` : `Play ${track.title}`}
                    className="relative h-16 w-16 shrink-0 overflow-hidden rounded-[12px] border border-white/10 bg-[var(--bg-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <Artwork
                      src={track.artworkUrl}
                      alt={track.title}
                      size="md"
                      className="rounded-none border-0 h-full w-full"
                    />
                    <span
                      className={`absolute inset-0 flex items-center justify-center bg-black/45 transition-opacity ${
                        active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-md">
                        {playing ? (
                          <Pause className="h-3.5 w-3.5 fill-current" />
                        ) : (
                          <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                        )}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (active) {
                        togglePlayPause();
                      } else {
                        playTrack(track, feedQueue, 'Your Feed');
                      }
                    }}
                    className="min-w-0 flex-1 text-left focus-visible:outline-none"
                  >
                    <p
                      className={`truncate text-[14px] sm:text-[15px] font-semibold leading-snug ${
                        active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {track.title}
                    </p>
                    <p className="mt-0.5 truncate text-[12px] sm:text-[13px] text-[var(--text-secondary)]">
                      {track.artist}
                      {track.durationSec > 0 ? (
                        <span className="font-mono-tabular text-[var(--text-muted)]">
                          {' '}
                          · {formatDuration(track.durationSec)}
                        </span>
                      ) : null}
                    </p>
                    <p className="mt-1 truncate text-[11px] font-medium text-[var(--accent)]/90">
                      {reason}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setActiveSheetTrack({
                        track,
                        contextQueue: feedQueue,
                        contextLabel: 'Your Feed',
                      })
                    }
                    aria-label={`More actions for ${track.title}`}
                    className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Song 3-dot Action Sheet */}
      <TrackActionSheet
        track={activeSheetTrack?.track ?? null}
        contextQueue={activeSheetTrack?.contextQueue}
        contextLabel={activeSheetTrack?.contextLabel}
        onClose={() => setActiveSheetTrack(null)}
      />
    </div>
  );
}
