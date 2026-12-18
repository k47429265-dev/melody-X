import type {
  MusicProviderCapabilities,
  MusicProviderId,
  MusicProviderInfo,
  ProviderListResult,
  ProviderSearchParams,
  ProviderSingleResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedTrack,
} from './types.ts';

/**
 * Common modular adapter contract implemented by every music discovery provider.
 * Unsupported operations MUST return `{ supported: false, reason }` instead of fake data.
 */
export interface MusicProvider {
  readonly id: MusicProviderId;
  searchTracks(params: ProviderSearchParams): Promise<ProviderListResult<UnifiedTrack>>;
  searchAlbums(params: ProviderSearchParams): Promise<ProviderListResult<UnifiedAlbum>>;
  searchArtists(params: ProviderSearchParams): Promise<ProviderListResult<UnifiedArtist>>;
  getTrack(
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>>;
  getAlbum(
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>>;
  getArtist(
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>>;
  getCapabilities(): MusicProviderCapabilities;
  getProviderInfo(): MusicProviderInfo;
}

export function unsupportedListResult<T>(reason: string): ProviderListResult<T> {
  return { supported: false, reason };
}

export function unsupportedSingleResult<T>(reason: string): ProviderSingleResult<T> {
  return { supported: false, reason };
}
