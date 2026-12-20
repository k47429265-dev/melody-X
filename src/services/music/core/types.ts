import type { TrackRightsMetadata } from './RightsMetadata.ts';

/**
 * Phase 3 & Phase 6 Unified Music Discovery Engine — Normalized Core Models.
 * Keeps provider-specific fields strictly inside `metadata`.
 */

export type MusicProviderId =
  | 'jamendo'
  | 'archive'
  | 'audius'
  | 'openverse'
  | 'wikimedia'
  | 'ccmixter'
  | 'radiobrowser'
  | 'jiosaavn'
  | 'spotify'
  | 'youtube'
  | 'soundcloud'
  | 'mock';

export type MusicEntityType = 'track' | 'album' | 'artist';

export type MusicPlaybackType =
  | 'direct-audio'
  | 'official-embed'
  | 'external-link'
  | 'mock-demo'
  | 'unsupported';

export type MusicAvailability =
  | 'available'
  | 'region-restricted'
  | 'requires-auth'
  | 'unavailable'
  | 'mock';

/**
 * Preserved Phase 3 integration status values for backwards compatibility.
 */
export type ProviderIntegrationStatus =
  | 'not-implemented'
  | 'implemented-not-configured'
  | 'configured-and-tested'
  | 'fully-operational'
  | 'temporarily-unavailable';

/**
 * Phase 6 fine-grained provider lifecycle states.
 */
export type ProviderLifecycleStatus =
  | 'not-implemented'
  | 'implemented'
  | 'requires-credentials'
  | 'configured'
  | 'tested'
  | 'operational'
  | 'temporarily-unavailable';

export type ProviderAvailabilityHealth =
  | 'healthy'
  | 'degraded'
  | 'rate-limited'
  | 'unavailable'
  | 'unconfigured'
  | 'unknown';

export type UnifiedSearchSort =
  | 'relevance'
  | 'title'
  | 'duration-asc'
  | 'duration-desc'
  | 'newest';

export type MusicErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'EMPTY_RESPONSE'
  | 'MALFORMED_RESPONSE'
  | 'UNSUPPORTED_OPERATION'
  | 'PROVIDER_MAINTENANCE'
  | 'CANCELLED'
  | 'INVALID_QUERY'
  | 'UNKNOWN_ERROR';

export interface ProviderHealthSnapshot {
  readonly providerId: MusicProviderId;
  readonly availabilityStatus: ProviderAvailabilityHealth;
  readonly lastSuccessAt: string | null;
  readonly lastFailureAt: string | null;
  readonly lastLatencyMs: number | null;
  readonly avgLatencyMs: number | null;
  readonly rateLimitedUntil: string | null;
  readonly consecutiveFailures: number;
  readonly lastErrorCode: MusicErrorCode | null;
  readonly lastErrorMessage: string | null;
}

export interface TrackAlternateSource {
  readonly id: string;
  readonly providerId: MusicProviderId;
  readonly providerTrackId: string;
  readonly sourceUrl: string | null;
  readonly streamUrl?: string | null;
  readonly embedUrl?: string | null;
  readonly playbackType: MusicPlaybackType;
  readonly availability: MusicAvailability;
  readonly isPreviewStream?: boolean;
  readonly rights?: TrackRightsMetadata;
}

export interface UnifiedTrack {
  readonly id: string;
  readonly canonicalId?: string;
  readonly isrc?: string | null;
  readonly providerId: MusicProviderId;
  readonly providerTrackId: string;
  readonly title: string;
  readonly artist: string;
  readonly artistId: string | null;
  readonly album: string | null;
  readonly albumId: string | null;
  readonly artworkUrl: string | null;
  readonly duration: number | null;
  readonly releaseDate: string | null;
  readonly genre: string | null;
  readonly sourceUrl: string | null;
  readonly playbackType: MusicPlaybackType;
  readonly availability: MusicAvailability;
  readonly explicit: boolean;
  readonly rights?: TrackRightsMetadata;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly alternateSources?: readonly TrackAlternateSource[];
}

export interface UnifiedAlbum {
  readonly id: string;
  readonly providerId: MusicProviderId;
  readonly providerAlbumId: string;
  readonly title: string;
  readonly artist: string;
  readonly artistId: string | null;
  readonly artworkUrl: string | null;
  readonly releaseDate: string | null;
  readonly trackCount: number | null;
  readonly tracks: readonly UnifiedTrack[];
  readonly sourceUrl: string | null;
  readonly rights?: TrackRightsMetadata;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface UnifiedArtist {
  readonly id: string;
  readonly providerId: MusicProviderId;
  readonly providerArtistId: string;
  readonly name: string;
  readonly artworkUrl: string | null;
  readonly biography: string | null;
  readonly genres: readonly string[];
  readonly albums: readonly UnifiedAlbum[];
  readonly sourceUrl: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface UnifiedPlaylist {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly artworkUrl: string | null;
  readonly tracks: readonly UnifiedTrack[];
  readonly providerId: MusicProviderId;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ProviderSearchParams {
  readonly query: string;
  readonly limit: number;
  readonly page: number;
  readonly signal?: AbortSignal;
}

export type ProviderListResult<T> =
  | {
      readonly supported: true;
      readonly items: readonly T[];
      readonly total?: number;
      readonly hasMore?: boolean;
    }
  | {
      readonly supported: false;
      readonly reason: string;
    };

export type ProviderSingleResult<T> =
  | {
      readonly supported: true;
      readonly item: T | null;
    }
  | {
      readonly supported: false;
      readonly reason: string;
    };

export interface MusicProviderCapabilities {
  readonly searchTracks: boolean;
  readonly searchAlbums: boolean;
  readonly searchArtists: boolean;
  readonly getTrack: boolean;
  readonly getAlbum: boolean;
  readonly getArtist: boolean;
  readonly pagination: boolean;
  readonly directAudioMetadata: boolean;
  readonly officialEmbed: boolean;
}

export interface MusicProviderInfo {
  readonly id: MusicProviderId;
  readonly displayName: string;
  readonly description: string;
  readonly officialDocsUrl: string | null;
  readonly integrationStatus: ProviderIntegrationStatus;
  readonly lifecycleStatus?: ProviderLifecycleStatus;
  readonly licensingSummary?: string;
  readonly attributionPolicy?: string;
  readonly rateLimitSummary?: string;
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly requiresCredentials: boolean;
  readonly requiredEnvVars: readonly string[];
  readonly optionalEnvVars?: readonly string[];
  readonly limitations: readonly string[];
  readonly isMock: boolean;
  readonly capabilities: MusicProviderCapabilities;
  readonly health?: ProviderHealthSnapshot;
}

export interface UnavailableProviderRecord {
  readonly id: string;
  readonly displayName: string;
  readonly status: 'not-implemented';
  readonly reason: string;
  readonly officialDocsUrl: string | null;
  readonly licensingNote: string;
}

export interface ProviderSearchStatus {
  readonly providerId: MusicProviderId;
  readonly displayName: string;
  readonly status:
    | 'success'
    | 'partial'
    | 'error'
    | 'timeout'
    | 'cancelled'
    | 'unconfigured'
    | 'unsupported'
    | 'rate-limited';
  readonly durationMs: number;
  readonly resultCount: number;
  readonly hasMore: boolean;
  readonly isMock: boolean;
  readonly errorCode?: MusicErrorCode;
  readonly errorMessage?: string;
}

export interface UnifiedSearchRequest {
  readonly query: string;
  readonly types?: readonly MusicEntityType[];
  readonly providers?: readonly MusicProviderId[];
  readonly limit?: number;
  readonly page?: number;
  readonly sort?: UnifiedSearchSort;
  readonly bypassCache?: boolean;
  readonly timeoutMs?: number;
  readonly fastSettle?: boolean;
  readonly signal?: AbortSignal;
  readonly includeMockFallback?: boolean;
}

export interface UnifiedSearchResponse {
  readonly query: string;
  readonly types: readonly MusicEntityType[];
  readonly page: number;
  readonly limit: number;
  readonly sort?: UnifiedSearchSort;
  readonly fromCache?: boolean;
  readonly durationMs: number;
  readonly tracks: readonly UnifiedTrack[];
  readonly albums: readonly UnifiedAlbum[];
  readonly artists: readonly UnifiedArtist[];
  readonly deduplicatedTracks: number;
  readonly deduplicatedAlbums: number;
  readonly deduplicatedArtists: number;
  readonly partialFailure: boolean;
  readonly hasMore: boolean;
  readonly usedMockFallback: boolean;
  readonly providerStatuses: readonly ProviderSearchStatus[];
}
