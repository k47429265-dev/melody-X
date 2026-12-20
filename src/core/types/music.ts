/**
 * Platform-agnostic core music domain models and provider adapter contracts.
 * Shared across Web (React/Vite) and future Expo (React Native / Android) clients.
 */

export type ProviderId =
  | 'placeholder'
  | 'jamendo'
  | 'internet-archive'
  | 'audius'
  | 'openverse'
  | 'wikimedia'
  | 'ccmixter'
  | 'radiobrowser'
  | 'jiosaavn'
  | 'spotify'
  | 'soundcloud'
  | 'youtube';

export type PlaybackMethod =
  | 'placeholder'
  | 'direct-audio'
  | 'official-embed'
  | 'external-link';

export type AvailabilityStatus =
  | 'placeholder'
  | 'available'
  | 'region-restricted'
  | 'unavailable';

export type RepeatMode = 'off' | 'all' | 'one';

export type SearchScope = 'all' | 'tracks' | 'albums' | 'artists' | 'playlists';

export type AppTheme = 'dark-violet' | 'dark-obsidian' | 'light';

export type UiDesignMode =
  | 'penumbra'
  | 'marque'
  | 'cairn'
  | 'aether'
  | 'lucidbloom'
  | 'cirrus'
  | 'studio-stage'
  | 'editorial-vinyl'
  | 'liquid-glass';

export interface Track {
  readonly id: string;
  readonly canonicalId?: string;
  readonly isrc?: string | null;
  readonly providerId: ProviderId;
  readonly title: string;
  readonly artist: string;
  readonly artistId: string;
  readonly album: string;
  readonly albumId: string;
  readonly artworkUrl: string | null;
  readonly durationSec: number;
  readonly playbackMethod: PlaybackMethod;
  readonly sourceUrl: string | null;
  readonly availabilityStatus: AvailabilityStatus;
  readonly genre: string;
  readonly releaseYear: number;
  readonly plays: number;
  readonly addedAt: string;
  readonly isSingle?: boolean;
}

export interface Artist {
  readonly id: string;
  readonly providerId: ProviderId;
  readonly name: string;
  readonly genre: string;
  readonly artworkUrl: string | null;
  readonly sourceUrl: string | null;
  readonly bio: string;
  readonly monthlyListeners: number;
  readonly relatedArtistIds: readonly string[];
}

export interface Album {
  readonly id: string;
  readonly providerId: ProviderId;
  readonly title: string;
  readonly artist: string;
  readonly artistId: string;
  readonly artworkUrl: string | null;
  readonly releaseYear: number;
  readonly genre: string;
  readonly description: string;
  readonly trackCount: number;
  readonly isSingle?: boolean;
  readonly isFeatured?: boolean;
  readonly isNewRelease?: boolean;
  readonly addedAt: string;
  readonly sourceUrl: string | null;
}

export type ImportSourceProvider = 'spotify' | 'youtube';

export type ImportMatchStatus =
  | 'matched'
  | 'unmatched'
  | 'duplicate'
  | 'needs_review';

export type PlaylistImportState = 'completed' | 'partial' | 'in_progress';

export interface ImportedTrackRecord {
  readonly position: number;
  readonly source: ImportSourceProvider;
  readonly sourceTrackId: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly durationSec: number | null;
  readonly isrc: string | null;
  readonly artworkUrl: string | null;
  readonly matchStatus: ImportMatchStatus;
  readonly matchConfidence: number | null;
  readonly matchReason: string | null;
  readonly matchedTrackId: string | null;
  readonly matchedProviderId: string | null;
  readonly matchedProviderTrackId: string | null;
}

export interface Playlist {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly ownerMode: 'guest' | 'account' | 'curated';
  readonly curatorName?: string;
  readonly artworkUrl: string | null;
  readonly isPublic?: boolean;
  readonly cloudSyncState?: 'local' | 'synced' | 'pending';
  readonly trackIds: readonly string[];
  readonly source?: ImportSourceProvider | null;
  readonly sourcePlaylistId?: string | null;
  readonly sourceUrl?: string | null;
  readonly sourceOwnerName?: string | null;
  readonly importedAt?: string | null;
  readonly importStatus?: PlaylistImportState | null;
  readonly importedTracks?: readonly ImportedTrackRecord[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MusicCategory {
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly genreKey: string;
  readonly accentHex: string;
}

export interface ProviderCapabilities {
  readonly supportsSearch: boolean;
  readonly supportsDirectAudio: boolean;
  readonly supportsOfficialEmbed: boolean;
  readonly supportsSeek: boolean;
  readonly supportsVolumeControl: boolean;
  readonly requiresApiKey: boolean;
}

export interface ProviderInfo {
  readonly id: Exclude<ProviderId, 'placeholder'>;
  readonly name: string;
  readonly integrationPhase: string;
  readonly status: 'scheduled' | 'connected' | 'disabled';
  readonly playbackStrategy: string;
  readonly policySummary: string;
  readonly capabilities: ProviderCapabilities;
}

export interface SearchResults {
  readonly tracks: readonly Track[];
  readonly albums: readonly Album[];
  readonly artists: readonly Artist[];
  readonly playlists: readonly Playlist[];
}

export interface PlaybackSession {
  readonly trackId: string;
  readonly providerId: ProviderId;
  readonly method: PlaybackMethod;
  readonly streamUrl?: string;
  readonly embedUrl?: string;
}

/**
 * Modular adapter contract implemented independently per music provider in Phase 3 & Phase 6.
 * Never assume every provider supports every optional operation.
 */
export interface MusicProviderAdapter {
  readonly id: Exclude<ProviderId, 'placeholder'>;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;
  search(query: string, scope: SearchScope): Promise<SearchResults>;
  getTrackMetadata(trackId: string): Promise<Track | null>;
  getArtistInfo?(artistId: string): Promise<Artist | null>;
  getAlbumInfo?(albumId: string): Promise<Album | null>;
  getArtworkUrl?(entityId: string): Promise<string | null>;
  detectPlaybackCapability(track: Track): PlaybackMethod;
  initializePlayback?(track: Track): Promise<PlaybackSession | null>;
}
