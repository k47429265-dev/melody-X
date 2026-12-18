import { classifyHttpStatus, MusicEngineError } from '../../core/errors.ts';
import { cleanText, normalizeTrack, sanitizeExternalUrl } from '../../core/MusicNormalizer.ts';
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
import { validateSafePublicHttpsAudioUrl } from '../../../playback/MediaUrlValidator.ts';
import type { RadioBrowserStationRaw } from './radiobrowser.types.ts';

const RADIO_BROWSER_API_BASE = 'https://de1.api.radio-browser.info/json';

export interface RadioBrowserProviderOptions {
  enabled?: boolean;
  fetchFn?: typeof fetch;
}

function pickPrimaryTagGenre(tags?: string): string {
  if (!tags) return 'Live Radio';
  const parts = tags
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && t.length <= 28);
  if (parts.length === 0) return 'Live Radio';
  const first = parts[0];
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export class RadioBrowserProvider implements MusicProvider {
  public readonly id = 'radiobrowser' as const;
  private readonly enabled: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(options: RadioBrowserProviderOptions = {}) {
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
      displayName: 'Radio Browser',
      description:
        'Community-maintained global directory of free live internet radio stations via the public Radio Browser API (no API key required).',
      officialDocsUrl: 'https://de1.api.radio-browser.info/',
      integrationStatus: 'configured-and-tested',
      lifecycleStatus: 'configured',
      licensingSummary:
        'Public live broadcast streams submitted by community contributors; filtered to secure HTTPS stations only.',
      attributionPolicy:
        'Credits station name, genre tags, and official station homepage link.',
      rateLimitSummary: 'Public community REST API; fair-use caching and request caps apply.',
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: [],
      limitations: [
        'Only live HTTPS radio streams are surfaced to guarantee browser and Android mixed-content safety.',
        'Live radio streams are continuous broadcasts without fixed track durations or offline downloading.',
      ],
      isMock: false,
      capabilities: this.getCapabilities(),
    };
  }

  async searchTracks(
    params: ProviderSearchParams,
  ): Promise<ProviderListResult<UnifiedTrack>> {
    const offset = (params.page - 1) * params.limit;
    const trimmed = params.query.trim();
    const fetchLimit = String(Math.min(Math.max(params.limit * 2, 10), 40));

    // Query both station name and genre tag on page 1 so searches like "jazz" or "ambient" match live stations
    const namePromise = this.requestStations(
      '/stations/search',
      {
        name: trimmed,
        hidebroken: 'true',
        order: 'clickcount',
        reverse: 'true',
        limit: fetchLimit,
        offset: String(offset),
      },
      params.signal,
    );

    const shouldAlsoQueryTag =
      trimmed.length >= 2 && trimmed.length <= 24 && !trimmed.includes(' ');
    const tagPromise = shouldAlsoQueryTag
      ? this.requestStations(
          '/stations/search',
          {
            tag: trimmed.toLowerCase(),
            hidebroken: 'true',
            order: 'clickcount',
            reverse: 'true',
            limit: String(Math.min(params.limit, 15)),
            offset: String(offset),
          },
          params.signal,
        )
      : Promise.resolve([] as RadioBrowserStationRaw[]);

    const [nameSettled, tagSettled] = await Promise.allSettled([namePromise, tagPromise]);
    if (nameSettled.status === 'rejected' && (!shouldAlsoQueryTag || tagSettled.status === 'rejected')) {
      throw nameSettled.reason;
    }

    const byName = nameSettled.status === 'fulfilled' ? nameSettled.value : [];
    const byTag = tagSettled.status === 'fulfilled' ? tagSettled.value : [];

    const seen = new Set<string>();
    const combined: RadioBrowserStationRaw[] = [];
    for (const station of [...byName, ...byTag]) {
      const uuid = station?.stationuuid?.trim();
      if (!uuid || seen.has(uuid)) continue;
      seen.add(uuid);
      combined.push(station);
    }

    const mapped = combined
      .filter((station) => {
        if (station.lastcheckok === 0) return false;
        const safeUrl = validateSafePublicHttpsAudioUrl(station.url_resolved || station.url);
        return Boolean(safeUrl);
      })
      .slice(0, params.limit)
      .map((station) => this.mapStationToTrack(station));

    return {
      supported: true,
      items: mapped,
      hasMore: byName.length >= Number(fetchLimit),
    };
  }

  async searchAlbums(): Promise<ProviderListResult<UnifiedAlbum>> {
    return unsupportedListResult('Radio Browser indexes live stations rather than albums.');
  }

  async searchArtists(): Promise<ProviderListResult<UnifiedArtist>> {
    return unsupportedListResult('Radio Browser indexes live stations rather than artists.');
  }

  async getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };

    const stations = await this.requestStations(
      '/stations/byuuid',
      { uuids: cleanId },
      signal,
    );
    const first = stations[0];
    if (!first?.stationuuid) {
      return { supported: true, item: null };
    }
    const safeUrl = validateSafePublicHttpsAudioUrl(first.url_resolved || first.url);
    if (!safeUrl) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapStationToTrack(first) };
  }

  async getAlbum(): Promise<ProviderSingleResult<UnifiedAlbum>> {
    return unsupportedSingleResult('Radio Browser does not expose album endpoints.');
  }

  async getArtist(): Promise<ProviderSingleResult<UnifiedArtist>> {
    return unsupportedSingleResult('Radio Browser does not expose artist endpoints.');
  }

  private async requestStations(
    path: string,
    queryParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<RadioBrowserStationRaw[]> {
    const url = new URL(`${RADIO_BROWSER_API_BASE}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }

    const response = await this.fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'UnifiedMusic/1.1 (Live Radio Discovery)',
      },
      signal,
    });

    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        'Radio Browser',
        response.headers.get('Retry-After'),
      );
    }

    const payload = (await response.json()) as unknown;
    if (!Array.isArray(payload)) {
      throw new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: 'Radio Browser returned an unexpected response payload.',
        providerId: this.id,
      });
    }

    return payload as RadioBrowserStationRaw[];
  }

  private mapStationToTrack(station: RadioBrowserStationRaw): UnifiedTrack {
    const uuid = String(station.stationuuid ?? '');
    const title = cleanText(station.name, 'Live Radio Station');
    const countryLabel = station.countrycode?.trim() || station.country?.trim() || 'Global';
    const genre = pickPrimaryTagGenre(station.tags);
    const streamUrl = validateSafePublicHttpsAudioUrl(station.url_resolved || station.url);
    const sourceUrl = sanitizeExternalUrl(station.homepage) ?? streamUrl;

    const artistSubtitle = `${genre} · ${countryLabel} Live Radio`;

    const rights = buildProviderRestrictedRights({
      providerName: 'Radio Browser',
      playbackPermission: streamUrl ? 'direct-stream-allowed' : 'external-link-only',
      licenseName: 'Live Internet Radio Broadcast (Streaming Only)',
      licenseUrl: sourceUrl,
      attributionText: title,
      notice: 'Live community radio stream; offline caching is disabled.',
    });

    return normalizeTrack({
      providerId: this.id,
      providerTrackId: uuid,
      title,
      artist: artistSubtitle,
      artistId: null,
      album: 'Live Radio Broadcast',
      albumId: null,
      artworkUrl: sanitizeExternalUrl(station.favicon),
      duration: null,
      releaseDate: null,
      genre,
      sourceUrl,
      playbackType: streamUrl ? 'direct-audio' : 'external-link',
      availability: streamUrl ? 'available' : 'unavailable',
      explicit: false,
      rights,
      metadata: {
        directAudioUrl: streamUrl,
        audioStreamUrl: streamUrl,
        isLiveStream: true,
        codec: station.codec ?? null,
        bitrate: station.bitrate ?? null,
        countryCode: station.countrycode ?? null,
        clickCount: station.clickcount ?? 0,
      },
    });
  }
}
