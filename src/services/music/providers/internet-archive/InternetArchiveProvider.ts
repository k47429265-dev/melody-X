import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import {
  cleanText,
  normalizeAlbum,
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
  ArchiveFileEntry,
  ArchiveItemMetadataResponse,
  ArchiveSearchDoc,
  ArchiveSearchResponse,
} from './archive.types.ts';

const ARCHIVE_SEARCH_ENDPOINT = 'https://archive.org/advancedsearch.php';
const ARCHIVE_METADATA_BASE = 'https://archive.org/metadata';
const ARCHIVE_IMAGE_BASE = 'https://archive.org/services/img';
const ARCHIVE_DETAILS_BASE = 'https://archive.org/details';
const ARCHIVE_DOWNLOAD_BASE = 'https://archive.org/download';

const ALLOWED_AUDIO_FORMATS = new Set([
  'vbr mp3',
  'mp3',
  '128kbps mp3',
  '64kbps mp3',
  'ogg vorbis',
  'flac',
  'mpeg-4 audio',
]);

/**
 * Strips Lucene query operators from user input to prevent malformed or injected queries.
 */
function sanitizeLuceneTerm(input: string): string {
  return input
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasPermittedOpenLicense(doc: {
  licenseurl?: string;
  collection?: string | string[];
  rights?: string;
}): boolean {
  const license = (doc.licenseurl ?? '').toLowerCase();
  if (
    license.includes('creativecommons.org') ||
    license.includes('publicdomain') ||
    license.includes('/zero/')
  ) {
    return true;
  }

  const collections = Array.isArray(doc.collection)
    ? doc.collection
    : doc.collection
      ? [doc.collection]
      : [];
  const lowerCollections = collections.map((c) => c.toLowerCase());
  if (
    lowerCollections.includes('etree') ||
    lowerCollections.includes('netlabels') ||
    lowerCollections.includes('audio_music')
  ) {
    return true;
  }

  return false;
}

function compactCollections(collection?: string | string[]): string[] {
  const list = Array.isArray(collection)
    ? collection
    : collection
      ? [collection]
      : [];
  return list
    .filter((entry) => !entry.toLowerCase().startsWith('fav-'))
    .slice(0, 6);
}

function isPlayableAudioFile(file: ArchiveFileEntry): boolean {
  const format = (file.format ?? '').toLowerCase();
  const name = file.name.toLowerCase();
  return (
    ALLOWED_AUDIO_FORMATS.has(format) ||
    name.endsWith('.mp3') ||
    name.endsWith('.ogg')
  );
}

export interface InternetArchiveProviderOptions {
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

export class InternetArchiveProvider implements MusicProvider {
  public readonly id = 'archive' as const;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: InternetArchiveProviderOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  getCapabilities(): MusicProviderCapabilities {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: false,
      getTrack: true,
      getAlbum: true,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: true,
    };
  }

  getProviderInfo(): MusicProviderInfo {
    return {
      id: this.id,
      displayName: 'Internet Archive',
      description:
        'Open-access Creative Commons, Public Domain, and Live Music Archive recordings.',
      officialDocsUrl: 'https://archive.org/developers/',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Scoped to Creative Commons, Public Domain, netlabels, and Live Music Archive (etree) items; uploader-declared rights are parsed conservatively and marked unverified/unknown when unclear.',
      attributionPolicy:
        'Displays contributor/creator, collection provenance, and canonical archive.org details link.',
      rateLimitSummary:
        'Public metadata & advancedsearch API; no key required; polite User-Agent & caching recommended.',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      limitations: [
        'Search results are scoped strictly to open Creative Commons, Public Domain, and Live Music Archive (etree/netlabels) audio collections.',
        'Does not provide dedicated standalone artist profile endpoints.',
        'Uploader-declared rights metadata should be verified at archive.org before redistribution.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const { docs, numFound } = await this.executeAdvancedSearch(params, 'track');
    const items = docs.map((doc) => this.mapDocToTrack(doc));
    const seen = (params.page - 1) * params.limit + docs.length;
    return {
      supported: true,
      items,
      total: numFound,
      hasMore: seen < numFound,
    };
  }

  async searchAlbums(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedAlbum>> {
    const { docs, numFound } = await this.executeAdvancedSearch(params, 'album');
    const items = docs.map((doc) => this.mapDocToAlbum(doc));
    const seen = (params.page - 1) * params.limit + docs.length;
    return {
      supported: true,
      items,
      total: numFound,
      hasMore: seen < numFound,
    };
  }

  async searchArtists(): Promise<ProviderListResult<UnifiedArtist>> {
    return unsupportedListResult(
      'Internet Archive indexes audio recordings and collections rather than standalone artist profiles.',
    );
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const payload = await this.fetchItemMetadata(providerTrackId, signal);
    if (!payload?.metadata?.identifier) {
      return { supported: true, item: null };
    }
    if (!hasPermittedOpenLicense(payload.metadata)) {
      return { supported: true, item: null };
    }

    const audioFiles = (payload.files ?? []).filter(isPlayableAudioFile);
    const primaryFile = audioFiles.find((f) => f.name.toLowerCase().endsWith('.mp3')) ?? audioFiles[0];
    const identifier = payload.metadata.identifier;
    const directAudioUrl = primaryFile
      ? `${ARCHIVE_DOWNLOAD_BASE}/${encodeURIComponent(identifier)}/${encodeURIComponent(primaryFile.name)}`
      : null;

    const title = cleanText(payload.metadata.title, identifier);
    const artist = cleanText(payload.metadata.creator, 'Internet Archive Contributor');
    const rights = this.buildRightsMetadata({
      licenseUrl: payload.metadata.licenseurl,
      rightsText: payload.metadata.rights,
      title,
      creator: artist,
      playbackPermission: directAudioUrl ? 'direct-stream-allowed' : 'official-embed-only',
    });

    const item = normalizeTrack({
      providerId: this.id,
      providerTrackId: identifier,
      title,
      artist,
      album: title,
      albumId: identifier,
      artworkUrl: `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`,
      duration: parseFlexibleDuration(primaryFile?.length),
      releaseDate: payload.metadata.date ?? (payload.metadata.year ? String(payload.metadata.year) : null),
      genre: cleanText(payload.metadata.subject) || null,
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      playbackType: directAudioUrl ? 'direct-audio' : 'official-embed',
      availability: 'available',
      rights,
      metadata: {
        licenseUrl: payload.metadata.licenseurl ?? null,
        rights: payload.metadata.rights ?? null,
        collection: compactCollections(payload.metadata.collection),
        directAudioUrl,
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`,
        audioFileCount: audioFiles.length,
      },
    });

    return { supported: true, item };
  }

  async getAlbum(
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const payload = await this.fetchItemMetadata(providerAlbumId, signal);
    if (!payload?.metadata?.identifier) {
      return { supported: true, item: null };
    }
    if (!hasPermittedOpenLicense(payload.metadata)) {
      return { supported: true, item: null };
    }

    const identifier = payload.metadata.identifier;
    const albumTitle = cleanText(payload.metadata.title, identifier);
    const artistName = cleanText(payload.metadata.creator, 'Internet Archive Contributor');
    const artworkUrl = `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`;
    const releaseDate =
      payload.metadata.date ?? (payload.metadata.year ? String(payload.metadata.year) : null);

    const mp3Files = (payload.files ?? []).filter(
      (f) => f.name.toLowerCase().endsWith('.mp3') && !f.name.toLowerCase().includes('_64kb'),
    );
    const audioFiles =
      mp3Files.length > 0 ? mp3Files : (payload.files ?? []).filter(isPlayableAudioFile);

    const tracks = audioFiles.slice(0, 50).map((file, idx) =>
      normalizeTrack({
        providerId: this.id,
        providerTrackId: `${identifier}::${file.name}`,
        title: cleanText(file.title, file.name.replace(/\.[^.]+$/, '')),
        artist: cleanText(file.creator, artistName),
        album: cleanText(file.album, albumTitle),
        albumId: identifier,
        artworkUrl,
        duration: parseFlexibleDuration(file.length),
        releaseDate,
        genre: cleanText(payload.metadata?.subject) || null,
        sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
        playbackType: 'direct-audio',
        availability: 'available',
        metadata: {
          trackNumber: file.track ?? String(idx + 1),
          directAudioUrl: `${ARCHIVE_DOWNLOAD_BASE}/${encodeURIComponent(identifier)}/${encodeURIComponent(file.name)}`,
          format: file.format ?? null,
          licenseUrl: payload.metadata?.licenseurl ?? null,
        },
      }),
    );

    const album = normalizeAlbum({
      providerId: this.id,
      providerAlbumId: identifier,
      title: albumTitle,
      artist: artistName,
      artworkUrl,
      releaseDate,
      trackCount: tracks.length,
      tracks,
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      metadata: {
        licenseUrl: payload.metadata.licenseurl ?? null,
        rights: payload.metadata.rights ?? null,
        collection: compactCollections(payload.metadata.collection),
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`,
      },
    });

    return { supported: true, item: album };
  }

  async getArtist(): Promise<ProviderSingleResult<UnifiedArtist>> {
    return unsupportedSingleResult(
      'Internet Archive does not provide standalone artist profile records.',
    );
  }

  private async executeAdvancedSearch(
    params: ProviderSearchParams,
    mode: 'track' | 'album',
  ): Promise<{ docs: ArchiveSearchDoc[]; numFound: number }> {
    const cleanQuery = sanitizeLuceneTerm(params.query);
    if (!cleanQuery) {
      return { docs: [], numFound: 0 };
    }

    const rawWords = cleanQuery.split(/\s+/).filter(Boolean);
    const stopWords = new Set(['a', 'an', 'and', 'at', 'by', 'for', 'in', 'is', 'of', 'on', 'or', 'the', 'to', 'with']);
    const meaningfulWords = rawWords.filter((w) => w.length > 1 && !stopWords.has(w.toLowerCase()));
    const queryWords = meaningfulWords.length > 0 ? meaningfulWords : rawWords;
    const coreClause =
      rawWords.length > 1
        ? `title:"${cleanQuery}"^4 OR creator:"${cleanQuery}"^3 OR (${queryWords.join(' AND ')})`
        : cleanQuery;

    const licenseClause =
      '(licenseurl:*creativecommons* OR licenseurl:*publicdomain* OR collection:etree OR collection:netlabels)';
    const collectionBias =
      '(collection:netlabels OR collection:etree OR collection:audio_music)';

    const luceneQuery = `(${coreClause}) AND mediatype:audio AND ${collectionBias} AND ${licenseClause}`;

    const url = new URL(ARCHIVE_SEARCH_ENDPOINT);
    url.searchParams.set('q', luceneQuery);
    const fields = [
      'identifier',
      'title',
      'creator',
      'date',
      'year',
      'mediatype',
      'collection',
      'subject',
      'licenseurl',
      'rights',
      'downloads',
      'format',
    ];
    for (const field of fields) {
      url.searchParams.append('fl[]', field);
    }
    if (rawWords.length <= 1) {
      url.searchParams.append('sort[]', 'downloads desc');
    }
    url.searchParams.set('rows', String(params.limit));
    url.searchParams.set('page', String(params.page));
    url.searchParams.set('output', 'json');

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UnifiedMusic/0.6.0 (Open Audio Discovery)',
      },
      signal: params.signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Internet Archive',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as ArchiveSearchResponse;
    if (!payload?.response || !Array.isArray(payload.response.docs)) {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Internet Archive returned an unexpected search response.',
        providerId: this.id,
      });
    }

    const permittedDocs = payload.response.docs.filter(
      (doc) => Boolean(doc.identifier) && hasPermittedOpenLicense(doc),
    );

    return {
      docs: permittedDocs,
      numFound: payload.response.numFound ?? permittedDocs.length,
    };
  }

  private async fetchItemMetadata(
    identifier: string,
    signal?: AbortSignal,
  ): Promise<ArchiveItemMetadataResponse | null> {
    const cleanId = identifier.trim();
    if (!cleanId || !/^[a-zA-Z0-9._-]+$/.test(cleanId)) {
      return null;
    }

    const url = `${ARCHIVE_METADATA_BASE}/${encodeURIComponent(cleanId)}`;
    const response = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UnifiedMusic/0.3 (Open Audio Discovery)',
      },
      signal,
    });

    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw classifyHttpStatus(response.status, this.id, 'Internet Archive');
    }

    return (await response.json()) as ArchiveItemMetadataResponse;
  }

  private buildRightsMetadata(input: {
    licenseUrl?: string | null;
    rightsText?: string | null;
    title: string;
    creator: string;
    playbackPermission: 'direct-stream-allowed' | 'official-embed-only';
  }): TrackRightsMetadata {
    const parsed = parseCreativeCommonsOrPdRights({
      licenseUrl: input.licenseUrl,
      licenseCode: input.rightsText,
      creator: input.creator,
      title: input.title,
      playbackPermission: input.playbackPermission,
      verificationStatus: 'unverified',
      sourceNotice:
        'Uploader-declared license on Internet Archive. Verify rights on the archive.org details page before redistribution.',
    });
    if (parsed) return parsed;

    return buildUnknownRights({
      playbackPermission: input.playbackPermission,
      attributionText: `"${input.title}" by ${input.creator} (Internet Archive)`,
      licenseUrl: input.licenseUrl,
      notice:
        'Live Music Archive / netlabel item without a parsed CC license URL. Free to listen via Internet Archive; verify redistribution terms at source.',
    });
  }

  private mapDocToTrack(doc: ArchiveSearchDoc): UnifiedTrack {
    const identifier = doc.identifier;
    const formats = doc.format ?? [];
    const hasMp3 = formats.some((f) => f.toLowerCase().includes('mp3'));
    const title = cleanText(doc.title, identifier);
    const artist = cleanText(doc.creator, 'Internet Archive Contributor');
    const rights = this.buildRightsMetadata({
      licenseUrl: doc.licenseurl,
      rightsText: doc.rights,
      title,
      creator: artist,
      playbackPermission: hasMp3 ? 'direct-stream-allowed' : 'official-embed-only',
    });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: identifier,
      title,
      artist,
      album: title,
      albumId: identifier,
      artworkUrl: `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`,
      duration: null,
      releaseDate: doc.date ?? (doc.year ? String(doc.year) : null),
      genre: cleanText(doc.subject) || null,
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      playbackType: hasMp3 ? 'direct-audio' : 'official-embed',
      availability: 'available',
      explicit: false,
      rights,
      metadata: {
        licenseUrl: doc.licenseurl ?? null,
        rights: doc.rights ?? null,
        collection: compactCollections(doc.collection),
        downloads: doc.downloads ?? 0,
        formats,
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`,
      },
    });
  }

  private mapDocToAlbum(doc: ArchiveSearchDoc): UnifiedAlbum {
    const identifier = doc.identifier;
    const title = cleanText(doc.title, identifier);
    const artist = cleanText(doc.creator, 'Internet Archive Contributor');
    const rights = this.buildRightsMetadata({
      licenseUrl: doc.licenseurl,
      rightsText: doc.rights,
      title,
      creator: artist,
      playbackPermission: 'official-embed-only',
    });

    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: identifier,
      title,
      artist,
      artworkUrl: `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`,
      releaseDate: doc.date ?? (doc.year ? String(doc.year) : null),
      trackCount: null,
      tracks: [],
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      rights,
      metadata: {
        licenseUrl: doc.licenseurl ?? null,
        rights: doc.rights ?? null,
        collection: compactCollections(doc.collection),
        downloads: doc.downloads ?? 0,
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`,
      },
    });
  }
}
