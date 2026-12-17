import { useMemo, useState } from 'react';
import { Laptop, Pause, Play, RefreshCw, Sparkles, X } from 'lucide-react';
import {
  formatDuration,
  getTimeOfDayGreeting,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../core';
import { LatestChartsSection } from '../components/music/LatestChartsSection';
import { PlaylistCard } from '../components/music/PlaylistCard';
import { TrackRow } from '../components/music/TrackRow';
import {
  UnifiedAlbumCard,
  UnifiedArtistCard,
  unifiedTrackToDemoTrack,
} from '../components/music/UnifiedResultCards';
import { Artwork } from '../components/ui/Artwork';
import { LoadingState } from '../components/ui/LoadingState';
import { SectionHeader } from '../components/ui/SectionHeader';
import {
  detectSessionConflicts,
  prepareManualSessionRestore,
} from '../services/continuity/PlaybackSessionSync';
import { useLatestCharts } from '../services/music/charts/useLatestCharts';
import { deduplicateTracks } from '../services/music/core/MusicDeduplicator';
import type { PlayableTrack } from '../services/playback/PlaybackState';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';
import { buildRecommendations } from '../services/recommendations/RecommendationEngine';

export function HomeScreen() {
  const navigate = useNavigationStore((s) => s.navigate);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const savedAlbumIds = useLibraryStore((s) => s.savedAlbumIds);
  const followedArtistIds = useLibraryStore((s) => s.followedArtistIds);
  const recentlyPlayedTrackIds = useLibraryStore((s) => s.recentlyPlayedTrackIds);
  const listeningHistory = useLibraryStore((s) => s.listeningHistory);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);

  const recommendationsEnabled = usePersonalizationStore((s) => s.recommendationsEnabled);
  const preferredGenres = usePersonalizationStore((s) => s.preferredGenres);
  const dismissedTrackIds = usePersonalizationStore((s) => s.dismissedTrackIds);
  const dismissRecommendation = usePersonalizationStore((s) => s.dismissRecommendation);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const playbackSyncEnabled = usePersonalizationStore((s) => s.playbackSyncEnabled);
  const deviceId = usePersonalizationStore((s) => s.deviceId);
  const deviceSessions = usePersonalizationStore((s) => s.deviceSessions);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const playQueue = usePlayerStore((s) => s.playQueue);
  const restoreSession = usePlayerStore((s) => s.restoreSession);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const uiDesign = usePreferencesStore((s) => s.uiDesign);

  const { data: latestCharts, loading: chartsLoading } = useLatestCharts();

  const [refreshSeed, setRefreshSeed] = useState(0);
  const [dismissedBannerId, setDismissedBannerId] = useState<string | null>(null);

  const currentTrack = queue[currentIndex] ?? null;
  const greeting = getTimeOfDayGreeting();

  const continuityConflict = useMemo(
    () =>
      playbackSyncEnabled
        ? detectSessionConflicts(deviceSessions, deviceId)
        : { hasOtherActiveSession: false, otherSessions: [], mostRecentOther: null },
    [playbackSyncEnabled, deviceSessions, deviceId],
  );

  const liveChartTracks = useMemo<PlayableTrack[]>(() => {
    if (!latestCharts) return [];
    const combined = deduplicateTracks([
      ...latestCharts.latestReleases,
      ...latestCharts.globalCharts,
    ]).items;
    const playable = combined.filter(
      (t) => t.playbackType === 'direct-audio' || t.playbackType === 'official-embed',
    );
    const ordered = playable.length > 0 ? playable : combined;
    return ordered.map(unifiedTrackToDemoTrack);
  }, [latestCharts]);

  const heroTrack = liveChartTracks[0] ?? null;
  const quickAccessTracks = useMemo(() => liveChartTracks.slice(0, 6), [liveChartTracks]);

  const recommendations = useMemo(
    () =>
      buildRecommendations({
        enabled: recommendationsEnabled,
        catalogTracks: liveChartTracks,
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
      liveChartTracks,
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

  const recentlyPlayedTracks = useMemo(() => {
    const byId = new Map<string, PlayableTrack>();
    for (const track of [...discoveredTracks, ...liveChartTracks]) {
      if (!byId.has(track.id)) byId.set(track.id, track);
      if (track.canonicalId && !byId.has(track.canonicalId)) {
        byId.set(track.canonicalId, track);
      }
    }
    return Array.from(new Set(recentlyPlayedTrackIds))
      .map((id) => byId.get(id))
      .filter((t): t is PlayableTrack => Boolean(t))
      .slice(0, 6);
  }, [discoveredTracks, liveChartTracks, recentlyPlayedTrackIds]);

  const restoreCandidate = continuityConflict.mostRecentOther;
  const showContinuityBanner =
    Boolean(restoreCandidate?.currentTrack) &&
    restoreCandidate?.deviceId !== dismissedBannerId;

  return (
    <div className="space-y-11">
      {/* Cross-Device Continuity Manual Restore Banner (Never Auto-Starts Audio) */}
      {showContinuityBanner && restoreCandidate && restoreCandidate.currentTrack && (
        <div className="design-card flex flex-wrap items-center justify-between gap-3 border-[var(--accent)]/35 bg-[var(--accent-soft)] p-4">
          <div className="flex items-center gap-3 min-w-0">
            <Laptop className="h-5 w-5 text-[var(--accent-text)] shrink-0" />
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
              Load Queue &amp; Position
            </button>
            <button
              type="button"
              onClick={() => setDismissedBannerId(restoreCandidate.deviceId)}
              aria-label="Dismiss continuity banner"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Personalized Greeting + Live Featured Spotlight + Quick-Access Grid */}
      <section aria-labelledby="home-greeting" className="space-y-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1
              id="home-greeting"
              className="font-display text-[28px] sm:text-[36px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]"
            >
              {greeting}
            </h1>
            <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
              Live global music discovery, personalized recommendations, and seamless playback.
            </p>
          </div>
        </div>

        {/* Design-Adaptive Hero Spotlight */}
        {chartsLoading && !heroTrack ? (
          <LoadingState variant="cards" count={1} />
        ) : heroTrack ? (() => {
          const isHeroActive = Boolean(
            currentTrack &&
              (currentTrack.id === heroTrack.id ||
                (currentTrack.canonicalId &&
                  heroTrack.canonicalId &&
                  currentTrack.canonicalId === heroTrack.canonicalId)),
          );
          const isHeroPlaying = isHeroActive && isPlaying;

          return (
            <div
              className={`design-card relative overflow-hidden p-5 sm:p-7 ${
                uiDesign === 'editorial-vinyl' || uiDesign === 'cairn'
                  ? 'border-[var(--border-strong)]'
                  : ''
              }`}
              style={{ backgroundImage: 'var(--hero-glow)' }}
            >
              {(uiDesign === 'liquid-glass' ||
                uiDesign === 'aether' ||
                uiDesign === 'lucidbloom') &&
                heroTrack.artworkUrl && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-12 -top-12 h-64 w-64 rounded-full opacity-25 blur-3xl"
                  style={{
                    backgroundImage: `url(${heroTrack.artworkUrl})`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                  }}
                />
              )}

              <div className="relative flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
                <div className="flex flex-col sm:flex-row sm:items-center gap-6 min-w-0 flex-1">
                  <div className="relative w-36 sm:w-44 shrink-0">
                    {(uiDesign === 'editorial-vinyl' || uiDesign === 'cairn') && (
                      <div
                        aria-hidden="true"
                        className={`hidden sm:block absolute -right-7 top-2 bottom-2 aspect-square rounded-full border border-white/15 bg-gradient-to-br from-neutral-800 via-neutral-950 to-neutral-900 shadow-lg ${
                          isHeroPlaying ? 'vinyl-disc-spin' : ''
                        }`}
                      >
                        <div className="absolute inset-[34%] rounded-full border border-white/15 bg-[var(--accent)]/85" />
                        <div className="absolute inset-[47%] rounded-full bg-neutral-950" />
                      </div>
                    )}
                    <Artwork
                      src={heroTrack.artworkUrl}
                      alt={`${heroTrack.title} featured artwork`}
                      size="lg"
                      priority
                      className="relative z-10 shadow-xl shadow-black/35"
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-2.5 sm:pl-2">
                    <p className="text-[12px] font-medium text-[var(--accent-text)]">
                      Featured Live Release · {heroTrack.genre} · {heroTrack.releaseYear}
                    </p>
                    <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--text-primary)] truncate">
                      {heroTrack.title}
                    </h2>
                    <p className="text-[14px] font-medium text-[var(--text-secondary)] truncate">
                      {heroTrack.artist}
                      {heroTrack.album && heroTrack.album !== 'Single'
                        ? ` · ${heroTrack.album}`
                        : ''}
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (isHeroActive) {
                            togglePlayPause();
                          } else {
                            playQueue(liveChartTracks, 0, {
                              contextLabel: 'Latest & Trending Songs',
                            });
                          }
                        }}
                        className="design-btn-primary inline-flex h-11 items-center gap-2 px-5 text-[13px] whitespace-nowrap shrink-0"
                      >
                        {isHeroPlaying ? (
                          <>
                            <Pause className="h-4 w-4 fill-current" />
                            <span>Pause Track</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-4 w-4 fill-current" />
                            <span>Play Now</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => navigate('explore')}
                        className="design-control inline-flex h-11 items-center gap-2 border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)]/70 px-4 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-hover)] whitespace-nowrap shrink-0"
                      >
                        <span>Explore Charts</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })() : null}

        {quickAccessTracks.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {quickAccessTracks.map((track, idx) => {
              const isTrackActive = Boolean(
                currentTrack &&
                  (currentTrack.id === track.id ||
                    (currentTrack.canonicalId &&
                      track.canonicalId &&
                      currentTrack.canonicalId === track.canonicalId)),
              );
              const isTrackPlaying = isTrackActive && isPlaying;
              return (
                <div
                  key={`${track.canonicalId ?? track.id}-${idx}`}
                  onClick={() => {
                    if (isTrackActive) {
                      togglePlayPause();
                    } else {
                      playTrack(track, liveChartTracks, 'Latest & Trending Songs');
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (isTrackActive) {
                        togglePlayPause();
                      } else {
                        playTrack(track, liveChartTracks, 'Latest & Trending Songs');
                      }
                    }
                  }}
                  className="design-card design-card-interactive group flex cursor-pointer items-center gap-3.5 overflow-hidden pr-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
                >
                  <Artwork
                    src={track.artworkUrl}
                    alt={track.title}
                    size="md"
                    className="rounded-none border-0 border-r border-[var(--border-subtle)]"
                  />
                  <div className="min-w-0 flex-1 py-2">
                    <p className="truncate font-display text-[14px] font-semibold text-[var(--text-primary)]">
                      {track.title}
                    </p>
                    <p className="truncate text-[12px] text-[var(--text-secondary)]">
                      {track.artist}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isTrackActive) {
                        togglePlayPause();
                      } else {
                        playTrack(track, liveChartTracks, 'Latest & Trending Songs');
                      }
                    }}
                    aria-label={isTrackPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow transition-opacity ${
                      isTrackActive
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                    }`}
                  >
                    {isTrackPlaying ? (
                      <Pause className="h-3.5 w-3.5 fill-current" />
                    ) : (
                      <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Latest & Trending Songs (Live Chart References) */}
      <LatestChartsSection maxTracks={8} />

      {/* Smart Music Recommendations (Phase 8) */}
      <section aria-labelledby="home-recommended-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2
              id="home-recommended-heading"
              className="flex items-center gap-2 font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
            >
              <Sparkles className="h-4 w-4 text-[var(--accent-text)]" />
              <span>Recommended for You</span>
            </h2>
            <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
              Transparent suggestions built from your favorites, playlists, history, and genre preferences.
            </p>
          </div>
          {recommendations.enabled ? (
            <button
              type="button"
              onClick={() => setRefreshSeed((s) => s + 1)}
              className="design-control inline-flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            >
              <RefreshCw className="h-3.5 w-3.5 text-[var(--accent-text)]" />
              <span>Refresh Picks</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate('settings')}
              className="text-[12px] font-medium text-[var(--accent-text)] hover:underline"
            >
              Enable in Privacy Settings
            </button>
          )}
        </div>

        {!recommendations.enabled ? (
          <div className="design-card p-6 text-[13px] text-[var(--text-secondary)]">
            Personalized recommendations are paused in your Privacy &amp; Personalization settings.
          </div>
        ) : recommendations.recommendedForYou.length === 0 ? (
          <div className="design-card flex flex-wrap items-center justify-between gap-3 p-6 text-[13px] text-[var(--text-secondary)]">
            <span>
              Play or favorite a few tracks across Search and Latest Charts to build personalized picks.
            </span>
            <button
              type="button"
              onClick={() => navigate('search')}
              className="font-medium text-[var(--accent-text)] hover:underline"
            >
              Search Music
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {recommendations.recommendedForYou.slice(0, 6).map((item) => (
              <div
                key={item.track.id}
                className="design-card design-card-interactive group flex items-center gap-3.5 p-3"
              >
                <Artwork
                  src={item.track.artworkUrl}
                  alt={item.track.album}
                  size="sm"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium text-[var(--text-primary)]">
                    {item.track.title}
                  </p>
                  <p className="truncate text-[12px] text-[var(--text-secondary)]">
                    {item.track.artist} · {item.track.genre}
                  </p>
                  <p className="mt-1 truncate text-[11px] text-[var(--accent-text)]">
                    Why: {item.reason}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      playTrack(
                        item.track,
                        recommendations.recommendedForYou.map((r) => r.track),
                        'Recommended for You',
                      )
                    }
                    aria-label={`Play ${item.track.title}`}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
                  >
                    <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissRecommendation(item.track.id)}
                    aria-label={`Dismiss recommendation ${item.track.title}`}
                    title="Dismiss recommendation"
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Similar Tracks */}
      {recommendations.enabled &&
        recommendations.similarTracks.length > 0 &&
        recommendations.anchorTrackTitle && (
          <section aria-labelledby="home-similar-heading" className="space-y-4">
            <SectionHeader
              headingId="home-similar-heading"
              title={`Similar to "${recommendations.anchorTrackTitle}"`}
              subtitle="Matched by genre and artist relationships"
              actionLabel="Play similar"
              onAction={() =>
                playQueue(
                  recommendations.similarTracks.map((s) => s.track),
                  0,
                  { contextLabel: `Similar to ${recommendations.anchorTrackTitle}` },
                )
              }
            />
            <div className="design-card divide-y divide-[var(--border-subtle)] overflow-hidden">
              {recommendations.similarTracks.slice(0, 4).map((item, idx) => (
                <TrackRow
                  key={item.track.id}
                  track={item.track}
                  index={idx}
                  contextQueue={recommendations.similarTracks.map((s) => s.track)}
                  contextLabel={`Similar to ${recommendations.anchorTrackTitle}`}
                />
              ))}
            </div>
          </section>
        )}

      {/* Recently Played */}
      {recentlyPlayedTracks.length > 0 && (
        <section aria-labelledby="home-recent-heading" className="space-y-4">
          <SectionHeader
            headingId="home-recent-heading"
            title="Recently Played"
            subtitle="Jump right back into your latest listening sessions"
            actionLabel="Listening stats"
            onAction={() => navigate('stats')}
          />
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
          <SectionHeader
            headingId="home-chart-albums-heading"
            title="Top Charting Albums"
            subtitle="Popular releases across global listening charts"
            actionLabel="Explore all"
            onAction={() => navigate('explore')}
          />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {latestCharts.trendingAlbums.slice(0, 4).map((album, idx) => (
              <UnifiedAlbumCard key={`${album.id}-${idx}`} album={album} />
            ))}
          </div>
        </section>
      )}

      {/* Charting Artists (Live) */}
      {latestCharts && latestCharts.trendingArtists.length > 0 && (
        <section aria-labelledby="home-chart-artists-heading" className="space-y-4">
          <SectionHeader
            headingId="home-chart-artists-heading"
            title="Charting Artists"
            subtitle="Artists leading current global releases"
            actionLabel="Explore artists"
            onAction={() => navigate('explore')}
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {latestCharts.trendingArtists.slice(0, 5).map((artist, idx) => (
              <UnifiedArtistCard key={`${artist.id}-${idx}`} artist={artist} />
            ))}
          </div>
        </section>
      )}

      {/* Your Playlists */}
      {userPlaylists.length > 0 && (
        <section aria-labelledby="home-playlists-heading" className="space-y-4">
          <SectionHeader
            headingId="home-playlists-heading"
            title="Your Playlists"
            subtitle="Collections you built and saved"
            actionLabel="All playlists"
            onAction={() => navigate('playlists')}
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {userPlaylists.slice(0, 5).map((playlist) => (
              <PlaylistCard key={playlist.id} playlist={playlist} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
