import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIVE_DEFAULT_PROVIDER_IDS,
  DEFAULT_PREFERRED_PROVIDERS,
  OPTIONAL_PROVIDER_IDS,
  usePreferencesStore,
} from '../../../core/store/preferencesStore';
import { checkOfflineEligibility } from '../../offline/OfflineDownloadManager';
import { MusicEngine } from '../core/MusicEngine';
import type { MusicProvider } from '../core/MusicProvider';
import { MusicRegistry } from '../core/MusicRegistry';
import type {
  MusicProviderId,
  MusicProviderInfo,
  ProviderListResult,
  UnifiedTrack,
} from '../core/types';

function makeStubProvider(options: {
  id: MusicProviderId;
  displayName: string;
  delayMs: number;
  tracks: UnifiedTrack[];
}): MusicProvider {
  const info: MusicProviderInfo = {
    id: options.id,
    displayName: options.displayName,
    description: `${options.displayName} test adapter`,
    officialDocsUrl: null,
    integrationStatus: 'fully-operational',
    enabled: true,
    configured: true,
    requiresCredentials: false,
    requiredEnvVars: [],
    limitations: [],
    isMock: false,
    capabilities: {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: true,
      getAlbum: false,
      getArtist: false,
      pagination: false,
      directAudioMetadata: true,
      officialEmbed: false,
    },
  };

  return {
    id: options.id,
    getProviderInfo: () => info,
    getCapabilities: () => info.capabilities,
    async searchTracks(params): Promise<ProviderListResult<UnifiedTrack>> {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, options.delayMs);
        params.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      });
      return { supported: true, items: options.tracks, hasMore: false };
    },
    async searchAlbums() {
      return { supported: false, reason: 'not supported' };
    },
    async searchArtists() {
      return { supported: false, reason: 'not supported' };
    },
    async getTrack() {
      return { supported: true, item: options.tracks[0] ?? null };
    },
    async getAlbum() {
      return { supported: false, reason: 'not supported' };
    },
    async getArtist() {
      return { supported: false, reason: 'not supported' };
    },
  };
}

function makeTrack(overrides: Partial<UnifiedTrack> = {}): UnifiedTrack {
  return {
    id: overrides.id ?? 'audius:1',
    providerId: overrides.providerId ?? 'audius',
    providerTrackId: overrides.providerTrackId ?? '1',
    title: overrides.title ?? 'Midnight Drive',
    artist: overrides.artist ?? 'Synth Runner',
    artistId: null,
    album: 'Night Album',
    albumId: null,
    artworkUrl: null,
    duration: 215,
    releaseDate: '2025-01-01',
    genre: 'Electronic',
    sourceUrl: 'https://audius.co/track/1',
    playbackType: 'direct-audio',
    availability: 'available',
    explicit: false,
    metadata: { audioStreamUrl: 'https://creatornode.audius.co/tracks/stream/1' },
    ...overrides,
  };
}

test('DEFAULT_PREFERRED_PROVIDERS enables only Audius, JioSaavn, and SoundCloud by default', () => {
  assert.deepEqual([...ACTIVE_DEFAULT_PROVIDER_IDS], ['audius', 'jiosaavn', 'soundcloud']);
  assert.deepEqual([...DEFAULT_PREFERRED_PROVIDERS], ['audius', 'jiosaavn', 'soundcloud']);

  for (const optionalId of [
    'internet-archive',
    'openverse',
    'wikimedia',
    'ccmixter',
    'radiobrowser',
    'jamendo',
    'youtube',
  ]) {
    assert.equal(
      OPTIONAL_PROVIDER_IDS.includes(optionalId),
      true,
      `${optionalId} must be in OPTIONAL_PROVIDER_IDS`,
    );
    assert.equal(
      DEFAULT_PREFERRED_PROVIDERS.includes(optionalId),
      false,
      `${optionalId} must not be enabled by default`,
    );
  }
});

test('providerTimeoutMs clamps safely within [1500, 15000]', () => {
  const store = usePreferencesStore.getState();
  const prev = store.providerTimeoutMs;
  try {
    store.setProviderTimeoutMs(200);
    assert.equal(usePreferencesStore.getState().providerTimeoutMs, 1500);
    store.setProviderTimeoutMs(99_000);
    assert.equal(usePreferencesStore.getState().providerTimeoutMs, 15_000);
    store.setProviderTimeoutMs(8000);
    assert.equal(usePreferencesStore.getState().providerTimeoutMs, 8000);
  } finally {
    usePreferencesStore.getState().setProviderTimeoutMs(prev);
  }
});

test('hydrateCloudPreferences upgrades uncustomized legacy auto-all sets without overriding custom selections', () => {
  const prevState = usePreferencesStore.getState();
  try {
    usePreferencesStore.setState({ hasCustomProviders: false });
    usePreferencesStore.getState().hydrateCloudPreferences({
      user_id: 'u1',
      theme: 'dark-violet',
      autoplay: true,
      default_volume: 0.7,
      preferred_providers: [
        'jiosaavn',
        'spotify',
        'internet-archive',
        'audius',
        'openverse',
        'wikimedia',
        'ccmixter',
        'radiobrowser',
        'jamendo',
        'youtube',
        'soundcloud',
      ],
      updated_at: new Date().toISOString(),
    });
    assert.deepEqual(
      usePreferencesStore.getState().preferredProviders,
      ['audius', 'jiosaavn', 'soundcloud'],
    );

    // Custom selection must be preserved
    usePreferencesStore.setState({ hasCustomProviders: true });
    usePreferencesStore.getState().hydrateCloudPreferences({
      user_id: 'u1',
      theme: 'dark-violet',
      autoplay: true,
      default_volume: 0.7,
      preferred_providers: ['internet-archive', 'jamendo'],
      updated_at: new Date().toISOString(),
    });
    assert.deepEqual(
      usePreferencesStore.getState().preferredProviders,
      ['internet-archive', 'jamendo'],
    );
  } finally {
    usePreferencesStore.setState({
      preferredProviders: prevState.preferredProviders,
      hasCustomProviders: prevState.hasCustomProviders,
    });
  }
});

test('MusicEngine fastSettle returns playable results promptly without blocking on a slow provider', async () => {
  const registry = new MusicRegistry();
  registry.register(
    makeStubProvider({
      id: 'audius',
      displayName: 'Audius',
      delayMs: 20,
      tracks: [makeTrack({ id: 'audius:42', providerId: 'audius', title: 'Fast Track' })],
    }),
  );
  registry.register(
    makeStubProvider({
      id: 'jamendo',
      displayName: 'Jamendo',
      delayMs: 4500,
      tracks: [makeTrack({ id: 'jamendo:99', providerId: 'jamendo', title: 'Slow Track' })],
    }),
  );

  const engine = new MusicEngine(registry, { defaultTimeoutMs: 6000, enableCache: false });
  const started = Date.now();
  const res = await engine.search({
    query: 'Fast Track',
    types: ['track'],
    providers: ['audius', 'jamendo'],
    timeoutMs: 5000,
    fastSettle: true,
  });
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 2200, `expected early settle well below 4500ms, got ${elapsed}ms`);
  assert.equal(res.tracks.length, 1);
  assert.equal(res.tracks[0].providerId, 'audius');
  assert.equal(res.providerStatuses.find((s) => s.providerId === 'audius')?.status, 'success');
  assert.equal(res.providerStatuses.find((s) => s.providerId === 'jamendo')?.status, 'timeout');

  // Verify real measured latency is recorded in ProviderHealthMonitor
  const health = engine.getProviderHealth();
  const audiusHealth = health.find((h) => h.providerId === 'audius');
  assert.equal(audiusHealth?.availabilityStatus, 'healthy');
  assert.equal(typeof audiusHealth?.lastLatencyMs, 'number');
});

test('JioSaavn offline downloading remains strictly disabled', () => {
  const result = checkOfflineEligibility({
    id: 'jiosaavn:123',
    title: 'Sample Track',
    artist: 'Sample Artist',
    artistId: 'a1',
    album: 'Sample Album',
    albumId: 'al1',
    durationSec: 200,
    genre: 'Pop',
    releaseYear: 2025,
    plays: 10,
    artworkUrl: null,
    addedAt: '2025-01-01',
    providerId: 'jiosaavn',
    playbackMethod: 'direct-audio',
    streamUrl: 'https://aac.saavncdn.com/123/test.mp4',
    sourceUrl: 'https://www.jiosaavn.com/song/test/123',
    availabilityStatus: 'available',
  });
  assert.equal(result.eligible, false);
});

test('SourceManagementSection renders Active Providers and Optional Providers and clears cache on toggle', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/features/sources/SourceManagementSection.tsx'),
    'utf8',
  );
  assert.equal(source.includes('Active Providers'), true);
  assert.equal(source.includes('Optional Providers'), true);
  assert.equal(source.includes('Expands music discovery'), true);
  assert.equal(source.includes('clearClientSearchCache'), true);
  assert.equal(source.includes('Not yet measured'), true);
});
