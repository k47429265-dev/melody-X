import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildGoogleAuthorizeUrl,
  clearGoogleOAuthStoresForTest,
  consumeGoogleOAuthState,
  createGoogleOAuthState,
  GOOGLE_YOUTUBE_SCOPES,
} from '../../../server/googleOAuth.ts';
import { createApiApp } from '../../../server/createApp.ts';
import crypto from 'node:crypto';
import {
  buildSpotifyAuthorizeUrl,
  clearSpotifyOAuthStoresForTest,
  SPOTIFY_IMPORT_SCOPES,
  SPOTIFY_SCOPES,
} from '../../../server/spotifyOAuth.ts';
import {
  createPkcePair,
  decryptOAuthToken,
  encryptOAuthToken,
} from '../../../server/tokenCrypto.ts';
import { normalizeVercelRequestUrl } from '../../../server/vercelHandler.ts';
import { normalizeTrack } from '../../music/core/MusicNormalizer.ts';
import { MusicEngine } from '../../music/core/MusicEngine.ts';
import { MusicRegistry } from '../../music/core/MusicRegistry.ts';
import { SpotifyProvider } from '../../music/providers/spotify/SpotifyProvider.ts';
import {
  fetchUserYouTubePlaylistsPage,
  fetchYouTubePlaylistItemsPage,
  parseYouTubeMusicTitleAndArtist,
} from '../../music/providers/youtube/YouTubePlaylistClient.ts';
import {
  matchImportedTrack,
  scoreImportCandidateMatch,
} from '../TrackMatchingEngine.ts';

async function startTestServer(app: import('express').Express) {
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind test server');
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function makeMockTrack(overrides: Partial<Parameters<typeof normalizeTrack>[0]> & {
  providerId: Parameters<typeof normalizeTrack>[0]['providerId'];
  providerTrackId: string;
  title: string;
  artist: string;
}) {
  return normalizeTrack({
    duration: 210,
    album: 'Studio Album',
    playbackType: 'direct-audio',
    availability: 'available',
    sourceUrl: 'https://example.com/track',
    ...overrides,
  });
}

describe('Playlist Import System', () => {
  describe('Spotify OAuth minimum import scopes & pagination', () => {
    it('supports minimum read-only scopes when purpose=import while preserving full scopes', () => {
      const importUrl = new URL(buildSpotifyAuthorizeUrl('cid', 'state1', 'import'));
      assert.equal(importUrl.searchParams.get('scope'), SPOTIFY_IMPORT_SCOPES);
      assert.ok(!importUrl.searchParams.get('scope')?.includes('streaming'));

      const fullUrl = new URL(buildSpotifyAuthorizeUrl('cid', 'state2', 'full'));
      assert.equal(fullUrl.searchParams.get('scope'), SPOTIFY_SCOPES);
      assert.ok(fullUrl.searchParams.get('scope')?.includes('streaming'));
    });

    it('paginates getUserPlaylists across multiple pages via raw.next', async () => {
      const calls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        calls.push(url);
        const offset = new URL(url).searchParams.get('offset') ?? '0';
        if (offset === '0') {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: '1111111111111111111111',
                  name: 'Page One Mix',
                  description: 'First',
                  images: [],
                  owner: { display_name: 'Alice' },
                  tracks: { total: 12 },
                  public: false,
                  uri: 'spotify:playlist:1111111111111111111111',
                },
              ],
              next: 'https://api.spotify.com/v1/me/playlists?offset=1&limit=1',
              total: 2,
              limit: 1,
              offset: 0,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '2222222222222222222222',
                name: 'Page Two Mix',
                description: 'Second',
                images: [],
                owner: { display_name: 'Alice' },
                tracks: { total: 5 },
                public: true,
                uri: 'spotify:playlist:2222222222222222222222',
              },
            ],
            next: null,
            total: 2,
            limit: 1,
            offset: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      const provider = new SpotifyProvider({
        clientId: 'cid',
        clientSecret: 'csec',
        fetchFn: mockFetch,
      });
      const playlists = await provider.getUserPlaylists('user-token', 1, undefined, {
        fetchAll: true,
      });
      assert.equal(playlists.length, 2);
      assert.equal(playlists[0].name, 'Page One Mix');
      assert.equal(playlists[0].isPublic, false);
      assert.equal(playlists[1].name, 'Page Two Mix');
      assert.equal(calls.length, 2);
    });

    it('paginates getPlaylistTracksPage and reports skipped unavailable items', async () => {
      const mockFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                track: {
                  id: '3333333333333333333333',
                  name: 'Midnight Runner',
                  artists: [{ id: 'a1', name: 'Nova' }],
                  album: {
                    id: 'alb1',
                    name: 'Neon Nights',
                    images: [{ url: 'https://i.scdn.co/image/cover.jpg', width: 640 }],
                    release_date: '2024-03-01',
                  },
                  duration_ms: 205000,
                  external_ids: { isrc: 'USRC17607839' },
                },
              },
              { track: null },
            ],
            total: 150,
            offset: 0,
            limit: 100,
            next: 'https://api.spotify.com/v1/playlists/x/tracks?offset=100',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );

      const provider = new SpotifyProvider({
        clientId: 'cid',
        clientSecret: 'csec',
        fetchFn: mockFetch,
      });
      const page = await provider.getPlaylistTracksPage('4444444444444444444444', {
        accessToken: 'user-token',
        offset: 0,
        limit: 100,
      });
      assert.equal(page.items.length, 1);
      assert.equal(page.items[0].isrc, 'USRC17607839');
      assert.equal(page.items[0].durationSec, 205);
      assert.equal(page.skippedUnavailableCount, 1);
      assert.equal(page.hasMore, true);
      assert.equal(page.nextOffset, 2);
    });
  });

  describe('Google OAuth & YouTube Data API v3 playlist client', () => {
    it('enforces single-use CSRF state + nonce validation and youtube.readonly scope', () => {
      clearGoogleOAuthStoresForTest();
      const { state, nonce } = createGoogleOAuthState();
      const authUrl = new URL(buildGoogleAuthorizeUrl('google-cid', state));
      assert.equal(authUrl.searchParams.get('scope'), GOOGLE_YOUTUBE_SCOPES);
      assert.equal(authUrl.searchParams.get('access_type'), 'offline');

      assert.equal(consumeGoogleOAuthState(state, 'wrong-nonce'), false);
      const fresh = createGoogleOAuthState();
      assert.equal(consumeGoogleOAuthState(fresh.state, fresh.nonce), true);
      assert.equal(consumeGoogleOAuthState(fresh.state, fresh.nonce), false);
    });

    it('parses YouTube music titles and Topic channel names cleanly', () => {
      const p1 = parseYouTubeMusicTitleAndArtist(
        'Daft Punk - One More Time (Official Video)',
        'Daft Punk Official',
      );
      assert.equal(p1.artist, 'Daft Punk');
      assert.equal(p1.title, 'One More Time');

      const p2 = parseYouTubeMusicTitleAndArtist('Starlight', 'Muse - Topic');
      assert.equal(p2.artist, 'Muse');
      assert.equal(p2.title, 'Starlight');
    });

    it('fetches paginated YouTube playlists and playlist items with durations and unavailable reporting', async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes('/playlists?')) {
          return new Response(
            JSON.stringify({
              nextPageToken: 'NEXT_PL',
              pageInfo: { totalResults: 2 },
              items: [
                {
                  id: 'PL1234567890abcdef',
                  snippet: {
                    title: 'Road Trip',
                    description: 'Favorites',
                    channelTitle: 'Hemachandiran',
                    thumbnails: { high: { url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' } },
                  },
                  contentDetails: { itemCount: 2 },
                  status: { privacyStatus: 'private' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/playlistItems?')) {
          return new Response(
            JSON.stringify({
              pageInfo: { totalResults: 2 },
              items: [
                {
                  snippet: {
                    title: 'Coldplay - Yellow (Official Video)',
                    videoOwnerChannelTitle: 'Coldplay',
                    thumbnails: { high: { url: 'https://i.ytimg.com/vi/y123456789/hqdefault.jpg' } },
                  },
                  contentDetails: { videoId: 'y123456789' },
                  status: { privacyStatus: 'public' },
                },
                {
                  snippet: {
                    title: 'Private video',
                    videoOwnerChannelTitle: 'Private',
                  },
                  contentDetails: { videoId: 'p123456789' },
                  status: { privacyStatus: 'private' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/videos?')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'y123456789',
                  contentDetails: { duration: 'PT4M26S' },
                  status: { privacyStatus: 'public', uploadStatus: 'processed' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      };

      const plPage = await fetchUserYouTubePlaylistsPage({
        accessToken: 'yt-token',
        fetchFn: mockFetch,
      });
      assert.equal(plPage.playlists.length, 1);
      assert.equal(plPage.nextPageToken, 'NEXT_PL');
      assert.equal(plPage.playlists[0].privacyStatus, 'private');

      const itemsPage = await fetchYouTubePlaylistItemsPage({
        accessToken: 'yt-token',
        playlistId: 'PL1234567890abcdef',
        fetchFn: mockFetch,
      });
      assert.equal(itemsPage.items.length, 2);
      assert.equal(itemsPage.unavailableCount, 1);
      assert.equal(itemsPage.items[0].artist, 'Coldplay');
      assert.equal(itemsPage.items[0].title, 'Yellow');
      assert.equal(itemsPage.items[0].durationSec, 266);
      assert.equal(itemsPage.items[1].availability, 'unavailable');
    });
  });

  describe('TrackMatchingEngine', () => {
    it('matches exact ISRC with confidence 1.0 and rejects mismatched ISRC', () => {
      const target = {
        source: 'spotify' as const,
        sourceTrackId: 'sp1',
        position: 0,
        title: 'Midnight City',
        artist: 'M83',
        album: 'Hurry Up',
        durationSec: 243,
        isrc: 'FRZ111100462',
      };
      const exactCand = makeMockTrack({
        providerId: 'jiosaavn',
        providerTrackId: 'js1',
        title: 'Midnight City',
        artist: 'M83',
        isrc: 'FRZ111100462',
      });
      const mismatchCand = makeMockTrack({
        providerId: 'jiosaavn',
        providerTrackId: 'js2',
        title: 'Midnight City',
        artist: 'M83',
        isrc: 'USRC17607839',
      });

      assert.equal(scoreImportCandidateMatch(target, exactCand).status, 'matched');
      assert.equal(scoreImportCandidateMatch(target, exactCand).confidence, 1.0);
      assert.equal(scoreImportCandidateMatch(target, mismatchCand).status, 'unmatched');
    });

    it('rejects wrong artist, live vs studio variant mismatch, and Spotify metadata candidates', () => {
      const target = {
        source: 'spotify' as const,
        sourceTrackId: 'sp2',
        position: 1,
        title: 'Yellow',
        artist: 'Coldplay',
        album: 'Parachutes',
        durationSec: 266,
      };
      const wrongArtist = makeMockTrack({
        providerId: 'audius',
        providerTrackId: 'au1',
        title: 'Yellow',
        artist: 'Random Cover Band',
        duration: 266,
      });
      const liveVariant = makeMockTrack({
        providerId: 'audius',
        providerTrackId: 'au2',
        title: 'Yellow (Live at Wembley)',
        artist: 'Coldplay',
        duration: 268,
      });
      const spotifyCand = makeMockTrack({
        providerId: 'spotify',
        providerTrackId: 'sp2',
        title: 'Yellow',
        artist: 'Coldplay',
        duration: 266,
      });

      assert.equal(scoreImportCandidateMatch(target, wrongArtist).status, 'unmatched');
      assert.notEqual(scoreImportCandidateMatch(target, liveVariant).status, 'matched');
      assert.equal(scoreImportCandidateMatch(target, spotifyCand).status, 'unmatched');
    });

    it('prefers authorized non-YouTube matches and falls back to YouTube only when needed', async () => {
      const registry = new MusicRegistry();
      const nonYtTrack = makeMockTrack({
        providerId: 'jiosaavn',
        providerTrackId: 'js-hit',
        title: 'Sapphire',
        artist: 'Ed Sheeran',
        duration: 205,
      });
      const ytTrack = makeMockTrack({
        providerId: 'youtube',
        providerTrackId: 'yt-hit',
        title: 'Rare Demo Song',
        artist: 'Indie Artist',
        duration: 190,
        playbackType: 'official-embed',
      });

      registry.register(
        {
          id: 'jiosaavn',
          getCapabilities: () => ({
            searchTracks: true,
            searchAlbums: false,
            searchArtists: false,
            getTrack: false,
            getAlbum: false,
            getArtist: false,
            pagination: false,
            directAudioMetadata: true,
            officialEmbed: false,
          }),
          getProviderInfo: () => ({
            id: 'jiosaavn',
            displayName: 'JioSaavn',
            description: '',
            officialDocsUrl: '',
            integrationStatus: 'configured-and-tested',
            lifecycleStatus: 'configured',
            licensingSummary: '',
            attributionPolicy: '',
            rateLimitSummary: '',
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
              getTrack: false,
              getAlbum: false,
              getArtist: false,
              pagination: false,
              directAudioMetadata: true,
              officialEmbed: false,
            },
          }),
          searchTracks: async ({ query }) => ({
            supported: true,
            items: query.toLowerCase().includes('sapphire') ? [nonYtTrack] : [],
          }),
          searchAlbums: async () => ({ supported: false, reason: 'Unsupported' }),
          searchArtists: async () => ({ supported: false, reason: 'Unsupported' }),
          getTrack: async () => ({ supported: false, reason: 'Unsupported' }),
          getAlbum: async () => ({ supported: false, reason: 'Unsupported' }),
          getArtist: async () => ({ supported: false, reason: 'Unsupported' }),
        },
        true,
      );
      registry.register(
        {
          id: 'youtube',
          getCapabilities: () => ({
            searchTracks: true,
            searchAlbums: false,
            searchArtists: false,
            getTrack: false,
            getAlbum: false,
            getArtist: false,
            pagination: false,
            directAudioMetadata: false,
            officialEmbed: true,
          }),
          getProviderInfo: () => ({
            id: 'youtube',
            displayName: 'YouTube',
            description: '',
            officialDocsUrl: '',
            integrationStatus: 'configured-and-tested',
            lifecycleStatus: 'configured',
            licensingSummary: '',
            attributionPolicy: '',
            rateLimitSummary: '',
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
              getTrack: false,
              getAlbum: false,
              getArtist: false,
              pagination: false,
              directAudioMetadata: false,
              officialEmbed: true,
            },
          }),
          searchTracks: async ({ query }) => ({
            supported: true,
            items: query.toLowerCase().includes('rare demo') ? [ytTrack] : [],
          }),
          searchAlbums: async () => ({ supported: false, reason: 'Unsupported' }),
          searchArtists: async () => ({ supported: false, reason: 'Unsupported' }),
          getTrack: async () => ({ supported: false, reason: 'Unsupported' }),
          getAlbum: async () => ({ supported: false, reason: 'Unsupported' }),
          getArtist: async () => ({ supported: false, reason: 'Unsupported' }),
        },
        true,
      );

      const engine = new MusicEngine(registry, { defaultTimeoutMs: 3000 });

      const directMatch = await matchImportedTrack({
        engine,
        track: {
          source: 'spotify',
          sourceTrackId: 's1',
          position: 0,
          title: 'Sapphire',
          artist: 'Ed Sheeran',
          durationSec: 205,
        },
      });
      assert.equal(directMatch.status, 'matched');
      assert.equal(directMatch.matchedTrack?.providerId, 'jiosaavn');

      const ytFallbackMatch = await matchImportedTrack({
        engine,
        track: {
          source: 'spotify',
          sourceTrackId: 's2',
          position: 1,
          title: 'Rare Demo Song',
          artist: 'Indie Artist',
          durationSec: 190,
        },
      });
      assert.equal(ytFallbackMatch.status, 'matched');
      assert.equal(ytFallbackMatch.matchedTrack?.providerId, 'youtube');
    });
  });

  describe('Express backend routes & security controls', () => {
    it('completes Google OAuth callback, enforces Origin on logout, and validates /api/import/match batch size', async () => {
      const prevEnv = {
        APP_URL: process.env.APP_URL,
        GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
      };
      process.env.APP_URL = 'https://melody-x.example.com';
      process.env.GOOGLE_CLIENT_ID = 'google-test-id';
      process.env.GOOGLE_CLIENT_SECRET = 'google-test-secret';
      clearGoogleOAuthStoresForTest();
      clearSpotifyOAuthStoresForTest();

      let capturedTokenBody = '';
      let capturedRevokeBody = '';

      const mockOAuthFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('oauth2.googleapis.com/token')) {
          capturedTokenBody = String(init?.body ?? '');
          return new Response(
            JSON.stringify({
              access_token: 'mock-google-access',
              refresh_token: 'mock-google-refresh',
              expires_in: 3600,
              scope: GOOGLE_YOUTUBE_SCOPES,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC123',
                  snippet: { title: 'Test Listener', customUrl: '@testlistener' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('oauth2.googleapis.com/revoke')) {
          capturedRevokeBody = String(init?.body ?? '');
          return new Response('', { status: 200 });
        }
        return new Response('{}', { status: 404 });
      };

      const app = createApiApp({ oauthFetchFn: mockOAuthFetch });
      const srv = await startTestServer(app);

      try {
        // 1. Mint Google auth URL & state cookie
        const urlResp = await fetch(`${srv.baseUrl}/api/auth/google/url`);
        assert.equal(urlResp.status, 200);
        const urlJson = (await urlResp.json()) as { url: string; callbackUrl: string };
        assert.equal(
          urlJson.callbackUrl,
          'https://melody-x.example.com/auth/google/callback',
        );
        const parsedAuthUrl = new URL(urlJson.url);
        assert.equal(parsedAuthUrl.searchParams.get('code_challenge_method'), 'S256');
        assert.ok((parsedAuthUrl.searchParams.get('code_challenge') || '').length >= 43);
        const stateCookie = (urlResp.headers.get('set-cookie') || '').split(';')[0];
        const mintedState = parsedAuthUrl.searchParams.get('state')!;
        assert.ok(stateCookie.startsWith('google_oauth_state_nonce='));

        // 2. Reject forged callback without nonce cookie
        const badCb = await fetch(
          `${srv.baseUrl}/auth/google/callback?code=bad&state=${mintedState}`,
        );
        assert.equal(badCb.status, 400);

        // 3. Complete valid callback on trailing-slash route
        const urlResp2 = await fetch(`${srv.baseUrl}/api/auth/google/url`);
        const urlJson2 = (await urlResp2.json()) as { url: string };
        const stateCookie2 = (urlResp2.headers.get('set-cookie') || '').split(';')[0];
        const state2 = new URL(urlJson2.url).searchParams.get('state')!;

        const goodCb = await fetch(
          `${srv.baseUrl}/auth/google/callback/?code=good-code&state=${state2}`,
          { headers: { Cookie: stateCookie2 } },
        );
        assert.equal(goodCb.status, 200);
        assert.ok(capturedTokenBody.includes('code_verifier='));
        const goodHtml = await goodCb.text();
        assert.ok(goodHtml.includes('GOOGLE_OAUTH_AUTH_SUCCESS'));
        assert.ok(goodHtml.includes('window.location.origin'));
        const sessionCookie = (goodCb.headers.get('set-cookie') || '')
          .split(',')
          .map((c) => c.trim())
          .find((c) => c.startsWith('google_oauth_session='))!
          .split(';')[0];
        assert.ok(sessionCookie);

        // 3b. Status exposes granted scopes but never raw tokens
        const statusResp = await fetch(`${srv.baseUrl}/api/auth/google/status`, {
          headers: { Cookie: sessionCookie },
        });
        assert.equal(statusResp.status, 200);
        const statusJson = (await statusResp.json()) as Record<string, unknown>;
        assert.equal(statusJson.connected, true);
        assert.deepEqual(statusJson.scopes, [GOOGLE_YOUTUBE_SCOPES]);
        assert.ok(!('accessToken' in statusJson));
        assert.ok(!('refreshToken' in statusJson));

        // 4. Logout rejects missing Origin header
        const badLogout = await fetch(`${srv.baseUrl}/api/auth/google/logout`, {
          method: 'POST',
          headers: { Cookie: sessionCookie },
        });
        assert.equal(badLogout.status, 403);

        // 5. Logout succeeds with matching Origin and revokes decrypted refresh token
        const goodLogout = await fetch(`${srv.baseUrl}/api/auth/google/logout`, {
          method: 'POST',
          headers: {
            Cookie: sessionCookie,
            Origin: 'https://melody-x.example.com',
          },
        });
        assert.equal(goodLogout.status, 200);
        assert.ok(capturedRevokeBody.includes('token=mock-google-refresh'));

        // 6. Reject oversized batch on /api/import/match
        const tooMany = await fetch(`${srv.baseUrl}/api/import/match`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tracks: Array.from({ length: 7 }, (_, i) => ({
              source: 'spotify',
              sourceTrackId: `t${i}`,
              position: i,
              title: `Song ${i}`,
              artist: 'Artist',
            })),
          }),
        });
        assert.equal(tooMany.status, 400);
      } finally {
        srv.server.close();
        process.env.APP_URL = prevEnv.APP_URL;
        process.env.GOOGLE_CLIENT_ID = prevEnv.GOOGLE_CLIENT_ID;
        process.env.GOOGLE_CLIENT_SECRET = prevEnv.GOOGLE_CLIENT_SECRET;
      }
    });
  });

  describe('Vercel routing, Supabase migration RLS, and UI hygiene', () => {
    it('routes /auth/google/callback cleanly in vercel.json and vercelHandler.ts', () => {
      const vercelJson = JSON.parse(
        fs.readFileSync(path.resolve('vercel.json'), 'utf8'),
      ) as { rewrites: Array<{ source: string; destination: string }> };
      assert.ok(
        vercelJson.rewrites.some(
          (r) => r.source.includes('/auth/google/callback') && r.destination === '/api',
        ),
      );
      assert.equal(
        normalizeVercelRequestUrl({
          url: '/auth/google/callback?code=abc&state=xyz',
          headers: {},
        } as unknown as http.IncomingMessage),
        '/auth/google/callback?code=abc&state=xyz',
      );
      assert.equal(
        normalizeVercelRequestUrl({
          url: '/auth/google/callback/?code=abc',
          headers: {},
        } as unknown as http.IncomingMessage),
        '/auth/google/callback/?code=abc',
      );
    });

    it('migration enforces duplicate prevention, owner-only RLS, and locked oauth_provider_tokens', () => {
      const sql = fs.readFileSync(
        path.resolve('supabase/migrations/20261220000100_playlist_import_system.sql'),
        'utf8',
      );
      assert.ok(sql.includes('playlists_user_source_unique_idx'));
      assert.ok(sql.includes('imported_playlist_tracks'));
      assert.ok(sql.includes('ALTER TABLE public.imported_playlist_tracks ENABLE ROW LEVEL SECURITY'));
      assert.ok(sql.includes('auth.uid() = user_id'));
      assert.ok(sql.includes('ALTER TABLE public.oauth_provider_tokens ENABLE ROW LEVEL SECURITY'));
      assert.ok(sql.includes('REVOKE ALL ON TABLE public.oauth_provider_tokens FROM anon, authenticated'));
    });

    it('keeps Import UI and PlaylistDetailScreen free of internal provider badge helpers', () => {
      for (const relPath of [
        'src/features/import/ImportPlaylistsSection.tsx',
        'src/screens/LibraryScreen.tsx',
        'src/screens/PlaylistDetailScreen.tsx',
      ]) {
        const content = fs.readFileSync(path.resolve(relPath), 'utf8');
        assert.ok(!content.includes('ProviderBadge'), `${relPath} must not reference ProviderBadge`);
        assert.ok(!content.includes('formatProviderLabel'), `${relPath} must not reference formatProviderLabel`);
        assert.ok(!content.includes('getMusicProviderLabel'), `${relPath} must not reference getMusicProviderLabel`);
      }
      const importUi = fs.readFileSync(
        path.resolve('src/features/import/ImportPlaylistsSection.tsx'),
        'utf8',
      );
      assert.ok(
        importUi.includes('event.source !== popupRef.current'),
        'ImportPlaylistsSection must verify event.source === popupRef.current',
      );
    });

    it('encrypts OAuth refresh tokens with AES-256-GCM and generates valid S256 PKCE pairs', () => {
      const secret = 'refresh_token_sensitive_value_12345';
      const ct1 = encryptOAuthToken(secret);
      const ct2 = encryptOAuthToken(secret);
      assert.notEqual(ct1, secret);
      assert.ok(!ct1.includes(secret));
      assert.notEqual(ct1, ct2, 'Each encryption must use a fresh random IV');
      assert.equal(decryptOAuthToken(ct1), secret);
      assert.equal(decryptOAuthToken(ct2), secret);

      // Tampering must fail authentication and return null
      const tampered = ct1.slice(0, -2) + (ct1.endsWith('aa') ? 'bb' : 'aa');
      assert.equal(decryptOAuthToken(tampered), null);

      const { codeVerifier, codeChallenge } = createPkcePair();
      assert.ok(codeVerifier.length >= 43);
      const expectedChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier, 'utf8')
        .digest('base64url');
      assert.equal(codeChallenge, expectedChallenge);
    });

    it('unified importer migration creates owner-only RLS tables without storing tokens', () => {
      const sql = fs.readFileSync(
        path.resolve('supabase/migrations/20261220000300_unified_playlist_importer.sql'),
        'utf8',
      );
      assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.connected_music_accounts'));
      assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.imported_playlists'));
      assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.provider_import_history'));
      assert.ok(sql.includes('ALTER TABLE public.connected_music_accounts ENABLE ROW LEVEL SECURITY'));
      assert.ok(sql.includes('ALTER TABLE public.imported_playlists ENABLE ROW LEVEL SECURITY'));
      assert.ok(sql.includes('ALTER TABLE public.provider_import_history ENABLE ROW LEVEL SECURITY'));
      assert.ok(sql.includes('REVOKE ALL ON TABLE public.oauth_provider_tokens FROM anon, authenticated'));

      const accountsBlock = sql.slice(
        sql.indexOf('CREATE TABLE IF NOT EXISTS public.connected_music_accounts'),
        sql.indexOf('ALTER TABLE public.connected_music_accounts'),
      );
      assert.ok(!accountsBlock.includes('access_token'));
      assert.ok(!accountsBlock.includes('refresh_token'));
    });
  });
});
