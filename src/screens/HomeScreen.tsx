import { useMemo, useState } from 'react';
import {
  ChevronRight,
  Flame,
  Laptop,
  MoreVertical,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import flowHeroBanner from '../assets/images/flow_hero_recommendations_1797753314546.jpg';
import madeForYouChillCover from '../assets/images/made_for_you_chill_1797753317248.jpg';
import {
  formatDuration,
  getTimeOfDayGreeting,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
} from '../core';
import { TrackActionSheet } from '../components/music/TrackActionSheet';
import { TrackRow } from '../components/music/TrackRow';
import {
  UnifiedAlbumCard,
  UnifiedArtistCard,
  unifiedTrackToDemoTrack,
} from '../components/music/UnifiedResultCards';
import { Artwork } from '../components/ui/Artwork';
import { LoadingState } from '../components/ui/LoadingState';
import {
  detectSessionConflicts,
  prepareManualSessionRestore,
} from '../services/continuity/PlaybackSessionSync';
import { useLatestCharts } from '../services/music/charts/useLatestCharts';
import { deduplicateTracks } from '../services/music/core/MusicDeduplicator';
import type { PlayableTrack } from '../services/playback/PlaybackState';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';
import { buildRecommendations } from '../services/recommendations/RecommendationEngine';

function formatMixDuration(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return '';
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.round((totalSec % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${Math.max(1, mins)}m`;
}

interface MadeForYouMix {
  id: string;
  title: string;
  description: string;
  coverUrl: string;
  tracks: PlayableTrack[];
  durationSec: number;
  playlistId?: string;
}

export function HomeScreen() {
  const navigate = useNavigationStore((s) => s.navigate);
  const openPlaylist = useNavigationStore((s) => s.openPlaylist);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const savedAlbumIds = useLibraryStore((s) => s.savedAlbumIds);
  const followedArtistIds = useLibraryStore((s) => s.followedArtistIds);
  const recentlyPlayedTrackIds = useLibraryStore((s) => s.recentlyPlayedTrackIds);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);

  const recommendationsEnabled = usePersonalizationStore((s) => s.recommendationsEnabled);
  const preferredGenres = usePersonalizationStore((s) => s.preferredGenres);
  const dismissedTrackIds = usePersonalizationStore((s) => s.dismissedTrackIds);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const playbackSyncEnabled = usePersonalizationStore((s) => s.playbackSyncEnabled);
  const deviceId = usePersonalizationStore((s) => s.deviceId);
  const deviceSessions = usePersonalizationStore((s) => s.deviceSessions);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const contextLabel = usePlayerStore((s) => s.contextLabel);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const addToQueue = usePlayerStore((s) => s.addToQueue);
  const restoreSession = usePlayerStore((s) => s.restoreSession);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);

  const { data: latestCharts, loading: chartsLoading, refreshing, refresh } = useLatestCharts();

  const [refreshSeed, setRefreshSeed] = useState(0);
  const [dismissedBannerId, setDismissedBannerId] = useState<string | null>(null);
  const [activeSheetTrack, setActiveSheetTrack] = useState<{
    track: PlayableTrack;
    contextQueue: PlayableTrack[];
    contextLabel: string;
  } | null>(null);
  const [activeMixMenu, setActiveMixMenu] = useState<MadeForYouMix | null>(null);

  const currentTrack = queue[currentIndex] ?? null;
  const greeting = getTimeOfDayGreeting();

  const continuityConflict = useMemo(
    () =>
      playbackSyncEnabled
        ? detectSessionConflicts(deviceSessions, deviceId)
        : { hasOtherActiveSession: false, otherSessions: [], mostRecentOther: null },
    [playbackSyncEnabled, deviceSessions, deviceId],
  );

  const trendingTracks = useMemo<PlayableTrack[]>(() => {
    if (!latestCharts) return [];
    const combined = deduplicateTracks([
      ...latestCharts.globalCharts,
      ...latestCharts.latestReleases,
    ]).items;
    const playable = combined.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length >= 4 ? playable : combined;
    return ordered.map(unifiedTrackToDemoTrack).slice(0, 14);
  }, [latestCharts]);

  const newReleaseTracks = useMemo<PlayableTrack[]>(() => {
    if (!latestCharts) return [];
    const combined = deduplicateTracks(latestCharts.latestReleases).items;
    const playable = combined.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length >= 4 ? playable : combined;
    return ordered.map(unifiedTrackToDemoTrack).slice(0, 12);
  }, [latestCharts]);

  const allLiveCatalog = useMemo<PlayableTrack[]>(() => {
    const merged = new Map<string, PlayableTrack>();
    for (const track of [...trendingTracks, ...newReleaseTracks, ...discoveredTracks]) {
      const key = track.canonicalId ?? track.id;
      if (!merged.has(key)) merged.set(key, track);
    }
    return Array.from(merged.values());
  }, [trendingTracks, newReleaseTracks, discoveredTracks]);

  const recommendations = useMemo(
    () =>
      buildRecommendations({
        enabled: recommendationsEnabled,
        catalogTracks: allLiveCatalog,
        catalogArtists: [],
        catalogAlbums: [],
        discoveredTracks,
        favoriteTrackIds,
        savedAlbumIds,
        followedArtistIds,
        recentlyPlayedTrackIds,
        listeningHistory,
        userPlaylists,
        preferredGenres,
        dismissedTrackIds,
        activeTrack: currentTrack,
        refreshSeed,
      }),
    [
      recommendationsEnabled,
      allLiveCatalog,
      discoveredTracks,
      favoriteTrackIds,
      savedAlbumIds,
      followedArtistIds,
      recentlyPlayedTrackIds,
      listeningHistory,
      userPlaylists,
      preferredGenres,
      dismissedTrackIds,
      currentTrack,
      refreshSeed,
    ],
  );

  const heroQueue = useMemo<PlayableTrack[]>(() => {
    if (recommendations.recommendedForYou.length > 0) {
      return recommendations.recommendedForYou.map((r) => r.track);
    }
    return trendingTracks.length > 0 ? trendingTracks : newReleaseTracks;
  }, [recommendations.recommendedForYou, trendingTracks, newReleaseTracks]);

  const madeForYouMixes = useMemo<MadeForYouMix[]>(() => {
    const byId = new Map<string, PlayableTrack>();
    for (const track of allLiveCatalog) {
      byId.set(track.id, track);
      if (track.canonicalId) byId.set(track.canonicalId, track);
    }

    const mixes: MadeForYouMix[] = [];

    // Real user playlists first if they contain tracks
    for (const pl of userPlaylists.slice(0, 3)) {
      const tracks = pl.trackIds
        .map((id) => byId.get(id))
        .filter((t): t is PlayableTrack => Boolean(t));
      if (tracks.length > 0) {
        const totalSec = tracks.reduce((sum, t) => sum + (t.durationSec > 0 ? t.durationSec : 0), 0);
        mixes.push({
          id: `pl:${pl.id}`,
          playlistId: pl.id,
          title: pl.name,
          description: pl.description || 'Your personal playlist.',
          coverUrl: pl.artworkUrl || tracks[0]?.artworkUrl || madeForYouChillCover,
          tracks,
          durationSec: totalSec,
        });
      }
    }

    // Curated live Chill Vibes / Flow Mix built strictly from actual live tracks
    const vibeTracks =
      recommendations.recommendedForYou.length >= 3
        ? recommendations.recommendedForYou.map((r) => r.track)
        : allLiveCatalog.slice(0, 16);

    if (vibeTracks.length > 0) {
      const totalSec = vibeTracks.reduce(
        (sum, t) => sum + (t.durationSec > 0 ? t.durationSec : 0),
        0,
      );
      mixes.unshift({
        id: 'smart:chill-vibes',
        title: 'Chill Vibes',
        description: 'Relax. Unwind. Enjoy the music.',
        coverUrl: madeForYouChillCover,
        tracks: vibeTracks,
        durationSec: totalSec,
      });
    }

    // Second live mix from fresh releases if enough tracks exist
    if (newReleaseTracks.length >= 4) {
      const totalSec = newReleaseTracks.reduce(
        (sum, t) => sum + (t.durationSec > 0 ? t.durationSec : 0),
        0,
      );
      mixes.push({
        id: 'smart:fresh-rotation',
        title: 'Fresh Rotation',
        description: 'Latest global drops queued for you.',
        coverUrl: newReleaseTracks[0]?.artworkUrl || madeForYouChillCover,
        tracks: newReleaseTracks,
        durationSec: totalSec,
      });
    }

    return mixes;
  }, [allLiveCatalog, newReleaseTracks, recommendations.recommendedForYou, userPlaylists]);

  const recentlyPlayedTracks = useMemo(() => {
    const byId = new Map<string, PlayableTrack>();
    for (const track of allLiveCatalog) {
      if (!byId.has(track.id)) byId.set(track.id, track);
      if (track.canonicalId && !byId.has(track.canonicalId)) {
        byId.set(track.canonicalId, track);
      }
    }
    return Array.from(new Set(recentlyPlayedTrackIds))
      .map((id) => byId.get(id))
      .filter((t): t is PlayableTrack => Boolean(t))
      .slice(0, 6);
  }, [allLiveCatalog, recentlyPlayedTrackIds]);

  const isTrackActive = (track: PlayableTrack) =>
    Boolean(
      currentTrack &&
        (currentTrack.id === track.id ||
          (currentTrack.canonicalId &&
            track.canonicalId &&
            currentTrack.canonicalId === track.canonicalId)),
    );

  const isHeroPlaying = contextLabel === 'Personalized Mix' && isPlaying;

  const restoreCandidate = continuityConflict.mostRecentOther;
  const showContinuityBanner =
    Boolean(restoreCandidate?.currentTrack) &&
    restoreCandidate?.deviceId !== dismissedBannerId;

  const handlePlayHeroMix = () => {
    if (contextLabel === 'Personalized Mix' && currentTrack) {
      togglePlayPause();
      return;
    }
    if (heroQueue.length > 0) {
      playQueue(heroQueue, 0, { contextLabel: 'Personalized Mix' });
      return;
    }
    navigate('explore');
  };

  return (
    <div className="space-y-8 sm:space-y-10">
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

      {/* Personalized Greeting + Hero Banner */}
      <section aria-labelledby="home-greeting" className="space-y-5">
        <div className="flex items-end justify-between gap-4">
          <div className="min-w-0">
            <h1
              id="home-greeting"
              className="font-display font-display-tight greeting-gradient text-[36px] sm:text-[44px] font-semibold leading-[1.06] tracking-[-0.025em]"
            >
              {greeting}
            </h1>
            <p className="mt-1.5 text-[15px] text-[var(--text-secondary)]">
              Your music, your mood, your world.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setRefreshSeed((s) => s + 1);
              void refresh();
            }}
            disabled={refreshing}
            aria-label="Refresh Flow recommendations"
            className="hidden sm:inline-flex h-10 items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[var(--accent)] ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Hero Personalized Music Recommendations Banner */}
        <button
          type="button"
          onClick={handlePlayHeroMix}
          aria-label={
            isHeroPlaying
              ? 'Pause personalized music recommendations'
              : 'Play personalized music recommendations'
          }
          className="group relative block w-full overflow-hidden rounded-[24px] border border-[var(--border-strong)]/60 bg-[#091210] text-left shadow-[0_20px_50px_-24px_rgba(0,0,0,0.85)] transition-transform duration-200 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <div className="relative h-[196px] sm:h-[248px] lg:h-[280px] w-full">
            <img
              src={flowHeroBanner}
              alt="Listener wearing headphones under a misty midnight skyline"
              className="h-full w-full object-cover object-[center_35%] transition-transform duration-500 group-hover:scale-[1.03]"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-t from-[#050a08]/92 via-[#07110e]/35 to-transparent"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-r from-[#050a08]/82 via-[#050a08]/25 to-transparent"
            />

            <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 p-4 sm:p-6">
              <div className="flex items-center gap-3.5 sm:gap-4 min-w-0">
                <span className="flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow-lg shadow-emerald-950/60 transition-transform duration-200 group-hover:scale-105">
                  {isHeroPlaying ? (
                    <Pause className="h-5 w-5 sm:h-6 sm:w-6 fill-current" />
                  ) : (
                    <Play className="h-5 w-5 sm:h-6 sm:w-6 fill-current ml-0.5" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="text-[17px] sm:text-[21px] font-semibold leading-[1.2] tracking-[-0.015em] text-[#f5fbf8]">
                    Personalized
                  </p>
                  <p className="text-[16px] sm:text-[20px] font-normal leading-[1.25] text-[#dcebe4]/92 truncate">
                    music recommendations
                  </p>
                </div>
              </div>

              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/90 transition-transform duration-200 group-hover:translate-x-1">
                <ChevronRight className="h-6 w-6" strokeWidth={2} />
              </span>
            </div>
          </div>
        </button>
      </section>

      {/* Trending Songs Carousel */}
      <section aria-labelledby="flow-trending-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2
            id="flow-trending-heading"
            className="flex items-center gap-2.5 text-[21px] sm:text-[23px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
          >
            <Flame className="h-5 w-5 text-[var(--accent)] shrink-0" strokeWidth={2} />
            <span>Trending Songs</span>
          </h2>
          <button
            type="button"
            onClick={() => navigate('explore')}
            className="inline-flex min-h-[44px] items-center gap-0.5 px-1 text-[14px] font-medium text-[var(--accent)] transition-colors hover:text-[var(--accent-hover)] whitespace-nowrap shrink-0"
          >
            <span>See all</span>
            <ChevronRight className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>

        {chartsLoading && trendingTracks.length === 0 ? (
          <LoadingState variant="cards" count={3} />
        ) : trendingTracks.length === 0 ? (
          <div className="design-card flex items-center justify-between gap-3 p-5 text-[13px] text-[var(--text-secondary)]">
            <span>Trending tracks are temporarily unavailable.</span>
            <button
              type="button"
              onClick={() => void refresh()}
              className="font-semibold text-[var(--accent)] hover:underline whitespace-nowrap"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="flex gap-3.5 sm:gap-4 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 sm:mx-0 sm:px-0 pb-1">
            {trendingTracks.map((track, idx) => {
              const active = isTrackActive(track);
              const playing = active && isPlaying;
              return (
                <article
                  key={`${track.canonicalId ?? track.id}-${idx}`}
                  className="group w-[128px] sm:w-[154px] lg:w-[172px] shrink-0 snap-start"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (active) {
                        togglePlayPause();
                      } else {
                        playTrack(track, trendingTracks, 'Trending Songs');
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
                          contextQueue: trendingTracks,
                          contextLabel: 'Trending Songs',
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

      {/* Made for You Featured Card Carousel */}
      {madeForYouMixes.length > 0 && (
        <section aria-labelledby="flow-made-for-you-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2
              id="flow-made-for-you-heading"
              className="flex items-center gap-2.5 text-[21px] sm:text-[23px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              <Sparkles className="h-5 w-5 text-[var(--accent)] shrink-0" strokeWidth={2} />
              <span>Made for You</span>
            </h2>
            <button
              type="button"
              onClick={() => navigate('playlists')}
              className="inline-flex min-h-[44px] items-center gap-0.5 px-1 text-[14px] font-medium text-[var(--accent)] transition-colors hover:text-[var(--accent-hover)] whitespace-nowrap shrink-0"
            >
              <span>See all</span>
              <ChevronRight className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {madeForYouMixes.slice(0, 2).map((mix) => {
              const mixPlaying = contextLabel === mix.title && isPlaying;
              const durationText = formatMixDuration(mix.durationSec);
              return (
                <div
                  key={mix.id}
                  onClick={() => {
                    if (mix.playlistId) {
                      openPlaylist(mix.playlistId);
                    } else if (mix.tracks.length > 0) {
                      if (contextLabel === mix.title) {
                        togglePlayPause();
                      } else {
                        playQueue(mix.tracks, 0, { contextLabel: mix.title });
                      }
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (mix.playlistId) {
                        openPlaylist(mix.playlistId);
                      } else if (mix.tracks.length > 0) {
                        playQueue(mix.tracks, 0, { contextLabel: mix.title });
                      }
                    }
                  }}
                  className="group relative flex items-center gap-4 overflow-hidden rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 sm:p-3 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <div className="relative h-[104px] w-[124px] sm:h-[116px] sm:w-[144px] shrink-0 overflow-hidden rounded-[14px] border border-white/10">
                    <img
                      src={mix.coverUrl}
                      alt={mix.title}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 bg-gradient-to-tr from-black/55 via-black/15 to-transparent"
                    />
                    {mix.id === 'smart:chill-vibes' && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-0 flex items-center justify-center font-display italic text-[18px] sm:text-[20px] font-semibold tracking-tight text-white drop-shadow-md"
                      >
                        Chill
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (contextLabel === mix.title) {
                          togglePlayPause();
                        } else {
                          playQueue(mix.tracks, 0, { contextLabel: mix.title });
                        }
                      }}
                      aria-label={mixPlaying ? `Pause ${mix.title}` : `Play ${mix.title}`}
                      className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full border border-white/80 bg-black/55 text-white backdrop-blur-sm transition-transform hover:scale-105 active:scale-95"
                    >
                      {mixPlaying ? (
                        <Pause className="h-3.5 w-3.5 fill-current" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                      )}
                    </button>
                  </div>

                  <div className="min-w-0 flex-1 py-1">
                    <p className="truncate text-[17px] sm:text-[18px] font-semibold text-[var(--text-primary)]">
                      {mix.title}
                    </p>
                    <p className="mt-1 line-clamp-1 text-[13px] text-[var(--text-secondary)]">
                      {mix.description}
                    </p>
                    <p className="mt-2 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                      {mix.tracks.length} {mix.tracks.length === 1 ? 'song' : 'songs'}
                      {durationText ? ` · ${durationText}` : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveMixMenu(mix);
                    }}
                    aria-label={`More options for ${mix.title}`}
                    className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* New Releases Carousel */}
      <section aria-labelledby="flow-new-releases-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2
            id="flow-new-releases-heading"
            className="flex items-center gap-2.5 text-[21px] sm:text-[23px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
          >
            <Star className="h-5 w-5 text-[var(--accent)] shrink-0" strokeWidth={2} />
            <span>New Releases</span>
          </h2>
          <button
            type="button"
            onClick={() => navigate('explore')}
            className="inline-flex min-h-[44px] items-center gap-0.5 px-1 text-[14px] font-medium text-[var(--accent)] transition-colors hover:text-[var(--accent-hover)] whitespace-nowrap shrink-0"
          >
            <span>See all</span>
            <ChevronRight className="h-4 w-4" strokeWidth={2} />
          </button>
        </div>

        {chartsLoading && newReleaseTracks.length === 0 ? (
          <LoadingState variant="cards" count={3} />
        ) : (
          <div className="flex gap-3.5 sm:gap-4 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 sm:mx-0 sm:px-0 pb-1">
            {newReleaseTracks.map((track, idx) => {
              const active = isTrackActive(track);
              const playing = active && isPlaying;
              return (
                <article
                  key={`${track.canonicalId ?? track.id}-nr-${idx}`}
                  className="group w-[120px] sm:w-[148px] lg:w-[168px] shrink-0 snap-start"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (active) {
                        togglePlayPause();
                      } else {
                        playTrack(track, newReleaseTracks, 'New Releases');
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
                  <p
                    className={`mt-2 truncate text-[13px] font-semibold ${
                      active ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {track.title}
                  </p>
                  <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                    {track.artist}
                  </p>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Recently Played */}
      {recentlyPlayedTracks.length > 0 && (
        <section aria-labelledby="home-recent-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2
              id="home-recent-heading"
              className="text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              Recently Played
            </h2>
            <button
              type="button"
              onClick={() => navigate('library')}
              className="inline-flex min-h-[44px] items-center gap-0.5 px-1 text-[14px] font-medium text-[var(--accent)] whitespace-nowrap shrink-0"
            >
              <span>Library</span>
              <ChevronRight className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
          <div className="design-card divide-y divide-[var(--border-subtle)] overflow-hidden">
            {recentlyPlayedTracks.map((track, idx) => (
              <TrackRow
                key={track.id}
                track={track}
                index={idx}
                contextQueue={recentlyPlayedTracks}
                contextLabel="Recently Played"
              />
            ))}
          </div>
        </section>
      )}

      {/* Top Charting Albums (Live) */}
      {latestCharts && latestCharts.trendingAlbums.length > 0 && (
        <section aria-labelledby="home-chart-albums-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2
              id="home-chart-albums-heading"
              className="text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              Top Charting Albums
            </h2>
            <button
              type="button"
              onClick={() => navigate('explore')}
              className="inline-flex min-h-[44px] items-center gap-0.5 px-1 text-[14px] font-medium text-[var(--accent)] whitespace-nowrap shrink-0"
            >
              <span>See all</span>
              <ChevronRight className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5 sm:gap-4">
            {latestCharts.trendingAlbums.slice(0, 4).map((album, idx) => (
              <UnifiedAlbumCard key={`${album.id}-${idx}`} album={album} />
            ))}
          </div>
        </section>
      )}

      {/* Charting Artists (Live) */}
      {latestCharts && latestCharts.trendingArtists.length > 0 && (
        <section aria-labelledby="home-chart-artists-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2
              id="home-chart-artists-heading"
              className="text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              Charting Artists
            </h2>
            <button
              type="button"
              onClick={() => navigate('explore')}
              className="inline-flex min-h-[44px] items-center gap-0.5 px-1 text-[14px] font-medium text-[var(--accent)] whitespace-nowrap shrink-0"
            >
              <span>See all</span>
              <ChevronRight className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
          <div className="flex sm:grid sm:grid-cols-3 lg:grid-cols-5 gap-3.5 sm:gap-4 overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0">
            {latestCharts.trendingArtists.slice(0, 5).map((artist, idx) => (
              <div key={`${artist.id}-${idx}`} className="w-[144px] sm:w-auto shrink-0">
                <UnifiedArtistCard artist={artist} />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Song 3-dot Action Sheet */}
      <TrackActionSheet
        track={activeSheetTrack?.track ?? null}
        contextQueue={activeSheetTrack?.contextQueue}
        contextLabel={activeSheetTrack?.contextLabel}
        onClose={() => setActiveSheetTrack(null)}
      />

      {/* Made for You Mix 3-dot Action Sheet */}
      {activeMixMenu && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${activeMixMenu.title} options`}
          onClick={() => setActiveMixMenu(null)}
          className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/65 backdrop-blur-sm p-0 md:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full md:max-w-sm rounded-t-[28px] md:rounded-[24px] border-t md:border border-[var(--border-strong)] bg-[#0b1311] px-5 pt-2.5 pb-[calc(24px+env(safe-area-inset-bottom,0px))] md:pb-5 shadow-2xl"
          >
            <div
              aria-hidden="true"
              className="mx-auto mb-3.5 h-1 w-10 rounded-full bg-[var(--text-muted)]/45 md:hidden"
            />
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-[var(--border-subtle)]">
              <div className="min-w-0">
                <p className="truncate font-display text-[19px] font-semibold text-[var(--text-primary)]">
                  {activeMixMenu.title}
                </p>
                <p className="truncate text-[12px] text-[var(--text-secondary)]">
                  {activeMixMenu.tracks.length} songs
                  {formatMixDuration(activeMixMenu.durationSec)
                    ? ` · ${formatMixDuration(activeMixMenu.durationSec)}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveMixMenu(null)}
                aria-label="Close menu"
                className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-3 space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  playQueue(activeMixMenu.tracks, 0, { contextLabel: activeMixMenu.title });
                  setActiveMixMenu(null);
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
              >
                <Play className="h-4 w-4 text-[var(--accent)] fill-current" />
                <span>Play mix now</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  for (const track of activeMixMenu.tracks.slice(0, 12)) {
                    addToQueue(track);
                  }
                  setActiveMixMenu(null);
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
              >
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <span>Add songs to queue</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (activeMixMenu.playlistId) {
                    openPlaylist(activeMixMenu.playlistId);
                  } else {
                    navigate('playlists');
                  }
                  setActiveMixMenu(null);
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[14px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
              >
                <ChevronRight className="h-4 w-4 text-[var(--accent)]" />
                <span>{activeMixMenu.playlistId ? 'Open playlist' : 'View all playlists'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
