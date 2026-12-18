import { ArchivePlaybackAdapter } from '../playback-adapters/archive/ArchivePlaybackAdapter';
import { AudiusPlaybackAdapter } from '../playback-adapters/audius/AudiusPlaybackAdapter';
import { DirectAudioAdapter } from '../playback-adapters/direct-audio/DirectAudioAdapter';
import { JamendoPlaybackAdapter } from '../playback-adapters/jamendo/JamendoPlaybackAdapter';
import { DemoSimulationAdapter } from '../playback-adapters/mock/DemoSimulationAdapter';
import { OpenversePlaybackAdapter } from '../playback-adapters/openverse/OpenversePlaybackAdapter';
import { SoundCloudPlaybackAdapter } from '../playback-adapters/soundcloud/SoundCloudPlaybackAdapter';
import { WikimediaPlaybackAdapter } from '../playback-adapters/wikimedia/WikimediaPlaybackAdapter';
import { YouTubePlaybackAdapter } from '../playback-adapters/youtube/YouTubePlaybackAdapter';
import { PlaybackManager } from './PlaybackManager';
import { PlaybackRegistry } from './PlaybackRegistry';
import type { PlayableTrack } from './PlaybackState';

export interface PlaybackControllerInstance {
  readonly manager: PlaybackManager;
  readonly registry: PlaybackRegistry;
  readonly youtubeAdapter: YouTubePlaybackAdapter;
  readonly soundcloudAdapter: SoundCloudPlaybackAdapter;
  readonly archiveAdapter: ArchivePlaybackAdapter;
  readonly jamendoAdapter: JamendoPlaybackAdapter;
  readonly audiusAdapter: AudiusPlaybackAdapter;
  readonly openverseAdapter: OpenversePlaybackAdapter;
  readonly wikimediaAdapter: WikimediaPlaybackAdapter;
}

export function createPlaybackController(options?: {
  initialQueue?: readonly PlayableTrack[];
  onTrackPlayed?: (track: PlayableTrack) => void;
  resolveFullTrack?: (track: PlayableTrack) => Promise<PlayableTrack>;
  resolveNonYouTubeTrack?: (
    track: PlayableTrack,
    excludeProviders: readonly string[],
  ) => Promise<PlayableTrack | null>;
  resolveYouTubeFallback?: (track: PlayableTrack) => Promise<PlayableTrack | null>;
  verifyPlayableSource?: (
    track: PlayableTrack,
  ) => Promise<{ playable: boolean; reason?: string }>;
}): PlaybackControllerInstance {
  const registry = new PlaybackRegistry();

  const archiveAdapter = new ArchivePlaybackAdapter();
  const audiusAdapter = new AudiusPlaybackAdapter();
  const openverseAdapter = new OpenversePlaybackAdapter();
  const wikimediaAdapter = new WikimediaPlaybackAdapter();
  const jamendoAdapter = new JamendoPlaybackAdapter();
  const youtubeAdapter = new YouTubePlaybackAdapter();
  const soundcloudAdapter = new SoundCloudPlaybackAdapter();
  const directAudioAdapter = new DirectAudioAdapter();
  const demoAdapter = new DemoSimulationAdapter();

  // Register provider-specific adapters first, followed by generic direct audio & mock fallback
  registry.register(archiveAdapter);
  registry.register(audiusAdapter);
  registry.register(openverseAdapter);
  registry.register(wikimediaAdapter);
  registry.register(jamendoAdapter);
  registry.register(youtubeAdapter);
  registry.register(soundcloudAdapter);
  registry.register(directAudioAdapter);
  registry.register(demoAdapter);

  const initialQueue = options?.initialQueue ?? [];
  const manager = new PlaybackManager({
    registry,
    initialQueue,
    initialIndex: 0,
    initialVolume: 0.78,
    initialContextLabel: initialQueue.length > 0 ? 'Queue' : '',
    onTrackPlayed: options?.onTrackPlayed,
    resolveFullTrack: options?.resolveFullTrack,
    resolveNonYouTubeTrack: options?.resolveNonYouTubeTrack,
    resolveYouTubeFallback: options?.resolveYouTubeFallback,
    verifyPlayableSource: options?.verifyPlayableSource,
  });

  return {
    manager,
    registry,
    youtubeAdapter,
    soundcloudAdapter,
    archiveAdapter,
    jamendoAdapter,
    audiusAdapter,
    openverseAdapter,
    wikimediaAdapter,
  };
}
