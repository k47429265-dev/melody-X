import { create } from 'zustand';
import type { RepeatMode } from '../types/music';
import { listeningHistoryTracker } from '../../features/history/listeningTracker';
import { getActiveCloudUserId } from '../../features/favorites/libraryCloudBridge';
import {
  buildDeviceSessionSnapshot,
  type RestoreSessionPayload,
} from '../../services/continuity/PlaybackSessionSync';
import type {
  TrackAlternateSource,
  UnifiedTrack,
} from '../../services/music/core/types';
import { musicApiClient } from '../../services/music/client/MusicApiClient';
import {
  isPreviewPlaybackSource,
  isYouTubePlaybackSource,
  unifiedTrackToAlternateSource,
} from '../../services/music/core/CanonicalTrackIdentity';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { useNavigationStore } from './navigationStore';
import {
  createPlaybackController,
  type PlaybackControllerInstance,
} from '../../services/playback/PlaybackController';
import type { PlaybackError } from '../../services/playback/PlaybackError';
import type {
  ActiveEmbedConfig,
  ActivePlaybackMode,
  PlayableTrack,
  PlaybackControlsCapability,
  PlaybackStatus,
} from '../../services/playback/PlaybackState';
import { webAudioEqualizer } from '../../services/playback/WebAudioEqualizer';
import { upsertPlaybackSessionToCloud } from '../../services/supabase/personalizationDb';

function mapUnifiedFallbackToPlayableTrack(
  resolved: UnifiedTrack,
  baseTrack: PlayableTrack,
  options?: { readonly includeBaseAsAlternate?: boolean },
): PlayableTrack | null {
  const fullEmbed =
    typeof resolved.metadata.embedUrl === 'string'
      ? resolved.metadata.embedUrl
      : typeof resolved.metadata.widgetEmbedUrl === 'string'
        ? resolved.metadata.widgetEmbedUrl
        : null;
  const fullStream =
    typeof resolved.metadata.audioStreamUrl === 'string'
      ? resolved.metadata.audioStreamUrl
      : typeof resolved.metadata.directAudioUrl === 'string'
        ? resolved.metadata.directAudioUrl
        : null;

  if (!fullEmbed && !fullStream) {
    return null;
  }

  const baseAlt: TrackAlternateSource = {
    id: baseTrack.id,
    providerId:
      baseTrack.musicProviderId ??
      (baseTrack.providerId === 'internet-archive'
        ? 'archive'
        : baseTrack.providerId === 'placeholder'
          ? 'mock'
          : baseTrack.providerId),
    providerTrackId: baseTrack.providerTrackId ?? baseTrack.id,
    sourceUrl: baseTrack.sourceUrl,
    streamUrl: baseTrack.streamUrl ?? null,
    embedUrl: baseTrack.embedUrl ?? null,
    playbackType:
      baseTrack.playbackMethod === 'placeholder'
        ? 'mock-demo'
        : baseTrack.playbackMethod,
    availability:
      baseTrack.availabilityStatus === 'placeholder'
        ? 'mock'
        : baseTrack.availabilityStatus,
    ...(baseTrack.isPreviewOnly ? { isPreviewStream: true } : {}),
  };

  const existingAlts = baseTrack.alternateSources ?? [];
  const selfAltId = unifiedTrackToAlternateSource(resolved).id;
  const mergedAlts = [
    ...existingAlts.filter((a) => a.id !== resolved.id && a.id !== baseAlt.id),
    ...(options?.includeBaseAsAlternate && baseAlt.id !== resolved.id ? [baseAlt] : []),
    ...(resolved.alternateSources ?? []).filter(
      (a) => a.id !== resolved.id && a.id !== selfAltId && a.id !== baseAlt.id,
    ),
  ];

  const isResolvedPreview = isPreviewPlaybackSource(resolved);

  return {
    ...baseTrack,
    id: resolved.id,
    providerId:
      resolved.providerId === 'archive'
        ? 'internet-archive'
        : resolved.providerId === 'mock'
          ? 'placeholder'
          : resolved.providerId,
    musicProviderId: resolved.providerId,
    providerTrackId: resolved.providerTrackId,
    playbackMethod:
      resolved.playbackType === 'direct-audio' ? 'direct-audio' : 'official-embed',
    sourceUrl: resolved.sourceUrl ?? baseTrack.sourceUrl,
    streamUrl: fullStream,
    embedUrl: fullEmbed,
    durationSec: baseTrack.durationSec > 0 ? baseTrack.durationSec : resolved.duration ?? 0,
    artworkUrl: baseTrack.artworkUrl ?? resolved.artworkUrl,
    isPreviewOnly: isResolvedPreview,
    spotifyTrackId:
      typeof resolved.metadata.spotifyId === 'string'
        ? resolved.metadata.spotifyId
        : baseTrack.spotifyTrackId,
    spotifyUri:
      typeof resolved.metadata.spotifyUri === 'string'
        ? resolved.metadata.spotifyUri
        : baseTrack.spotifyUri,
    popularity:
      typeof resolved.metadata.popularity === 'number'
        ? resolved.metadata.popularity
        : baseTrack.popularity,
    availabilityStatus:
      resolved.availability === 'mock'
        ? 'placeholder'
        : resolved.availability === 'requires-auth'
          ? 'unavailable'
          : resolved.availability,
    alternateSources: mergedAlts,
  };
}

function isTrackPreviewOnly(track: PlayableTrack): boolean {
  return track.isPreviewOnly === true;
}

function promoteFullNonYouTubeAlternateIfPresent(track: PlayableTrack): PlayableTrack {
  const fullAlt = (track.alternateSources ?? []).find(
    (alt) =>
      alt.availability === 'available' &&
      !isYouTubePlaybackSource(alt) &&
      alt.isPreviewStream !== true &&
      ((alt.playbackType === 'direct-audio' && Boolean(alt.streamUrl)) ||
        (alt.playbackType === 'official-embed' && Boolean(alt.embedUrl || alt.sourceUrl))),
  );
  if (!fullAlt) return track;

  const fallbackAlt: TrackAlternateSource = {
    id: track.id,
    providerId:
      track.musicProviderId ??
      (track.providerId === 'internet-archive'
        ? 'archive'
        : track.providerId === 'placeholder'
          ? 'mock'
          : track.providerId),
    providerTrackId: track.providerTrackId ?? track.id,
    sourceUrl: track.sourceUrl,
    streamUrl: track.streamUrl ?? null,
    embedUrl: track.embedUrl ?? null,
    playbackType:
      track.playbackMethod === 'placeholder' ? 'mock-demo' : track.playbackMethod,
    availability:
      track.availabilityStatus === 'placeholder' ? 'mock' : track.availabilityStatus,
    isPreviewStream: true,
  };

  return {
    ...track,
    id: fullAlt.id,
    providerId:
      fullAlt.providerId === 'archive'
        ? 'internet-archive'
        : fullAlt.providerId === 'mock'
          ? 'placeholder'
          : fullAlt.providerId,
    musicProviderId: fullAlt.providerId,
    providerTrackId: fullAlt.providerTrackId,
    playbackMethod:
      fullAlt.playbackType === 'direct-audio'
        ? 'direct-audio'
        : fullAlt.playbackType === 'official-embed'
          ? 'official-embed'
          : 'external-link',
    sourceUrl: fullAlt.sourceUrl,
    streamUrl: fullAlt.streamUrl ?? null,
    embedUrl: fullAlt.embedUrl ?? null,
    isPreviewOnly: false,
    alternateSources: [
      ...(track.alternateSources ?? []).filter((a) => a.id !== fullAlt.id),
      fallbackAlt,
    ],
  };
}

/**
 * Only upgrades a 30s preview stream if a verified full-length NON-YouTube source exists.
 * Never replaces working direct-audio playback with YouTube.
 */
async function resolveFullNonYouTubeTrack(track: PlayableTrack): Promise<PlayableTrack> {
  if (!isTrackPreviewOnly(track)) {
    return track;
  }

  const fromExisting = promoteFullNonYouTubeAlternateIfPresent(track);
  if (!isTrackPreviewOnly(fromExisting)) {
    return fromExisting;
  }

  if (typeof window === 'undefined') {
    return track;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const fullUnified = await musicApiClient
      .resolveFullSource({
        title: track.title,
        artist: track.artist,
        durationSec: track.durationSec > 0 ? track.durationSec : undefined,
        mode: 'non-youtube',
        fullLengthOnly: true,
        signal: controller.signal,
      })
      .finally(() => clearTimeout(timer));

    if (
      !fullUnified ||
      isYouTubePlaybackSource(fullUnified) ||
      isPreviewPlaybackSource(fullUnified)
    ) {
      return track;
    }

    return (
      mapUnifiedFallbackToPlayableTrack(fullUnified, track, {
        includeBaseAsAlternate: true,
      }) ?? track
    );
  } catch {
    return track;
  }
}

async function resolveNonYouTubeFallbackTrack(
  track: PlayableTrack,
  excludeProviders: readonly string[],
): Promise<PlayableTrack | null> {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    const resolved = await musicApiClient
      .resolveFullSource({
        title: track.title,
        artist: track.artist,
        durationSec: track.durationSec > 0 ? track.durationSec : undefined,
        mode: 'non-youtube',
        excludeProviders,
        signal: controller.signal,
      })
      .finally(() => clearTimeout(timer));

    if (!resolved || isYouTubePlaybackSource(resolved)) {
      return null;
    }

    return mapUnifiedFallbackToPlayableTrack(resolved, track, {
      includeBaseAsAlternate: true,
    });
  } catch {
    return null;
  }
}

async function resolveFinalYouTubeFallbackTrack(
  track: PlayableTrack,
): Promise<PlayableTrack | null> {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const resolved = await musicApiClient
      .resolveFullSource({
        title: track.title,
        artist: track.artist,
        durationSec: track.durationSec > 0 ? track.durationSec : undefined,
        mode: 'youtube-fallback',
        signal: controller.signal,
      })
      .finally(() => clearTimeout(timer));

    if (!resolved) return null;
    return mapUnifiedFallbackToPlayableTrack(resolved, track, {
      includeBaseAsAlternate: false,
    });
  } catch {
    return null;
  }
}

async function verifyDirectAudioSourcePlayability(
  track: PlayableTrack,
): Promise<{ playable: boolean; reason?: string }> {
  if (
    typeof window === 'undefined' ||
    track.playbackMethod !== 'direct-audio' ||
    !track.streamUrl
  ) {
    return { playable: true };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2200);
    return await musicApiClient
      .verifyAudioSource({
        url: track.streamUrl,
        providerId: track.musicProviderId ?? track.providerId,
        signal: controller.signal,
      })
      .finally(() => clearTimeout(timer));
  } catch {
    return { playable: true };
  }
}

const controllerInstance: PlaybackControllerInstance = createPlaybackController({
  initialQueue: [],
  resolveFullTrack: resolveFullNonYouTubeTrack,
  resolveNonYouTubeTrack: resolveNonYouTubeFallbackTrack,
  resolveYouTubeFallback: resolveFinalYouTubeFallbackTrack,
  verifyPlayableSource: verifyDirectAudioSourcePlayability,
});

// Synchronize persisted Web Audio equalizer settings immediately and on updates
webAudioEqualizer.applySettings(usePersonalizationStore.getState().equalizer);
usePersonalizationStore.subscribe((state, prev) => {
  if (state.equalizer !== prev.equalizer) {
    webAudioEqualizer.applySettings(state.equalizer);
  }
});

export function getPlaybackController(): PlaybackControllerInstance {
  return controllerInstance;
}

export interface PlayerState {
  queue: readonly PlayableTrack[];
  currentIndex: number;
  currentTrack: PlayableTrack | null;
  status: PlaybackStatus;
  playbackMode: ActivePlaybackMode;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  volume: number;
  isMuted: boolean;
  repeatMode: RepeatMode;
  isShuffled: boolean;
  contextLabel: string;
  capabilities: PlaybackControlsCapability;
  activeEmbed: ActiveEmbedConfig | null;
  error: PlaybackError | null;

  getCurrentTrack: () => PlayableTrack | null;
  playTrack: (
    track: PlayableTrack,
    contextQueue?: readonly PlayableTrack[],
    contextLabel?: string,
  ) => void;
  playQueue: (
    tracks: readonly PlayableTrack[],
    startIndex?: number,
    options?: { shuffle?: boolean; contextLabel?: string },
  ) => void;
  restoreSession: (payload: RestoreSessionPayload) => void;
  addToQueue: (track: PlayableTrack) => void;
  playNext: (track: PlayableTrack) => void;
  removeFromQueue: (index: number) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  selectTrackById: (trackId: string, autoPlay?: boolean) => void;
  selectQueueIndex: (index: number, autoPlay?: boolean) => void;
  togglePlayPause: () => void;
  setPlaying: (playing: boolean) => void;
  nextTrack: () => void;
  previousTrack: () => void;
  seekTo: (seconds: number) => void;
  tick: (deltaSec?: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  cycleRepeatMode: () => void;
  toggleShuffle: () => void;
  dismissError: () => void;
  retryCurrentTrack: () => void;
  switchAlternateSource: (alternate: TrackAlternateSource) => void;
}

const initialSnap = controllerInstance.manager.getSnapshot();
let lastSessionSyncAt = 0;
let lastSyncedTrackId: string | null = null;
let lastSyncedPlaying = false;
let lastAutoOpenedYouTubeKey: string | null = null;

export const usePlayerStore = create<PlayerState>((set, get) => {
  controllerInstance.manager.subscribe((snap) => {
    listeningHistoryTracker.observePlayback({
      track: snap.currentTrack,
      isPlaying: snap.status === 'playing',
      positionSec: snap.positionSec,
      durationSec: snap.durationSec,
      status: snap.status,
    });

    // When playback uses an official YouTube or Spotify embed, automatically show the
    // integrated stage inside ExpandedPlayer instead of an unprompted floating window.
    if (
      snap.activeEmbed?.providerId === 'youtube' ||
      snap.activeEmbed?.providerId === 'spotify'
    ) {
      const embedKey = `${snap.currentTrack?.id ?? ''}:${snap.activeEmbed.videoId ?? snap.activeEmbed.spotifyTrackId ?? ''}`;
      if (embedKey !== lastAutoOpenedYouTubeKey) {
        lastAutoOpenedYouTubeKey = embedKey;
        useNavigationStore.getState().setExpandedPlayerOpen(true);
      }
    } else {
      lastAutoOpenedYouTubeKey = null;
    }

    // Record discovered non-placeholder tracks for smart recommendations & smart playlists
    if (snap.currentTrack && snap.currentTrack.providerId !== 'placeholder') {
      usePersonalizationStore.getState().recordDiscoveredTrack(snap.currentTrack);
    }

    // Periodically snapshot playback continuity session when enabled
    const pState = usePersonalizationStore.getState();
    if (pState.playbackSyncEnabled && snap.currentTrack) {
      const now = Date.now();
      const trackChanged = snap.currentTrack.id !== lastSyncedTrackId;
      const playStateChanged = snap.isPlaying !== lastSyncedPlaying;
      if (trackChanged || playStateChanged || now - lastSessionSyncAt >= 6_000) {
        lastSessionSyncAt = now;
        lastSyncedTrackId = snap.currentTrack.id;
        lastSyncedPlaying = snap.isPlaying;
        const deviceSession = buildDeviceSessionSnapshot({
          deviceId: pState.deviceId,
          deviceName: pState.deviceName,
          platform: 'web',
          playback: snap,
        });
        pState.upsertDeviceSession(deviceSession);
        const userId = getActiveCloudUserId();
        if (userId) {
          void upsertPlaybackSessionToCloud(userId, deviceSession);
        }
      }
    }

    set({
      queue: snap.queue,
      currentIndex: snap.currentIndex,
      currentTrack: snap.currentTrack,
      status: snap.status,
      playbackMode: snap.playbackMode,
      isPlaying: snap.isPlaying,
      positionSec: snap.positionSec,
      durationSec: snap.durationSec,
      volume: snap.volume,
      isMuted: snap.isMuted,
      repeatMode: snap.repeatMode,
      isShuffled: snap.isShuffled,
      contextLabel: snap.contextLabel,
      capabilities: snap.capabilities,
      activeEmbed: snap.activeEmbed,
      error: snap.error,
    });
  });

  return {
    queue: initialSnap.queue,
    currentIndex: initialSnap.currentIndex,
    currentTrack: initialSnap.currentTrack,
    status: initialSnap.status,
    playbackMode: initialSnap.playbackMode,
    isPlaying: initialSnap.isPlaying,
    positionSec: initialSnap.positionSec,
    durationSec: initialSnap.durationSec,
    volume: initialSnap.volume,
    isMuted: initialSnap.isMuted,
    repeatMode: initialSnap.repeatMode,
    isShuffled: initialSnap.isShuffled,
    contextLabel: initialSnap.contextLabel,
    capabilities: initialSnap.capabilities,
    activeEmbed: initialSnap.activeEmbed,
    error: initialSnap.error,

    getCurrentTrack: () => controllerInstance.manager.getSnapshot().currentTrack,

    playTrack: (track, contextQueue, contextLabel) => {
      void controllerInstance.manager.playTrack(track, contextQueue, contextLabel);
    },

    playQueue: (tracks, startIndex = 0, options) => {
      void controllerInstance.manager.playQueue(tracks, startIndex, options);
    },

    restoreSession: (payload) => {
      void controllerInstance.manager.restoreSession(payload);
    },

    addToQueue: (track) => {
      controllerInstance.manager.addToQueue(track);
    },

    playNext: (track) => {
      controllerInstance.manager.playNext(track);
    },

    removeFromQueue: (index) => {
      void controllerInstance.manager.removeFromQueue(index);
    },

    reorderQueue: (fromIndex, toIndex) => {
      controllerInstance.manager.reorderQueue(fromIndex, toIndex);
    },

    clearQueue: () => {
      void controllerInstance.manager.clearQueue();
    },

    selectTrackById: (trackId, autoPlay = true) => {
      const { queue } = get();
      const index = queue.findIndex((t) => t.id === trackId);
      if (index !== -1) {
        void controllerInstance.manager.selectQueueIndex(index, autoPlay);
        return;
      }
      const discovered = usePersonalizationStore.getState().discoveredTracks;
      const fromDiscovered = discovered.find((t) => t.id === trackId);
      if (fromDiscovered) {
        get().playTrack(
          fromDiscovered,
          discovered,
          fromDiscovered.album || 'Discovered',
        );
      }
    },

    selectQueueIndex: (index, autoPlay = true) => {
      void controllerInstance.manager.selectQueueIndex(index, autoPlay);
    },

    togglePlayPause: () => {
      void controllerInstance.manager.togglePlayPause();
    },

    setPlaying: (playing) => {
      if (playing) {
        void controllerInstance.manager.resume();
      } else {
        void controllerInstance.manager.pause();
      }
    },

    nextTrack: () => {
      void controllerInstance.manager.nextTrack(false);
    },

    previousTrack: () => {
      void controllerInstance.manager.previousTrack();
    },

    seekTo: (seconds) => {
      void controllerInstance.manager.seekTo(seconds);
    },

    tick: () => {
      // No-op in Phase 4: PlaybackManager adapters emit live progress updates directly.
    },

    setVolume: (volume) => {
      void controllerInstance.manager.setVolume(volume);
    },

    toggleMute: () => {
      void controllerInstance.manager.toggleMute();
    },

    cycleRepeatMode: () => {
      controllerInstance.manager.cycleRepeatMode();
    },

    toggleShuffle: () => {
      controllerInstance.manager.toggleShuffle();
    },

    dismissError: () => {
      controllerInstance.manager.dismissError();
    },

    retryCurrentTrack: () => {
      void controllerInstance.manager.retryCurrentTrack();
    },

    switchAlternateSource: (alternate) => {
      void controllerInstance.manager.switchAlternateSource(alternate);
    },
  };
});
