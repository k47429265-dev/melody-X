import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  normalizeArtist,
  normalizeTrack,
  parseIsoDuration,
} from '../../core/MusicNormalizer.ts';
import {
  type MusicProvider,
  unsupportedListResult,
  unsupportedSingleResult,
} from '../../core/MusicProvider.ts';
import { buildProviderRestrictedRights } from '../../core/RightsMetadata.ts';
import type {
  MusicProviderCapabilities,
  MusicProviderInfo,
  ProviderListResult,
  ProviderSearchParams,
  ProviderSingleResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from '../../core/types.ts';
import type {
  YouTubeChannelItem,
  YouTubeChannelsResponse,
  YouTubeSearchItem,
  YouTubeSearchResponse,
  YouTubeVideoItem,
  YouTubeVideosResponse,
} from './youtube.types.ts';
import {
  mapPublicVideoToUnifiedTrack,
  searchYouTubePublicVideos,
} from './YouTubePublicDiscovery.ts';
import { extractValidYouTubeVideoId } from '../../../playback/MediaUrlValidator.ts';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

export interface YouTubeProviderOptions {
  apiKey?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function pickBestThumbnail(
  thumbs?: {
    default?: { url?: string };
    medium?: { url?: string };
    high?: { url?: string };
  },
): string | null {
  return thumbs?.high?.url ?? thumbs?.medium?.url ?? thumbs?.default?.url ?? null;
}

export class YouTubeProvider implements MusicProvider {
  public readonly id = 'youtube' as const;
  private readonly apiKey?: string;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: YouTubeProviderOptions = {}) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  getCapabilities(): MusicProviderCapabilities {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: true,
      getTrack: true,
      getAlbum: false,
      getArtist: true,
      pagination: false,
      directAudioMetadata: false,
      officialEmbed: true,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    const hasApiKey = Boolean(this.apiKey);
    return {
      id: this.id,
      displayName: 'YouTube',
      description:
        'Full-length music discovery with official YouTube IFrame Player embeds (zero-key public search active; optional YOUTUBE_DATA_API_KEY enables channel & Data API v3 quota).',
      officialDocsUrl: 'https://developers.google.com/youtube/v3',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Provider-restricted YouTube Terms of Service; playback strictly via official YouTube IFrame Player embed (no audio extraction).',
      attributionPolicy:
        'Preserves video title, channel attribution, and canonical youtube.com/watch link.',
      rateLimitSummary: hasApiKey
        ? 'YouTube Data API v3 key configured (10,000 units/day default quota).'
        : 'Zero-key public full-track discovery active; optional YOUTUBE_DATA_API_KEY unlocks official Data API v3.',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ['YOUTUBE_DATA_API_KEY'],
      limitations: [
        'Playback is strictly via the official YouTube IFrame Player embed — audio extraction is prohibited.',
        'Does not expose a canonical album catalog endpoint (searchAlbums/getAlbum return unsupported).',
        'Uses token-based pagination natively; numeric page > 1 returns empty rather than duplicating results.',
      ],
      isMock: false,
      capabilities: {
        ...this.getCapabilities(),
        searchArtists: hasApiKey,
        getArtist: hasApiKey,
      },
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    // YouTube pagination uses opaque pageTokens rather than numeric offsets.
    if (params.page > 1) {
      return { supported: true, items: [], hasMore: false };
    }

    if (!this.apiKey) {
      const publicCandidates = await searchYouTubePublicVideos({
        query: `${params.query} official audio`,
        limit: Math.min(Math.max(params.limit, 1), 15),
        fetchFn: this.fetchFn,
        signal: params.signal,
      });
      const items = publicCandidates.map(mapPublicVideoToUnifiedTrack);
      return {
        supported: true,
        items,
        total: items.length,
        hasMore: false,
      };
    }

    const searchData = await this.request<YouTubeSearchResponse>(
      '/search',
      {
        part: 'snippet',
        type: 'video',
        videoCategoryId: '10',
        videoEmbeddable: 'true',
        q: params.query,
        maxResults: String(Math.min(params.limit, 25)),
      },
      params.signal,
    );

    const searchItems = (searchData.items ?? []).filter(
      (item): item is YouTubeSearchItem & { id: { videoId: string } } =>
        Boolean(item.id?.videoId),
    );

    if (searchItems.length === 0) {
      return { supported: true, items: [], hasMore: false };
    }

    const videoIds = searchItems.map((i) => i.id.videoId);
    const durationMap = new Map<string, YouTubeVideoItem>();

    try {
      const detailsData = await this.request<YouTubeVideosResponse>(
        '/videos',
        {
          part: 'contentDetails,snippet',
          id: videoIds.join(','),
        },
        params.signal,
      );
      for (const video of detailsData.items ?? []) {
        if (video.id) {
          durationMap.set(video.id, video);
        }
      }
    } catch {
      // Duration enrichment is best-effort; preserve search results if secondary call fails.
    }

    const items = searchItems.map((item) => {
      const videoId = item.id.videoId;
      const detail = durationMap.get(videoId);
      return this.mapVideoToTrack(videoId, detail?.snippet ?? item.snippet, detail?.contentDetails);
    });

    return {
      supported: true,
      items,
      total: searchData.pageInfo?.totalResults,
      hasMore: false,
    };
  }

  async searchAlbums(): Promise<ProviderListResult<UnifiedAlbum>> {
    return unsupportedListResult(
      'YouTube Data API v3 does not expose a structured music album catalog endpoint.',
    );
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    if (!this.apiKey) {
      return unsupportedListResult(
        'YouTube channel search requires YOUTUBE_DATA_API_KEY.',
      );
    }
    if (params.page > 1) {
      return { supported: true, items: [], hasMore: false };
    }

    const searchData = await this.request<YouTubeSearchResponse>(
      '/search',
      {
        part: 'snippet',
        type: 'channel',
        q: params.query,
        maxResults: String(Math.min(params.limit, 20)),
      },
      params.signal,
    );

    const items = (searchData.items ?? [])
      .filter(
        (item): item is YouTubeSearchItem & { id: { channelId: string } } =>
          Boolean(item.id?.channelId),
      )
      .map((item) =>
        normalizeArtist({
          providerId: this.id,
          providerArtistId: item.id.channelId,
          name: decodeHtmlEntities(item.snippet?.channelTitle ?? item.snippet?.title ?? 'YouTube Channel'),
          artworkUrl: pickBestThumbnail(item.snippet?.thumbnails),
          biography: item.snippet?.description ? decodeHtmlEntities(item.snippet.description) : null,
          genres: [],
          albums: [],
          sourceUrl: `https://www.youtube.com/channel/${encodeURIComponent(item.id.channelId)}`,
          metadata: {
            channelId: item.id.channelId,
          },
        }),
      );

    return {
      supported: true,
      items,
      total: searchData.pageInfo?.totalResults,
      hasMore: false,
    };
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    if (!this.apiKey) {
      const videoId = extractValidYouTubeVideoId(providerTrackId);
      if (!videoId) return { supported: true, item: null };
      const oembedRes = await this.fetchFn(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${videoId}`,
        )}&format=json`,
        { method: 'GET', headers: { Accept: 'application/json' }, signal },
      );
      if (!oembedRes.ok) return { supported: true, item: null };
      const meta = (await oembedRes.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      return {
        supported: true,
        item: this.mapVideoToTrack(
          videoId,
          {
            title: meta.title ?? 'YouTube Track',
            channelTitle: meta.author_name ?? 'YouTube Creator',
            thumbnails: meta.thumbnail_url ? { high: { url: meta.thumbnail_url } } : undefined,
          },
          undefined,
        ),
      };
    }

    const data = await this.request<YouTubeVideosResponse>(
      '/videos',
      {
        part: 'snippet,contentDetails',
        id: providerTrackId,
      },
      signal,
    );
    const video = data.items?.[0];
    if (!video || !video.id) {
      return { supported: true, item: null };
    }
    return {
      supported: true,
      item: this.mapVideoToTrack(video.id, video.snippet, video.contentDetails),
    };
  }

  async getAlbum(): Promise<ProviderSingleResult<UnifiedAlbum>> {
    return unsupportedSingleResult(
      'YouTube Data API v3 does not expose a structured music album catalog endpoint.',
    );
  }

  async getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const data = await this.request<YouTubeChannelsResponse>(
      '/channels',
      {
        part: 'snippet',
        id: providerArtistId,
      },
      signal,
    );
    const channel: YouTubeChannelItem | undefined = data.items?.[0];
    if (!channel || !channel.id) {
      return { supported: true, item: null };
    }

    return {
      supported: true,
      item: normalizeArtist({
        providerId: this.id,
        providerArtistId: channel.id,
        name: decodeHtmlEntities(channel.snippet?.title ?? 'YouTube Channel'),
        artworkUrl: pickBestThumbnail(channel.snippet?.thumbnails),
        biography: channel.snippet?.description
          ? decodeHtmlEntities(channel.snippet.description)
          : null,
        genres: [],
        albums: [],
        sourceUrl: `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`,
        metadata: {
          customUrl: channel.snippet?.customUrl ?? null,
        },
      }),
    };
  }

  private async request<T>(
    path: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!this.apiKey) {
      throw new MusicEngineError({
        code: 'PROVIDER_NOT_CONFIGURED',
        message: 'YouTube requires YOUTUBE_DATA_API_KEY to be configured on the server.',
        providerId: this.id,
      });
    }

    const url = new URL(`${YOUTUBE_API_BASE}${path}`);
    url.searchParams.set('key', this.apiKey);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'YouTube',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as T | null;
    if (!payload || typeof payload !== 'object') {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'YouTube Data API returned an unreadable payload.',
        providerId: this.id,
      });
    }

    return payload;
  }

  private mapVideoToTrack(
    videoId: string,
    snippet?: YouTubeVideoItem['snippet'],
    contentDetails?: YouTubeVideoItem['contentDetails'],
  ): UnifiedTrack {
    const rawTitle = decodeHtmlEntities(snippet?.title ?? 'Untitled YouTube Track');
    const rawArtist = decodeHtmlEntities(snippet?.channelTitle ?? 'YouTube Channel').replace(
      /\s*-\s*Topic$/i,
      '',
    );
    const hasRegionBlock = Boolean(
      contentDetails?.regionRestriction?.blocked &&
        contentDetails.regionRestriction.blocked.length > 0,
    );

    const rights = buildProviderRestrictedRights({
      providerName: 'YouTube',
      playbackPermission: 'official-embed-only',
      licenseName: 'YouTube Standard License (Official Embed Only)',
      licenseUrl: 'https://www.youtube.com/t/terms',
      attributionText: `"${rawTitle}" by ${rawArtist} on YouTube`,
    });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: videoId,
      title: rawTitle,
      artist: rawArtist,
      artistId: snippet?.channelId ?? null,
      album: null,
      albumId: null,
      artworkUrl: pickBestThumbnail(snippet?.thumbnails),
      duration: parseIsoDuration(contentDetails?.duration),
      releaseDate: snippet?.publishedAt ? snippet.publishedAt.slice(0, 10) : null,
      genre: 'Music Video',
      sourceUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      playbackType: 'official-embed',
      availability: hasRegionBlock ? 'region-restricted' : 'available',
      explicit: false,
      rights,
      metadata: {
        videoId,
        channelId: snippet?.channelId ?? null,
        embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(videoId)}`,
        regionRestriction: contentDetails?.regionRestriction ?? null,
      },
    });
  }
}
