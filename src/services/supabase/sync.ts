import { getStorageAdapter } from '../../core/store/storage';
import type { AppTheme, Playlist } from '../../core/types/music';
import {
  addCloudFavorite,
  addCloudFollowedArtist,
  addCloudSavedAlbum,
  addTrackToCloudPlaylist,
  clearCloudListeningHistory,
  createCloudPlaylist,
  deleteCloudPlaylist,
  fetchFullCloudLibrary,
  insertListeningHistoryBatch,
  parseProviderEntityRef,
  removeCloudFavorite,
  removeCloudFollowedArtist,
  removeCloudSavedAlbum,
  removeTrackFromCloudPlaylist,
  reorderCloudPlaylistTracks,
  updateCloudPlaylist,
  upsertUserPreferences,
} from './database';
import { normalizeSupabaseError } from './errors';
import type {
  CloudLibrarySnapshot,
  GuestMigrationProgress,
  GuestMigrationResult,
  GuestMigrationSelection,
  GuestMigrationSummary,
  ListeningHistoryEntry,
  OfflineMutationType,
  OfflineSyncMutation,
  SyncStatus,
} from './types';

const SYNC_QUEUE_STORAGE_KEY = 'unified_music_sync_queue_v1';

export interface LocalLibraryData {
  readonly favoriteTrackIds: readonly string[];
  readonly savedAlbumIds: readonly string[];
  readonly followedArtistIds: readonly string[];
  readonly userPlaylists: readonly Playlist[];
  readonly listeningHistory: readonly ListeningHistoryEntry[];
}

export interface MergedLibraryData {
  readonly favoriteTrackIds: string[];
  readonly savedAlbumIds: string[];
  readonly followedArtistIds: string[];
  readonly userPlaylists: Playlist[];
  readonly listeningHistory: ListeningHistoryEntry[];
  readonly recentlyPlayedTrackIds: string[];
}

export interface SyncStatusSnapshot {
  readonly status: SyncStatus;
  readonly lastSyncedAt: string | null;
  readonly pendingCount: number;
  readonly lastError: string | null;
}

type SyncListener = (snapshot: SyncStatusSnapshot) => void;

function readOfflineQueue(): OfflineSyncMutation[] {
  const raw = getStorageAdapter().getItem(SYNC_QUEUE_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineSyncMutation[]) : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(queue: readonly OfflineSyncMutation[]): void {
  getStorageAdapter().setItem(SYNC_QUEUE_STORAGE_KEY, JSON.stringify(queue));
}

function isUuid(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Deterministic, non-destructive merge between local state and Supabase cloud snapshot.
 * Never silently deletes existing cloud playlists or library records.
 */
export function mergeCloudAndLocalLibrary(
  local: LocalLibraryData,
  cloud: CloudLibrarySnapshot,
): MergedLibraryData {
  // 1. Playlists: map cloud rows to UI Playlist models, preserving newer updatedAt on conflict
  const mergedPlaylistMap = new Map<string, Playlist>();

  for (const entry of cloud.playlists) {
    const p = entry.playlist;
    const sortedTrackIds = [...entry.tracks]
      .sort((a, b) => a.position - b.position)
      .map((t) => t.track_id);
    const dedupedTrackIds = Array.from(new Set(sortedTrackIds));

    const existingLocal = local.userPlaylists.find(
      (item) =>
        item.id === p.id ||
        (Boolean(p.source) &&
          item.source === p.source &&
          item.sourcePlaylistId === p.source_playlist_id),
    );
    mergedPlaylistMap.set(p.id, {
      id: p.id,
      name: p.name,
      description: p.description,
      ownerMode: 'account',
      artworkUrl: p.artwork_url,
      isPublic: p.is_public,
      cloudSyncState: 'synced',
      trackIds: dedupedTrackIds,
      source: p.source ?? existingLocal?.source ?? null,
      sourcePlaylistId: p.source_playlist_id ?? existingLocal?.sourcePlaylistId ?? null,
      sourceUrl: p.source_url ?? existingLocal?.sourceUrl ?? null,
      sourceOwnerName: p.source_owner_name ?? existingLocal?.sourceOwnerName ?? null,
      importedAt: p.imported_at ?? existingLocal?.importedAt ?? null,
      importStatus: p.import_status ?? existingLocal?.importStatus ?? null,
      importedTracks: existingLocal?.importedTracks,
      createdAt: p.created_at,
      updatedAt: p.updated_at,
    });
  }

  for (const localPlaylist of local.userPlaylists) {
    const cloudMatch = mergedPlaylistMap.get(localPlaylist.id);
    if (!cloudMatch) {
      // Preserve local-only playlists (e.g., created offline or awaiting migration)
      if (localPlaylist.ownerMode === 'account' || localPlaylist.cloudSyncState === 'pending') {
        mergedPlaylistMap.set(localPlaylist.id, {
          ...localPlaylist,
          trackIds: Array.from(new Set(localPlaylist.trackIds)),
        });
      }
      continue;
    }
    const localUpdated = Date.parse(localPlaylist.updatedAt || '');
    const cloudUpdated = Date.parse(cloudMatch.updatedAt || '');
    if (
      localPlaylist.cloudSyncState === 'pending' &&
      Number.isFinite(localUpdated) &&
      (!Number.isFinite(cloudUpdated) || localUpdated > cloudUpdated)
    ) {
      mergedPlaylistMap.set(localPlaylist.id, {
        ...localPlaylist,
        trackIds: Array.from(new Set(localPlaylist.trackIds)),
        ownerMode: 'account',
      });
    }
  }

  const userPlaylists = Array.from(mergedPlaylistMap.values()).sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );

  // 2. Favorites, Saved Albums, Followed Artists — deduplicated union preserving cloud order
  const favoriteTrackIds = Array.from(
    new Set([
      ...cloud.favorites.map((f) => f.track_id),
      ...local.favoriteTrackIds.filter((id) =>
        cloud.favorites.some((f) => f.track_id === id),
      ),
    ]),
  );

  const savedAlbumIds = Array.from(
    new Set([
      ...cloud.savedAlbums.map((a) => a.album_id),
      ...local.savedAlbumIds.filter((id) =>
        cloud.savedAlbums.some((a) => a.album_id === id),
      ),
    ]),
  );

  const followedArtistIds = Array.from(
    new Set([
      ...cloud.followedArtists.map((a) => a.artist_id),
      ...local.followedArtistIds.filter((id) =>
        cloud.followedArtists.some((a) => a.artist_id === id),
      ),
    ]),
  );

  // 3. Listening history — merge cloud & local by playedAt DESC, deduplicated by track+timestamp
  const historyMap = new Map<string, ListeningHistoryEntry>();
  for (const row of cloud.listeningHistory) {
    const key = `${row.track_id}::${row.played_at}`;
    historyMap.set(key, {
      id: row.id,
      trackId: row.track_id,
      providerId: row.provider_id,
      providerTrackId: row.provider_track_id,
      playedAt: row.played_at,
      durationPlayed: row.duration_played,
      ...(row.title ? { title: row.title } : {}),
      ...(row.artist ? { artist: row.artist } : {}),
      ...(row.album ? { album: row.album } : {}),
      ...(row.artwork_url !== undefined ? { artworkUrl: row.artwork_url } : {}),
      ...(row.genre ? { genre: row.genre } : {}),
      ...(typeof row.total_duration_sec === 'number'
        ? { totalDurationSec: row.total_duration_sec }
        : {}),
      ...(typeof row.completed === 'boolean' ? { completed: row.completed } : {}),
      ...(typeof row.skipped === 'boolean' ? { skipped: row.skipped } : {}),
    });
  }
  for (const entry of local.listeningHistory) {
    const key = `${entry.trackId}::${entry.playedAt}`;
    if (!historyMap.has(key)) {
      historyMap.set(key, entry);
    } else {
      const existing = historyMap.get(key)!;
      historyMap.set(key, {
        ...existing,
        title: entry.title ?? existing.title,
        artist: entry.artist ?? existing.artist,
        album: entry.album ?? existing.album,
        artworkUrl: entry.artworkUrl ?? existing.artworkUrl,
        genre: entry.genre ?? existing.genre,
        totalDurationSec: entry.totalDurationSec ?? existing.totalDurationSec,
        completed: Boolean(entry.completed || existing.completed),
        skipped: Boolean(entry.skipped || existing.skipped),
        durationPlayed: Math.max(entry.durationPlayed, existing.durationPlayed),
      });
    }
  }

  const listeningHistory = Array.from(historyMap.values())
    .sort((a, b) => Date.parse(b.playedAt) - Date.parse(a.playedAt))
    .slice(0, 100);

  const recentlyPlayedTrackIds = Array.from(
    new Set(listeningHistory.map((item) => item.trackId)),
  ).slice(0, 20);

  return {
    favoriteTrackIds,
    savedAlbumIds,
    followedArtistIds,
    userPlaylists,
    listeningHistory,
    recentlyPlayedTrackIds,
  };
}

/**
 * Computes what guest-mode library items are eligible for migration without duplicating cloud data.
 */
export function inspectGuestLibraryForMigration(
  guestLocal: LocalLibraryData,
  cloud: CloudLibrarySnapshot,
): GuestMigrationSummary {
  const cloudPlaylistKeys = new Set(
    cloud.playlists.map((p) => p.playlist.name.trim().toLowerCase()),
  );
  const cloudFavKeys = new Set(
    cloud.favorites.map((f) => `${f.provider_id}:${f.provider_track_id}`),
  );
  const cloudAlbumKeys = new Set(
    cloud.savedAlbums.map((a) => `${a.provider_id}:${a.provider_album_id}`),
  );
  const cloudArtistKeys = new Set(
    cloud.followedArtists.map((a) => `${a.provider_id}:${a.provider_artist_id}`),
  );
  const cloudHistoryKeys = new Set(
    cloud.listeningHistory.map((h) => `${h.track_id}::${h.played_at}`),
  );

  const playlistsCount = guestLocal.userPlaylists.filter(
    (p) =>
      p.ownerMode === 'guest' &&
      !cloudPlaylistKeys.has(p.name.trim().toLowerCase()),
  ).length;

  const favoritesCount = guestLocal.favoriteTrackIds.filter((id) => {
    const ref = parseProviderEntityRef(id);
    return !cloudFavKeys.has(`${ref.providerId}:${ref.providerEntityId}`);
  }).length;

  const savedAlbumsCount = guestLocal.savedAlbumIds.filter((id) => {
    const ref = parseProviderEntityRef(id);
    return !cloudAlbumKeys.has(`${ref.providerId}:${ref.providerEntityId}`);
  }).length;

  const followedArtistsCount = guestLocal.followedArtistIds.filter((id) => {
    const ref = parseProviderEntityRef(id);
    return !cloudArtistKeys.has(`${ref.providerId}:${ref.providerEntityId}`);
  }).length;

  const historyCount = guestLocal.listeningHistory.filter(
    (h) => !cloudHistoryKeys.has(`${h.trackId}::${h.playedAt}`),
  ).length;

  const total =
    playlistsCount + favoritesCount + savedAlbumsCount + followedArtistsCount + historyCount;

  return {
    playlistsCount,
    favoritesCount,
    savedAlbumsCount,
    followedArtistsCount,
    historyCount,
    hasMigratableData: total > 0,
  };
}

/**
 * Safely imports selected guest-mode data into the user's Supabase cloud account.
 * Preserves existing cloud data, avoids duplicates, reports progress, and isolates failures.
 */
export async function migrateGuestLibraryToCloud(
  userId: string,
  guestLocal: LocalLibraryData,
  cloud: CloudLibrarySnapshot,
  selection: GuestMigrationSelection,
  onProgress?: (progress: GuestMigrationProgress) => void,
): Promise<GuestMigrationResult> {
  const failures: string[] = [];
  let playlistsImported = 0;
  let favoritesImported = 0;
  let savedAlbumsImported = 0;
  let followedArtistsImported = 0;
  let historyImported = 0;
  let skippedDuplicates = 0;

  const enabledStages = [
    selection.importPlaylists,
    selection.importFavorites,
    selection.importSavedAlbums,
    selection.importFollowedArtists,
    selection.importHistory,
  ].filter(Boolean).length;

  const totalSteps = Math.max(1, enabledStages);
  let completedSteps = 0;

  onProgress?.({
    stage: 'preparing',
    completedSteps: 0,
    totalSteps,
    message: 'Preparing guest library for cloud import...',
  });

  // 1. Playlists (avoid duplicating playlists with the same name & track set; never overwrite cloud)
  if (selection.importPlaylists) {
    onProgress?.({
      stage: 'playlists',
      completedSteps,
      totalSteps,
      message: 'Importing local playlists...',
    });

    const existingCloudByName = new Map(
      cloud.playlists.map((p) => [p.playlist.name.trim().toLowerCase(), p]),
    );

    for (const pl of guestLocal.userPlaylists.filter((item) => item.ownerMode === 'guest')) {
      const normalizedName = pl.name.trim().toLowerCase();
      if (existingCloudByName.has(normalizedName)) {
        skippedDuplicates += 1;
        continue;
      }
      try {
        const created = await createCloudPlaylist(userId, {
          name: pl.name,
          description: pl.description,
          artworkUrl: pl.artworkUrl,
          isPublic: Boolean(pl.isPublic),
        });
        const uniqueTracks = Array.from(new Set(pl.trackIds));
        for (let idx = 0; idx < uniqueTracks.length; idx += 1) {
          await addTrackToCloudPlaylist({
            playlistId: created.id,
            trackId: uniqueTracks[idx],
            position: idx,
          });
        }
        playlistsImported += 1;
      } catch (err) {
        const normalized = normalizeSupabaseError(err);
        failures.push(`Playlist "${pl.name}": ${normalized.message}`);
      }
    }
    completedSteps += 1;
  }

  // 2. Favorites
  if (selection.importFavorites) {
    onProgress?.({
      stage: 'favorites',
      completedSteps,
      totalSteps,
      message: 'Importing favorite tracks...',
    });

    const cloudFavKeys = new Set(
      cloud.favorites.map((f) => `${f.provider_id}:${f.provider_track_id}`),
    );

    for (const trackId of guestLocal.favoriteTrackIds) {
      const ref = parseProviderEntityRef(trackId);
      const key = `${ref.providerId}:${ref.providerEntityId}`;
      if (cloudFavKeys.has(key)) {
        skippedDuplicates += 1;
        continue;
      }
      try {
        await addCloudFavorite(userId, trackId, ref.providerId, ref.providerEntityId);
        cloudFavKeys.add(key);
        favoritesImported += 1;
      } catch (err) {
        failures.push(`Favorite track (${trackId}): ${normalizeSupabaseError(err).message}`);
      }
    }
    completedSteps += 1;
  }

  // 3. Saved Albums
  if (selection.importSavedAlbums) {
    onProgress?.({
      stage: 'albums',
      completedSteps,
      totalSteps,
      message: 'Importing saved albums...',
    });

    const cloudAlbumKeys = new Set(
      cloud.savedAlbums.map((a) => `${a.provider_id}:${a.provider_album_id}`),
    );

    for (const albumId of guestLocal.savedAlbumIds) {
      const ref = parseProviderEntityRef(albumId);
      const key = `${ref.providerId}:${ref.providerEntityId}`;
      if (cloudAlbumKeys.has(key)) {
        skippedDuplicates += 1;
        continue;
      }
      try {
        await addCloudSavedAlbum(userId, albumId, ref.providerId, ref.providerEntityId);
        cloudAlbumKeys.add(key);
        savedAlbumsImported += 1;
      } catch (err) {
        failures.push(`Saved album (${albumId}): ${normalizeSupabaseError(err).message}`);
      }
    }
    completedSteps += 1;
  }

  // 4. Followed Artists
  if (selection.importFollowedArtists) {
    onProgress?.({
      stage: 'artists',
      completedSteps,
      totalSteps,
      message: 'Importing followed artists...',
    });

    const cloudArtistKeys = new Set(
      cloud.followedArtists.map((a) => `${a.provider_id}:${a.provider_artist_id}`),
    );

    for (const artistId of guestLocal.followedArtistIds) {
      const ref = parseProviderEntityRef(artistId);
      const key = `${ref.providerId}:${ref.providerEntityId}`;
      if (cloudArtistKeys.has(key)) {
        skippedDuplicates += 1;
        continue;
      }
      try {
        await addCloudFollowedArtist(userId, artistId, ref.providerId, ref.providerEntityId);
        cloudArtistKeys.add(key);
        followedArtistsImported += 1;
      } catch (err) {
        failures.push(`Followed artist (${artistId}): ${normalizeSupabaseError(err).message}`);
      }
    }
    completedSteps += 1;
  }

  // 5. Listening History (batched)
  if (selection.importHistory) {
    onProgress?.({
      stage: 'history',
      completedSteps,
      totalSteps,
      message: 'Importing listening history...',
    });

    const cloudHistoryKeys = new Set(
      cloud.listeningHistory.map((h) => `${h.track_id}::${h.played_at}`),
    );
    const toImport = guestLocal.listeningHistory.filter((h) => {
      const exists = cloudHistoryKeys.has(`${h.trackId}::${h.playedAt}`);
      if (exists) skippedDuplicates += 1;
      return !exists;
    });

    if (toImport.length > 0) {
      try {
        await insertListeningHistoryBatch(userId, toImport);
        historyImported = toImport.length;
      } catch (err) {
        failures.push(`Listening history: ${normalizeSupabaseError(err).message}`);
      }
    }
    completedSteps += 1;
  }

  onProgress?.({
    stage: failures.length > 0 ? 'partial' : 'completed',
    completedSteps: totalSteps,
    totalSteps,
    message:
      failures.length > 0
        ? 'Migration finished with some skipped items.'
        : 'Guest library imported into your cloud account.',
  });

  return {
    playlistsImported,
    favoritesImported,
    savedAlbumsImported,
    followedArtistsImported,
    historyImported,
    skippedDuplicates,
    failures,
  };
}

/**
 * Offline-resilient Cloud Synchronization Engine.
 * Coalesces redundant queued mutations, retries when back online,
 * and exposes live sync status snapshots to the UI.
 */
export class CloudSyncEngine {
  private queue: OfflineSyncMutation[] = readOfflineQueue();
  private status: SyncStatus = 'idle';
  private lastSyncedAt: string | null = null;
  private lastError: string | null = null;
  private isFlushing = false;
  private readonly listeners = new Set<SyncListener>();

  subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): SyncStatusSnapshot {
    return {
      status: this.status,
      lastSyncedAt: this.lastSyncedAt,
      pendingCount: this.queue.length,
      lastError: this.lastError,
    };
  }

  getPendingQueue(): readonly OfflineSyncMutation[] {
    return [...this.queue];
  }

  clearQueueForUser(userId?: string): void {
    this.queue = userId ? this.queue.filter((m) => m.userId !== userId) : [];
    writeOfflineQueue(this.queue);
    this.emit();
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  /**
   * Adds an operation to the durable offline mutation queue while coalescing
   * duplicate or mutually cancelling mutations.
   */
  enqueueMutation(
    userId: string,
    type: OfflineMutationType,
    payload: Record<string, unknown>,
  ): void {
    // Cancel opposite toggle pairs for the same entity
    const inverseMap: Partial<Record<OfflineMutationType, OfflineMutationType>> = {
      favorite_add: 'favorite_remove',
      favorite_remove: 'favorite_add',
      album_save: 'album_remove',
      album_remove: 'album_save',
      artist_follow: 'artist_unfollow',
      artist_unfollow: 'artist_follow',
    };

    const inverse = inverseMap[type];
    const entityKey = String(payload.trackId ?? payload.albumId ?? payload.artistId ?? '');

    if (inverse && entityKey) {
      const idx = this.queue.findIndex(
        (m) =>
          m.userId === userId &&
          m.type === inverse &&
          String(m.payload.trackId ?? m.payload.albumId ?? m.payload.artistId ?? '') === entityKey,
      );
      if (idx !== -1) {
        this.queue.splice(idx, 1);
        writeOfflineQueue(this.queue);
        this.emit();
        return;
      }
    }

    // Coalesce repeated preference updates or same-playlist reorders/upserts
    if (type === 'preferences_upsert') {
      this.queue = this.queue.filter(
        (m) => !(m.userId === userId && m.type === 'preferences_upsert'),
      );
    } else if (type === 'playlist_track_reorder' && payload.playlistId) {
      this.queue = this.queue.filter(
        (m) =>
          !(
            m.userId === userId &&
            m.type === 'playlist_track_reorder' &&
            m.payload.playlistId === payload.playlistId
          ),
      );
    }

    const mutation: OfflineSyncMutation = {
      id: `mut-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId,
      type,
      payload,
      createdAt: new Date().toISOString(),
      attempts: 0,
    };

    this.queue.push(mutation);
    writeOfflineQueue(this.queue);
    this.status = this.isBrowserOffline() ? 'offline' : 'idle';
    this.emit();
  }

  private isBrowserOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  private async executeMutation(mutation: OfflineSyncMutation): Promise<void> {
    const { userId, type, payload } = mutation;

    switch (type) {
      case 'favorite_add':
        await addCloudFavorite(userId, String(payload.trackId));
        return;
      case 'favorite_remove':
        await removeCloudFavorite(userId, String(payload.trackId));
        return;
      case 'album_save':
        await addCloudSavedAlbum(userId, String(payload.albumId));
        return;
      case 'album_remove':
        await removeCloudSavedAlbum(userId, String(payload.albumId));
        return;
      case 'artist_follow':
        await addCloudFollowedArtist(userId, String(payload.artistId));
        return;
      case 'artist_unfollow':
        await removeCloudFollowedArtist(userId, String(payload.artistId));
        return;
      case 'playlist_upsert': {
        const id = String(payload.id ?? '');
        if (isUuid(id) && payload.isUpdate) {
          await updateCloudPlaylist(userId, id, {
            name: payload.name as string | undefined,
            description: payload.description as string | undefined,
            artworkUrl: payload.artworkUrl as string | null | undefined,
            isPublic: payload.isPublic as boolean | undefined,
          });
        } else {
          await createCloudPlaylist(userId, {
            id: isUuid(id) ? id : undefined,
            name: String(payload.name ?? 'Untitled Playlist'),
            description: String(payload.description ?? ''),
            artworkUrl: (payload.artworkUrl as string | null) ?? null,
            isPublic: Boolean(payload.isPublic),
          });
        }
        return;
      }
      case 'playlist_delete':
        if (isUuid(String(payload.playlistId ?? ''))) {
          await deleteCloudPlaylist(userId, String(payload.playlistId));
        }
        return;
      case 'playlist_track_add':
        if (isUuid(String(payload.playlistId ?? ''))) {
          await addTrackToCloudPlaylist({
            playlistId: String(payload.playlistId),
            trackId: String(payload.trackId),
            position: Number(payload.position ?? 0),
          });
        }
        return;
      case 'playlist_track_remove':
        if (isUuid(String(payload.playlistId ?? ''))) {
          await removeTrackFromCloudPlaylist({
            playlistId: String(payload.playlistId),
            trackId: String(payload.trackId),
          });
        }
        return;
      case 'playlist_track_reorder':
        if (isUuid(String(payload.playlistId ?? ''))) {
          await reorderCloudPlaylistTracks(
            String(payload.playlistId),
            Array.isArray(payload.trackIds) ? (payload.trackIds as string[]) : [],
          );
        }
        return;
      case 'history_batch':
        await insertListeningHistoryBatch(
          userId,
          Array.isArray(payload.entries)
            ? (payload.entries as ListeningHistoryEntry[])
            : [],
        );
        return;
      case 'history_clear':
        await clearCloudListeningHistory(userId);
        return;
      case 'preferences_upsert':
        await upsertUserPreferences(userId, {
          theme: (payload.theme as AppTheme) ?? 'dark-violet',
          autoplay: Boolean(payload.autoplay),
          defaultVolume: Number(payload.defaultVolume ?? 0.78),
          preferredProviders: Array.isArray(payload.preferredProviders)
            ? (payload.preferredProviders as string[])
            : ['internet-archive', 'jamendo', 'youtube', 'soundcloud'],
        });
        return;
    }
  }

  /**
   * Flushes all queued mutations for `userId` in order, then optionally pulls
   * a fresh cloud snapshot.
   */
  async flushOfflineQueue(userId: string): Promise<{
    flushed: number;
    remaining: number;
    error: string | null;
  }> {
    if (this.isFlushing) {
      return { flushed: 0, remaining: this.queue.length, error: null };
    }
    if (this.isBrowserOffline()) {
      this.status = 'offline';
      this.emit();
      return {
        flushed: 0,
        remaining: this.queue.length,
        error: 'Device is offline. Queued changes will sync when reconnected.',
      };
    }

    this.isFlushing = true;
    this.status = 'syncing';
    this.lastError = null;
    this.emit();

    let flushed = 0;
    const remaining: OfflineSyncMutation[] = [];
    let stopError: string | null = null;

    for (const item of this.queue) {
      if (item.userId !== userId) {
        remaining.push(item);
        continue;
      }
      if (stopError) {
        remaining.push(item);
        continue;
      }
      try {
        await this.executeMutation(item);
        flushed += 1;
      } catch (err) {
        const normalized = normalizeSupabaseError(err);
        if (normalized.code === 'duplicate_entry') {
          // Idempotent duplicate — safe to treat as synced
          flushed += 1;
        } else if (normalized.retryable) {
          remaining.push({ ...item, attempts: item.attempts + 1 });
          stopError = normalized.message;
        } else {
          // Non-retryable error (e.g., validation/RLS) — surface error without blocking queue forever
          stopError = normalized.message;
        }
      }
    }

    this.queue = remaining;
    writeOfflineQueue(this.queue);
    this.isFlushing = false;

    if (stopError) {
      this.status = this.isBrowserOffline() ? 'offline' : 'error';
      this.lastError = stopError;
    } else {
      this.status = 'synced';
      this.lastSyncedAt = new Date().toISOString();
      this.lastError = null;
    }

    this.emit();
    return { flushed, remaining: remaining.length, error: stopError };
  }

  async pullCloudLibrary(userId: string): Promise<CloudLibrarySnapshot> {
    this.status = 'syncing';
    this.lastError = null;
    this.emit();
    try {
      const snapshot = await fetchFullCloudLibrary(userId);
      this.status = this.queue.length > 0 ? 'idle' : 'synced';
      this.lastSyncedAt = new Date().toISOString();
      this.emit();
      return snapshot;
    } catch (err) {
      const normalized = normalizeSupabaseError(err);
      this.status = normalized.code === 'network_error' ? 'offline' : 'error';
      this.lastError = normalized.message;
      this.emit();
      throw normalized;
    }
  }
}

export const cloudSyncEngine = new CloudSyncEngine();
