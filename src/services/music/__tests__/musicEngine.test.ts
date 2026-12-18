import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildUnifiedId,
  createMusicEngine,
  deduplicateTracks,
  InternetArchiveProvider,
  JamendoProvider,
  loadServerProviderSettings,
  MockProvider,
  MusicEngine,
  MusicRegistry,
  normalizeTrack,
  parseFlexibleDuration,
  parseIsoDuration,
  sanitizeExternalUrl,
  SoundCloudProvider,
  YouTubeProvider,
} from '../index';
import type { MusicProvider } from '../core/MusicProvider';
import type {
  MusicProviderCapabilities,
  MusicProviderInfo,
  ProviderListResult,
  ProviderSingleResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from '../core/types';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 3 Music Discovery Engine', () => {
  describe('1. Normalization & URL Safety', () => {
    it('builds stable provider-prefixed IDs and sanitizes URLs', () => {
      assert.equal(buildUnifiedId('jamendo', 'track', '12345'), 'jamendo:track:12345');
      assert.equal(
        sanitizeExternalUrl('https://archive.org/details/sample'),
        'https://archive.org/details/sample',
      );
      assert.equal(sanitizeExternalUrl('/src/assets/images/cover.jpg'), '/src/assets/images/cover.jpg');
      assert.equal(sanitizeExternalUrl('javascript:alert(1)'), null);
      assert.equal(sanitizeExternalUrl('data:text/html;base64,PHNjcmlwdD4='), null);
      assert.equal(sanitizeExternalUrl('not-a-valid-url'), null);
    });

    it('parses ISO 8601 and flexible duration formats accurately', () => {
      assert.equal(parseIsoDuration('PT3M42S'), 222);
      assert.equal(parseIsoDuration('PT1H2M5S'), 3725);
      assert.equal(parseIsoDuration('invalid'), null);

      assert.equal(parseFlexibleDuration(214.6), 215);
      assert.equal(parseFlexibleDuration('04:15'), 255);
      assert.equal(parseFlexibleDuration('1:02:03'), 3723);
      assert.equal(parseFlexibleDuration('195'), 195);
      assert.equal(parseFlexibleDuration('-10'), null);
    });

    it('normalizes tracks while isolating provider-specific fields in metadata', () => {
      const track = normalizeTrack({
        providerId: 'jamendo',
        providerTrackId: '9981',
        title: '  Midnight Signal  ',
        artist: '  K. Lindholm ',
        artistId: '42',
        album: 'Acoustic Geometry',
        albumId: '77',
        artworkUrl: 'https://img.jamendo.com/cover.jpg',
        duration: 204.2,
        sourceUrl: 'https://www.jamendo.com/track/9981',
        playbackType: 'direct-audio',
        availability: 'available',
        metadata: { licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' },
      });

      assert.equal(track.id, 'jamendo:track:9981');
      assert.equal(track.artistId, 'jamendo:artist:42');
      assert.equal(track.albumId, 'jamendo:album:77');
      assert.equal(track.title, 'Midnight Signal');
      assert.equal(track.artist, 'K. Lindholm');
      assert.equal(track.duration, 204);
      assert.equal(
        track.metadata.licenseUrl,
        'https://creativecommons.org/licenses/by/4.0/',
      );
    });
  });

  describe('2. Provider Interface & Explicit Unsupported Operations', () => {
    it('returns explicit unsupported results instead of fake data', async () => {
      const archive = new InternetArchiveProvider();
      const youtube = new YouTubeProvider({ apiKey: 'test-key' });
      const soundcloud = new SoundCloudProvider({
        clientId: 'sc-id',
        clientSecret: 'sc-secret',
      });

      const archiveArtists = await archive.searchArtists();
      assert.equal(archiveArtists.supported, false);

      const ytAlbums = await youtube.searchAlbums();
      assert.equal(ytAlbums.supported, false);

      const scAlbums = await soundcloud.searchAlbums();
      assert.equal(scAlbums.supported, false);

      const scAlbumSingle = await soundcloud.getAlbum();
      assert.equal(scAlbumSingle.supported, false);
    });
  });

  describe('3. Individual Provider Adapters (Mocked HTTP)', () => {
    it('normalizes Jamendo API v3.0 search results and classifies HTTP errors', async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        assert.ok(url.includes('api.jamendo.com/v3.0/tracks/'));
        assert.ok(url.includes('client_id=test-jamendo'));
        return makeJsonResponse({
          headers: { status: 'success', code: 0, results_count: 1 },
          results: [
            {
              id: '501',
              name: 'Glass Horizon',
              artist_id: '88',
              artist_name: 'Soren Vale',
              album_id: '12',
              album_name: 'Violet Horizon',
              duration: 240,
              releasedate: '2025-09-01',
              album_image: 'https://img.jamendo.com/501.jpg',
              shareurl: 'https://www.jamendo.com/track/501',
              audio: 'https://mp3d.jamendo.com/?trackid=501',
              musicinfo: { tags: { genres: ['electronic'] } },
            },
          ],
        });
      };

      const provider = new JamendoProvider({
        clientId: 'test-jamendo',
        fetchFn: mockFetch,
      });

      const res = await provider.searchTracks({ query: 'glass', limit: 10, page: 1 });
      assert.equal(res.supported, true);
      if (res.supported) {
        assert.equal(res.items.length, 1);
        assert.equal(res.items[0].id, 'jamendo:track:501');
        assert.equal(res.items[0].genre, 'electronic');
        assert.equal(res.items[0].playbackType, 'direct-audio');
      }

      // Rate-limited error classification
      const rateLimitedProvider = new JamendoProvider({
        clientId: 'test-jamendo',
        fetchFn: async () => new Response('Too many requests', { status: 429 }),
      });
      await assert.rejects(
        () => rateLimitedProvider.searchTracks({ query: 'glass', limit: 5, page: 1 }),
        (err: unknown) =>
          err instanceof Error && 'code' in err && (err as { code: string }).code === 'RATE_LIMITED',
      );
    });

    it('normalizes Internet Archive advancedsearch responses cleanly', async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        assert.ok(url.includes('archive.org/advancedsearch.php'));
        return makeJsonResponse({
          response: {
            numFound: 42,
            start: 0,
            docs: [
              {
                identifier: 'gd1977-05-08',
                title: 'Cornell 1977 Live Session',
                creator: 'Grateful Dead',
                date: '1977-05-08',
                subject: ['Live', 'Rock'],
                collection: ['etree'],
                licenseurl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
              },
            ],
          },
        });
      };

      const provider = new InternetArchiveProvider({ fetchFn: mockFetch });
      const res = await provider.searchTracks({ query: 'cornell', limit: 5, page: 1 });
      assert.equal(res.supported, true);
      if (res.supported) {
        assert.equal(res.items.length, 1);
        assert.equal(res.items[0].id, 'archive:track:gd1977-05-08');
        assert.equal(res.items[0].sourceUrl, 'https://archive.org/details/gd1977-05-08');
        assert.equal(res.hasMore, true);
      }
    });

    it('normalizes YouTube search + video duration enrichment with official-embed policy', async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes('/youtube/v3/search')) {
          return makeJsonResponse({
            pageInfo: { totalResults: 1 },
            items: [
              {
                id: { videoId: 'abc123XYZ' },
                snippet: {
                  title: 'Nocturne in C Minor (Official Audio)',
                  channelId: 'ch-1',
                  channelTitle: 'Archival Strings - Topic',
                  publishedAt: '2025-11-12T00:00:00Z',
                  thumbnails: { high: { url: 'https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg' } },
                },
              },
            ],
          });
        }
        if (url.includes('/youtube/v3/videos')) {
          return makeJsonResponse({
            items: [
              {
                id: 'abc123XYZ',
                contentDetails: { duration: 'PT4M12S' },
              },
            ],
          });
        }
        return makeJsonResponse({}, 404);
      };

      const provider = new YouTubeProvider({ apiKey: 'yt-test-key', fetchFn: mockFetch });
      const res = await provider.searchTracks({ query: 'nocturne', limit: 5, page: 1 });
      assert.equal(res.supported, true);
      if (res.supported) {
        assert.equal(res.items.length, 1);
        assert.equal(res.items[0].id, 'youtube:track:abc123XYZ');
        assert.equal(res.items[0].artist, 'Archival Strings');
        assert.equal(res.items[0].duration, 252);
        assert.equal(res.items[0].playbackType, 'official-embed');
      }
    });

    it('caches SoundCloud OAuth 2.1 tokens across consecutive searches', async () => {
      let tokenCalls = 0;
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('secure.soundcloud.com/oauth/token')) {
          tokenCalls += 1;
          assert.equal(init?.method, 'POST');
          return makeJsonResponse({
            access_token: 'sc-live-token',
            expires_in: 3600,
          });
        }
        if (url.includes('api.soundcloud.com/tracks')) {
          return makeJsonResponse({
            collection: [
              {
                id: 777,
                title: 'Analog Mist',
                duration: 185000,
                genre: 'Ambient',
                permalink_url: 'https://soundcloud.com/artist/analog-mist',
                access: 'playable',
                user: { id: 19, username: 'Monolith Ensemble' },
              },
            ],
            next_href: null,
          });
        }
        return makeJsonResponse({}, 404);
      };

      const provider = new SoundCloudProvider({
        clientId: 'sc-id',
        clientSecret: 'sc-secret',
        fetchFn: mockFetch,
      });

      const first = await provider.searchTracks({ query: 'analog', limit: 5, page: 1 });
      const second = await provider.searchTracks({ query: 'mist', limit: 5, page: 1 });

      assert.equal(tokenCalls, 1, 'OAuth token must be cached to respect SoundCloud limits');
      assert.equal(first.supported, true);
      assert.equal(second.supported, true);
      if (first.supported) {
        assert.equal(first.items[0].duration, 185);
        assert.equal(first.items[0].playbackType, 'official-embed');
      }
    });
  });

  describe('4. Deduplication (Conservative Strategy)', () => {
    it('merges confident cross-provider duplicates into alternateSources without false positives', () => {
      const trackA = normalizeTrack({
        providerId: 'jamendo',
        providerTrackId: 'j1',
        title: 'Dusk Over Basalt (Official Audio)',
        artist: 'Soren Vale',
        album: 'Violet Horizon',
        duration: 248,
        sourceUrl: 'https://www.jamendo.com/track/j1',
        playbackType: 'direct-audio',
        availability: 'available',
      });

      const trackBDup = normalizeTrack({
        providerId: 'youtube',
        providerTrackId: 'yt1',
        title: 'Dusk Over Basalt',
        artist: 'Soren Vale',
        album: null,
        duration: 250, // within 4s tolerance
        sourceUrl: 'https://www.youtube.com/watch?v=yt1',
        playbackType: 'official-embed',
        availability: 'available',
      });

      const trackCDifferentDuration = normalizeTrack({
        providerId: 'archive',
        providerTrackId: 'ar1',
        title: 'Dusk Over Basalt',
        artist: 'Soren Vale',
        album: 'Live Radio Version',
        duration: 410, // far outside tolerance -> must NOT merge
        sourceUrl: 'https://archive.org/details/ar1',
        playbackType: 'external-link',
        availability: 'available',
      });

      const trackDSameTitleDifferentArtist = normalizeTrack({
        providerId: 'soundcloud',
        providerTrackId: 'sc1',
        title: 'Dusk Over Basalt',
        artist: 'Another Artist',
        duration: 248,
        sourceUrl: 'https://soundcloud.com/other/dusk',
        playbackType: 'official-embed',
        availability: 'available',
      });

      const deduped = deduplicateTracks([
        trackA,
        trackBDup,
        trackCDifferentDuration,
        trackDSameTitleDifferentArtist,
      ]);

      assert.equal(deduped.removedCount, 1);
      assert.equal(deduped.items.length, 3);
      assert.equal(deduped.items[0].alternateSources?.length, 1);
      assert.equal(deduped.items[0].alternateSources?.[0].providerId, 'youtube');
    });
  });

  describe('5. Multi-Provider Engine Orchestration, Failures, Filtering & Pagination', () => {
    function createStubProvider(
      id: 'archive' | 'jamendo',
      options: {
        fail?: boolean;
        delayMs?: number;
        tracks?: UnifiedTrack[];
      },
    ): MusicProvider {
      const capabilities: MusicProviderCapabilities = {
        searchTracks: true,
        searchAlbums: false,
        searchArtists: false,
        getTrack: false,
        getAlbum: false,
        getArtist: false,
        pagination: true,
        directAudioMetadata: false,
        officialEmbed: false,
      };
      const info: MusicProviderInfo = {
        id,
        displayName: id === 'archive' ? 'Archive Stub' : 'Jamendo Stub',
        description: 'Test stub',
        officialDocsUrl: null,
        integrationStatus: 'configured-and-tested',
        enabled: true,
        configured: true,
        requiresCredentials: false,
        requiredEnvVars: [],
        limitations: [],
        isMock: false,
        capabilities,
      };

      return {
        id,
        getCapabilities: () => capabilities,
        getProviderInfo: () => info,
        async searchTracks(params): Promise<ProviderListResult<UnifiedTrack>> {
          if (options.delayMs) {
            await new Promise((resolve, reject) => {
              const t = setTimeout(resolve, options.delayMs);
              params.signal?.addEventListener('abort', () => {
                clearTimeout(t);
                reject(params.signal?.reason ?? new DOMException('timeout', 'AbortError'));
              });
            });
          }
          if (options.fail) {
            throw new Error('Simulated provider outage');
          }
          return { supported: true, items: options.tracks ?? [], hasMore: false };
        },
        async searchAlbums(): Promise<ProviderListResult<UnifiedAlbum>> {
          return { supported: false, reason: 'Stub does not support albums' };
        },
        async searchArtists(): Promise<ProviderListResult<UnifiedArtist>> {
          return { supported: false, reason: 'Stub does not support artists' };
        },
        async getTrack(): Promise<ProviderSingleResult<UnifiedTrack>> {
          return { supported: false, reason: 'Unsupported' };
        },
        async getAlbum(): Promise<ProviderSingleResult<UnifiedAlbum>> {
          return { supported: false, reason: 'Unsupported' };
        },
        async getArtist(): Promise<ProviderSingleResult<UnifiedArtist>> {
          return { supported: false, reason: 'Unsupported' };
        },
      };
    }

    it('handles empty queries gracefully without calling providers', async () => {
      const registry = new MusicRegistry();
      registry.register(new MockProvider());
      const engine = new MusicEngine(registry);

      const response = await engine.search({ query: '   ' });
      assert.equal(response.tracks.length, 0);
      assert.equal(response.providerStatuses.length, 0);
      assert.equal(response.partialFailure, false);
    });

    it('isolates individual provider failures and returns partial results from healthy providers', async () => {
      const healthyTrack = normalizeTrack({
        providerId: 'archive',
        providerTrackId: 'ok-1',
        title: 'Live Jazz Tape',
        artist: 'Miles Harbor Quartet',
        duration: 280,
        playbackType: 'external-link',
        availability: 'available',
      });

      const registry = new MusicRegistry();
      registry.register(createStubProvider('archive', { tracks: [healthyTrack] }));
      registry.register(createStubProvider('jamendo', { fail: true }));

      const engine = new MusicEngine(registry);
      const response = await engine.search({ query: 'jazz', types: ['track'] });

      assert.equal(response.tracks.length, 1);
      assert.equal(response.tracks[0].providerId, 'archive');
      assert.equal(response.partialFailure, true);

      const failedStatus = response.providerStatuses.find((s) => s.providerId === 'jamendo');
      assert.equal(failedStatus?.status, 'error');
    });

    it('supports type filtering, provider filtering, and pagination cleanly', async () => {
      const registry = new MusicRegistry();
      registry.register(new MockProvider());
      const engine = new MusicEngine(registry);

      // Type filter: artists only
      const artistsOnly = await engine.search({
        query: 'Soren',
        types: ['artist'],
        providers: ['mock'],
      });
      assert.equal(artistsOnly.artists.length, 1);
      assert.equal(artistsOnly.tracks.length, 0);
      assert.equal(artistsOnly.albums.length, 0);

      // Pagination across MockProvider tracks (query 'e' matches many tracks)
      const page1 = await engine.search({
        query: 'a',
        types: ['track'],
        providers: ['mock'],
        limit: 5,
        page: 1,
      });
      const page2 = await engine.search({
        query: 'a',
        types: ['track'],
        providers: ['mock'],
        limit: 5,
        page: 2,
      });

      assert.equal(page1.tracks.length, 5);
      assert.equal(page1.hasMore, true);
      assert.equal(page2.tracks.length, 5);
      assert.notEqual(page1.tracks[0].id, page2.tracks[0].id);
    });

    it('supports registry enable/disable and server provider config inspection', () => {
      const settings = loadServerProviderSettings();
      assert.equal(settings.enabledProviders.archive, true);

      const { engine, registry } = createMusicEngine({
        settings: {
          ...settings,
          credentials: {}, // no API keys
        },
      });

      const providers = engine.getProviders();
      const archive = providers.find((p) => p.id === 'archive');
      const jamendo = providers.find((p) => p.id === 'jamendo');
      const mock = providers.find((p) => p.id === 'mock');

      assert.equal(archive?.configured, true);
      assert.equal(jamendo?.configured, false);
      assert.equal(jamendo?.integrationStatus, 'implemented-not-configured');
      assert.equal(mock?.isMock, true);

      registry.disable('archive');
      assert.equal(registry.isEnabled('archive'), false);
      registry.enable('archive');
      assert.equal(registry.isEnabled('archive'), true);
    });

    it('filters unrelated results and ranks exact original studio tracks above covers and remixes', async () => {
      const unrelatedArchive = normalizeTrack({
        providerId: 'archive',
        providerTrackId: 'ar-unrelated',
        title: 'Roadkill Compilation',
        artist: 'Various Artists',
        duration: 300,
        playbackType: 'direct-audio',
        availability: 'available',
      });

      const pronunciationClip = normalizeTrack({
        providerId: 'wikimedia',
        providerTrackId: 'wm-pron',
        title: 'En-au-shape up',
        artist: 'Speaker',
        duration: 2,
        playbackType: 'direct-audio',
        availability: 'available',
      });

      const kidzCover = normalizeTrack({
        providerId: 'jamendo',
        providerTrackId: 'jm-kidz',
        title: 'Shape of You',
        artist: 'KIDZ BOP Kids',
        album: 'KIDZ BOP 2021',
        duration: 215,
        artworkUrl: 'https://usercontent.jamendo.com?type=album&id=kidz&width=600',
        playbackType: 'direct-audio',
        availability: 'available',
      });

      const remixTrack = normalizeTrack({
        providerId: 'audius',
        providerTrackId: 'au-remix',
        title: 'Shape of You (Club Remix)',
        artist: 'DJ Sample',
        duration: 210,
        artworkUrl: 'https://audius.co/art.jpg',
        playbackType: 'direct-audio',
        availability: 'available',
      });

      const exactOriginal = normalizeTrack({
        providerId: 'jamendo',
        providerTrackId: 'jm-exact',
        title: 'Shape of You',
        artist: 'Ed Sheeran',
        album: '÷ (Deluxe)',
        duration: 234,
        releaseDate: '2017-01-06',
        genre: 'Pop',
        artworkUrl: 'https://usercontent.jamendo.com?type=album&id=exact&width=600',
        playbackType: 'direct-audio',
        availability: 'available',
        metadata: {
          directAudioUrl: 'https://mp3d.jamendo.com/?trackid=shape',
        },
      });

      const registry = new MusicRegistry();
      registry.register(
        createStubProvider('archive', {
          tracks: [unrelatedArchive, pronunciationClip, remixTrack],
        }),
      );
      registry.register(
        createStubProvider('jamendo', {
          tracks: [kidzCover, exactOriginal],
        }),
      );

      const engine = new MusicEngine(registry);
      const response = await engine.search({
        query: 'shape of you',
        types: ['track'],
        sort: 'relevance',
      });

      assert.equal(response.tracks[0].title, 'Shape of You');
      assert.equal(response.tracks[0].artist, 'Ed Sheeran');
      assert.equal(
        response.tracks.some((t) => t.title === 'Roadkill Compilation'),
        false,
      );
      assert.equal(
        response.tracks.some((t) => t.title === 'En-au-shape up'),
        false,
      );
      assert.ok(
        response.tracks.findIndex((t) => t.artist === 'Ed Sheeran') <
          response.tracks.findIndex((t) => t.artist === 'KIDZ BOP Kids'),
      );
    });
  });
});

