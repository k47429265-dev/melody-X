import { MOCK_TRACKS } from '../../core/data/mockCatalog';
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

  const manager = new PlaybackManager({
    registry,
    initialQueue: options?.initialQueue ?? MOCK_TRACKS.slice(0, 8),
    initialIndex: 0,
    initialVolume: 0.78,
    initialContextLabel: 'Featured Demo Queue',
    onTrackPlayed: options?.onTrackPlayed,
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
