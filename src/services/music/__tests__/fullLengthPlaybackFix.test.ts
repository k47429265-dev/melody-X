import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { createApiApp } from '../../../server/createApp';
import { DemoSimulationAdapter } from '../../playback-adapters/mock/DemoSimulationAdapter';
import { PlaybackManager } from '../../playback/PlaybackManager';
import { PlaybackRegistry } from '../../playback/PlaybackRegistry';
import type { PlayableTrack } from '../../playback/PlaybackState';
import {
  isPreviewPlaybackSource,
  scorePlaybackSourcePriority,
} from '../core/CanonicalTrackIdentity';
import { createMusicEngine } from '../createMusicEngine';
import {
  extractYouTubePublicCandidatesFromHtml,
  findBestYouTubeEmbedForTrack,
} from '../providers/youtube/YouTubePublicDiscovery';
import { YouTubeProvider } from '../providers/youtube/YouTubeProvider';

async function withServer(
  app: ReturnType<typeof createApiApp>,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Full-Length Playback Resolution & 30s Preview Prevention', () => {
  it('scores full direct-audio > non-YouTube embed > YouTube fallback > preview clips > external-link', () => {
    const fullDirect = scorePlaybackSourcePriority({
      providerId: 'archive',
      playbackType: 'direct-audio',
      availability: 'available',
    });
    const nonYouTubeEmbed = scorePlaybackSourcePriority({
      providerId: 'soundcloud',
      playbackType: 'official-embed',
      availability: 'available',
    });
    const youtubeEmbed = scorePlaybackSourcePriority({
      providerId: 'youtube',
      playbackType: 'official-embed',
      availability: 'available',
    });
    const flaggedPreview = scorePlaybackSourcePriority({
      providerId: 'jamendo',
      playbackType: 'direct-audio',
      availability: 'available',
      isPreviewStream: true,
    });
    const externalLink = scorePlaybackSourcePriority({
      providerId: 'mock',
      playbackType: 'external-link',
      availability: 'available',
    });

    assert.ok(fullDirect > nonYouTubeEmbed);
    assert.ok(nonYouTubeEmbed > youtubeEmbed);
    assert.ok(youtubeEmbed > flaggedPreview);
    assert.ok(flaggedPreview > externalLink);

    assert.equal(
      isPreviewPlaybackSource({
        providerId: 'jamendo',
        playbackType: 'direct-audio',
        metadata: { isPreviewStream: true },
      }),
      true,
    );
    assert.equal(
      isPreviewPlaybackSource({
        providerId: 'youtube',
        playbackType: 'official-embed',
        metadata: { isFullLength: true },
      }),
      false,
    );
  });

  it('extracts full-length YouTube candidates, skips <45s shorts, and selects best official audio match', async () => {
    const fakeInitialData = {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        videoRenderer: {
                          videoId: 'shortClip01',
                          title: { runs: [{ text: 'Ed Sheeran - Shape of You (Shorts 30s)' }] },
                          ownerText: { runs: [{ text: 'Random Clips' }] },
                          lengthText: { simpleText: '0:30' },
                        },
                      },
                      {
                        videoRenderer: {
                          videoId: '_dK2tDK9grQ',
                          title: { runs: [{ text: 'Ed Sheeran - Shape of You [Official Audio]' }] },
                          ownerText: { runs: [{ text: 'Ed Sheeran - Topic' }] },
                          lengthText: { simpleText: '3:54' },
                          thumbnail: {
                            thumbnails: [{ url: 'https://i.ytimg.com/vi/_dK2tDK9grQ/hqdefault.jpg' }],
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };

    const html = `<html><script>var ytInitialData = ${JSON.stringify(fakeInitialData)};</script></html>`;
    const candidates = extractYouTubePublicCandidatesFromHtml(html, 10);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].videoId, '_dK2tDK9grQ');
    assert.equal(candidates[0].title, 'Shape of You');
    assert.equal(candidates[0].artist, 'Ed Sheeran');
    assert.equal(candidates[0].durationSec, 234);
    assert.equal(candidates[0].isOfficialOrTopic, true);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('youtube.com/results')) {
        return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      if (url.includes('youtube.com/oembed')) {
        return new Response(JSON.stringify({ title: 'Shape of You', type: 'video' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const resolved = await findBestYouTubeEmbedForTrack({
      title: 'Shape of You',
      artist: 'Ed Sheeran',
      durationSec: 234,
      fetchFn: mockFetch,
    });
    assert.ok(resolved);
    assert.equal(resolved.providerId, 'youtube');
    assert.equal(resolved.playbackType, 'official-embed');
    assert.equal(resolved.duration, 234);
    assert.equal(resolved.metadata.videoId, '_dK2tDK9grQ');
    assert.equal(resolved.metadata.isFullLength, true);
  });

  it('runs YouTubeProvider with zero API keys configured and returns full-length official embeds', async () => {
    const fakeHtml = `<html><script>var ytInitialData = ${JSON.stringify({
      contents: [
        {
          videoRenderer: {
            videoId: 'fHI8X4OXluQ',
            title: { runs: [{ text: 'The Weeknd - Blinding Lights (Official Audio)' }] },
            ownerText: { runs: [{ text: 'The Weeknd - Topic' }] },
            lengthText: { simpleText: '3:20' },
          },
        },
      ],
    })};</script></html>`;

    const mockFetch: typeof fetch = async (input) => {
      assert.ok(String(input).includes('youtube.com/results'));
      return new Response(fakeHtml, { status: 200 });
    };

    const provider = new YouTubeProvider({ fetchFn: mockFetch });
    const info = provider.getProviderInfo();
    assert.equal(info.configured, true);
    assert.equal(info.requiresCredentials, false);

    const result = await provider.searchTracks({
      query: 'blinding lights',
      limit: 5,
      page: 1,
    });
    assert.equal(result.supported, true);
    if (result.supported) {
      assert.equal(result.items.length, 1);
      assert.equal(result.items[0].playbackType, 'official-embed');
      assert.equal(result.items[0].duration, 200);
      assert.equal(result.items[0].title, 'Blinding Lights');
    }
  });

  it('serves GET /api/music/full-source with validation, resolution, and response caching', async () => {
    let resolverCalls = 0;
    const { engine } = createMusicEngine();
    const app = createApiApp({
      engine,
      resolveFullSourceTrack: async ({ title, artist }) => {
        resolverCalls += 1;
        return {
          id: 'youtube:track:_dK2tDK9grQ',
          providerId: 'youtube',
          providerTrackId: '_dK2tDK9grQ',
          title,
          artist,
          artistId: null,
          album: null,
          albumId: null,
          artworkUrl: 'https://i.ytimg.com/vi/_dK2tDK9grQ/hqdefault.jpg',
          duration: 234,
          releaseDate: null,
          genre: null,
          sourceUrl: 'https://www.youtube.com/watch?v=_dK2tDK9grQ',
          playbackType: 'official-embed',
          availability: 'available',
          explicit: false,
          metadata: {
            videoId: '_dK2tDK9grQ',
            embedUrl: 'https://www.youtube.com/embed/_dK2tDK9grQ?enablejsapi=1',
            isFullLength: true,
          },
        };
      },
    });

    await withServer(app, async (baseUrl) => {
      const badRes = await fetch(`${baseUrl}/api/music/full-source?title=Shape`);
      assert.equal(badRes.status, 400);

      const firstRes = await fetch(
        `${baseUrl}/api/music/full-source?title=Shape+of+You&artist=Ed+Sheeran&duration=234`,
      );
      assert.equal(firstRes.status, 200);
      const firstBody = (await firstRes.json()) as {
        track: { playbackType: string; id: string } | null;
        fromCache: boolean;
      };
      assert.equal(firstBody.fromCache, false);
      assert.equal(firstBody.track?.id, 'youtube:track:_dK2tDK9grQ');
      assert.equal(firstBody.track?.playbackType, 'official-embed');
      assert.equal(resolverCalls, 1);

      const cachedRes = await fetch(
        `${baseUrl}/api/music/full-source?title=Shape+of+You&artist=Ed+Sheeran&duration=234`,
      );
      assert.equal(cachedRes.status, 200);
      const cachedBody = (await cachedRes.json()) as { fromCache: boolean };
      assert.equal(cachedBody.fromCache, true);
      assert.equal(resolverCalls, 1);
    });
  });

  it('upgrades preview-flagged tracks or refuses 30s playback when no full-length source exists', async () => {
    const registry = new PlaybackRegistry();
    const demoAdapter = new DemoSimulationAdapter();
    registry.register(demoAdapter);

    const previewTrackA: PlayableTrack = {
      id: 'preview:track:1001',
      providerId: 'jamendo',
      musicProviderId: 'jamendo',
      providerTrackId: '1001',
      title: 'Shape of You',
      artist: 'Ed Sheeran',
      artistId: 'ed-sheeran',
      album: 'Divide',
      albumId: 'divide',
      artworkUrl: null,
      durationSec: 234,
      playbackMethod: 'direct-audio',
      streamUrl: 'https://mp3d.jamendo.com/?trackid=1001',
      sourceUrl: 'https://www.jamendo.com/track/1001',
      availabilityStatus: 'available',
      genre: 'Pop',
      releaseYear: 2017,
      plays: 0,
      addedAt: '2026-01-01',
      isPreviewOnly: true,
    };

    const previewTrackB: PlayableTrack = {
      ...previewTrackA,
      id: 'preview:track:1002',
      providerTrackId: '1002',
      title: 'Blinding Lights',
      artist: 'The Weeknd',
      streamUrl: 'https://mp3d.jamendo.com/?trackid=1002',
      sourceUrl: 'https://www.jamendo.com/track/1002',
    };

    const upgradedIds: string[] = [];
    const manager = new PlaybackManager({
      registry,
      resolveFullTrack: async (track) => {
        upgradedIds.push(track.id);
        return {
          ...track,
          id: `full:${track.providerTrackId}`,
          providerId: 'placeholder',
          musicProviderId: 'mock',
          playbackMethod: 'placeholder',
          streamUrl: null,
          isPreviewOnly: false,
        };
      },
    });

    await manager.playQueue([previewTrackA, previewTrackB], 0);
    assert.equal(manager.getSnapshot().currentTrack?.id, 'full:1001');
    assert.equal(manager.getSnapshot().currentTrack?.isPreviewOnly, false);

    await manager.nextTrack(false);
    assert.equal(manager.getSnapshot().currentTrack?.id, 'full:1002');
    assert.equal(manager.getSnapshot().currentTrack?.isPreviewOnly, false);
    assert.deepEqual(upgradedIds, ['preview:track:1001', 'preview:track:1002']);

    await manager.dispose();

    // Verify un-upgradable preview clips are never played directly
    const strictManager = new PlaybackManager({
      registry,
      resolveNonYouTubeTrack: async () => null,
      resolveYouTubeFallback: async () => null,
    });
    await strictManager.playTrack(previewTrackA);
    assert.equal(strictManager.getSnapshot().status, 'error');
    assert.equal(strictManager.getSnapshot().error?.code, 'UNAVAILABLE_TRACK');
    await strictManager.dispose();
  });
});
