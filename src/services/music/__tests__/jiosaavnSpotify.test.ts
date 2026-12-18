import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createApiApp } from '../../../server/createApp.ts';
import {
  clearSpotifyOAuthStoresForTest,
  STATE_COOKIE_NAME,
} from '../../../server/spotifyOAuth.ts';
import { checkOfflineEligibility } from '../../offline/OfflineDownloadManager.ts';
import { validateAuthorizedDirectAudioUrl } from '../../playback/MediaUrlValidator.ts';
import {
  clearStreamVerificationCache,
  resolveBestNonYouTubePlayableTrack,
} from '../core/NonYouTubeSourceResolver.ts';
import { UNAVAILABLE_RESEARCHED_PROVIDERS } from '../core/ProviderConfig.ts';
import {
  createMusicEngine,
  JioSaavnProvider,
  SpotifyProvider,
} from '../index.ts';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function startTempServer(app: ReturnType<typeof createApiApp>): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('JioSaavn, Spotify Web API, and yt-dlp Compliance Integration', () => {
  it('excludes yt-dlp explicitly from music providers for ToS & serverless compliance', () => {
    const ytDlp = UNAVAILABLE_RESEARCHED_PROVIDERS.find((p) => p.id === 'yt-dlp');
    assert.ok(ytDlp);
    assert.equal(ytDlp.status, 'not-implemented');
  });

  describe('JioSaavnProvider & CDN Security', () => {
    it('normalizes JioSaavn tracks, selects highest-bitrate verified CDN stream, and decodes entities', async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        assert.ok(url.startsWith('https://saavn.sumit.co/api/search/songs'));
        return makeJsonResponse({
          success: true,
          data: {
            total: 1,
            results: [
              {
                id: 'jio-101',
                name: 'Kesariya &amp; Dreams',
                year: '2022',
                duration: 268,
                language: 'hindi',
                url: 'https://www.jiosaavn.com/song/kesariya/jio-101',
                copyright: 'Sony Music',
                album: { id: 'alb-9', name: 'Brahmastra' },
                artists: {
                  primary: [{ id: 'art-1', name: 'Pritam' }, { id: 'art-2', name: 'Arijit Singh' }],
                },
                image: [
                  { quality: '150x150', url: 'https://c.saavncdn.com/150.jpg' },
                  { quality: '500x500', url: 'https://c.saavncdn.com/500.jpg' },
                ],
                downloadUrl: [
                  { quality: '96kbps', url: 'https://aac.saavncdn.com/test_96.mp4' },
                  { quality: '320kbps', url: 'https://aac.saavncdn.com/test_320.mp4' },
                ],
              },
            ],
          },
        });
      };

      const provider = new JioSaavnProvider({ fetchFn: mockFetch });
      const res = await provider.searchTracks({ query: 'Kesariya', limit: 10, page: 1 });
      assert.equal(res.supported, true);
      if (!res.supported) return;

      assert.equal(res.items.length, 1);
      const track = res.items[0];
      assert.equal(track.providerId, 'jiosaavn');
      assert.equal(track.title, 'Kesariya & Dreams');
      assert.equal(track.artist, 'Pritam, Arijit Singh');
      assert.equal(track.album, 'Brahmastra');
      assert.equal(track.playbackType, 'direct-audio');
      assert.equal(track.availability, 'available');
      assert.equal(track.metadata.directAudioUrl, 'https://aac.saavncdn.com/test_320.mp4');
      assert.equal(track.metadata.audioBitrate, '320kbps');
      assert.equal(track.artworkUrl, 'https://c.saavncdn.com/500.jpg');
    });

    it('rejects private or untrusted JIOSAAVN_API_BASE_URL overrides and non-JioSaavn download hosts', async () => {
      const unsafeProvider = new JioSaavnProvider({
        baseUrl: 'http://127.0.0.1:8080/api',
      });
      assert.equal(unsafeProvider.getProviderInfo().configured, false);
      await assert.rejects(
        () => unsafeProvider.searchTracks({ query: 'test', limit: 5, page: 1 }),
        /HTTPS|not safely configured/,
      );

      assert.equal(
        validateAuthorizedDirectAudioUrl('https://evil.example.com/track.mp4', 'jiosaavn'),
        null,
      );
      assert.equal(
        validateAuthorizedDirectAudioUrl('https://aac.saavncdn.com/song.mp4', 'jiosaavn'),
        'https://aac.saavncdn.com/song.mp4',
      );
    });

    it('blocks offline caching/downloads for JioSaavn and Spotify tracks', () => {
      const jioEligibility = checkOfflineEligibility({
        id: 'jiosaavn:track:123',
        providerId: 'jiosaavn',
        playbackMethod: 'direct-audio',
        availabilityStatus: 'available',
        title: 'Track',
        artist: 'Artist',
        artistId: 'a1',
        album: 'Album',
        albumId: 'al1',
        artworkUrl: null,
        durationSec: 200,
        genre: 'Pop',
        releaseYear: 2024,
        plays: 0,
        addedAt: '2026-01-01',
        sourceUrl: null,
        streamUrl: 'https://aac.saavncdn.com/song.mp4',
        embedUrl: null,
        rights: {
          category: 'creative-commons',
          licenseId: 'CC0',
          licenseName: 'CC0',
          licenseUrl: null,
          attributionRequired: false,
          attributionText: null,
          commercialUse: true,
          derivativesAllowed: true,
          shareAlikeRequired: false,
          redistributionPermission: 'allowed',
          playbackPermission: 'direct-stream-allowed',
          verificationStatus: 'verified',
          notice: '',
        },
      });
      assert.equal(jioEligibility.eligible, false);

      const spotifyEligibility = checkOfflineEligibility({
        id: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
        providerId: 'spotify',
        playbackMethod: 'official-embed',
        availabilityStatus: 'available',
        title: 'Track',
        artist: 'Artist',
        artistId: 'a1',
        album: 'Album',
        albumId: 'al1',
        artworkUrl: null,
        durationSec: 213,
        genre: 'Pop',
        releaseYear: 1987,
        plays: 0,
        addedAt: '2026-01-01',
        sourceUrl: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
        streamUrl: null,
        embedUrl: null,
      });
      assert.equal(spotifyEligibility.eligible, false);
    });
  });

  describe('SpotifyProvider IDs, Audio Features & Playlists (No 30s Previews)', () => {
    it('returns full track metadata, IDs, ISRCs, audio features, and playlists while ignoring 30s preview_url', async () => {
      const trackId = '4cOdK2wGLETKBW3PvgPWqT';
      const playlistId = '37i9dQZF1DXcBWIGoYBM5M';

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === 'https://accounts.spotify.com/api/token') {
          return makeJsonResponse({
            access_token: 'mock-cc-token',
            expires_in: 3600,
          });
        }
        if (url.includes('/v1/search')) {
          return makeJsonResponse({
            tracks: {
              total: 1,
              next: null,
              items: [
                {
                  id: trackId,
                  name: 'Never Gonna Give You Up',
                  uri: `spotify:track:${trackId}`,
                  duration_ms: 213_573,
                  popularity: 82,
                  explicit: false,
                  preview_url: 'https://p.scdn.co/mp3-preview/30sec-clip',
                  external_ids: { isrc: 'GBARL9300135' },
                  external_urls: { spotify: `https://open.spotify.com/track/${trackId}` },
                  artists: [{ id: '0gxyHStUsqpMadRV0Di1Qt', name: 'Rick Astley' }],
                  album: {
                    id: '6eUW0wxWtzkFdaEFsTJto6',
                    name: 'Whenever You Need Somebody',
                    release_date: '1987-11-12',
                    images: [{ url: 'https://i.scdn.co/image/cover640', width: 640 }],
                  },
                },
              ],
            },
          });
        }
        if (url.includes(`/v1/audio-features/${trackId}`)) {
          return makeJsonResponse({
            id: trackId,
            tempo: 113.3,
            energy: 0.93,
            danceability: 0.72,
            valence: 0.91,
            key: 8,
            mode: 1,
          });
        }
        if (url.includes(`/v1/playlists/${playlistId}`)) {
          return makeJsonResponse({
            id: playlistId,
            name: 'Today Hits',
            description: 'Curated playlist',
            public: true,
            owner: { display_name: 'Spotify' },
            images: [{ url: 'https://i.scdn.co/image/pl300', width: 300 }],
            tracks: {
              total: 1,
              items: [
                {
                  track: {
                    id: trackId,
                    name: 'Never Gonna Give You Up',
                    uri: `spotify:track:${trackId}`,
                    duration_ms: 213_573,
                    preview_url: 'https://p.scdn.co/mp3-preview/ignored',
                    artists: [{ id: 'a1', name: 'Rick Astley' }],
                    album: { id: 'al1', name: 'Whenever You Need Somebody', images: [] },
                  },
                },
              ],
            },
          });
        }
        return makeJsonResponse({}, 404);
      };

      const provider = new SpotifyProvider({
        clientId: 'spotify-test-id',
        clientSecret: 'spotify-test-secret',
        fetchFn: mockFetch,
      });

      const searchRes = await provider.searchTracks({ query: 'Never Gonna', limit: 10, page: 1 });
      assert.equal(searchRes.supported, true);
      if (!searchRes.supported) return;

      const track = searchRes.items[0];
      assert.equal(track.providerId, 'spotify');
      assert.equal(track.providerTrackId, trackId);
      assert.equal(track.isrc, 'GBARL9300135');
      assert.equal(track.duration, 214);
      assert.equal(track.playbackType, 'official-embed');
      assert.equal(track.metadata.spotifyId, trackId);
      assert.equal(track.metadata.spotifyUri, `spotify:track:${trackId}`);
      assert.equal(track.metadata.directAudioUrl, undefined);
      assert.equal(track.metadata.audioStreamUrl, undefined);

      const features = await provider.getAudioFeatures(trackId);
      assert.equal(features.available, true);
      assert.equal(features.features?.tempo, 113.3);
      assert.equal(features.features?.energy, 0.93);

      const playlist = await provider.getPlaylist(playlistId);
      assert.ok(playlist);
      assert.equal(playlist.name, 'Today Hits');
      assert.equal(playlist.tracks.length, 1);
      assert.equal(playlist.tracks[0].providerTrackId, trackId);
    });
  });

  describe('Spotify 3P OAuth & API Server Endpoints', () => {
    it('enforces browser-bound OAuth state cookies, SameSite=None attributes, origin checks on logout, and returns Spotify playlists/features', async () => {
      clearSpotifyOAuthStoresForTest();
      process.env['APP_URL'] = 'https://melody-x.example.com';
      process.env['SPOTIFY_CLIENT_ID'] = 'test-spotify-client';
      process.env['SPOTIFY_CLIENT_SECRET'] = 'test-spotify-secret';

      const trackId = '4cOdK2wGLETKBW3PvgPWqT';
      const playlistId = '37i9dQZF1DXcBWIGoYBM5M';

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === 'https://accounts.spotify.com/api/token') {
          return makeJsonResponse({
            access_token: 'user-oauth-access-token',
            refresh_token: 'user-oauth-refresh-token',
            expires_in: 3600,
            scope: 'streaming playlist-read-private',
          });
        }
        if (url === 'https://api.spotify.com/v1/me') {
          return makeJsonResponse({
            id: 'sp-user-1',
            display_name: 'Hema',
            product: 'premium',
            country: 'IN',
          });
        }
        if (url.startsWith('https://api.spotify.com/v1/me/playlists')) {
          return makeJsonResponse({
            items: [
              {
                id: playlistId,
                name: 'My Mix',
                owner: { display_name: 'Hema' },
                tracks: { total: 5 },
                public: false,
                images: [{ url: 'https://i.scdn.co/image/mypl', width: 300 }],
              },
            ],
          });
        }
        if (url.includes(`/v1/audio-features/${trackId}`)) {
          return makeJsonResponse({}, 403);
        }
        return makeJsonResponse({}, 404);
      };

      const spotifyProvider = new SpotifyProvider({
        clientId: 'test-spotify-client',
        clientSecret: 'test-spotify-secret',
        fetchFn: mockFetch,
      });

      const app = createApiApp({
        spotifyProvider,
        oauthFetchFn: mockFetch,
        allowedOriginsOverride: new Set(['https://melody-x.example.com']),
      });

      const srv = await startTempServer(app);
      try {
        // 1. Fetch authorize URL and nonce cookie
        const urlResp = await fetch(`${srv.baseUrl}/api/auth/url`);
        assert.equal(urlResp.status, 200);
        const urlJson = (await urlResp.json()) as { url: string; callbackUrl: string };
        assert.ok(urlJson.url.startsWith('https://accounts.spotify.com/authorize?'));
        assert.equal(urlJson.callbackUrl, 'https://melody-x.example.com/auth/callback');

        const parsedAuthUrl = new URL(urlJson.url);
        const mintedState = parsedAuthUrl.searchParams.get('state')!;
        assert.ok(mintedState);
        assert.equal(
          parsedAuthUrl.searchParams.get('redirect_uri'),
          'https://melody-x.example.com/auth/callback',
        );

        const stateSetCookie = urlResp.headers.get('set-cookie') || '';
        assert.ok(stateSetCookie.includes(`${STATE_COOKIE_NAME}=`));
        assert.ok(stateSetCookie.includes('SameSite=None'));
        assert.ok(stateSetCookie.includes('Secure'));
        assert.ok(!stateSetCookie.includes('Partitioned'));

        const nonceMatch = new RegExp(`${STATE_COOKIE_NAME}=([^;]+)`).exec(stateSetCookie);
        assert.ok(nonceMatch?.[1]);

        // 2. Reject forged/missing nonce cookie on /auth/callback
        const badCb = await fetch(
          `${srv.baseUrl}/auth/callback?code=fake&state=${mintedState}`,
        );
        assert.equal(badCb.status, 400);
        const badHtml = await badCb.text();
        assert.ok(badHtml.includes('OAUTH_AUTH_ERROR'));

        // 3. Mint fresh state + complete valid callback on trailing-slash route /auth/callback/
        const urlResp2 = await fetch(`${srv.baseUrl}/api/auth/url`);
        const { url: authUrl2 } = (await urlResp2.json()) as { url: string };
        const state2 = new URL(authUrl2).searchParams.get('state')!;
        const cookie2 = urlResp2.headers.get('set-cookie')!.split(';')[0];

        const goodCb = await fetch(
          `${srv.baseUrl}/auth/callback/?code=good-code&state=${state2}`,
          { headers: { Cookie: cookie2 } },
        );
        assert.equal(goodCb.status, 200);
        const goodHtml = await goodCb.text();
        assert.ok(goodHtml.includes('OAUTH_AUTH_SUCCESS'));

        const sessionSetCookie = goodCb.headers.get('set-cookie') || '';
        const sessionCookiePair = sessionSetCookie
          .split(',')
          .find((c) => c.includes('oauth_session='))!
          .split(';')[0]
          .trim();
        assert.ok(sessionSetCookie.includes('SameSite=None'));
        assert.ok(!sessionSetCookie.includes('Partitioned'));

        // 4. Verify /api/auth/status exposes user profile cleanly without leaking accessToken
        const statusResp = await fetch(`${srv.baseUrl}/api/auth/status`, {
          headers: { Cookie: sessionCookiePair },
        });
        const statusJson = (await statusResp.json()) as {
          connected: boolean;
          user: { displayName: string; isPremium: boolean };
        };
        assert.equal(statusJson.connected, true);
        assert.equal(statusJson.user.displayName, 'Hema');
        assert.equal(statusJson.user.isPremium, true);
        assert.equal('accessToken' in statusJson, false);

        // 5. Connected playlists endpoint works cleanly
        const plResp = await fetch(`${srv.baseUrl}/api/spotify/playlists`, {
          headers: { Cookie: sessionCookiePair },
        });
        assert.equal(plResp.status, 200);
        const plJson = (await plResp.json()) as {
          playlists: Array<{ id: string; name: string }>;
        };
        assert.equal(plJson.playlists.length, 1);
        assert.equal(plJson.playlists[0].name, 'My Mix');

        // 6. Audio features 403 returns structured { available: false } instead of crashing
        const featResp = await fetch(`${srv.baseUrl}/api/spotify/features/${trackId}`, {
          headers: { Cookie: sessionCookiePair },
        });
        assert.equal(featResp.status, 200);
        const featJson = (await featResp.json()) as { available: boolean; features: null };
        assert.equal(featJson.available, false);
        assert.equal(featJson.features, null);

        // 7. POST /api/auth/logout rejects missing/wrong Origin (403) and accepts exact APP_URL origin
        const badLogout = await fetch(`${srv.baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Cookie: sessionCookiePair },
        });
        assert.equal(badLogout.status, 403);

        const goodLogout = await fetch(`${srv.baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: {
            Cookie: sessionCookiePair,
            Origin: 'https://melody-x.example.com',
          },
        });
        assert.equal(goodLogout.status, 200);

        const statusAfterLogout = await fetch(`${srv.baseUrl}/api/auth/status`, {
          headers: { Cookie: sessionCookiePair },
        });
        const afterJson = (await statusAfterLogout.json()) as { connected: boolean };
        assert.equal(afterJson.connected, false);
      } finally {
        await srv.close();
        clearSpotifyOAuthStoresForTest();
        delete process.env['APP_URL'];
        delete process.env['SPOTIFY_CLIENT_ID'];
        delete process.env['SPOTIFY_CLIENT_SECRET'];
      }
    });
  });

  describe('NonYouTubeSourceResolver with JioSaavn', () => {
    it('discovers and verifies JioSaavn tracks inside Non-YouTube-First resolution', async () => {
      clearStreamVerificationCache();
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.startsWith('https://saavn.sumit.co/api/search/songs')) {
          return makeJsonResponse({
            success: true,
            data: {
              results: [
                {
                  id: 'jio-99',
                  name: 'Golden Hour',
                  duration: 209,
                  artists: { primary: [{ id: 'a1', name: 'JVKE' }] },
                  downloadUrl: [
                    { quality: '320kbps', url: 'https://aac.saavncdn.com/golden_320.mp4' },
                  ],
                },
              ],
            },
          });
        }
        if (url === 'https://aac.saavncdn.com/golden_320.mp4' && init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: { 'Content-Type': 'audio/mp4' },
          });
        }
        return makeJsonResponse({ data: [] });
      };

      const { engine } = createMusicEngine({
        fetchFn: mockFetch,
        enableCache: false,
        settings: {
          enabledProviders: {
            archive: false,
            audius: false,
            jiosaavn: true,
            openverse: false,
            wikimedia: false,
            ccmixter: false,
            radiobrowser: false,
            jamendo: false,
            spotify: false,
            youtube: false,
            soundcloud: false,
            mock: false,
          },
          defaultTimeoutMs: 4000,
          defaultLimit: 10,
          credentials: {},
        },
      });

      const resolved = await resolveBestNonYouTubePlayableTrack({
        engine,
        title: 'Golden Hour',
        artist: 'JVKE',
        durationSec: 209,
        fetchFn: mockFetch,
      });

      assert.ok(resolved);
      assert.equal(resolved.providerId, 'jiosaavn');
      assert.equal(resolved.metadata.directAudioUrl, 'https://aac.saavncdn.com/golden_320.mp4');
    });
  });
});
