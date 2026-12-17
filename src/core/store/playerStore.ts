import { create } from 'zustand';
import type { RepeatMode } from '../types/music';
import { listeningHistoryTracker } from '../../features/history/listeningTracker';
import { getActiveCloudUserId } from '../../features/favorites/libraryCloudBridge';
import {
  buildDeviceSessionSnapshot,
  type RestoreSessionPayload,
} from '../../services/continuity/PlaybackSessionSync';
import type { TrackAlternateSource } from '../../services/music/core/types';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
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

const controllerInstance: PlaybackControllerInstance = createPlaybackController({
  initialQueue: [],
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

export const usePlayerStore = create<PlayerState>((set, get) => {
  controllerInstance.manager.subscribe((snap) => {
    listeningHistoryTracker.observePlayback({
      track: snap.currentTrack,
      isPlaying: snap.status === 'playing',
      positionSec: snap.positionSec,
      durationSec: snap.durationSec,
      status: snap.status,
    });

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
        void controllerInstance.manager.playTrack(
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
