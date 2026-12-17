import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AudiusProvider,
  buildProviderRestrictedRights,
  buildUnknownRights,
  createMusicEngine,
  InternetArchiveProvider,
  JamendoProvider,
  loadServerProviderSettings,
  MusicEngine,
  MusicRegistry,
  normalizeTrack,
  OpenverseProvider,
  parseCreativeCommonsOrPdRights,
  parseRetryAfterSeconds,
  ProviderHealthMonitor,
  SearchCache,
  SoundCloudProvider,
  stripHtmlToPlainText,
  UNAVAILABLE_RESEARCHED_PROVIDERS,
  WikimediaProvider,
  YouTubeProvider,
} from '../index';
import { validateAuthorizedDirectAudioUrl } from '../../playback/MediaUrlValidator';
import { AudiusPlaybackAdapter } from '../../playback-adapters/audius/AudiusPlaybackAdapter';
import { OpenversePlaybackAdapter } from '../../playback-adapters/openverse/OpenversePlaybackAdapter';
import { WikimediaPlaybackAdapter } from '../../playback-adapters/wikimedia/WikimediaPlaybackAdapter';
import type { AdapterEvent } from '../../playback/PlaybackEvents';

function makeJsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('Phase 6 Advanced Music Provider Integrations', () => {
  describe('1. Rights, Licensing Normalization & Retry-After', () => {
    it('parses Creative Commons, CC0, Public Domain, provider-restricted, and unknown rights honestly', () => {
      const ccByNc = parseCreativeCommonsOrPdRights({
        licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
        creator: 'A. Composer',
        title: 'Nocturne',
        playbackPermission: 'direct-stream-allowed',
      });
      assert.ok(ccByNc);
      assert.equal(ccByNc.category, 'creative-commons');
      assert.equal(ccByNc.licenseId, 'CC-BY-NC-SA-4.0');
      assert.equal(ccByNc.commercialUse, false);
      assert.equal(ccByNc.derivativesAllowed, true);
      assert.equal(ccByNc.shareAlikeRequired, true);
      assert.equal(ccByNc.redistributionPermission, 'non-commercial-only');

      const cc0 = parseCreativeCommonsOrPdRights({
        licenseCode: 'cc0',
        creator: 'Public Orchestra',
        title: 'Symphony No. 5',
        playbackPermission: 'direct-stream-allowed',
      });
      assert.ok(cc0);
      assert.equal(cc0.category, 'public-domain');
      assert.equal(cc0.attributionRequired, false);
      assert.equal(cc0.redistributionPermission, 'allowed');

      // Unknown / custom strings must NOT fabricate permissive licenses
      const unparseable = parseCreativeCommonsOrPdRights({
        licenseCode: 'All Rights Reserved Custom Contract',
        playbackPermission: 'external-link-only',
      });
      assert.equal(unparseable, null);

      const unknown = buildUnknownRights({ playbackPermission: 'external-link-only' });
      assert.equal(unknown.category, 'unknown');
      assert.equal(unknown.verificationStatus, 'unknown');
      assert.equal(unknown.redistributionPermission, 'unknown');

      const restricted = buildProviderRestrictedRights({
        providerName: 'YouTube',
        playbackPermission: 'official-embed-only',
      });
      assert.equal(restricted.category, 'provider-restricted');
      assert.equal(restricted.redistributionPermission, 'prohibited');
    });

    it('strips HTML safely and parses Retry-After headers', () => {
      assert.equal(
        stripHtmlToPlainText('<a href="https://example.com">Ludwig van &amp; Friends</a>'),
        'Ludwig van & Friends',
      );
      assert.equal(parseRetryAfterSeconds('45'), 45);
      assert.equal(parseRetryAfterSeconds('invalid'), undefined);
    });
  });

  describe('2. New Modular Providers (Audius, Openverse, Wikimedia Commons)', () => {
    it('normalizes Audius tracks, albums, artists, and strictly enforces stream gating', async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        assert.ok(url.includes('app_name=UnifiedMusic'));

        if (url.includes('/v1/tracks/search')) {
          return makeJsonResponse({
            data: [
              {
                id: 'aud-free-1',
                title: 'Solar Drift',
                genre: 'Electronic',
                duration: 218,
                release_date: '2026-04-10T00:00:00Z',
                permalink: '/kestrel/solar-drift',
                is_streamable: true,
                is_stream_gated: false,
                artwork: { '480x480': 'https://creatornode.audius.co/art1.jpg' },
                user: { id: 'u1', name: 'Kestrel', handle: 'kestrel' },
              },
              {
                id: 'aud-gated-2',
                title: 'Collector Exclusive',
                genre: 'Electronic',
                duration: 195,
                permalink: '/kestrel/collector-exclusive',
                is_streamable: false,
                is_stream_gated: true,
                stream_conditions: { usdc_purchase: { price: 500 } },
                user: { id: 'u1', name: 'Kestrel', handle: 'kestrel' },
              },
            ],
          });
        }
        if (url.includes('/v1/playlists/search')) {
          return makeJsonResponse({
            data: [
              {
                id: 'pl-1',
                playlist_name: 'Drift Sessions EP',
                is_album: true,
                track_count: 5,
                permalink: '/kestrel/album/drift-sessions',
                user: { id: 'u1', name: 'Kestrel', handle: 'kestrel' },
              },
            ],
          });
        }
        if (url.includes('/v1/users/search')) {
          return makeJsonResponse({
            data: [
              {
                id: 'u1',
                name: 'Kestrel',
                handle: 'kestrel',
                bio: 'Independent synth producer',
                follower_count: 1400,
              },
            ],
          });
        }
        return makeJsonResponse({ data: null }, 404);
      };

      const provider = new AudiusProvider({ fetchFn: mockFetch });
      const tracksRes = await provider.searchTracks({ query: 'drift', limit: 10, page: 1 });
      assert.equal(tracksRes.supported, true);
      if (tracksRes.supported) {
        assert.equal(tracksRes.items.length, 2);
        const [freeTrack, gatedTrack] = tracksRes.items;
        assert.equal(freeTrack.id, 'audius:track:aud-free-1');
        assert.equal(freeTrack.playbackType, 'direct-audio');
        assert.equal(freeTrack.availability, 'available');
        assert.equal(
          freeTrack.metadata.directAudioUrl,
          'https://api.audius.co/v1/tracks/aud-free-1/stream?app_name=UnifiedMusic',
        );

        // Gated track must NEVER expose a direct audio stream URL
        assert.equal(gatedTrack.availability, 'requires-auth');
        assert.equal(gatedTrack.playbackType, 'external-link');
        assert.equal(gatedTrack.metadata.directAudioUrl, null);
        assert.equal(gatedTrack.rights?.playbackPermission, 'requires-auth');
      }

      const albumsRes = await provider.searchAlbums({ query: 'drift', limit: 5, page: 1 });
      assert.equal(albumsRes.supported, true);
      if (albumsRes.supported) {
        assert.equal(albumsRes.items[0].title, 'Drift Sessions EP');
      }

      const artistsRes = await provider.searchArtists({ query: 'kestrel', limit: 5, page: 1 });
      assert.equal(artistsRes.supported, true);
      if (artistsRes.supported) {
        assert.equal(artistsRes.items[0].name, 'Kestrel');
      }
    });

    it('normalizes Openverse Creative Commons audio, duration ms->s, and optional OAuth token caching', async () => {
      let tokenCalls = 0;
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes('/auth_tokens/token/')) {
          tokenCalls += 1;
          return makeJsonResponse({ access_token: 'ov-token', expires_in: 3600 });
        }
        if (url.includes('/v1/audio/')) {
          return makeJsonResponse({
            result_count: 1,
            page_count: 1,
            results: [
              {
                id: 'ov-uuid-123',
                title: 'Rain Over Glass',
                creator: 'Open Sound Lab',
                url: 'https://cdn.freesound.org/previews/123/rain.mp3',
                foreign_landing_url: 'https://freesound.org/s/123/',
                duration: 184_500,
                license: 'by',
                license_version: '4.0',
                license_url: 'https://creativecommons.org/licenses/by/4.0/',
                attribution: '"Rain Over Glass" by Open Sound Lab is licensed under CC BY 4.0.',
                genres: ['Ambient'],
              },
            ],
          });
        }
        return makeJsonResponse({}, 404);
      };

      const provider = new OpenverseProvider({
        clientId: 'ov-id',
        clientSecret: 'ov-secret',
        fetchFn: mockFetch,
      });

      const res1 = await provider.searchTracks({ query: 'rain', limit: 10, page: 1 });
      const res2 = await provider.searchTracks({ query: 'glass', limit: 10, page: 1 });
      assert.equal(tokenCalls, 1, 'Openverse OAuth token should be cached');
      assert.equal(res1.supported, true);
      assert.equal(res2.supported, true);

      if (res1.supported) {
        const track = res1.items[0];
        assert.equal(track.id, 'openverse:track:ov-uuid-123');
        assert.equal(track.duration, 185);
        assert.equal(track.rights?.category, 'creative-commons');
        assert.equal(track.rights?.licenseId, 'CC-BY-4.0');
        assert.equal(track.rights?.verificationStatus, 'verified');
      }

      const albumUnsupported = await provider.searchAlbums();
      assert.equal(albumUnsupported.supported, false);
    });

    it('normalizes Wikimedia Commons audio files, strips extmetadata HTML, and filters non-audio MIME types', async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        assert.ok(url.includes('commons.wikimedia.org/w/api.php'));
        return makeJsonResponse({
          query: {
            searchinfo: { totalhits: 2 },
            pages: {
              '101': {
                pageid: 101,
                title: 'File:Beethoven_Moonlight_Sonata.ogg',
                imageinfo: [
                  {
                    url: 'https://upload.wikimedia.org/wikipedia/commons/a/a1/Beethoven_Moonlight_Sonata.ogg',
                    descriptionurl:
                      'https://commons.wikimedia.org/wiki/File:Beethoven_Moonlight_Sonata.ogg',
                    mime: 'application/ogg',
                    duration: 325.2,
                    extmetadata: {
                      ObjectName: { value: 'Moonlight Sonata (1st Mov.)' },
                      Artist: { value: '<a href="https://en.wikipedia.org/wiki/Beethoven">Ludwig van Beethoven</a>' },
                      LicenseShortName: { value: 'Public domain' },
                      LicenseUrl: { value: 'https://creativecommons.org/publicdomain/mark/1.0/' },
                    },
                  },
                ],
              },
              '102': {
                pageid: 102,
                title: 'File:Sheet_Music.png',
                imageinfo: [
                  {
                    url: 'https://upload.wikimedia.org/wikipedia/commons/b/b2/Sheet_Music.png',
                    mime: 'image/png',
                  },
                ],
              },
            },
          },
        });
      };

      const provider = new WikimediaProvider({ fetchFn: mockFetch });
      const res = await provider.searchTracks({ query: 'beethoven', limit: 10, page: 1 });
      assert.equal(res.supported, true);
      if (res.supported) {
        assert.equal(res.items.length, 1, 'Non-audio image/png entries must be excluded');
        const track = res.items[0];
        assert.equal(track.id, 'wikimedia:track:101');
        assert.equal(track.artist, 'Ludwig van Beethoven');
        assert.equal(track.duration, 325);
        assert.equal(track.rights?.category, 'public-domain');
        assert.equal(track.playbackType, 'direct-audio');
      }
    });
  });

  describe('3. Health Monitoring, TTL Search Cache, Sorting & Rate-Limit Cooldown', () => {
    it('tracks latency, failures, and enforces rate-limit cooldown in MusicEngine', async () => {
      let fetchCalls = 0;
      const rateLimitedAudius = new AudiusProvider({
        fetchFn: async () => {
          fetchCalls += 1;
          return new Response('Too Many Requests', {
            status: 429,
            headers: { 'Retry-After': '120' },
          });
        },
      });

      const monitor = new ProviderHealthMonitor();
      const registry = new MusicRegistry();
      registry.register(rateLimitedAudius);
      const engine = new MusicEngine(registry, {
        healthMonitor: monitor,
        enableCache: false,
      });

      const first = await engine.search({ query: 'ambient', types: ['track'] });
      assert.equal(first.providerStatuses[0].status, 'rate-limited');
      assert.equal(fetchCalls, 1);

      const snapshot = engine.getProviderHealth()[0];
      assert.equal(snapshot.availabilityStatus, 'rate-limited');
      assert.ok(snapshot.rateLimitedUntil);

      // Second search during cooldown should short-circuit without hitting upstream API again
      const second = await engine.search({ query: 'jazz', types: ['track'] });
      assert.equal(second.providerStatuses[0].status, 'rate-limited');
      assert.equal(fetchCalls, 1, 'Rate-limited provider must respect cooldown window');
    });

    it('serves identical queries from TTL SearchCache and sorts merged results cleanly', async () => {
      let upstreamCalls = 0;
      const audius = new AudiusProvider({
        fetchFn: async () => {
          upstreamCalls += 1;
          return makeJsonResponse({
            data: [
              {
                id: 't-z',
                title: 'Zeta Pulse',
                duration: 300,
                release_date: '2024-01-01',
                user: { id: '1', name: 'Artist A' },
              },
              {
                id: 't-a',
                title: 'Alpha Wave',
                duration: 120,
                release_date: '2026-06-01',
                user: { id: '2', name: 'Artist B' },
              },
            ],
          });
        },
      });

      const registry = new MusicRegistry();
      registry.register(audius);
      const engine = new MusicEngine(registry, { cacheTtlMs: 30_000 });

      const sortedByTitle = await engine.search({
        query: 'wave',
        types: ['track'],
        sort: 'title',
      });
      assert.equal(sortedByTitle.fromCache, false);
      assert.equal(sortedByTitle.tracks[0].title, 'Alpha Wave');
      assert.equal(sortedByTitle.tracks[1].title, 'Zeta Pulse');
      assert.equal(upstreamCalls, 1);

      // Identical search hits TTL cache
      const cached = await engine.search({
        query: 'wave',
        types: ['track'],
        sort: 'title',
      });
      assert.equal(cached.fromCache, true);
      assert.equal(upstreamCalls, 1);

      // Duration descending sort
      const longestFirst = await engine.search({
        query: 'wave',
        types: ['track'],
        sort: 'duration-desc',
      });
      assert.equal(longestFirst.tracks[0].duration, 300);
      assert.equal(longestFirst.tracks[1].duration, 120);

      // Newest first sort
      const newestFirst = await engine.search({
        query: 'wave',
        types: ['track'],
        sort: 'newest',
      });
      assert.equal(newestFirst.tracks[0].title, 'Alpha Wave');

      // Direct cache eviction sanity check
      const smallCache = new SearchCache({ ttlMs: 10_000, maxEntries: 10 });
      smallCache.set('k1', sortedByTitle);
      assert.equal(smallCache.size(), 1);
      smallCache.clear();
      assert.equal(smallCache.size(), 0);
    });
  });

  describe('4. Playback Allowlists, Adapters & Engine Registration', () => {
    it('enforces strict domain allowlists and blocks SSRF/local addresses for Phase 6 providers', () => {
      assert.equal(
        validateAuthorizedDirectAudioUrl(
          'https://api.audius.co/v1/tracks/abc/stream?app_name=UnifiedMusic',
          'audius',
        ),
        'https://api.audius.co/v1/tracks/abc/stream?app_name=UnifiedMusic',
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl('https://evil.example.com/stream.mp3', 'audius'),
        null,
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl('http://127.0.0.1:8080/audio.mp3', 'openverse'),
        null,
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl('http://169.254.169.254/latest/meta-data', 'wikimedia'),
        null,
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl(
          'https://upload.wikimedia.org/wikipedia/commons/a/a1/Sample.ogg',
          'wikimedia',
        ),
        'https://upload.wikimedia.org/wikipedia/commons/a/a1/Sample.ogg',
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl(
          'https://cdn.freesound.org/previews/1/sample.mp3',
          'openverse',
        ),
        'https://cdn.freesound.org/previews/1/sample.mp3',
      );
    });

    it('wires Audius, Openverse, and Wikimedia playback adapters and blocks gated Audius playback', async () => {
      const audiusAdapter = new AudiusPlaybackAdapter({
        resolveTrack: async () =>
          normalizeTrack({
            providerId: 'audius',
            providerTrackId: 'gated-1',
            title: 'Gated Track',
            artist: 'Artist',
            sourceUrl: 'https://audius.co/artist/gated',
            playbackType: 'external-link',
            availability: 'requires-auth',
          }),
      });

      const events: AdapterEvent[] = [];
      audiusAdapter.subscribe((e) => events.push(e));
      await audiusAdapter.load(
        {
          id: 'audius:track:gated-1',
          providerId: 'audius',
          providerTrackId: 'gated-1',
          title: 'Gated Track',
          artist: 'Artist',
          artistId: 'a1',
          album: 'Single',
          albumId: 'al1',
          artworkUrl: null,
          durationSec: 180,
          playbackMethod: 'direct-audio',
          sourceUrl: 'https://audius.co/artist/gated',
          availabilityStatus: 'available',
          genre: 'Electronic',
          releaseYear: 2026,
          plays: 0,
          addedAt: '2026-01-01',
        },
        { autoPlay: true, volume: 0.8, isMuted: false },
      );

      const errEvent = events.find((e) => e.type === 'error');
      assert.ok(errEvent && errEvent.type === 'error');
      assert.equal(errEvent.error.code, 'UNAVAILABLE_TRACK');

      const openverseAdapter = new OpenversePlaybackAdapter();
      const wikimediaAdapter = new WikimediaPlaybackAdapter();
      assert.equal(openverseAdapter.id, 'openverse-playback');
      assert.equal(wikimediaAdapter.id, 'wikimedia-playback');
    });

    it('registers all 8 providers in createMusicEngine and documents unavailable platforms', () => {
      const settings = loadServerProviderSettings();
      const { engine } = createMusicEngine({ settings });
      const ids = engine.getProviders().map((p) => p.id);
      for (const expected of [
        'archive',
        'audius',
        'openverse',
        'wikimedia',
        'jamendo',
        'youtube',
        'soundcloud',
        'mock',
      ] as const) {
        assert.ok(ids.includes(expected), `Missing registered provider: ${expected}`);
      }

      const unavailableIds = UNAVAILABLE_RESEARCHED_PROVIDERS.map((p) => p.id);
      assert.ok(unavailableIds.includes('bandcamp'));
      assert.ok(unavailableIds.includes('fma'));
      assert.ok(unavailableIds.includes('musopen'));

      // Verify existing providers also attach Phase 6 licensing metadata
      assert.ok(new InternetArchiveProvider().getProviderInfo().licensingSummary);
      assert.ok(new JamendoProvider().getProviderInfo().licensingSummary);
      assert.ok(new YouTubeProvider().getProviderInfo().licensingSummary);
      assert.ok(new SoundCloudProvider().getProviderInfo().licensingSummary);
    });
  });

  describe('5. Phase 6 SQL Migration & RLS Verification', () => {
    it('enforces RLS and excludes private API credentials from Phase 6 database tables', () => {
      const migrationPath = path.resolve(
        process.cwd(),
        'supabase/migrations/20261215000300_phase6_providers_and_rights.sql',
      );
      const sql = fs.readFileSync(migrationPath, 'utf8');
      assert.ok(sql.includes('create table if not exists public.provider_preferences'));
      assert.ok(sql.includes('create table if not exists public.track_rights_metadata'));
      assert.ok(sql.includes('alter table public.provider_preferences enable row level security'));
      assert.ok(sql.includes('alter table public.track_rights_metadata enable row level security'));
      assert.ok(sql.includes('auth.uid() = user_id'));
      assert.ok(!/client_secret|api_key|access_token/i.test(sql));
    });
  });
});
