import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  CcMixterProvider,
  createMusicEngine,
  LatestSongsReferenceService,
  loadServerProviderSettings,
  parseSpotifyPublicCharts,
  parseYouTubeMusicAtomFeed,
  RadioBrowserProvider,
} from '../index';
import {
  validateAuthorizedDirectAudioUrl,
  validateSafePublicHttpsAudioUrl,
} from '../../playback/MediaUrlValidator';
import { checkOfflineEligibility } from '../../offline/OfflineDownloadManager';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Free Zero-Key Providers & Spotify / YouTube Music Latest Charts', () => {
  it('normalizes ccMixter Creative Commons audio, prefers MP3, and validates hosts', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      assert.ok(url.includes('ccmixter.org/api/query'));
      return makeJsonResponse([
        {
          upload_id: 98765,
          upload_name: 'Driftwood Ambient',
          user_name: 'elena_synth',
          user_real_name: 'Elena Synth',
          upload_tags: 'mp3,44k,ambient,guitar',
          file_page_url: 'https://ccmixter.org/files/elena_synth/98765',
          artist_page_url: 'https://ccmixter.org/people/elena_synth',
          license_name: 'CC BY 4.0',
          license_url: 'https://creativecommons.org/licenses/by/4.0/',
          upload_date_format: '2026-05-12T10:00:00Z',
          files: [
            {
              download_url: 'https://ccmixter.org/content/elena_synth/98765.flac',
              file_format_info: { ps: '3:42', mime_type: 'audio/flac' },
            },
            {
              download_url: 'https://ccmixter.org/content/elena_synth/98765.mp3',
              file_format_info: { ps: '3:42', mime_type: 'audio/mpeg' },
            },
            {
              download_url: 'https://evil.example.com/blocked.mp3',
              file_format_info: { ps: '3:42', mime_type: 'audio/mpeg' },
            },
          ],
        },
      ]);
    };

    const provider = new CcMixterProvider({ fetchFn: mockFetch });
    const res = await provider.searchTracks({ query: 'ambient', limit: 10, page: 1 });
    assert.equal(res.supported, true);
    if (res.supported) {
      assert.equal(res.items.length, 1);
      const track = res.items[0];
      assert.equal(track.id, 'ccmixter:track:98765');
      assert.equal(track.title, 'Driftwood Ambient');
      assert.equal(track.artist, 'Elena Synth');
      assert.equal(track.duration, 222);
      assert.equal(track.genre, 'Ambient');
      assert.equal(track.playbackType, 'direct-audio');
      assert.equal(
        track.metadata.directAudioUrl,
        'https://ccmixter.org/content/elena_synth/98765.mp3',
      );
      assert.equal(track.rights?.category, 'creative-commons');
      assert.equal(track.rights?.licenseId, 'CC-BY-4.0');

      const offlineCheck = checkOfflineEligibility({
        id: track.id,
        providerId: 'ccmixter',
        providerTrackId: '98765',
        title: track.title,
        artist: track.artist,
        artistId: 'elena',
        album: 'Single',
        albumId: 'alb',
        artworkUrl: null,
        durationSec: 222,
        playbackMethod: 'direct-audio',
        streamUrl: String(track.metadata.directAudioUrl),
        sourceUrl: track.sourceUrl,
        availabilityStatus: 'available',
        genre: 'Ambient',
        releaseYear: 2026,
        plays: 0,
        addedAt: '2026-05-12',
        rights: track.rights,
      });
      assert.equal(offlineCheck.eligible, true);
      assert.equal(offlineCheck.allowlistedProvider, 'ccmixter');
    }
  });

  it('filters Radio Browser results strictly to public HTTPS live streams and blocks unsafe hosts', async () => {
    const mockFetch: typeof fetch = async () =>
      makeJsonResponse([
        {
          stationuuid: 'safe-uuid-1',
          name: 'SomaFM Groove Salad',
          url_resolved: 'https://ice2.somafm.com/groovesalad-256-mp3',
          homepage: 'https://somafm.com/groovesalad/',
          favicon: 'https://somafm.com/img/groovesalad.png',
          tags: 'ambient,chillout,downtempo',
          countrycode: 'US',
          codec: 'MP3',
          bitrate: 256,
          lastcheckok: 1,
        },
        {
          stationuuid: 'insecure-http-2',
          name: 'Plain HTTP Stream',
          url_resolved: 'http://stream.example.org/radio.mp3',
          lastcheckok: 1,
        },
        {
          stationuuid: 'ssrf-local-3',
          name: 'Local SSRF Stream',
          url_resolved: 'https://127.0.0.1:8000/stream.mp3',
          lastcheckok: 1,
        },
      ]);

    const provider = new RadioBrowserProvider({ fetchFn: mockFetch });
    const res = await provider.searchTracks({ query: 'ambient', limit: 10, page: 1 });
    assert.equal(res.supported, true);
    if (res.supported) {
      assert.equal(res.items.length, 1);
      assert.equal(res.items[0].id, 'radiobrowser:track:safe-uuid-1');
      assert.equal(res.items[0].metadata.isLiveStream, true);
      assert.equal(res.items[0].genre, 'Ambient');
    }

    assert.equal(
      validateSafePublicHttpsAudioUrl('http://stream.example.org/radio.mp3'),
      null,
    );
    assert.equal(
      validateSafePublicHttpsAudioUrl('https://169.254.169.254/stream.mp3'),
      null,
    );
    assert.equal(
      validateAuthorizedDirectAudioUrl('https://evil.example.com/p.mp3', 'audius'),
      null,
    );
    assert.equal(
      validateAuthorizedDirectAudioUrl('https://evil.example.com/p.mp3', 'ccmixter'),
      null,
    );
  });

  it('parses Spotify Charts and YouTube Music Atom RSS, deduplicates canonical matches, and attaches playable previews', async () => {
    const sampleYtAtom = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.search/media">
        <entry>
          <yt:videoId>dQw4w9WgXcQ</yt:videoId>
          <title>Midnight Echoes (Official Music Video)</title>
          <author><name>Nova Sky - Topic</name></author>
          <published>2026-12-10T05:00:00+00:00</published>
          <media:thumbnail url="https://i2.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" />
        </entry>
      </feed>`;

    const parsedYt = parseYouTubeMusicAtomFeed(sampleYtAtom, 'latest', 'RELEASED');
    assert.equal(parsedYt.length, 1);
    assert.equal(parsedYt[0].title, 'Midnight Echoes');
    assert.equal(parsedYt[0].artist, 'Nova Sky');
    assert.equal(parsedYt[0].playbackType, 'official-embed');

    const sampleSpotify = {
      chartEntryViewResponses: [
        {
          displayChart: {
            chartMetadata: { alias: 'REGIONAL_GLOBAL_WEEKLY' },
            date: '2026-12-10',
          },
          entries: [
            {
              chartEntryData: { currentRank: 1, previousRank: 2, entryStatus: 'MOVED_UP' },
              trackMetadata: {
                trackName: 'Midnight Echoes',
                trackUri: 'spotify:track:abc123456',
                displayImageUri: 'https://i.scdn.co/image/testcover',
                releaseDate: '2026-12-08',
                artists: [{ name: 'Nova Sky', spotifyUri: 'spotify:artist:art1' }],
              },
            },
            {
              chartEntryData: { currentRank: 2, previousRank: -1, entryStatus: 'NEW_ENTRY' },
              trackMetadata: {
                trackName: 'Neon Horizon',
                trackUri: 'spotify:track:xyz987654',
                displayImageUri: 'https://i.scdn.co/image/neon',
                releaseDate: '2026-12-09',
                artists: [{ name: 'Kira Sol', spotifyUri: 'spotify:artist:art2' }],
              },
            },
          ],
        },
        {
          displayChart: { chartMetadata: { alias: 'ALBUM_GLOBAL_WEEKLY' }, date: '2026-12-10' },
          entries: [
            {
              chartEntryData: { currentRank: 1 },
              albumMetadata: {
                albumName: 'Nightfall LP',
                albumUri: 'spotify:album:alb99',
                displayImageUri: 'https://i.scdn.co/image/alb99',
                artists: [{ name: 'Nova Sky' }],
              },
            },
          ],
        },
      ],
    };

    const parsedSp = parseSpotifyPublicCharts(sampleSpotify);
    assert.equal(parsedSp.tracks.length, 2);
    assert.equal(parsedSp.albums.length, 1);

    let spotifyHits = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('charts-spotify-com-service.spotify.com')) {
        spotifyHits += 1;
        return makeJsonResponse(sampleSpotify);
      }
      if (url.includes('youtube.com/feeds/videos.xml')) {
        return new Response(sampleYtAtom, { status: 200 });
      }
      if (url.includes('youtube.com/results')) {
        const fakeYt = {
          contents: [
            {
              videoRenderer: {
                videoId: 'ytNeonHoriz01',
                title: { runs: [{ text: 'Kira Sol - Neon Horizon (Official Audio)' }] },
                ownerText: { runs: [{ text: 'Kira Sol - Topic' }] },
                lengthText: { simpleText: '3:15' },
              },
            },
          ],
        };
        return new Response(
          `<html><script>var ytInitialData = ${JSON.stringify(fakeYt)};</script></html>`,
          { status: 200 },
        );
      }
      return makeJsonResponse({}, 404);
    };

    const service = new LatestSongsReferenceService({
      fetchFn: mockFetch,
      cacheTtlMs: 60_000,
      resolveNonYouTubeTrack: async (track) => {
        if (track.title === 'Midnight Echoes') {
          return {
            id: 'audius:track:mid-1',
            providerId: 'audius',
            providerTrackId: 'mid-1',
            title: track.title,
            artist: track.artist,
            artistId: 'art1',
            album: 'Single',
            albumId: null,
            artworkUrl: track.artworkUrl,
            duration: 205,
            releaseDate: track.releaseDate,
            genre: 'Electronic',
            sourceUrl: 'https://audius.co/novasky/midnight-echoes',
            playbackType: 'direct-audio',
            availability: 'available',
            explicit: false,
            metadata: {
              directAudioUrl: 'https://discoveryprovider.audius.co/v1/tracks/mid-1/stream',
            },
          };
        }
        return null;
      },
    });
    const first = await service.getLatestSongs();
    assert.equal(first.fromCache, false);
    assert.equal(spotifyHits, 1);
    assert.ok(first.globalCharts.length >= 2);
    // Non-YouTube-First: full-length Audius direct-audio is promoted primary, while YouTube official-embed stays in alternateSources as fallback
    assert.equal(first.globalCharts[0].playbackType, 'direct-audio');
    assert.equal(first.globalCharts[0].providerId, 'audius');
    assert.ok(
      first.globalCharts[0].alternateSources?.some(
        (alt) => alt.providerId === 'youtube' && alt.playbackType === 'official-embed',
      ),
    );
    // Tracks without a non-YouTube source fall back cleanly to full-length YouTube official-embed
    assert.equal(first.globalCharts[1].playbackType, 'official-embed');
    assert.equal(first.globalCharts[1].providerId, 'youtube');
    assert.ok(first.referenceSources.some((s) => s.id === 'spotify' && s.status === 'ok'));
    assert.ok(first.referenceSources.some((s) => s.id === 'youtube-music' && s.status === 'ok'));
    assert.equal(
      first.referenceSources.some((s) => String(s.id) === 'apple-music'),
      false,
    );

    const cached = await service.getLatestSongs();
    assert.equal(cached.fromCache, true);
    assert.equal(spotifyHits, 1);
  });

  it('registers all active providers cleanly in createMusicEngine and preserves Phase 8.1 UI hygiene', () => {
    const settings = loadServerProviderSettings();
    const { engine } = createMusicEngine({ settings });
    const ids = engine.getProviders().map((p) => p.id);
    assert.equal(ids.includes('itunes' as never), false, 'itunes must be completely removed');
    assert.equal(ids.includes('soundcloud' as never), false, 'soundcloud must be completely removed');
    for (const expected of [
      'archive',
      'audius',
      'openverse',
      'wikimedia',
      'ccmixter',
      'radiobrowser',
      'jamendo',
      'youtube',
      'mock',
    ] as const) {
      assert.ok(ids.includes(expected), `Missing registered provider: ${expected}`);
    }

    for (const relPath of [
      'src/screens/ExploreScreen.tsx',
      'src/components/music/LatestChartsSection.tsx',
    ]) {
      const content = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
      assert.equal(content.includes('ProviderBadge'), false);
      assert.equal(content.includes('formatProviderLabel'), false);
      assert.equal(content.includes('getMusicProviderLabel'), false);
    }
  });
});
