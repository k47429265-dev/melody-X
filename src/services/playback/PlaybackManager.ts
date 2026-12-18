import type { RepeatMode } from '../../core/types/music';
import { recordClientEvent } from '../monitoring/clientMonitor';
import { scorePlaybackSourcePriority } from '../music/core/CanonicalTrackIdentity';
import type { TrackAlternateSource } from '../music/core/types';
import {
  type AudioInterruptionEvent,
  type AudioInterruptionState,
  resolveInterruptionAction,
} from './AudioInterruptionHandler';
import { validateSafeExternalPlaybackUrl } from './MediaUrlValidator';
import { createPlaybackError, type PlaybackError } from './PlaybackError';
import {
  type AdapterEvent,
  PlaybackEventBus,
  type PlaybackSnapshotListener,
} from './PlaybackEvents';
import type { PlaybackAdapter } from './PlaybackProvider';
import { PlaybackQueue } from './PlaybackQueue';
import type { PlaybackRegistry } from './PlaybackRegistry';
import {
  type ActiveEmbedConfig,
  type ActivePlaybackMode,
  DEFAULT_IDLE_CAPABILITIES,
  EXTERNAL_ONLY_CAPABILITIES,
  inferActivePlaybackMode,
  type PlayableTrack,
  type PlaybackControlsCapability,
  type PlaybackSnapshot,
  type PlaybackStatus,
  UNAVAILABLE_CAPABILITIES,
} from './PlaybackState';

export interface PlaybackManagerOptions {
  readonly registry: PlaybackRegistry;
  readonly initialQueue?: readonly PlayableTrack[];
  readonly initialIndex?: number;
  readonly initialVolume?: number;
  readonly initialContextLabel?: string;
  readonly onTrackPlayed?: (track: PlayableTrack) => void;
  readonly resolveFullTrack?: (track: PlayableTrack) => Promise<PlayableTrack>;
}

/**
 * Centralized PlaybackManager orchestrating modular playback adapters,
 * queue transitions, single-session exclusivity, Web Media Session metadata,
 * and unified snapshot updates without coupling to any single music provider.
 */
export class PlaybackManager {
  private readonly registry: PlaybackRegistry;
  private readonly queue: PlaybackQueue;
  private readonly bus = new PlaybackEventBus<PlaybackSnapshot>();
  private readonly onTrackPlayed?: (track: PlayableTrack) => void;
  private readonly resolveFullTrack?: (track: PlayableTrack) => Promise<PlayableTrack>;

  private activeAdapter: PlaybackAdapter | null = null;
  private activeAdapterUnsub: (() => void) | null = null;
  private sessionToken = 0;
  private attemptedSourceIds = new Set<string>();
  private lastAutoPlayRequested = false;
  private lastStartPositionSec = 0;

  private status: PlaybackStatus = 'idle';
  private playbackMode: ActivePlaybackMode = 'mock-demo';
  private positionSec = 0;
  private durationSec = 0;
  private volume = 0.78;
  private isMuted = false;
  private capabilities: PlaybackControlsCapability = DEFAULT_IDLE_CAPABILITIES;
  private activeEmbed: ActiveEmbedConfig | null = null;
  private error: PlaybackError | null = null;
  private interruptionState: AudioInterruptionState = {
    wasPlayingBeforeInterruption: false,
    volumeBeforeDuck: null,
  };

  constructor(options: PlaybackManagerOptions) {
    this.registry = options.registry;
    this.queue = new PlaybackQueue(options.initialQueue ?? [], options.initialIndex ?? 0);
    this.volume = Math.min(Math.max(options.initialVolume ?? 0.78, 0), 1);
    this.onTrackPlayed = options.onTrackPlayed;
    this.resolveFullTrack = options.resolveFullTrack;

    if (options.initialQueue && options.initialQueue.length > 0) {
      this.queue.setQueue(options.initialQueue, options.initialIndex ?? 0, {
        contextLabel: options.initialContextLabel ?? 'Featured Demo Queue',
      });
      const current = this.queue.getCurrentTrack();
      if (current) {
        this.durationSec = current.durationSec;
        this.playbackMode = inferActivePlaybackMode(
          current.playbackMethod,
          current.availabilityStatus,
        );
        const adapter = this.registry.resolveForTrack(current);
        this.capabilities = adapter
          ? adapter.getCapabilities(current)
          : DEFAULT_IDLE_CAPABILITIES;
      }
    }

    this.setupMediaSessionHandlers();
  }

  subscribe(listener: PlaybackSnapshotListener): () => void {
    return this.bus.subscribe(listener);
  }

  getSnapshot(): PlaybackSnapshot {
    const currentTrack = this.queue.getCurrentTrack();
    return {
      currentTrack,
      currentProvider: currentTrack?.providerId ?? null,
      status: this.status,
      playbackMode: this.playbackMode,
      isPlaying: this.status === 'playing' || this.status === 'buffering',
      positionSec: this.positionSec,
      durationSec: this.durationSec || currentTrack?.durationSec || 0,
      volume: this.volume,
      isMuted: this.isMuted,
      isShuffled: this.queue.getIsShuffled(),
      repeatMode: this.queue.getRepeatMode(),
      queue: this.queue.getTracks(),
      currentIndex: this.queue.getCurrentIndex(),
      contextLabel: this.queue.getContextLabel(),
      capabilities: this.capabilities,
      activeEmbed: this.activeEmbed,
      error: this.error,
    };
  }

  async playTrack(
    track: PlayableTrack,
    contextQueue?: readonly PlayableTrack[],
    contextLabel?: string,
  ): Promise<void> {
    const targetQueue =
      contextQueue && contextQueue.length > 0 ? contextQueue : [track];
    const startIndex = Math.max(
      0,
      targetQueue.findIndex((item) => item.id === track.id),
    );
    this.queue.setQueue(targetQueue, startIndex, {
      contextLabel: contextLabel ?? track.album,
    });
    await this.loadCurrentTrack(true);
  }

  async playQueue(
    tracks: readonly PlayableTrack[],
    startIndex = 0,
    options?: { shuffle?: boolean; contextLabel?: string },
  ): Promise<void> {
    if (tracks.length === 0) return;
    this.queue.setQueue(tracks, startIndex, options);
    await this.loadCurrentTrack(true);
  }

  /**
   * Restores a synced playback session from another device WITHOUT auto-starting audio.
   * The user must explicitly press Play to begin listening.
   */
  async restoreSession(payload: {
    readonly queue: readonly PlayableTrack[];
    readonly startIndex: number;
    readonly startPositionSec: number;
    readonly contextLabel: string;
    readonly volume: number;
    readonly repeatMode: RepeatMode;
    readonly isShuffled: boolean;
  }): Promise<void> {
    if (payload.queue.length === 0) return;
    this.volume = Math.min(Math.max(payload.volume, 0), 1);
    this.isMuted = this.volume === 0;
    this.queue.setRepeatMode(payload.repeatMode);
    this.queue.setQueue(payload.queue, payload.startIndex, {
      shuffle: payload.isShuffled,
      contextLabel: payload.contextLabel,
    });
    await this.loadCurrentTrack(false, Math.max(0, payload.startPositionSec));
  }

  addToQueue(track: PlayableTrack): void {
    const wasEmpty = this.queue.getTracks().length === 0;
    this.queue.addToQueue(track);
    if (wasEmpty) {
      void this.loadCurrentTrack(false);
    } else {
      this.emitSnapshot();
    }
  }

  playNext(track: PlayableTrack): void {
    const wasEmpty = this.queue.getTracks().length === 0;
    this.queue.playNext(track);
    if (wasEmpty) {
      void this.loadCurrentTrack(false);
    } else {
      this.emitSnapshot();
    }
  }

  async removeFromQueue(index: number): Promise<void> {
    const { removedCurrent, currentTrack } = this.queue.removeAt(index);
    if (!currentTrack) {
      await this.stopAndCleanupActiveAdapter();
      this.status = 'idle';
      this.positionSec = 0;
      this.durationSec = 0;
      this.capabilities = DEFAULT_IDLE_CAPABILITIES;
      this.activeEmbed = null;
      this.error = null;
      this.emitSnapshot();
      return;
    }

    if (removedCurrent) {
      await this.loadCurrentTrack(this.status === 'playing');
    } else {
      this.emitSnapshot();
    }
  }

  reorderQueue(fromIndex: number, toIndex: number): void {
    if (this.queue.reorder(fromIndex, toIndex)) {
      this.emitSnapshot();
    }
  }

  async clearQueue(): Promise<void> {
    this.queue.clear();
    await this.stopAndCleanupActiveAdapter();
    this.status = 'idle';
    this.positionSec = 0;
    this.durationSec = 0;
    this.capabilities = DEFAULT_IDLE_CAPABILITIES;
    this.activeEmbed = null;
    this.error = null;
    this.emitSnapshot();
  }

  async selectQueueIndex(index: number, autoPlay = true): Promise<void> {
    const target = this.queue.skipTo(index);
    if (!target) return;
    await this.loadCurrentTrack(autoPlay);
  }

  async togglePlayPause(): Promise<void> {
    const current = this.queue.getCurrentTrack();
    if (!current) return;

    if (this.status === 'playing' || this.status === 'buffering') {
      await this.pause();
      return;
    }

    if (this.status === 'paused' && this.activeAdapter) {
      await this.resume();
      return;
    }

    if (
      this.status === 'idle' ||
      this.status === 'ended' ||
      this.status === 'error'
    ) {
      await this.loadCurrentTrack(true);
    }
  }

  async pause(): Promise<void> {
    if (!this.activeAdapter || !this.capabilities.canPlayPause) return;
    try {
      await this.activeAdapter.pause();
      this.status = 'paused';
      this.syncMediaSessionPlaybackState();
      this.emitSnapshot();
    } catch {
      this.status = 'paused';
      this.emitSnapshot();
    }
  }

  async resume(): Promise<void> {
    if (!this.activeAdapter) {
      await this.loadCurrentTrack(true);
      return;
    }
    if (!this.capabilities.canPlayPause) return;

    this.error = null;
    try {
      await this.activeAdapter.resume();
      this.syncMediaSessionPlaybackState();
      this.emitSnapshot();
    } catch (err) {
      this.handleAdapterError(
        createPlaybackError({
          code: 'UNKNOWN_ERROR',
          message:
            err instanceof Error ? err.message : 'Unable to resume playback.',
          providerId: this.queue.getCurrentTrack()?.providerId,
          retryable: true,
        }),
      );
    }
  }

  async nextTrack(fromTrackEnd = false): Promise<void> {
    const current = this.queue.getCurrentTrack();
    if (!current) return;

    if (fromTrackEnd && this.queue.getRepeatMode() === 'one') {
      await this.seekTo(0);
      await this.resume();
      return;
    }

    const next = this.queue.next({ fromTrackEnd, skipUnavailable: true });
    if (!next) {
      await this.stopAndCleanupActiveAdapter();
      this.status = 'ended';
      this.positionSec = this.durationSec;
      this.syncMediaSessionPlaybackState();
      this.emitSnapshot();
      return;
    }

    await this.loadCurrentTrack(true);
  }

  async previousTrack(): Promise<void> {
    const current = this.queue.getCurrentTrack();
    if (!current) return;

    if (this.positionSec > 3 && this.capabilities.canSeek && this.activeAdapter) {
      await this.seekTo(0);
      return;
    }

    const prev = this.queue.previous({ skipUnavailable: true });
    if (!prev) return;
    await this.loadCurrentTrack(true);
  }

  async seekTo(seconds: number): Promise<void> {
    const current = this.queue.getCurrentTrack();
    if (!current || !this.capabilities.canSeek) return;
    const maxSec = this.durationSec || current.durationSec || 0;
    const clamped = Math.min(Math.max(0, seconds), maxSec > 0 ? maxSec : seconds);
    this.positionSec = clamped;

    if (this.activeAdapter) {
      await this.activeAdapter.seek(clamped);
    }
    this.emitSnapshot();
  }

  async setVolume(volume: number): Promise<void> {
    const clamped = Math.min(Math.max(0, volume), 1);
    this.volume = clamped;
    this.isMuted = clamped === 0;
    if (this.activeAdapter && this.capabilities.canSetVolume) {
      await this.activeAdapter.setVolume(clamped);
      await this.activeAdapter.setMuted(this.isMuted);
    }
    this.emitSnapshot();
  }

  async toggleMute(): Promise<void> {
    if (this.isMuted) {
      this.isMuted = false;
      if (this.volume === 0) {
        this.volume = 0.5;
      }
    } else {
      this.isMuted = true;
    }
    if (this.activeAdapter && this.capabilities.canMute) {
      await this.activeAdapter.setMuted(this.isMuted);
      if (!this.isMuted && this.capabilities.canSetVolume) {
        await this.activeAdapter.setVolume(this.volume);
      }
    }
    this.emitSnapshot();
  }

  cycleRepeatMode(): RepeatMode {
    const mode = this.queue.cycleRepeatMode();
    this.emitSnapshot();
    return mode;
  }

  setRepeatMode(mode: RepeatMode): void {
    this.queue.setRepeatMode(mode);
    this.emitSnapshot();
  }

  toggleShuffle(): boolean {
    const next = this.queue.toggleShuffle();
    this.emitSnapshot();
    return next;
  }

  dismissError(): void {
    this.error = null;
    if (this.status === 'error') {
      this.status = 'idle';
    }
    this.emitSnapshot();
  }

  async retryCurrentTrack(): Promise<void> {
    if (!this.queue.getCurrentTrack()) return;
    await this.loadCurrentTrack(true);
  }

  /**
   * Handles OS / platform audio focus interruptions (e.g. Android phone calls,
   * headphone disconnect / becoming noisy, navigation ducking) without leaving
   * playback state inconsistent.
   */
  async handleAudioInterruption(event: AudioInterruptionEvent): Promise<void> {
    const decision = resolveInterruptionAction(event, {
      isPlaying: this.status === 'playing' || this.status === 'buffering',
      volume: this.volume,
      state: this.interruptionState,
    });
    this.interruptionState = decision.nextState;

    if (decision.action === 'pause') {
      await this.pause();
    } else if (decision.action === 'resume') {
      await this.resume();
    } else if (
      decision.action === 'set-volume' &&
      typeof decision.targetVolume === 'number'
    ) {
      await this.setVolume(decision.targetVolume);
    }
  }

  /**
   * Switches the current recording to another eligible internal source for the
   * same canonical recording while preserving canonical display metadata.
   */
  async switchAlternateSource(alternate: TrackAlternateSource): Promise<void> {
    const current = this.queue.getCurrentTrack();
    if (!current) return;

    const updatedTrack = this.buildTrackFromAlternateSource(current, alternate);
    this.queue.replaceCurrentTrack(updatedTrack);
    await this.loadCurrentTrack(true, 0, false);
  }

  private buildTrackFromAlternateSource(
    current: PlayableTrack,
    alternate: TrackAlternateSource,
  ): PlayableTrack {
    const mappedProviderId =
      alternate.providerId === 'archive'
        ? 'internet-archive'
        : alternate.providerId === 'mock'
          ? 'placeholder'
          : alternate.providerId;

    const mappedMethod =
      alternate.playbackType === 'direct-audio'
        ? 'direct-audio'
        : alternate.playbackType === 'official-embed'
          ? 'official-embed'
          : alternate.playbackType === 'external-link'
            ? 'external-link'
            : 'placeholder';

    const currentAsAlternate: TrackAlternateSource = {
      id: current.id,
      providerId:
        current.musicProviderId ??
        (current.providerId === 'internet-archive'
          ? 'archive'
          : current.providerId === 'placeholder'
            ? 'mock'
            : current.providerId),
      providerTrackId: current.providerTrackId ?? current.id,
      sourceUrl: current.sourceUrl,
      streamUrl: current.streamUrl ?? null,
      embedUrl: current.embedUrl ?? null,
      playbackType:
        current.playbackMethod === 'placeholder' ? 'mock-demo' : current.playbackMethod,
      availability:
        current.availabilityStatus === 'placeholder' ? 'mock' : current.availabilityStatus,
      ...(current.isPreviewOnly ? { isPreviewStream: true } : {}),
    };

    const nextAlternates = [
      ...(current.alternateSources ?? []).filter((item) => item.id !== alternate.id),
      ...(currentAsAlternate.id !== alternate.id ? [currentAsAlternate] : []),
    ];

    const altIsPreview =
      alternate.isPreviewStream === true ||
      (alternate.providerId === 'itunes' && alternate.playbackType === 'direct-audio');

    return {
      ...current,
      id: alternate.id,
      providerId: mappedProviderId,
      musicProviderId: alternate.providerId,
      providerTrackId: alternate.providerTrackId,
      playbackMethod: mappedMethod,
      sourceUrl: alternate.sourceUrl,
      streamUrl: alternate.streamUrl ?? null,
      embedUrl: alternate.embedUrl ?? null,
      isPreviewOnly: altIsPreview,
      availabilityStatus:
        alternate.availability === 'mock'
          ? 'placeholder'
          : alternate.availability === 'requires-auth'
            ? 'unavailable'
            : alternate.availability,
      alternateSources: nextAlternates,
    };
  }

  private findNextEligibleAlternate(track: PlayableTrack): TrackAlternateSource | null {
    const alternates = track.alternateSources ?? [];
    if (alternates.length === 0) return null;

    const sorted = [...alternates].sort(
      (a, b) => scorePlaybackSourcePriority(b) - scorePlaybackSourcePriority(a),
    );

    for (const candidate of sorted) {
      if (this.attemptedSourceIds.has(candidate.id)) continue;
      if (
        candidate.availability === 'unavailable' ||
        candidate.availability === 'region-restricted' ||
        candidate.availability === 'requires-auth' ||
        candidate.playbackType === 'unsupported'
      ) {
        continue;
      }

      const candidateTrack = this.buildTrackFromAlternateSource(track, candidate);
      const mode = inferActivePlaybackMode(
        candidateTrack.playbackMethod,
        candidateTrack.availabilityStatus,
      );
      if (mode === 'unavailable') continue;
      if (mode === 'external-link') continue;
      if (!this.registry.resolveForTrack(candidateTrack)) continue;

      return candidate;
    }

    return null;
  }

  private async attemptAutomaticFallback(expectedSession: number): Promise<boolean> {
    if (expectedSession !== this.sessionToken) return false;
    const current = this.queue.getCurrentTrack();
    if (!current) return false;

    const nextAlternate = this.findNextEligibleAlternate(current);
    if (!nextAlternate) return false;

    const fallbackTrack = this.buildTrackFromAlternateSource(current, nextAlternate);
    this.queue.replaceCurrentTrack(fallbackTrack);
    await this.loadCurrentTrack(
      this.lastAutoPlayRequested,
      this.lastStartPositionSec,
      true,
    );
    return true;
  }

  async dispose(): Promise<void> {
    this.sessionToken += 1;
    await this.stopAndCleanupActiveAdapter();
    this.bus.clear();
  }

  private async loadCurrentTrack(
    autoPlay: boolean,
    startPositionSec = 0,
    isFallbackAttempt = false,
  ): Promise<void> {
    let track = this.queue.getCurrentTrack();
    if (!track) return;

    if (!isFallbackAttempt) {
      this.attemptedSourceIds.clear();
    }
    this.attemptedSourceIds.add(track.id);
    this.lastAutoPlayRequested = autoPlay;
    this.lastStartPositionSec = Math.max(0, startPositionSec);

    const mySession = ++this.sessionToken;
    await this.stopAndCleanupActiveAdapter();
    if (mySession !== this.sessionToken) return;

    const needsPreviewUpgrade =
      !isFallbackAttempt &&
      Boolean(this.resolveFullTrack) &&
      (track.isPreviewOnly === true ||
        (track.providerId === 'itunes' && track.playbackMethod === 'direct-audio'));

    if (needsPreviewUpgrade && this.resolveFullTrack) {
      this.error = null;
      this.activeEmbed = null;
      this.status = 'loading';
      this.positionSec = Math.max(0, startPositionSec);
      this.durationSec = track.durationSec || 0;
      this.emitSnapshot();

      try {
        const resolved = await this.resolveFullTrack(track);
        if (mySession !== this.sessionToken) return;
        if (
          resolved &&
          (resolved.id !== track.id || resolved.playbackMethod !== track.playbackMethod)
        ) {
          this.queue.replaceCurrentTrack(resolved);
          track = resolved;
          this.attemptedSourceIds.add(track.id);
        }
      } catch {
        if (mySession !== this.sessionToken) return;
      }
    }

    this.error = null;
    this.activeEmbed = null;
    this.positionSec = Math.max(0, startPositionSec);
    this.durationSec = track.durationSec || 0;
    this.playbackMode = inferActivePlaybackMode(
      track.playbackMethod,
      track.availabilityStatus,
    );

    if (autoPlay && !isFallbackAttempt) {
      this.onTrackPlayed?.(track);
    }

    // 1. Unavailable / region-restricted handling — attempt silent fallback first
    if (this.playbackMode === 'unavailable') {
      const nextAlt = this.findNextEligibleAlternate(track);
      if (nextAlt) {
        this.queue.replaceCurrentTrack(this.buildTrackFromAlternateSource(track, nextAlt));
        await this.loadCurrentTrack(autoPlay, startPositionSec, true);
        return;
      }

      this.status = 'error';
      this.capabilities = UNAVAILABLE_CAPABILITIES;
      this.error = createPlaybackError({
        code: 'UNAVAILABLE_TRACK',
        message:
          track.availabilityStatus === 'region-restricted'
            ? 'This track is not available in your region.'
            : 'Unable to play this track right now.',
        providerId: track.providerId,
        retryable: false,
        externalUrl: validateSafeExternalPlaybackUrl(track.sourceUrl),
      });
      this.emitSnapshot();
      return;
    }

    // 2. External-link-only handling — prefer playable alternate if available
    if (this.playbackMode === 'external-link') {
      const nextAlt = this.findNextEligibleAlternate(track);
      if (nextAlt) {
        this.queue.replaceCurrentTrack(this.buildTrackFromAlternateSource(track, nextAlt));
        await this.loadCurrentTrack(autoPlay, startPositionSec, true);
        return;
      }

      const safeExternal = validateSafeExternalPlaybackUrl(track.sourceUrl);
      this.status = 'external';
      this.capabilities = EXTERNAL_ONLY_CAPABILITIES;
      this.error = createPlaybackError({
        code: 'EXTERNAL_ONLY',
        message: 'Playback for this track is only available on an external page.',
        providerId: track.providerId,
        retryable: false,
        externalUrl: safeExternal,
      });
      this.emitSnapshot();
      return;
    }

    // 3. Resolve matching adapter via PlaybackRegistry — fallback if unsupported
    const adapter = this.registry.resolveForTrack(track);
    if (!adapter) {
      const nextAlt = this.findNextEligibleAlternate(track);
      if (nextAlt) {
        this.queue.replaceCurrentTrack(this.buildTrackFromAlternateSource(track, nextAlt));
        await this.loadCurrentTrack(autoPlay, startPositionSec, true);
        return;
      }

      this.status = 'error';
      this.capabilities = UNAVAILABLE_CAPABILITIES;
      this.error = createPlaybackError({
        code: 'UNSUPPORTED_PROVIDER',
        message: 'Playback is currently unsupported for this track.',
        providerId: track.providerId,
        retryable: false,
        externalUrl: validateSafeExternalPlaybackUrl(track.sourceUrl),
      });
      this.emitSnapshot();
      return;
    }

    this.activeAdapter = adapter;
    this.capabilities = adapter.getCapabilities(track);
    this.status = 'loading';
    this.updateMediaSessionMetadata(track);
    this.emitSnapshot();

    let loadPhaseFailed = false;
    this.activeAdapterUnsub = adapter.subscribe((event) => {
      if (mySession !== this.sessionToken) return;
      if (event.type === 'error' && event.error.code !== 'AUTOPLAY_BLOCKED') {
        loadPhaseFailed = true;
      }
      this.handleAdapterEvent(event, mySession);
    });

    try {
      await adapter.load(track, {
        autoPlay,
        volume: this.volume,
        isMuted: this.isMuted,
        startPositionSec: Math.max(0, startPositionSec),
      });
      if (mySession !== this.sessionToken) {
        await adapter.stop();
        return;
      }
      // If adapter emitted a fatal load error during load(), immediately failover
      if (loadPhaseFailed) {
        await this.attemptAutomaticFallback(mySession);
      }
    } catch (err) {
      if (mySession !== this.sessionToken) return;
      this.handleAdapterError(
        createPlaybackError({
          code: 'UNKNOWN_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Unable to initialize playback for this track.',
          providerId: track.providerId,
          retryable: true,
          externalUrl: validateSafeExternalPlaybackUrl(track.sourceUrl),
        }),
        mySession,
      );
      await this.attemptAutomaticFallback(mySession);
    }
  }

  private handleAdapterEvent(event: AdapterEvent, eventSession: number): void {
    switch (event.type) {
      case 'status':
        this.status = event.status;
        if (event.status === 'playing') {
          this.error = null;
        }
        this.syncMediaSessionPlaybackState();
        this.emitSnapshot();
        break;
      case 'progress':
        this.positionSec = Math.max(0, event.positionSec);
        if (typeof event.durationSec === 'number' && event.durationSec > 0) {
          this.durationSec = event.durationSec;
        }
        this.emitSnapshot();
        break;
      case 'duration':
        if (event.durationSec > 0) {
          this.durationSec = event.durationSec;
          this.emitSnapshot();
        }
        break;
      case 'capabilities':
        this.capabilities = event.capabilities;
        this.emitSnapshot();
        break;
      case 'embed':
        this.activeEmbed = event.embed;
        this.emitSnapshot();
        break;
      case 'ended':
        this.status = 'ended';
        this.emitSnapshot();
        void this.nextTrack(true);
        break;
      case 'error':
        this.handleAdapterError(event.error, eventSession);
        break;
    }
  }

  private handleAdapterError(error: PlaybackError, errorSession = this.sessionToken): void {
    this.error = error;
    this.status = error.code === 'EXTERNAL_ONLY' ? 'external' : 'error';
    if (error.code !== 'EXTERNAL_ONLY') {
      recordClientEvent('warn', 'playback_error', error.message, {
        code: error.code,
        providerId: error.providerId ?? 'unknown',
        retryable: error.retryable,
      });
    }
    this.syncMediaSessionPlaybackState();
    this.emitSnapshot();

    // Schedule seamless async failover on runtime playback failures when an eligible
    // unattempted alternate source exists for the same canonical recording.
    if (
      error.code !== 'AUTOPLAY_BLOCKED' &&
      error.code !== 'EXTERNAL_ONLY' &&
      errorSession === this.sessionToken
    ) {
      const current = this.queue.getCurrentTrack();
      if (current && this.findNextEligibleAlternate(current)) {
        queueMicrotask(() => {
          if (errorSession === this.sessionToken && this.status === 'error') {
            void this.attemptAutomaticFallback(errorSession);
          }
        });
      }
    }
  }

  private async stopAndCleanupActiveAdapter(): Promise<void> {
    if (this.activeAdapterUnsub) {
      this.activeAdapterUnsub();
      this.activeAdapterUnsub = null;
    }

    const prev = this.activeAdapter;
    this.activeAdapter = null;

    // Guarantee single-source exclusivity: stop the active adapter and ensure
    // no other registered adapter (e.g., lingering embed or direct audio element)
    // can continue playing simultaneously.
    const adaptersToStop = new Set<PlaybackAdapter>(this.registry.getAll());
    if (prev) {
      adaptersToStop.add(prev);
    }

    await Promise.allSettled(
      Array.from(adaptersToStop).map(async (adapter) => {
        try {
          await adapter.stop();
        } catch {
          // Best-effort cleanup so new playback always proceeds cleanly
        }
      }),
    );
  }

  private emitSnapshot(): void {
    this.bus.emit(this.getSnapshot());
  }

  private updateMediaSessionMetadata(track: PlayableTrack): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const artwork = track.artworkUrl
        ? [{ src: track.artworkUrl, sizes: '512x512', type: 'image/jpeg' }]
        : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork,
      });
    } catch {
      // Ignore environments without MediaMetadata constructor
    }
  }

  private syncMediaSessionPlaybackState(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState =
        this.status === 'playing'
          ? 'playing'
          : this.status === 'paused'
            ? 'paused'
            : 'none';
    } catch {
      // Ignore unsupported browser implementations
    }
  }

  private setupMediaSessionHandlers(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => {
        void this.resume();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        void this.pause();
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => {
        void this.previousTrack();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        void this.nextTrack(false);
      });
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') {
          void this.seekTo(details.seekTime);
        }
      });
    } catch {
      // Some browsers restrict individual action handlers
    }
  }
}
