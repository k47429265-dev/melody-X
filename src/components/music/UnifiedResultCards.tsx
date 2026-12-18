import { ExternalLink, Heart, ListPlus, Pause, Play, Plus } from 'lucide-react';
import {
  formatDuration,
  type PlaybackMethod,
  type ProviderId,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import {
  cleanDisplayTitle,
  computeCanonicalTrackId,
  extractNormalizedIsrc,
  isPreviewPlaybackSource,
} from '../../services/music/core/CanonicalTrackIdentity';
import type {
  MusicProviderId,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from '../../services/music/core/types';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { Artwork } from '../ui/Artwork';

function mapProviderIdToPhase2(providerId: MusicProviderId): ProviderId {
  switch (providerId) {
    case 'archive':
      return 'internet-archive';
    case 'audius':
      return 'audius';
    case 'openverse':
      return 'openverse';
    case 'wikimedia':
      return 'wikimedia';
    case 'ccmixter':
      return 'ccmixter';
    case 'radiobrowser':
      return 'radiobrowser';
    case 'jiosaavn':
      return 'jiosaavn';
    case 'spotify':
      return 'spotify';
    case 'jamendo':
      return 'jamendo';
    case 'youtube':
      return 'youtube';
    case 'soundcloud':
      return 'soundcloud';
    case 'mock':
      return 'placeholder';
  }
}

function mapPlaybackMethodToPhase2(track: UnifiedTrack): PlaybackMethod {
  switch (track.playbackType) {
    case 'direct-audio':
      return 'direct-audio';
    case 'official-embed':
      return 'official-embed';
    case 'external-link':
      return 'external-link';
    default:
      return 'placeholder';
  }
}

/**
 * Adapts a UnifiedTrack into a PlayableTrack for PlaybackManager.
 * Preserves canonical track identity, authorized stream URLs, official embed URLs,
 * and internal alternate sources while keeping provider labels hidden from UI metadata.
 */
export function unifiedTrackToDemoTrack(
  track: UnifiedTrack,
): import('../../services/playback/PlaybackState').PlayableTrack {
  const localTrackId =
    typeof track.metadata.localTrackId === 'string'
      ? track.metadata.localTrackId
      : track.id;
  const localAlbumId =
    typeof track.metadata.localAlbumId === 'string'
      ? track.metadata.localAlbumId
      : track.albumId ?? `remote-album:${track.providerId}:${track.providerTrackId}`;
  const localArtistId =
    typeof track.metadata.localArtistId === 'string'
      ? track.metadata.localArtistId
      : track.artistId ?? `remote-artist:${track.providerId}:${track.providerTrackId}`;
  const year = track.releaseDate ? Number.parseInt(track.releaseDate.slice(0, 4), 10) : 2026;

  const streamUrl =
    typeof track.metadata.audioStreamUrl === 'string'
      ? track.metadata.audioStreamUrl
      : typeof track.metadata.directAudioUrl === 'string'
        ? track.metadata.directAudioUrl
        : null;

  const embedUrl =
    typeof track.metadata.embedUrl === 'string'
      ? track.metadata.embedUrl
      : typeof track.metadata.widgetEmbedUrl === 'string'
        ? track.metadata.widgetEmbedUrl
        : null;

  const displayTitle = cleanDisplayTitle(track.title);
  const isrc = extractNormalizedIsrc(track.isrc ?? track.metadata);
  const canonicalId =
    track.canonicalId ??
    computeCanonicalTrackId({
      id: localTrackId,
      title: displayTitle,
      artist: track.artist,
      album: track.album,
      duration: track.duration,
      isrc,
      metadata: track.metadata,
    });

  const spotifyTrackId =
    typeof track.metadata.spotifyId === 'string'
      ? track.metadata.spotifyId
      : track.providerId === 'spotify'
        ? track.providerTrackId
        : undefined;
  const spotifyUri =
    typeof track.metadata.spotifyUri === 'string'
      ? track.metadata.spotifyUri
      : spotifyTrackId
        ? `spotify:track:${spotifyTrackId}`
        : undefined;
  const popularity =
    typeof track.metadata.popularity === 'number' ? track.metadata.popularity : undefined;

  return {
    id: localTrackId,
    canonicalId,
    ...(isrc ? { isrc } : {}),
    providerId: mapProviderIdToPhase2(track.providerId),
    providerTrackId: track.providerTrackId,
    musicProviderId: track.providerId,
    ...(spotifyTrackId ? { spotifyTrackId } : {}),
    ...(spotifyUri ? { spotifyUri } : {}),
    ...(popularity !== undefined ? { popularity } : {}),
    title: displayTitle,
    artist: track.artist,
    artistId: localArtistId,
    album: track.album ?? 'Single',
    albumId: localAlbumId,
    artworkUrl: track.artworkUrl,
    durationSec: track.duration && track.duration > 0 ? track.duration : 0,
    playbackMethod: mapPlaybackMethodToPhase2(track),
    sourceUrl: track.sourceUrl,
    streamUrl,
    embedUrl,
    isPreviewOnly: isPreviewPlaybackSource(track),
    alternateSources: track.alternateSources,
    availabilityStatus:
      track.availability === 'mock'
        ? 'placeholder'
        : track.availability === 'requires-auth'
          ? 'unavailable'
          : track.availability,
    genre: track.genre ?? 'Music',
    releaseYear: Number.isFinite(year) ? year : 2026,
    plays: typeof track.metadata.plays === 'number' ? track.metadata.plays : 0,
    addedAt: track.releaseDate ?? '2026-12-15',
  };
}

interface UnifiedTrackRowProps {
  track: UnifiedTrack;
  index: number;
  allTracks: readonly UnifiedTrack[];
  contextLabel: string;
}

export function UnifiedTrackRow({
  track,
  index,
  allTracks,
  contextLabel,
}: UnifiedTrackRowProps) {
  const density = usePreferencesStore((s) => s.density);
  const openArtist = useNavigationStore((s) => s.openArtist);
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const openAddToPlaylistModal = useNavigationStore((s) => s.openAddToPlaylistModal);

  const favoriteTrackIds = useLibraryStore((s) => s.favoriteTrackIds);
  const toggleFavoriteTrack = useLibraryStore((s) => s.toggleFavoriteTrack);
  const recordDiscoveredTrack = usePersonalizationStore((s) => s.recordDiscoveredTrack);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrack = usePlayerStore((s) => s.playTrack);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const addToQueue = usePlayerStore((s) => s.addToQueue);

  const demoTrack = unifiedTrackToDemoTrack(track);
  const currentTrack = queue[currentIndex] ?? null;
  const isCurrent = Boolean(
    currentTrack &&
      (currentTrack.id === demoTrack.id ||
        (currentTrack.canonicalId &&
          demoTrack.canonicalId &&
          currentTrack.canonicalId === demoTrack.canonicalId)),
  );
  const isActivePlaying = isCurrent && isPlaying;
  const isFavorite = favoriteTrackIds.includes(demoTrack.id);

  const isLocalMock = track.providerId === 'mock';
  const localArtistId =
    typeof track.metadata.localArtistId === 'string' ? track.metadata.localArtistId : null;
  const localAlbumId =
    typeof track.metadata.localAlbumId === 'string' ? track.metadata.localAlbumId : null;

  const handlePlay = () => {
    if (isCurrent) {
      togglePlayPause();
    } else {
      playTrack(
        demoTrack,
        allTracks.map(unifiedTrackToDemoTrack),
        contextLabel,
      );
    }
  };

  const handleToggleFavorite = () => {
    recordDiscoveredTrack(demoTrack);
    toggleFavoriteTrack(demoTrack.id);
  };

  const handleOpenAddToPlaylist = () => {
    recordDiscoveredTrack(demoTrack);
    openAddToPlaylistModal(demoTrack.id);
  };

  return (
    <div
      className={`group flex items-center gap-3 transition-colors ${
        density === 'compact' ? 'px-3 py-2' : 'px-3.5 sm:px-4 py-2.5'
      } ${
        isCurrent
          ? 'bg-[var(--accent-soft)]'
          : 'hover:bg-[var(--bg-surface-elevated)]'
      }`}
    >
      <button
        type="button"
        onClick={handlePlay}
        aria-label={isActivePlaying ? `Pause ${demoTrack.title}` : `Play ${demoTrack.title}`}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
          isCurrent
            ? 'text-[var(--accent-text)]'
            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
        }`}
      >
        {isActivePlaying ? (
          <Pause className="h-4 w-4 fill-current" />
        ) : isCurrent ? (
          <Play className="h-4 w-4 fill-current ml-0.5" />
        ) : (
          <>
            <span className="font-mono-tabular text-[12px] group-hover:hidden">
              {String(index + 1).padStart(2, '0')}
            </span>
            <Play className="hidden h-4 w-4 fill-current ml-0.5 group-hover:block text-[var(--text-primary)]" />
          </>
        )}
      </button>

      <button
        type="button"
        onClick={handlePlay}
        className="shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
      >
        <Artwork src={track.artworkUrl} alt={`${demoTrack.title} artwork`} size="xs" />
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={handlePlay}
            className={`truncate text-left text-[14px] font-medium hover:underline focus-visible:outline-none ${
              isCurrent ? 'text-[var(--accent-text)]' : 'text-[var(--text-primary)]'
            }`}
          >
            {demoTrack.title}
          </button>
        </div>

        <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
          {isLocalMock && localArtistId ? (
            <button
              type="button"
              onClick={() => openArtist(localArtistId)}
              className="hover:text-[var(--text-primary)] hover:underline"
            >
              {track.artist}
            </button>
          ) : (
            <span>{track.artist}</span>
          )}
          {track.album && (
            <>
              <span aria-hidden="true" className="mx-1.5 text-[var(--text-muted)]">
                ·
              </span>
              {isLocalMock && localAlbumId ? (
                <button
                  type="button"
                  onClick={() => openAlbum(localAlbumId)}
                  className="hover:text-[var(--text-primary)] hover:underline"
                >
                  {track.album}
                </button>
              ) : (
                <span>{track.album}</span>
              )}
            </>
          )}
        </p>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={handleToggleFavorite}
          aria-label={isFavorite ? `Remove ${demoTrack.title} from favorites` : `Save ${demoTrack.title} to favorites`}
          aria-pressed={isFavorite}
          className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
            isFavorite
              ? 'text-[var(--accent-text)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Heart className={`h-4 w-4 ${isFavorite ? 'fill-current' : ''}`} strokeWidth={1.8} />
        </button>

        <button
          type="button"
          onClick={handleOpenAddToPlaylist}
          aria-label={`Add ${demoTrack.title} to playlist`}
          title="Add to playlist"
          className="hidden sm:flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <Plus className="h-4 w-4" strokeWidth={1.8} />
        </button>

        <button
          type="button"
          onClick={() => {
            recordDiscoveredTrack(demoTrack);
            addToQueue(demoTrack);
          }}
          aria-label={`Add ${demoTrack.title} to queue`}
          title="Add to queue"
          className="hidden md:flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <ListPlus className="h-4 w-4" strokeWidth={1.8} />
        </button>
      </div>

      <span className="font-mono-tabular hidden sm:inline w-11 text-right text-[12px] text-[var(--text-muted)] shrink-0">
        {track.duration ? formatDuration(track.duration) : '--:--'}
      </span>
    </div>
  );
}

export function UnifiedAlbumCard({ album }: { album: UnifiedAlbum }) {
  const openAlbum = useNavigationStore((s) => s.openAlbum);
  const localAlbumId =
    album.providerId === 'mock' && typeof album.metadata.localAlbumId === 'string'
      ? album.metadata.localAlbumId
      : null;

  const cardInner = (
    <>
      <div className="relative">
        <Artwork
          src={album.artworkUrl}
          alt={`${album.title} cover`}
          size="lg"
        />
      </div>
      <div className="mt-3.5 min-w-0">
        <p className="truncate font-display text-[14px] font-semibold text-[var(--text-primary)]">
          {album.title}
        </p>
        <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
          {album.artist}
        </p>
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
          <span>
            {album.releaseDate ? album.releaseDate.slice(0, 4) : 'Album'}
            {album.trackCount ? ` · ${album.trackCount} tracks` : ''}
          </span>
          {!localAlbumId && album.sourceUrl && (
            <ExternalLink className="h-3 w-3 shrink-0" />
          )}
        </div>
      </div>
    </>
  );

  if (localAlbumId) {
    return (
      <button
        type="button"
        onClick={() => openAlbum(localAlbumId)}
        className="group flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
      >
        {cardInner}
      </button>
    );
  }

  if (album.sourceUrl) {
    return (
      <a
        href={album.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="group flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
      >
        {cardInner}
      </a>
    );
  }

  return (
    <div className="flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-left">
      {cardInner}
    </div>
  );
}

export function UnifiedArtistCard({ artist }: { artist: UnifiedArtist }) {
  const openArtist = useNavigationStore((s) => s.openArtist);
  const localArtistId =
    artist.providerId === 'mock' && typeof artist.metadata.localArtistId === 'string'
      ? artist.metadata.localArtistId
      : null;

  const content = (
    <>
      <div className="relative mx-auto w-full max-w-[140px]">
        <Artwork
          src={artist.artworkUrl}
          alt={artist.name}
          size="lg"
          shape="circle"
        />
      </div>
      <div className="mt-3.5 text-center space-y-1">
        <p className="truncate font-display text-[14px] font-semibold text-[var(--text-primary)]">
          {artist.name}
        </p>
        {artist.genres.length > 0 && (
          <p className="truncate text-[11px] text-[var(--text-muted)]">
            {artist.genres[0]}
          </p>
        )}
      </div>
    </>
  );

  if (localArtistId) {
    return (
      <button
        type="button"
        onClick={() => openArtist(localArtistId)}
        className="group flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
      >
        {content}
      </button>
    );
  }

  if (artist.sourceUrl) {
    return (
      <a
        href={artist.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="group flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
      >
        {content}
      </a>
    );
  }

  return (
    <div className="flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
      {content}
    </div>
  );
}
