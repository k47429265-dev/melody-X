import type {
  AppTheme,
  ImportMatchStatus,
  ImportSourceProvider,
  PlaylistImportState,
  ProviderId,
} from '../../core/types/music';

/**
 * Strongly typed Supabase database row definitions matching
 * supabase/migrations/20261215000100_initial_schema.sql and
 * 20261220000100_playlist_import_system.sql.
 */

export interface ProfileRow {
  readonly id: string;
  readonly username: string | null;
  readonly display_name: string;
  readonly avatar_url: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ProfileUpdateInput {
  readonly username?: string | null;
  readonly display_name?: string;
  readonly avatar_url?: string | null;
}

export interface PlaylistRow {
  readonly id: string;
  readonly user_id: string;
  readonly name: string;
  readonly description: string;
  readonly artwork_url: string | null;
  readonly is_public: boolean;
  readonly source?: ImportSourceProvider | null;
  readonly source_playlist_id?: string | null;
  readonly source_url?: string | null;
  readonly source_owner_name?: string | null;
  readonly imported_at?: string | null;
  readonly import_status?: PlaylistImportState | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PlaylistTrackRow {
  readonly id: string;
  readonly playlist_id: string;
  readonly track_id: string;
  readonly provider_id: string;
  readonly provider_track_id: string;
  readonly position: number;
  readonly added_at: string;
}

export interface ImportedPlaylistTrackRow {
  readonly id: string;
  readonly playlist_id: string;
  readonly user_id: string;
  readonly position: number;
  readonly source: ImportSourceProvider;
  readonly source_track_id: string;
  readonly title: string;
  readonly artist: string;
  readonly album: string | null;
  readonly duration_sec: number | null;
  readonly isrc: string | null;
  readonly artwork_url: string | null;
  readonly match_status: ImportMatchStatus;
  readonly match_confidence: number | null;
  readonly match_reason: string | null;
  readonly matched_track_id: string | null;
  readonly matched_provider_id: string | null;
  readonly matched_provider_track_id: string | null;
  readonly matched_track_json: Record<string, unknown> | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface FavoriteRow {
  readonly id: string;
  readonly user_id: string;
  readonly track_id: string;
  readonly provider_id: string;
  readonly provider_track_id: string;
  readonly created_at: string;
}

export interface SavedAlbumRow {
  readonly id: string;
  readonly user_id: string;
  readonly album_id: string;
  readonly provider_id: string;
  readonly provider_album_id: string;
  readonly created_at: string;
}

export interface FollowedArtistRow {
  readonly id: string;
  readonly user_id: string;
  readonly artist_id: string;
  readonly provider_id: string;
  readonly provider_artist_id: string;
  readonly created_at: string;
}

export interface ListeningHistoryRow {
  readonly id: string;
  readonly user_id: string;
  readonly track_id: string;
  readonly provider_id: string;
  readonly provider_track_id: string;
  readonly played_at: string;
  readonly duration_played: number;
  readonly title?: string | null;
  readonly artist?: string | null;
  readonly album?: string | null;
  readonly artwork_url?: string | null;
  readonly genre?: string | null;
  readonly total_duration_sec?: number | null;
  readonly completed?: boolean;
  readonly skipped?: boolean;
}

export interface AffinityScoreEntry {
  readonly name: string;
  readonly score: number;
  readonly count: number;
}

export interface UserMusicPreferencesRow {
  readonly user_id: string;
  readonly top_artists: readonly AffinityScoreEntry[];
  readonly top_genres: readonly AffinityScoreEntry[];
  readonly replayed_track_ids: readonly string[];
  readonly skipped_track_ids: readonly string[];
  readonly skip_counts: Readonly<Record<string, number>>;
  readonly total_listens: number;
  readonly total_skips: number;
  readonly updated_at: string;
}

export interface RecommendationCacheRow {
  readonly user_id: string;
  readonly feed_items: readonly Record<string, unknown>[];
  readonly profile_signature: string;
  readonly is_discovery_fallback: boolean;
  readonly generated_at: string;
  readonly expires_at: string;
}

export interface RecommendationHistoryRow {
  readonly id?: string;
  readonly user_id: string;
  readonly canonical_track_id: string;
  readonly track_id: string;
  readonly title: string;
  readonly artist: string;
  readonly genre: string | null;
  readonly provider_id: string | null;
  readonly recommended_at: string;
  readonly times_recommended: number;
  readonly played: boolean;
  readonly liked: boolean;
  readonly skipped: boolean;
  readonly last_interaction_at: string | null;
  readonly created_at?: string;
  readonly updated_at?: string;
}

export interface UserPreferencesRow {
  readonly user_id: string;
  readonly theme: AppTheme;
  readonly autoplay: boolean;
  readonly default_volume: number;
  readonly preferred_providers: string[];
  readonly updated_at: string;
}

export interface ListeningHistoryEntry {
  readonly id: string;
  readonly trackId: string;
  readonly providerId: ProviderId | string;
  readonly providerTrackId: string;
  readonly playedAt: string;
  readonly durationPlayed: number;
  readonly title?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly artworkUrl?: string | null;
  readonly genre?: string;
  readonly totalDurationSec?: number;
  readonly completed?: boolean;
  readonly skipped?: boolean;
}

export interface CloudPlaylistWithTracks {
  readonly playlist: PlaylistRow;
  readonly tracks: readonly PlaylistTrackRow[];
}

export interface CloudLibrarySnapshot {
  readonly playlists: readonly CloudPlaylistWithTracks[];
  readonly favorites: readonly FavoriteRow[];
  readonly savedAlbums: readonly SavedAlbumRow[];
  readonly followedArtists: readonly FollowedArtistRow[];
  readonly listeningHistory: readonly ListeningHistoryRow[];
  readonly preferences: UserPreferencesRow | null;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error';

export type OfflineMutationType =
  | 'favorite_add'
  | 'favorite_remove'
  | 'album_save'
  | 'album_remove'
  | 'artist_follow'
  | 'artist_unfollow'
  | 'playlist_upsert'
  | 'playlist_delete'
  | 'playlist_track_add'
  | 'playlist_track_remove'
  | 'playlist_track_reorder'
  | 'history_batch'
  | 'history_clear'
  | 'preferences_upsert';

export interface OfflineSyncMutation {
  readonly id: string;
  readonly userId: string;
  readonly type: OfflineMutationType;
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
  readonly attempts: number;
}

export interface GuestMigrationSelection {
  readonly importPlaylists: boolean;
  readonly importFavorites: boolean;
  readonly importSavedAlbums: boolean;
  readonly importFollowedArtists: boolean;
  readonly importHistory: boolean;
}

export interface GuestMigrationSummary {
  readonly playlistsCount: number;
  readonly favoritesCount: number;
  readonly savedAlbumsCount: number;
  readonly followedArtistsCount: number;
  readonly historyCount: number;
  readonly hasMigratableData: boolean;
}

export interface GuestMigrationProgress {
  readonly stage:
    | 'preparing'
    | 'playlists'
    | 'favorites'
    | 'albums'
    | 'artists'
    | 'history'
    | 'completed'
    | 'partial';
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly message: string;
}

export interface GuestMigrationResult {
  readonly playlistsImported: number;
  readonly favoritesImported: number;
  readonly savedAlbumsImported: number;
  readonly followedArtistsImported: number;
  readonly historyImported: number;
  readonly skippedDuplicates: number;
  readonly failures: readonly string[];
}

export interface ConnectedMusicAccountRow {
  readonly id: string;
  readonly user_id: string;
  readonly provider: 'spotify' | 'youtube';
  readonly provider_account_id: string;
  readonly display_name: string;
  readonly handle: string | null;
  readonly avatar_url: string | null;
  readonly account_tier: string | null;
  readonly granted_scopes: readonly string[];
  readonly status: 'connected' | 'expired' | 'revoked' | 'disconnected';
  readonly connected_at: string;
  readonly last_synced_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ImportedPlaylistRow {
  readonly id: string;
  readonly user_id: string;
  readonly playlist_id: string;
  readonly source: 'spotify' | 'youtube';
  readonly source_playlist_id: string;
  readonly source_name: string;
  readonly source_description: string | null;
  readonly source_artwork_url: string | null;
  readonly source_owner_name: string | null;
  readonly source_url: string | null;
  readonly track_count: number;
  readonly matched_count: number;
  readonly needs_review_count: number;
  readonly unmatched_count: number;
  readonly duplicate_count: number;
  readonly unavailable_count: number;
  readonly import_status: 'completed' | 'partial' | 'in_progress' | 'failed';
  readonly last_synced_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ProviderImportHistoryRow {
  readonly id: string;
  readonly user_id: string;
  readonly playlist_id: string | null;
  readonly source: 'spotify' | 'youtube';
  readonly source_playlist_id: string;
  readonly source_playlist_name: string;
  readonly action: 'imported' | 'updated' | 'skipped' | 'failed';
  readonly status: 'completed' | 'partial' | 'skipped' | 'failed' | 'cancelled';
  readonly total_tracks: number;
  readonly matched_count: number;
  readonly needs_review_count: number;
  readonly unmatched_count: number;
  readonly duplicate_count: number;
  readonly unavailable_count: number;
  readonly error_message: string | null;
  readonly started_at: string;
  readonly completed_at: string | null;
  readonly created_at: string;
}

