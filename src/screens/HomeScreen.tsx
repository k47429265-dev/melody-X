import { useMemo, useState } from 'react';
import { Laptop, Pause, Play, RefreshCw, Sparkles, X } from 'lucide-react';
import {
  CURATED_PLAYLISTS,
  formatDuration,
  getTimeOfDayGreeting,
  getTrackById,
  getTracksByAlbum,
  MOCK_ALBUMS,
  MOCK_ARTISTS,
  MOCK_TRACKS,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../core';
import { AlbumCard } from '../components/music/AlbumCard';
import { ArtistCard } from '../components/music/ArtistCard';
import { PlaylistCard } from '../components/music/PlaylistCard';
import { TrackRow } from '../components/music/TrackRow';
import { Artwork } from '../components/ui/Artwork';
import { SectionHeader } from '../components/ui/SectionHeader';
import {
  detectSessionConflicts,
  prepareManualSessionRestore,
} from '../services/continuity/PlaybackSessionSync';
import { usePersonalizationStore } from '../services/personalization/personalizationStore';
import { buildRecommendations } from '../services/recommendations/RecommendationEngine';

export function HomeScreen() {
  const navigate = useNavigationStore((s) => s.navigate);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openArtist = useNavigationStore((s) => s.openArtist);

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

  const recommendations = useMemo(
    () =>
      buildRecommendations({
        enabled: recommendationsEnabled,
        catalogTracks: MOCK_TRACKS,
        catalogArtists: MOCK_ARTISTS,
        catalogAlbums: MOCK_ALBUMS,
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

  const quickAccessAlbums = useMemo(() => MOCK_ALBUMS.slice(0, 6), []);
  const featuredAlbums = useMemo(
    () => MOCK_ALBUMS.filter((a) => a.isFeatured).slice(0, 4),
    [],
  );

  const recentlyPlayedTracks = useMemo(
    () =>
      recentlyPlayedTrackIds
        .map((id) => getTrackById(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
        .slice(0, 6),
    [recentlyPlayedTrackIds],
  );

  const trendingTracks = useMemo(
    () => [...MOCK_TRACKS].sort((a, b) => b.plays - a.plays).slice(0, 6),
    [],
  );

  const popularArtists = useMemo(
    () =>
      [...MOCK_ARTISTS]
        .sort((a, b) => b.monthlyListeners - a.monthlyListeners)
        .slice(0, 5),
    [],
  );

  const recentlyAddedTracks = useMemo(
    () =>
      [...MOCK_TRACKS]
        .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
        .slice(0, 5),
    [],
  );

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

      {/* Personalized Greeting + Featured Spotlight + Quick-Access Grid */}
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
              Unified music discovery, personalized recommendations, and seamless playback.
            </p>
          </div>
        </div>

        {/* Design-Adaptive Hero Spotlight */}
        {featuredAlbums[0] && (() => {
          const heroAlbum = featuredAlbums[0];
          const isHeroActive = currentTrack?.albumId === heroAlbum.id;
          const isHeroPlaying = isHeroActive && isPlaying;
          const heroTracks = getTracksByAlbum(heroAlbum.id);

          return (
            <div
              className={`design-card relative overflow-hidden p-5 sm:p-7 ${
                uiDesign === 'editorial-vinyl'
                  ? 'border-[var(--border-strong)]'
                  : ''
              }`}
            >
              {uiDesign === 'liquid-glass' && heroAlbum.artworkUrl && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -right-12 -top-12 h-64 w-64 rounded-full opacity-25 blur-3xl"
                  style={{
                    backgroundImage: `url(${heroAlbum.artworkUrl})`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                  }}
                />
              )}

              <div className="relative flex flex-col gap-6 md:flex-row md:items-center md:justify-between">
                <div className="flex flex-col sm:flex-row sm:items-center gap-6 min-w-0 flex-1">
                  <div className="relative w-36 sm:w-44 shrink-0">
                    {uiDesign === 'editorial-vinyl' && (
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
                      src={heroAlbum.artworkUrl}
                      alt={`${heroAlbum.title} featured artwork`}
                      size="lg"
                      priority
                      className="relative z-10 shadow-xl shadow-black/35"
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-2.5 sm:pl-2">
                    <p className="text-[12px] font-medium text-[var(--accent-text)]">
                      Featured Release · {heroAlbum.genre} · {heroAlbum.releaseYear}
                    </p>
                    <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--text-primary)] truncate">
                      {heroAlbum.title}
                    </h2>
                    <p className="text-[14px] font-medium text-[var(--text-secondary)] truncate">
                      {heroAlbum.artist}
                    </p>
                    <p className="max-w-xl text-[13px] leading-relaxed text-[var(--text-muted)] line-clamp-2">
                      {heroAlbum.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (isHeroActive) {
                            togglePlayPause();
                          } else if (heroTracks.length > 0) {
                            playQueue(heroTracks, 0, { contextLabel: heroAlbum.title });
                          }
                        }}
                        className="design-control inline-flex h-11 items-center gap-2 bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
                      >
                        {isHeroPlaying ? (
                          <>
                            <Pause className="h-4 w-4 fill-current" />
                            <span>Pause Release</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-4 w-4 fill-current" />
                            <span>Play Release</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => openAlbum(heroAlbum.id)}
                        className="design-control inline-flex h-11 items-center gap-2 border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)]/70 px-4 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-hover)] whitespace-nowrap shrink-0"
                      >
                        <span>Explore Album</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {quickAccessAlbums.map((album) => {
            const isAlbumActive = currentTrack?.albumId === album.id;
            const isAlbumPlaying = isAlbumActive && isPlaying;
            return (
              <div
                key={album.id}
                onClick={() => openAlbum(album.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openAlbum(album.id);
                  }
                }}
                className="design-card design-card-interactive group flex cursor-pointer items-center gap-3.5 overflow-hidden pr-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
              >
                <Artwork
                  src={album.artworkUrl}
                  alt={album.title}
                  size="md"
                  className="rounded-none border-0 border-r border-[var(--border-subtle)]"
                />
                <div className="min-w-0 flex-1 py-2">
                  <p className="truncate font-display text-[14px] font-semibold text-[var(--text-primary)]">
                    {album.title}
                  </p>
                  <p className="truncate text-[12px] text-[var(--text-secondary)]">
                    {album.artist}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isAlbumActive) {
                      togglePlayPause();
                      return;
                    }
                    const tracks = getTracksByAlbum(album.id);
                    if (tracks.length > 0) {
                      playQueue(tracks, 0, { contextLabel: album.title });
                    }
                  }}
                  aria-label={isAlbumPlaying ? `Pause ${album.title}` : `Play ${album.title}`}
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-ink)] shadow transition-opacity ${
                    isAlbumActive
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                  }`}
                >
                  {isAlbumPlaying ? (
                    <Pause className="h-3.5 w-3.5 fill-current" />
                  ) : (
                    <Play className="h-3.5 w-3.5 fill-current ml-0.5" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      </section>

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
          <div className="design-card p-6 text-[13px] text-[var(--text-secondary)]">
            No remaining recommendations after dismissals. Reset dismissed tracks in Settings to repopulate picks.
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

      {/* Discover New Artists (from Recommendation Engine) */}
      {recommendations.enabled && recommendations.discoverNewArtists.length > 0 && (
        <section aria-labelledby="home-discover-artists-heading" className="space-y-4">
          <SectionHeader
            headingId="home-discover-artists-heading"
            title="Discover New Artists"
            subtitle="Artists you haven't followed yet that match your listening profile"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {recommendations.discoverNewArtists.slice(0, 3).map((rec) => (
              <button
                key={rec.artist.id}
                type="button"
                onClick={() => openArtist(rec.artist.id)}
                className="design-card design-card-interactive flex items-center gap-3.5 p-3.5 text-left"
              >
                <Artwork
                  src={rec.artist.artworkUrl}
                  alt={rec.artist.name}
                  size="sm"
                  shape="circle"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display text-[14px] font-semibold text-[var(--text-primary)]">
                    {rec.artist.name}
                  </p>
                  <p className="truncate text-[12px] text-[var(--text-secondary)]">
                    {rec.artist.genre}
                  </p>
                  <p className="mt-1 truncate text-[11px] text-[var(--accent-text)]">
                    {rec.reason}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Similar Tracks */}
      {recommendations.enabled &&
        recommendations.similarTracks.length > 0 &&
        recommendations.anchorTrackTitle && (
          <section aria-labelledby="home-similar-heading" className="space-y-4">
            <SectionHeader
              headingId="home-similar-heading"
              title={`Similar to "${recommendations.anchorTrackTitle}"`}
              subtitle="Matched by genre, artist relationships, and era"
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

      {/* Featured Albums */}
      <section aria-labelledby="home-featured-heading" className="space-y-4">
        <SectionHeader
          headingId="home-featured-heading"
          title="Featured Albums"
          subtitle="Editorial selections across electronic, jazz, lo-fi, and dark synth"
          actionLabel="Explore all"
          onAction={() => navigate('explore')}
        />
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {featuredAlbums.map((album) => (
            <AlbumCard key={album.id} album={album} />
          ))}
        </div>
      </section>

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

      {/* Trending Music */}
      <section aria-labelledby="home-trending-heading" className="space-y-4">
        <SectionHeader
          headingId="home-trending-heading"
          title="Trending Music"
          subtitle="Most-played tracks across your catalog"
          actionLabel="Play all"
          onAction={() =>
            playQueue(trendingTracks, 0, { contextLabel: 'Trending Music' })
          }
        />
        <div className="design-card divide-y divide-[var(--border-subtle)] overflow-hidden">
          {trendingTracks.map((track, idx) => (
            <TrackRow
              key={track.id}
              track={track}
              index={idx}
              contextQueue={trendingTracks}
              contextLabel="Trending Music"
              showPlays
            />
          ))}
        </div>
      </section>

      {/* Popular Artists */}
      <section aria-labelledby="home-artists-heading" className="space-y-4">
        <SectionHeader
          headingId="home-artists-heading"
          title="Popular Artists"
          subtitle="Independent creators across genres"
          actionLabel="Explore artists"
          onAction={() => navigate('explore')}
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {popularArtists.map((artist) => (
            <ArtistCard key={artist.id} artist={artist} />
          ))}
        </div>
      </section>

      {/* Recommended Playlists */}
      <section aria-labelledby="home-playlists-heading" className="space-y-4">
        <SectionHeader
          headingId="home-playlists-heading"
          title="Recommended Playlists"
          subtitle="Curated collections built for focus, night drives, and discovery"
          actionLabel="All playlists"
          onAction={() => navigate('playlists')}
        />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {CURATED_PLAYLISTS.map((playlist) => (
            <PlaylistCard key={playlist.id} playlist={playlist} />
          ))}
        </div>
      </section>

      {/* Recently Added Tracks */}
      <section aria-labelledby="home-added-heading" className="space-y-4">
        <SectionHeader
          headingId="home-added-heading"
          title="Recently Added Tracks"
          subtitle="Fresh arrivals added to your catalog"
          actionLabel="Play newest"
          onAction={() =>
            playQueue(recentlyAddedTracks, 0, { contextLabel: 'Recently Added' })
          }
        />
        <div className="design-card divide-y divide-[var(--border-subtle)] overflow-hidden">
          {recentlyAddedTracks.map((track, idx) => (
            <TrackRow
              key={track.id}
              track={track}
              index={idx}
              contextQueue={recentlyAddedTracks}
              contextLabel="Recently Added"
            />
          ))}
        </div>
      </section>
    </div>
  );
}
