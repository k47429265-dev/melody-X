import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  cleanText,
  normalizeTrack,
  parseFlexibleDuration,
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
  type TrackRightsMetadata,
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
import type {
  WikimediaImageInfoRaw,
  WikimediaPageRaw,
  WikimediaQueryResponse,
} from './wikimedia.types.ts';

const WIKIMEDIA_API_ENDPOINT = 'https://commons.wikimedia.org/w/api.php';
const WIKIMEDIA_USER_AGENT =
  'UnifiedMusic/0.6.0 (https://unifiedmusic.local; open-audio-discovery)';

const PLAYABLE_WIKIMEDIA_MIMES = new Set([
  'audio/ogg',
  'application/ogg',
  'audio/mpeg',
  'audio/mp3',
  'audio/flac',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'audio/mp4',
]);

export interface WikimediaProviderOptions {
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

function sanitizeSearchTerms(input: string): string {
  return input
    .replace(/[{}[\]"<>\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanWikimediaTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^File:/i, '')
    .replace(/\.(ogg|oga|mp3|flac|wav|opus|m4a|webm)$/i, '')
    .replace(/_/g, ' ')
    .trim();
}

function isPlayableAudioInfo(info?: WikimediaImageInfoRaw): info is WikimediaImageInfoRaw {
  if (!info?.url) return false;
  const mime = (info.mime ?? '').toLowerCase();
  if (PLAYABLE_WIKIMEDIA_MIMES.has(mime) || mime.startsWith('audio/')) {
    return true;
  }
  const lowerUrl = info.url.toLowerCase();
  return (
    lowerUrl.endsWith('.ogg') ||
    lowerUrl.endsWith('.oga') ||
    lowerUrl.endsWith('.mp3') ||
    lowerUrl.endsWith('.flac') ||
    lowerUrl.endsWith('.wav')
  );
}

export class WikimediaProvider implements MusicProvider {
  public readonly id = 'wikimedia' as const;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: WikimediaProviderOptions = {}) {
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
      displayName: 'Wikimedia Commons',
      description:
        'Public Domain and Creative Commons classical, archival, and acoustic audio recordings via the official MediaWiki Action API.',
      officialDocsUrl: 'https://www.mediawiki.org/wiki/API:Main_page',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Structured Public Domain and Creative Commons rights parsed directly from Wikimedia Commons extmetadata.',
      attributionPolicy:
        'Displays parsed Artist/Creator credit, LicenseShortName, and direct Commons file description link.',
      rateLimitSummary:
        'Free anonymous access with polite User-Agent header; follows Wikimedia API etiquette guidelines.',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      limitations: [
        'Wikimedia Commons stores individual media files rather than structured album or artist pages (searchAlbums/searchArtists return unsupported).',
        'Many classical recordings are encoded in Ogg Vorbis (.ogg/.oga), which plays natively on Chromium/Firefox/Android WebView and may require fallback links on older Safari versions.',
        'Uploader-supplied extmetadata is normalized conservatively; ambiguous licenses are marked unknown rather than assumed.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const cleanQuery = sanitizeSearchTerms(params.query);
    if (!cleanQuery) {
      return { supported: true, items: [], total: 0, hasMore: false };
    }

    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      {
        action: 'query',
        format: 'json',
        generator: 'search',
        gsrnamespace: '6',
        gsrsearch: `filetype:audio ${cleanQuery}`,
        gsrlimit: String(Math.min(params.limit, 25)),
        gsroffset: String(offset),
        prop: 'imageinfo',
        iiprop: 'url|mime|size|extmetadata|metadata',
      },
      params.signal,
    );

    const pages = Object.values(data.query?.pages ?? {});
    const items: UnifiedTrack[] = [];

    for (const page of pages) {
      const mapped = this.mapPageToTrack(page);
      if (mapped) {
        items.push(mapped);
      }
    }

    return {
      supported: true,
      items,
      total: data.query?.searchinfo?.totalhits ?? items.length,
      hasMore: Boolean(data.continue?.gsroffset),
    };
  }

  async searchAlbums(): Promise<ProviderListResult<UnifiedAlbum>> {
    return unsupportedListResult(
      'Wikimedia Commons indexes individual audio files rather than album records.',
    );
  }

  async searchArtists(): Promise<ProviderListResult<UnifiedArtist>> {
    return unsupportedListResult(
      'Wikimedia Commons does not provide a dedicated artist profile endpoint.',
    );
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };

    const queryParams: Record<string, string> = {
      action: 'query',
      format: 'json',
      prop: 'imageinfo',
      iiprop: 'url|mime|size|extmetadata|metadata',
    };

    if (/^\d+$/.test(cleanId)) {
      queryParams.pageids = cleanId;
    } else {
      queryParams.titles = cleanId.startsWith('File:') ? cleanId : `File:${cleanId}`;
    }

    const data = await this.request(queryParams, signal);
    const pages = Object.values(data.query?.pages ?? {});
    const first = pages[0];
    if (!first) {
      return { supported: true, item: null };
    }

    return { supported: true, item: this.mapPageToTrack(first) };
  }

  async getAlbum(): Promise<ProviderSingleResult<UnifiedAlbum>> {
    return unsupportedSingleResult(
      'Wikimedia Commons does not provide structured album endpoints.',
    );
  }

  async getArtist(): Promise<ProviderSingleResult<UnifiedArtist>> {
    return unsupportedSingleResult(
      'Wikimedia Commons does not provide structured artist endpoints.',
    );
  }

  private async request(
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<WikimediaQueryResponse> {
    const url = new URL(WIKIMEDIA_API_ENDPOINT);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': WIKIMEDIA_USER_AGENT,
      },
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Wikimedia Commons',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as WikimediaQueryResponse | null;
    if (!payload || typeof payload !== 'object') {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Wikimedia Commons returned an unreadable payload.',
        providerId: this.id,
      });
    }

    return payload;
  }

  private mapPageToTrack(page: WikimediaPageRaw): UnifiedTrack | null {
    const info = page.imageinfo?.[0];
    if (!isPlayableAudioInfo(info)) {
      return null;
    }

    const ext = info.extmetadata ?? {};
    const rawObjectName = stripHtmlToPlainText(ext.ObjectName?.value);
    const title = cleanText(
      rawObjectName || cleanWikimediaTitle(page.title ?? ''),
      'Wikimedia Audio Recording',
    );
    const artist = cleanText(
      stripHtmlToPlainText(ext.Artist?.value) || stripHtmlToPlainText(ext.Credit?.value),
      'Wikimedia Commons Contributor',
    );

    const licenseShort = stripHtmlToPlainText(ext.LicenseShortName?.value);
    const licenseUrl = stripHtmlToPlainText(ext.LicenseUrl?.value) || null;
    const usageTerms = stripHtmlToPlainText(ext.UsageTerms?.value);
    const dateCreated = stripHtmlToPlainText(ext.DateTimeOriginal?.value) || null;

    const directAudioUrl = info.url ?? null;
    const sourceUrl = info.descriptionurl ?? directAudioUrl;

    const rights: TrackRightsMetadata =
      parseCreativeCommonsOrPdRights({
        licenseUrl,
        licenseCode: `${licenseShort} ${usageTerms}`,
        creator: artist,
        title,
        playbackPermission: directAudioUrl ? 'direct-stream-allowed' : 'external-link-only',
        verificationStatus: 'verified',
      }) ??
      buildUnknownRights({
        playbackPermission: directAudioUrl ? 'direct-stream-allowed' : 'external-link-only',
        attributionText: `"${title}" by ${artist} (Wikimedia Commons)`,
        licenseUrl,
        notice: licenseShort
          ? `Wikimedia Commons reports "${licenseShort}". Verify reuse terms on the file description page.`
          : undefined,
      });

    const providerTrackId =
      page.pageid != null ? String(page.pageid) : (page.title ?? title);

    return normalizeTrack({
      providerId: this.id,
      providerTrackId,
      title,
      artist,
      artistId: null,
      album: 'Wikimedia Commons Audio',
      albumId: null,
      artworkUrl: null,
      duration: parseFlexibleDuration(info.duration),
      releaseDate: dateCreated ? dateCreated.slice(0, 10) : null,
      genre: 'Open Audio',
      sourceUrl,
      playbackType: directAudioUrl ? 'direct-audio' : 'external-link',
      availability: directAudioUrl ? 'available' : 'unavailable',
      explicit: false,
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        mime: info.mime ?? null,
        sizeBytes: info.size ?? null,
        pageTitle: page.title ?? null,
        licenseShortName: licenseShort || null,
        licenseUrl,
      },
    });
  }
}
