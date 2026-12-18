import type { PlaybackMethod, ProviderId, RepeatMode, Track } from '../../core/types/music';
import type { MusicProviderId, TrackAlternateSource } from '../music/core/types';
import type { PlaybackError } from './PlaybackError';

export type PlaybackStatus =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'error'
  | 'external';

export type ActivePlaybackMode =
  | 'direct-audio'
  | 'official-embed'
  | 'external-link'
  | 'mock-demo'
  | 'unavailable';

export interface PlaybackControlsCapability {
  readonly canPlayPause: boolean;
  readonly canSeek: boolean;
  readonly canSetVolume: boolean;
  readonly canMute: boolean;
  readonly canNext: boolean;
  readonly canPrevious: boolean;
  readonly modeLabel: string;
  readonly limitationNote?: string;
}

export interface ActiveEmbedConfig {
  readonly providerId: 'youtube' | 'soundcloud' | 'archive' | 'spotify';
  readonly embedUrl: string;
  readonly videoId?: string;
  readonly spotifyTrackId?: string;
  readonly trackTitle: string;
  readonly sourceUrl: string | null;
}

/**
 * Extended Track payload carrying optional Phase 3/4 playback metadata
 * while remaining 100% backwards-compatible with Phase 2 Track objects.
 */
export interface PlayableTrack extends Track {
  readonly providerTrackId?: string;
  readonly musicProviderId?: MusicProviderId;
  readonly spotifyTrackId?: string;
  readonly spotifyUri?: string;
  readonly popularity?: number;
  readonly streamUrl?: string | null;
  readonly embedUrl?: string | null;
  readonly isPreviewOnly?: boolean;
  readonly alternateSources?: readonly TrackAlternateSource[];
}

export interface PlaybackSnapshot {
  readonly currentTrack: PlayableTrack | null;
  readonly currentProvider: ProviderId | null;
  readonly status: PlaybackStatus;
  readonly playbackMode: ActivePlaybackMode;
  readonly isPlaying: boolean;
  readonly positionSec: number;
  readonly durationSec: number;
  readonly volume: number;
  readonly isMuted: boolean;
  readonly isShuffled: boolean;
  readonly repeatMode: RepeatMode;
  readonly queue: readonly PlayableTrack[];
  readonly currentIndex: number;
  readonly contextLabel: string;
  readonly capabilities: PlaybackControlsCapability;
  readonly activeEmbed: ActiveEmbedConfig | null;
  readonly error: PlaybackError | null;
}

export const DEFAULT_IDLE_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: false,
  canPrevious: false,
  modeLabel: 'Idle',
};

export const FULL_DIRECT_AUDIO_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: true,
  canSeek: true,
  canSetVolume: true,
  canMute: true,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Streaming Audio',
};

export const EXTERNAL_ONLY_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: true,
  canPrevious: true,
  modeLabel: 'External Playback',
  limitationNote: 'Playback for this track is only available on an external page.',
};

export const UNAVAILABLE_CAPABILITIES: PlaybackControlsCapability = {
  canPlayPause: false,
  canSeek: false,
  canSetVolume: false,
  canMute: false,
  canNext: true,
  canPrevious: true,
  modeLabel: 'Playback Unavailable',
  limitationNote: 'This track is currently unavailable for playback.',
};

export function inferActivePlaybackMode(
  method: PlaybackMethod,
  availability: Track['availabilityStatus'],
): ActivePlaybackMode {
  if (availability === 'unavailable' || availability === 'region-restricted') {
    return 'unavailable';
  }
  switch (method) {
    case 'direct-audio':
      return 'direct-audio';
    case 'official-embed':
      return 'official-embed';
    case 'external-link':
      return 'external-link';
    case 'placeholder':
      return 'mock-demo';
  }
}
