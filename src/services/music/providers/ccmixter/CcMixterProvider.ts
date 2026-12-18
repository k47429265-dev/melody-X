import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  cleanText,
  normalizeTrack,
  parseFlexibleDuration,
  sanitizeExternalUrl,
} from '../../core/MusicNormalizer.ts';
import {
  type MusicProvider,
  unsupportedListResult,
  unsupportedSingleResult,
} from '../../core/MusicProvider.ts';
import {
  buildUnknownRights,
  parseCreativeCommonsOrPdRights,
  stripHtmlToPlainText,
} from '../../core/RightsMetadata.ts';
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
import { validateAuthorizedDirectAudioUrl } from '../../../playback/MediaUrlValidator.ts';
import type { CcMixterFileRaw, CcMixterUploadRaw } from './ccmixter.types.ts';

const CCMIXTER_API_URL = 'https://ccmixter.org/api/query';

const TECHNICAL_TAGS = new Set([
  'mp3',
  'flac',
  'ogg',
  'wav',
  'aiff',
  'stereo',
  'mono',
  '44k',
  '48k',
  '96k',
  '128k',
  'vbr',
  'cbr',
  'audio',
  'media',
  'ccplus',
  'editorial_pick',
  'non_commercial',
  'wrapping_year',
  'remix',
  'sample',
  'stem',
  'pells',
  'acappella',
]);

export interface CcMixterProviderOptions {
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

function pickBestAudioFile(files?: readonly CcMixterFileRaw[]): {
  url: string;
  durationSec: number | null;
  mimeType: string | null;
} | null {
  if (!Array.isArray(files) || files.length === 0) return null;

  const audioCandidates = files.filter((file) => {
    const mime = (file.file_format_info?.mime_type ?? '').toLowerCase();
    const url = (file.download_url ?? '').toLowerCase();
    return (
      mime.startsWith('audio/') ||
      /\.(mp3|ogg|flac|wav|m4a)(?:$|\?)/i.test(url)
    );
  });

  const pool = audioCandidates.length > 0 ? audioCandidates : files;
  const sorted = [...pool].sort((a, b) => {
    const score = (f: CcMixterFileRaw) => {
      const url = (f.download_url ?? '').toLowerCase();
      if (url.endsWith('.mp3')) return 3;
      if (url.endsWith('.m4a') || url.endsWith('.ogg')) return 2;
      return 1;
    };
    return score(b) - score(a);
  });

  for (const file of sorted) {
    const validated = validateAuthorizedDirectAudioUrl(file.download_url, 'ccmixter');
    if (validated) {
      return {
        url: validated,
        durationSec: parseFlexibleDuration(file.file_format_info?.ps),
        mimeType: file.file_format_info?.mime_type ?? null,
      };
    }
  }
  return null;
}

function extractGenreFromTagList(rawTags: readonly string[]): string | null {
  const candidates = rawTags
    .map((t) => t.trim())
    .filter(
      (t) =>
        t.length > 1 &&
        !TECHNICAL_TAGS.has(t.toLowerCase()) &&
        !/^bpm_/i.test(t),
    );
  if (candidates.length === 0) return null;
  const tag = candidates[0].replace(/_/g, ' ');
  return tag.charAt(0).toUpperCase() + tag.slice(1);
}

function parseCcMixterRssXml(xml: string): CcMixterUploadRaw[] {
  const uploads: CcMixterUploadRaw[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = /<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '';
    const link = /<link>([\s\S]*?)<\/link>/i.exec(block)?.[1]?.trim() ?? '';
    const guid = /<guid>([\s\S]*?)<\/guid>/i.exec(block)?.[1]?.trim() ?? link;
    const creator = /<dc:creator>([\s\S]*?)<\/dc:creator>/i.exec(block)?.[1] ?? '';
    const pubDate = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1]?.trim() ?? '';
    const licenseUrl = /<cc:license>([\s\S]*?)<\/cc:license>/i.exec(block)?.[1]?.trim() ?? '';

    const enclosureTag = /<enclosure\b([^>]+)>/i.exec(block)?.[1] ?? '';
    const enclosureUrl = /\burl="([^"]+)"/i.exec(enclosureTag)?.[1]?.trim() ?? '';
    const enclosureType = /\btype="([^"]+)"/i.exec(enclosureTag)?.[1]?.trim() ?? 'audio/mpeg';

    const thumbUrl =
      /<media:thumbnail[^>]+url="([^"]+)"/i.exec(block)?.[1]?.trim() ?? undefined;

    const categories: string[] = [];
    const catRegex = /<category>([\s\S]*?)<\/category>/gi;
    let catMatch: RegExpExecArray | null;
    while ((catMatch = catRegex.exec(block)) !== null) {
      const cat = stripHtmlToPlainText(catMatch[1]);
      if (cat) categories.push(cat);
    }

    const idMatch = /\/(\d+)(?:$|\?)/.exec(guid || link);
    const uploadId = idMatch?.[1] ?? guid;
    if (!uploadId) continue;

    uploads.push({
      upload_id: uploadId,
      upload_name: title,
      user_name: creator,
      user_real_name: creator,
      upload_tags: categories.join(','),
      file_page_url: link || guid,
      license_url: licenseUrl || undefined,
      upload_date_format: pubDate || undefined,
      thumbnail_url: thumbUrl,
      files: enclosureUrl
        ? [
            {
              download_url: enclosureUrl,
              file_format_info: {
                mime_type: enclosureType,
              },
            },
          ]
        : [],
    } as CcMixterUploadRaw & { thumbnail_url?: string });
  }

  return uploads;
}

export class CcMixterProvider implements MusicProvider {
  public readonly id = 'ccmixter' as const;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: CcMixterProviderOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  getCapabilities(): MusicProviderCapabilities {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: true,
      getAlbum: false,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    return {
      id: this.id,
      displayName: 'ccMixter',
      description:
        'Community Creative Commons music, remixes, and stems catalog powered by the official ccMixter ccHost API (no API key required).',
      officialDocsUrl: 'https://ccmixter.org/view/media/api',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Tracks carry explicit Creative Commons licenses (CC BY, CC BY-NC, CC0) supplied directly by uploaders via ccHost metadata.',
      attributionPolicy:
        'Preserves creator credit, upload permalink, and Creative Commons license URL from ccMixter metadata.',
      rateLimitSummary: 'Public read-only ccHost feed API; fair-use request throttling applies.',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: [],
      limitations: [
        'Catalog focuses on independent Creative Commons tracks, remixes, a cappellas, and instrumentals.',
        'Does not expose separate album or standalone artist discography endpoints.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      {
        f: 'rss',
        searchp: params.query,
        limit: String(params.limit),
        offset: String(offset),
      },
      params.signal,
    );

    const stopWords = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'in', 'is', 'of', 'on', 'or', 'the', 'to', 'with']);
    const rawTokens = params.query
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    const queryTokens = rawTokens.filter((t) => t.length > 1 && !stopWords.has(t));
    const effectiveTokens = queryTokens.length > 0 ? queryTokens : rawTokens;

    const mapped = data
      .filter((raw) => Boolean(raw?.upload_id))
      .map((raw) => this.mapUploadToTrack(raw));

    // ccMixter falls back to returning the latest global feed when a multi-word phrase finds 0 hits.
    const items =
      effectiveTokens.length > 0
        ? mapped.filter((track) => {
            const haystack = `${track.title} ${track.artist} ${track.genre ?? ''} ${String(track.metadata.tags ?? '')}`.toLowerCase();
            return effectiveTokens.some((token) => haystack.includes(token));
          })
        : mapped;

    return {
      supported: true,
      items,
      hasMore: mapped.length === params.limit && items.length > 0,
    };
  }

  async searchAlbums(): Promise<ProviderListResult<UnifiedAlbum>> {
    return unsupportedListResult(
      'ccMixter indexes individual Creative Commons uploads and remixes rather than formal album records.',
    );
  }

  async searchArtists(): Promise<ProviderListResult<UnifiedArtist>> {
    return unsupportedListResult(
      'ccMixter does not expose a standalone artist directory search endpoint.',
    );
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request(
      {
        f: 'rss',
        ids: cleanId,
        limit: '1',
      },
      signal,
    );

    const first = data[0];
    if (!first?.upload_id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapUploadToTrack(first) };
  }

  async getAlbum(): Promise<ProviderSingleResult<UnifiedAlbum>> {
    return unsupportedSingleResult('ccMixter does not expose an album detail endpoint.');
  }

  async getArtist(): Promise<ProviderSingleResult<UnifiedArtist>> {
    return unsupportedSingleResult('ccMixter does not expose an artist detail endpoint.');
  }

  private async request(
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<CcMixterUploadRaw[]> {
    const url = new URL(CCMIXTER_API_URL);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/rss+xml, application/xml, application/json',
        'User-Agent': 'UnifiedMusic/1.1 (Creative Commons Audio Discovery)',
      },
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'ccMixter',
        response.headers.get('Retry-After'),
      );
    }

    const rawText = (await response.text()).trim();
    if (rawText.startsWith('[') || rawText.startsWith('{')) {
      const payload = JSON.parse(rawText) as unknown;
      if (!Array.isArray(payload)) {
        throw new MusicEngineError({
          code: 'MALFORMED_RESPONSE',
          message: 'ccMixter returned an unexpected response payload.',
          providerId: this.id,
        });
      }
      return payload as CcMixterUploadRaw[];
    }

    if (rawText.startsWith('<')) {
      return parseCcMixterRssXml(rawText);
    }

    throw new MusicEngineError({
      code: 'MALFORMED_RESPONSE',
      message: 'ccMixter returned an unreadable response payload.',
      providerId: this.id,
    });
  }

  private mapUploadToTrack(
    raw: CcMixterUploadRaw & { thumbnail_url?: string },
  ): UnifiedTrack {
    const uploadId = String(raw.upload_id ?? '');
    const title = cleanText(
      stripHtmlToPlainText(raw.upload_name),
      'Untitled ccMixter Track',
    );
    const artist = cleanText(
      stripHtmlToPlainText(raw.user_real_name || raw.user_name),
      'ccMixter Artist',
    );

    const pickedFile = pickBestAudioFile(raw.files);
    const sourceUrl = raw.file_page_url?.trim() || pickedFile?.url || null;

    const playbackPermission = pickedFile
      ? 'direct-stream-allowed'
      : sourceUrl
        ? 'external-link-only'
        : 'unavailable';

    const rights =
      parseCreativeCommonsOrPdRights({
        licenseUrl: raw.license_url,
        licenseCode: raw.license_name,
        creator: artist,
        title,
        playbackPermission,
        verificationStatus: 'verified',
        sourceNotice: 'Creative Commons license provided by ccMixter ccHost metadata.',
      }) ??
      buildUnknownRights({
        playbackPermission,
        attributionText: `"${title}" by ${artist} (ccMixter)`,
        licenseUrl: raw.license_url,
      });

    let releaseDate: string | null = null;
    if (raw.upload_date_format) {
      const parsed = Date.parse(raw.upload_date_format);
      if (Number.isFinite(parsed)) {
        releaseDate = new Date(parsed).toISOString().slice(0, 10);
      }
    }

    const rawTagList = (raw.upload_tags ?? '').split(',');

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: uploadId,
      title,
      artist,
      artistId: raw.user_name ? raw.user_name.trim() : null,
      album: null,
      albumId: null,
      artworkUrl: sanitizeExternalUrl(raw.thumbnail_url),
      duration: pickedFile?.durationSec ?? null,
      releaseDate,
      genre: extractGenreFromTagList(rawTagList),
      sourceUrl,
      playbackType: pickedFile ? 'direct-audio' : sourceUrl ? 'external-link' : 'unsupported',
      availability: pickedFile || sourceUrl ? 'available' : 'unavailable',
      explicit: false,
      rights,
      metadata: {
        directAudioUrl: pickedFile?.url ?? null,
        audioStreamUrl: pickedFile?.url ?? null,
        mimeType: pickedFile?.mimeType ?? null,
        artistPageUrl: raw.artist_page_url ?? null,
        tags: raw.upload_tags ?? null,
      },
    });
  }
}
