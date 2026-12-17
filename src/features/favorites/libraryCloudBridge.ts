import type { AppTheme, Playlist } from '../../core/types/music';
import {
  addCloudFavorite,
  addCloudFollowedArtist,
  addCloudSavedAlbum,
  addTrackToCloudPlaylist,
  clearCloudListeningHistory,
  createCloudPlaylist,
  deleteCloudPlaylist,
  removeCloudFavorite,
  removeCloudFollowedArtist,
  removeCloudSavedAlbum,
  removeTrackFromCloudPlaylist,
  reorderCloudPlaylistTracks,
  updateCloudPlaylist,
  upsertUserPreferences,
} from '../../services/supabase/database';
import { normalizeSupabaseError } from '../../services/supabase/errors';
import { cloudSyncEngine } from '../../services/supabase/sync';

/**
 * Cloud library bridge invoked by Zustand stores when an authenticated user
 * mutates favorites, saved albums, followed artists, playlists, history, or preferences.
 *
 * Behavior:
 * - Guest mode (userId === null): no-op, local storage remains source of truth.
 * - Network/offline failure: enqueues operation in CloudSyncEngine for later sync (keeps optimistic state).
 * - Permission/validation failure (non-retryable): invokes `onRollback()` and reports user-facing error.
 */

let currentUserIdProvider: () => string | null = () => null;
let errorReporter: (message: string) => void = () => {};

export function registerCloudBridgeContext(params: {
  getUserId: () => string | null;
  onSyncError: (message: string) => void;
}): void {
  currentUserIdProvider = params.getUserId;
  errorReporter = params.onSyncError;
}

export function getActiveCloudUserId(): string | null {
  return currentUserIdProvider();
}

async function runOptimisticCloudOp(params: {
  userId: string;
  mutationType: Parameters<typeof cloudSyncEngine.enqueueMutation>[1];
  mutationPayload: Record<string, unknown>;
  execute: () => Promise<void>;
  onRollback?: () => void;
}): Promise<boolean> {
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isOffline) {
    cloudSyncEngine.enqueueMutation(
      params.userId,
      params.mutationType,
      params.mutationPayload,
    );
    return true;
  }

  try {
    await params.execute();
    return true;
  } catch (err) {
    const normalized = normalizeSupabaseError(err);
    if (normalized.retryable) {
      cloudSyncEngine.enqueueMutation(
        params.userId,
        params.mutationType,
        params.mutationPayload,
      );
      errorReporter(normalized.message);
      return true;
    }

    // Non-retryable server rejection (e.g. RLS denial, validation error) -> roll back optimistic state
    params.onRollback?.();
    errorReporter(normalized.message);
    return false;
  }
}

export async function syncFavoriteToggle(params: {
  trackId: string;
  nowFavorite: boolean;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: params.nowFavorite ? 'favorite_add' : 'favorite_remove',
    mutationPayload: { trackId: params.trackId },
    execute: () =>
      params.nowFavorite
        ? addCloudFavorite(userId, params.trackId)
        : removeCloudFavorite(userId, params.trackId),
    onRollback: params.onRollback,
  });
}

export async function syncAlbumSaveToggle(params: {
  albumId: string;
  nowSaved: boolean;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: params.nowSaved ? 'album_save' : 'album_remove',
    mutationPayload: { albumId: params.albumId },
    execute: () =>
      params.nowSaved
        ? addCloudSavedAlbum(userId, params.albumId)
        : removeCloudSavedAlbum(userId, params.albumId),
    onRollback: params.onRollback,
  });
}

export async function syncArtistFollowToggle(params: {
  artistId: string;
  nowFollowed: boolean;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: params.nowFollowed ? 'artist_follow' : 'artist_unfollow',
    mutationPayload: { artistId: params.artistId },
    execute: () =>
      params.nowFollowed
        ? addCloudFollowedArtist(userId, params.artistId)
        : removeCloudFollowedArtist(userId, params.artistId),
    onRollback: params.onRollback,
  });
}

export async function syncPlaylistCreate(params: {
  playlist: Playlist;
  onCloudIdAssigned: (localId: string, cloudId: string) => void;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'playlist_upsert',
    mutationPayload: {
      id: params.playlist.id,
      name: params.playlist.name,
      description: params.playlist.description,
      artworkUrl: params.playlist.artworkUrl,
      isPublic: Boolean(params.playlist.isPublic),
      isUpdate: false,
    },
    execute: async () => {
      const created = await createCloudPlaylist(userId, {
        id: params.playlist.id,
        name: params.playlist.name,
        description: params.playlist.description,
        artworkUrl: params.playlist.artworkUrl,
        isPublic: Boolean(params.playlist.isPublic),
      });
      if (created.id !== params.playlist.id) {
        params.onCloudIdAssigned(params.playlist.id, created.id);
      }
      for (let idx = 0; idx < params.playlist.trackIds.length; idx += 1) {
        await addTrackToCloudPlaylist({
          playlistId: created.id,
          trackId: params.playlist.trackIds[idx],
          position: idx,
        });
      }
    },
    onRollback: params.onRollback,
  });
}

export async function syncPlaylistUpdate(params: {
  playlistId: string;
  name?: string;
  description?: string;
  artworkUrl?: string | null;
  isPublic?: boolean;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'playlist_upsert',
    mutationPayload: {
      id: params.playlistId,
      name: params.name,
      description: params.description,
      artworkUrl: params.artworkUrl,
      isPublic: params.isPublic,
      isUpdate: true,
    },
    execute: async () => {
      await updateCloudPlaylist(userId, params.playlistId, {
        name: params.name,
        description: params.description,
        artworkUrl: params.artworkUrl,
        isPublic: params.isPublic,
      });
    },
    onRollback: params.onRollback,
  });
}

export async function syncPlaylistDelete(params: {
  playlistId: string;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'playlist_delete',
    mutationPayload: { playlistId: params.playlistId },
    execute: () => deleteCloudPlaylist(userId, params.playlistId),
    onRollback: params.onRollback,
  });
}

export async function syncPlaylistTrackAdd(params: {
  playlistId: string;
  trackId: string;
  position: number;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'playlist_track_add',
    mutationPayload: {
      playlistId: params.playlistId,
      trackId: params.trackId,
      position: params.position,
    },
    execute: async () => {
      await addTrackToCloudPlaylist({
        playlistId: params.playlistId,
        trackId: params.trackId,
        position: params.position,
      });
    },
    onRollback: params.onRollback,
  });
}

export async function syncPlaylistTrackRemove(params: {
  playlistId: string;
  trackId: string;
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'playlist_track_remove',
    mutationPayload: {
      playlistId: params.playlistId,
      trackId: params.trackId,
    },
    execute: () =>
      removeTrackFromCloudPlaylist({
        playlistId: params.playlistId,
        trackId: params.trackId,
      }),
    onRollback: params.onRollback,
  });
}

export async function syncPlaylistTrackReorder(params: {
  playlistId: string;
  trackIds: readonly string[];
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'playlist_track_reorder',
    mutationPayload: {
      playlistId: params.playlistId,
      trackIds: [...params.trackIds],
    },
    execute: () => reorderCloudPlaylistTracks(params.playlistId, params.trackIds),
    onRollback: params.onRollback,
  });
}

export async function syncClearHistory(params: {
  onRollback: () => void;
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'history_clear',
    mutationPayload: {},
    execute: () => clearCloudListeningHistory(userId),
    onRollback: params.onRollback,
  });
}

export async function syncUserPreferences(params: {
  theme: AppTheme;
  autoplay: boolean;
  defaultVolume: number;
  preferredProviders: readonly string[];
}): Promise<boolean> {
  const userId = currentUserIdProvider();
  if (!userId) return true;

  return runOptimisticCloudOp({
    userId,
    mutationType: 'preferences_upsert',
    mutationPayload: {
      theme: params.theme,
      autoplay: params.autoplay,
      defaultVolume: params.defaultVolume,
      preferredProviders: [...params.preferredProviders],
    },
    execute: async () => {
      await upsertUserPreferences(userId, params);
    },
  });
}
