import {
  isPrivateHost,
  sanitizeSafeImageUrl,
  validateAuthorizedDirectAudioUrl,
  validateSafeExternalPlaybackUrl,
} from '../../../playback/MediaUrlValidator.ts';
import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  cleanText,
  normalizeAlbum,
  normalizeArtist,
  normalizeTrack,
  parseFlexibleDuration,
} from '../../core/MusicNormalizer.ts';
import type { MusicProvider } from '../../core/MusicProvider.ts';
import { buildProviderRestrictedRights } from '../../core/RightsMetadata.ts';
import type {
  MusicAvailability,
  MusicPlaybackType,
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
  JioSaavnAlbumRaw,
  JioSaavnApiEnvelope,
  JioSaavnArtistMini,
  JioSaavnArtistRaw,
  JioSaavnMediaVariant,
  JioSaavnSearchPayload,
  JioSaavnSongRaw,
} from './jiosaavn.types.ts';

export const DEFAULT_JIOSAAVN_API_BASE = 'https://saavn.sumit.co/api';

const QUALITY_RANK: ReadonlyArray<string> = ['320kbps', '160kbps', '96kbps', '48kbps', '12kbps'];
const IMAGE_RANK: ReadonlyArray<string> = ['500x500', '150x150', '50x50'];

export interface JioSaavnProviderOptions {
  baseUrl?: string;
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

function decodeHtmlEntities(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#x27;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function validateBaseUrl(rawUrl?: string): { validUrl: string | null; reason: string | null } {
  const candidate = rawUrl?.trim() || DEFAULT_JIOSAAVN_API_BASE;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') {
      return { validUrl: null, reason: 'JIOSAAVN_API_BASE_URL must use HTTPS.' };
    }
    if (parsed.username || parsed.password) {
      return { validUrl: null, reason: 'JIOSAAVN_API_BASE_URL must not contain credentials.' };
    }
    if (isPrivateHost(parsed.hostname)) {
      return {
        validUrl: null,
        reason: 'JIOSAAVN_API_BASE_URL must not point to a private, local, or internal host.',
      };
    }
    return { validUrl: parsed.toString().replace(/\/+$/, ''), reason: null };
  } catch {
    return { validUrl: null, reason: 'JIOSAAVN_API_BASE_URL is not a valid URL.' };
  }
}

function pickBestImage(
  image: JioSaavnMediaVariant[] | string | null | undefined,
): string | null {
  if (!image) return null;
  if (typeof image === 'string') {
    return sanitizeSafeImageUrl(image);
  }
  if (!Array.isArray(image) || image.length === 0) return null;

  for (const preferred of IMAGE_RANK) {
    const match = image.find((item) => item?.quality === preferred);
    const candidate = match?.url ?? match?.link;
    const safe = sanitizeSafeImageUrl(candidate);
    if (safe) return safe;
  }

  for (let i = image.length - 1; i >= 0; i -= 1) {
    const safe = sanitizeSafeImageUrl(image[i]?.url ?? image[i]?.link);
    if (safe) return safe;
  }
  return null;
}

function pickBestDownloadUrl(
  variants: JioSaavnMediaVariant[] | null | undefined,
): { url: string | null; quality: string | null } {
  if (!Array.isArray(variants) || variants.length === 0) {
    return { url: null, quality: null };
  }

  for (const quality of QUALITY_RANK) {
    const match = variants.find((item) => item?.quality === quality);
    const validated = validateAuthorizedDirectAudioUrl(match?.url ?? match?.link, 'jiosaavn');
    if (validated) {
      return { url: validated, quality };
    }
  }

  for (let i = variants.length - 1; i >= 0; i -= 1) {
    const validated = validateAuthorizedDirectAudioUrl(
      variants[i]?.url ?? variants[i]?.link,
      'jiosaavn',
    );
    if (validated) {
      return { url: validated, quality: variants[i]?.quality ?? null };
    }
  }

  return { url: null, quality: null };
}

function extractPrimaryArtists(raw: {
  artists?: { primary?: JioSaavnArtistMini[]; all?: JioSaavnArtistMini[] };
  primaryArtists?: string | JioSaavnArtistMini[];
  primaryArtistsId?: string;
}): { name: string; id: string | null } {
  const primaryList = raw.artists?.primary?.length
    ? raw.artists.primary
    : Array.isArray(raw.primaryArtists)
      ? raw.primaryArtists
      : raw.artists?.all;

  if (Array.isArray(primaryList) && primaryList.length > 0) {
    const names = primaryList
      .map((a) => decodeHtmlEntities(a?.name))
      .filter(Boolean);
    const firstId = primaryList.find((a) => a?.id)?.id ?? null;
    if (names.length > 0) {
      return {
        name: cleanText(names.join(', '), 'JioSaavn Artist'),
        id: firstId ? String(firstId) : null,
      };
    }
  }

  if (typeof raw.primaryArtists === 'string' && raw.primaryArtists.trim()) {
    return {
      name: cleanText(decodeHtmlEntities(raw.primaryArtists), 'JioSaavn Artist'),
      id: raw.primaryArtistsId?.split(',')[0]?.trim() || null,
    };
  }

  return { name: 'JioSaavn Artist', id: null };
}

export class JioSaavnProvider implements MusicProvider {
  public readonly id = 'jiosaavn' as const;
  private readonly baseUrl: string | null;
  private readonly configErrorReason: string | null;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: JioSaavnProviderOptions = {}) {
    const validated = validateBaseUrl(options.baseUrl);
    this.baseUrl = validated.validUrl;
    this.configErrorReason = validated.reason;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  getCapabilities(): MusicProviderCapabilities {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: true,
      getTrack: true,
      getAlbum: true,
      getArtist: true,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    const configured = Boolean(this.baseUrl);
    return {
      id: this.id,
      displayName: 'JioSaavn',
      description:
        'South Asian & global music catalog via configurable JioSaavn REST API (full-length AAC/MP4 streams up to 320kbps).',
      officialDocsUrl: 'https://saavn.sumit.co/',
      integrationStatus: configured ? 'configured-and-tested' : 'implemented-not-configured',
      lifecycleStatus: configured ? 'configured' : 'requires-credentials',
      licensingSummary:
        'Streams are resolved from JioSaavn CDN endpoints when permitted by upstream API metadata; offline download/export is disabled.',
      attributionPolicy:
        'Displays track title, artist, album, label copyright, and canonical JioSaavn link.',
      rateLimitSummary:
        'Configurable REST endpoint (`JIOSAAVN_API_BASE_URL`, defaults to https://saavn.sumit.co/api).',
      enabled: this.enabled,
      configured,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ['JIOSAAVN_API_BASE_URL'],
      limitations: [
        this.configErrorReason ??
          'Audio streams are served strictly from verified JioSaavn CDN domains (saavncdn.com / jiosaavn.com).',
        'Offline caching/downloading is disabled for JioSaavn catalog streams.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const payload = await this.request<JioSaavnSearchPayload<JioSaavnSongRaw> | JioSaavnSongRaw[]>(
      '/search/songs',
      {
        query: params.query,
        page: String(params.page),
        limit: String(params.limit),
      },
      params.signal,
    );

    const results = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.results)
        ? payload.results
        : [];
    const items = results
      .filter((raw) => Boolean(raw?.id))
      .map((raw) => this.mapSong(raw));

    const total = !Array.isArray(payload) && typeof payload?.total === 'number'
      ? payload.total
      : undefined;

    return {
      supported: true,
      items,
      total,
      hasMore:
        total !== undefined
          ? params.page * params.limit < total
          : items.length === params.limit,
    };
  }

  async searchAlbums(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedAlbum>> {
    const payload = await this.request<
      JioSaavnSearchPayload<JioSaavnAlbumRaw> | JioSaavnAlbumRaw[]
    >(
      '/search/albums',
      {
        query: params.query,
        page: String(params.page),
        limit: String(params.limit),
      },
      params.signal,
    );

    const results = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.results)
        ? payload.results
        : [];
    const items = results
      .filter((raw) => Boolean(raw?.id))
      .map((raw) => this.mapAlbum(raw));

    const total = !Array.isArray(payload) && typeof payload?.total === 'number'
      ? payload.total
      : undefined;

    return {
      supported: true,
      items,
      total,
      hasMore:
        total !== undefined
          ? params.page * params.limit < total
          : items.length === params.limit,
    };
  }

  async searchArtists(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedArtist>> {
    const payload = await this.request<
      JioSaavnSearchPayload<JioSaavnArtistRaw> | JioSaavnArtistRaw[]
    >(
      '/search/artists',
      {
        query: params.query,
        page: String(params.page),
        limit: String(params.limit),
      },
      params.signal,
    );

    const results = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.results)
        ? payload.results
        : [];
    const items = results
      .filter((raw) => Boolean(raw?.id))
      .map((raw) => this.mapArtist(raw));

    const total = !Array.isArray(payload) && typeof payload?.total === 'number'
      ? payload.total
      : undefined;

    return {
      supported: true,
      items,
      total,
      hasMore:
        total !== undefined
          ? params.page * params.limit < total
          : items.length === params.limit,
    };
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request<JioSaavnSongRaw[] | JioSaavnSongRaw>(
      `/songs/${encodeURIComponent(cleanId)}`,
      {},
      signal,
    );
    const raw = Array.isArray(data) ? data[0] : data;
    if (!raw?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapSong(raw) };
  }

  async getAlbum(
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const cleanId = providerAlbumId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request<JioSaavnAlbumRaw | JioSaavnAlbumRaw[]>(
      '/albums',
      { id: cleanId },
      signal,
    );
    const raw = Array.isArray(data) ? data[0] : data;
    if (!raw?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapAlbum(raw) };
  }

  async getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const cleanId = providerArtistId.trim();
    if (!cleanId) return { supported: true, item: null };

    const data = await this.request<JioSaavnArtistRaw | JioSaavnArtistRaw[]>(
      `/artists/${encodeURIComponent(cleanId)}`,
      {},
      signal,
    );
    const raw = Array.isArray(data) ? data[0] : data;
    if (!raw?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapArtist(raw) };
  }

  private async request<T>(
    path: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!this.baseUrl) {
      throw new MusicEngineError({
        code: 'PROVIDER_NOT_CONFIGURED',
        message: this.configErrorReason ?? 'JioSaavn API base URL is not safely configured.',
        providerId: this.id,
      });
    }

    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MelodyX/1.0 (JioSaavn Integration)',
      },
      signal,
    });

    if (response.status === 404) {
      return null as T;
    }

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'JioSaavn',
        response.headers.get('Retry-After'),
      );
    }

    const envelope = (await response.json()) as JioSaavnApiEnvelope<T> | null;
    if (!envelope || typeof envelope !== 'object') {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'JioSaavn returned an unexpected empty response.',
        providerId: this.id,
      });
    }

    if ('data' in envelope && envelope.data !== undefined) {
      return envelope.data;
    }

    throw new MusicEngineError({
      code: 'MALFORMED_RESPONSE',
      message: envelope.message || 'JioSaavn returned an unexpected payload format.',
      providerId: this.id,
    });
  }

  private mapSong(raw: JioSaavnSongRaw): UnifiedTrack {
    const title = cleanText(decodeHtmlEntities(raw.name ?? raw.title), 'Untitled JioSaavn Track');
    const artistInfo = extractPrimaryArtists(raw);
    const albumName =
      typeof raw.album === 'object' && raw.album
        ? decodeHtmlEntities(raw.album.name) || null
        : typeof raw.album === 'string'
          ? decodeHtmlEntities(raw.album) || null
          : null;
    const albumId =
      typeof raw.album === 'object' && raw.album?.id ? String(raw.album.id) : null;

    const { url: directAudioUrl, quality } = pickBestDownloadUrl(raw.downloadUrl);
    const sourceUrl = validateSafeExternalPlaybackUrl(raw.url);

    const playbackType: MusicPlaybackType = directAudioUrl
      ? 'direct-audio'
      : sourceUrl
        ? 'external-link'
        : 'unsupported';

    const availability: MusicAvailability = directAudioUrl ? 'available' : 'unavailable';

    const yearStr = raw.year !== null && raw.year !== undefined ? String(raw.year).trim() : '';
    const releaseDate = raw.releaseDate
      ? raw.releaseDate.slice(0, 10)
      : /^\d{4}$/.test(yearStr)
        ? `${yearStr}-01-01`
        : null;

    const rights = buildProviderRestrictedRights({
      providerName: 'JioSaavn',
      playbackPermission: directAudioUrl ? 'direct-stream-allowed' : 'external-link-only',
      licenseName: raw.copyright
        ? decodeHtmlEntities(raw.copyright)
        : 'JioSaavn Streaming Catalog',
      licenseUrl: 'https://www.jiosaavn.com/terms',
      attributionText: `"${title}" by ${artistInfo.name} via JioSaavn`,
      notice: directAudioUrl
        ? 'Authorized for direct in-player streaming via JioSaavn CDN. Offline export is disabled.'
        : 'Direct stream unavailable; open on JioSaavn to view.',
    });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: String(raw.id),
      title,
      artist: artistInfo.name,
      artistId: artistInfo.id,
      album: albumName,
      albumId,
      artworkUrl: pickBestImage(raw.image),
      duration: parseFlexibleDuration(raw.duration),
      releaseDate,
      genre: raw.language ? cleanText(decodeHtmlEntities(raw.language)) : null,
      sourceUrl,
      playbackType,
      availability,
      explicit: Boolean(raw.explicitContent && raw.explicitContent !== '0'),
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        audioBitrate: quality,
        language: raw.language ?? null,
        label: raw.label ? decodeHtmlEntities(raw.label) : null,
        copyright: raw.copyright ? decodeHtmlEntities(raw.copyright) : null,
        playCount: raw.playCount ?? null,
      },
    });
  }

  private mapAlbum(raw: JioSaavnAlbumRaw): UnifiedAlbum {
    const title = cleanText(decodeHtmlEntities(raw.name ?? raw.title), 'Untitled JioSaavn Album');
    const artistInfo = extractPrimaryArtists(raw);
    const tracks = Array.isArray(raw.songs)
      ? raw.songs.filter((s) => Boolean(s?.id)).map((s) => this.mapSong(s))
      : [];

    const yearStr = raw.year !== null && raw.year !== undefined ? String(raw.year).trim() : '';
    const parsedCount =
      typeof raw.songCount === 'number'
        ? raw.songCount
        : typeof raw.songCount === 'string' && /^\d+$/.test(raw.songCount)
          ? Number(raw.songCount)
          : null;

    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: String(raw.id),
      title,
      artist: artistInfo.name,
      artistId: artistInfo.id,
      artworkUrl: pickBestImage(raw.image),
      releaseDate: /^\d{4}$/.test(yearStr) ? `${yearStr}-01-01` : null,
      trackCount: parsedCount ?? (tracks.length > 0 ? tracks.length : null),
      tracks,
      sourceUrl: validateSafeExternalPlaybackUrl(raw.url),
      metadata: {
        language: raw.language ?? null,
        description: raw.description ? decodeHtmlEntities(raw.description) : null,
        playCount: raw.playCount ?? null,
      },
    });
  }

  private mapArtist(raw: JioSaavnArtistRaw): UnifiedArtist {
    const albums = Array.isArray(raw.topAlbums)
      ? raw.topAlbums.filter((a) => Boolean(a?.id)).map((a) => this.mapAlbum(a))
      : [];

    const rawBio = Array.isArray(raw.bio)
      ? raw.bio
          .map((section) => decodeHtmlEntities(section?.text))
          .filter(Boolean)
          .join('\n\n')
      : decodeHtmlEntities(raw.bio);

    return normalizeArtist({
      providerId: this.id,
      providerArtistId: String(raw.id),
      name: cleanText(decodeHtmlEntities(raw.name), 'JioSaavn Artist'),
      artworkUrl: pickBestImage(raw.image),
      biography: rawBio ? cleanText(rawBio) : null,
      genres: raw.dominantLanguage ? [cleanText(raw.dominantLanguage)] : [],
      albums,
      sourceUrl: validateSafeExternalPlaybackUrl(raw.url),
      metadata: {
        isVerified: Boolean(raw.isVerified),
        followerCount: raw.followerCount ?? null,
        role: raw.role ?? null,
      },
    });
  }
}
