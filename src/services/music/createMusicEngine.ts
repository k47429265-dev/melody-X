import { MusicEngine } from './core/MusicEngine.ts';
import { MusicRegistry } from './core/MusicRegistry.ts';
import {
  loadServerProviderSettings,
  type ProviderRuntimeSettings,
} from './core/ProviderConfig.ts';
import { AudiusProvider } from './providers/audius/AudiusProvider.ts';
import { CcMixterProvider } from './providers/ccmixter/CcMixterProvider.ts';
import { InternetArchiveProvider } from './providers/internet-archive/InternetArchiveProvider.ts';
import { JamendoProvider } from './providers/jamendo/JamendoProvider.ts';
import { JioSaavnProvider } from './providers/jiosaavn/JioSaavnProvider.ts';
import { MockProvider } from './providers/mock/MockProvider.ts';
import { OpenverseProvider } from './providers/openverse/OpenverseProvider.ts';
import { RadioBrowserProvider } from './providers/radiobrowser/RadioBrowserProvider.ts';
import { SoundCloudProvider } from './providers/soundcloud/SoundCloudProvider.ts';
import { SpotifyProvider } from './providers/spotify/SpotifyProvider.ts';
import { WikimediaProvider } from './providers/wikimedia/WikimediaProvider.ts';
import { YouTubeProvider } from './providers/youtube/YouTubeProvider.ts';

export interface CreateMusicEngineOptions {
  settings?: ProviderRuntimeSettings;
  fetchFn?: typeof fetch;
  enableCache?: boolean;
}

/**
 * Factory assembling the MusicRegistry and MusicEngine with all modular provider adapters.
 * Reads credentials strictly from server-side environment variables unless overridden for tests.
 */
export function createMusicEngine(options: CreateMusicEngineOptions = {}): {
  engine: MusicEngine;
  registry: MusicRegistry;
} {
  const settings = options.settings ?? loadServerProviderSettings();
  const registry = new MusicRegistry();

  registry.register(
    new InternetArchiveProvider({
      enabled: settings.enabledProviders.archive,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.archive,
  );

  registry.register(
    new AudiusProvider({
      appName: settings.credentials.audiusAppName,
      enabled: settings.enabledProviders.audius,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.audius,
  );

  registry.register(
    new JioSaavnProvider({
      baseUrl: settings.credentials.jiosaavnApiBaseUrl,
      enabled: settings.enabledProviders.jiosaavn,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.jiosaavn,
  );

  registry.register(
    new OpenverseProvider({
      clientId: settings.credentials.openverseClientId,
      clientSecret: settings.credentials.openverseClientSecret,
      enabled: settings.enabledProviders.openverse,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.openverse,
  );

  registry.register(
    new WikimediaProvider({
      enabled: settings.enabledProviders.wikimedia,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.wikimedia,
  );

  registry.register(
    new CcMixterProvider({
      enabled: settings.enabledProviders.ccmixter,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.ccmixter,
  );

  registry.register(
    new RadioBrowserProvider({
      enabled: settings.enabledProviders.radiobrowser,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.radiobrowser,
  );

  registry.register(
    new JamendoProvider({
      clientId: settings.credentials.jamendoClientId,
      enabled: settings.enabledProviders.jamendo,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.jamendo,
  );

  registry.register(
    new SpotifyProvider({
      clientId: settings.credentials.spotifyClientId,
      clientSecret: settings.credentials.spotifyClientSecret,
      enabled: settings.enabledProviders.spotify,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.spotify,
  );

  registry.register(
    new YouTubeProvider({
      apiKey: settings.credentials.youtubeApiKey,
      enabled: settings.enabledProviders.youtube,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.youtube,
  );

  registry.register(
    new SoundCloudProvider({
      clientId: settings.credentials.soundcloudClientId,
      clientSecret: settings.credentials.soundcloudClientSecret,
      enabled: settings.enabledProviders.soundcloud,
      fetchFn: options.fetchFn,
    }),
    settings.enabledProviders.soundcloud,
  );

  registry.register(
    new MockProvider({
      enabled: settings.enabledProviders.mock,
    }),
    settings.enabledProviders.mock,
  );

  const engine = new MusicEngine(registry, {
    defaultTimeoutMs: settings.defaultTimeoutMs,
    cacheTtlMs: settings.cacheTtlMs,
    enableCache: options.enableCache,
  });

  return { engine, registry };
}
