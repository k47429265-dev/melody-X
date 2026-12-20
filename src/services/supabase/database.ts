import type { AppTheme } from '../../core/types/music';
import { validateSafeAvatarUrl, validateUsernameInput } from './auth';
import { getSupabaseClient } from './client';
import { normalizeSupabaseError, SupabaseServiceError } from './errors';
import type {
  CloudLibrarySnapshot,
  CloudPlaylistWithTracks,
  FavoriteRow,
  FollowedArtistRow,
  ListeningHistoryEntry,
  ListeningHistoryRow,
  PlaylistRow,
  PlaylistTrackRow,
  ProfileRow,
  ProfileUpdateInput,
  SavedAlbumRow,
  UserPreferencesRow,
} from './types';

const ALLOWED_AVATAR_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2MB

export function validateSafePlaylistArtworkUrl(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return null;
  }
  const trimmed = raw.trim();
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new SupabaseServiceError(
      'validation_error',
      'Playlist artwork URL contains invalid characters.',
    );
  }
  if (trimmed.startsWith('/src/assets/')) {
    if (trimmed.includes('..') || trimmed.includes('//') || trimmed.includes('\\')) {
      throw new SupabaseServiceError(
        'validation_error',
        'Invalid local playlist artwork path.',
      );
    }
    return trimmed;
  }
  return validateSafeAvatarUrl(trimmed);
}

function requireClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new SupabaseServiceError(
      'not_configured',
      'Supabase cloud database is not configured.',
    );
  }
  return client;
}

/**
 * Extracts canonical provider_id and provider-native entity ID from either
 * Phase 3 normalized IDs (`archive:track:DWK123`) or Phase 2 catalog IDs (`trk-01`).
 */
export function parseProviderEntityRef(
  canonicalId: string,
  fallbackProvider = 'placeholder',
): { readonly providerId: string; readonly providerEntityId: string } {
  const parts = canonicalId.split(':');
  if (parts.length >= 3) {
    const rawProvider = parts[0].trim();
    const mappedProvider = rawProvider === 'archive' ? 'internet-archive' : rawProvider;
    const entityId = parts.slice(2).join(':').trim();
    if (mappedProvider && entityId) {
      return { providerId: mappedProvider, providerEntityId: entityId };
    }
  }
  return {
    providerId: fallbackProvider,
    providerEntityId: canonicalId,
  };
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

export async function fetchUserProfile(userId: string): Promise<ProfileRow | null> {
  const client = requireClient();
  const { data, error } = await client
    .from('profiles')
    .select('id, username, display_name, avatar_url, created_at, updated_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to load your account profile.');
  }
  return (data as ProfileRow | null) ?? null;
}

export async function ensureUserProfile(params: {
  userId: string;
  email?: string | null;
  displayName?: string | null;
}): Promise<ProfileRow> {
  const existing = await fetchUserProfile(params.userId);
  if (existing) return existing;

  const client = requireClient();
  const fallbackName =
    (params.displayName ?? '').trim() ||
    (params.email ? params.email.split('@')[0] : '') ||
    'Listener';

  const { data, error } = await client
    .from('profiles')
    .upsert(
      {
        id: params.userId,
        display_name: fallbackName.slice(0, 80),
      },
      { onConflict: 'id' },
    )
    .select('id, username, display_name, avatar_url, created_at, updated_at')
    .single();

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to initialize your profile.');
  }
  return data as ProfileRow;
}

export async function updateUserProfile(
  userId: string,
  patch: ProfileUpdateInput,
): Promise<ProfileRow> {
  const client = requireClient();
  const updates: Record<string, string | null> = {};

  if (patch.username !== undefined) {
    updates.username = validateUsernameInput(patch.username);
  }
  if (patch.display_name !== undefined) {
    const trimmed = patch.display_name.trim();
    if (trimmed.length > 80) {
      throw new SupabaseServiceError(
        'validation_error',
        'Display name must be 80 characters or fewer.',
      );
    }
    updates.display_name = trimmed;
  }
  if (patch.avatar_url !== undefined) {
    updates.avatar_url = validateSafeAvatarUrl(patch.avatar_url);
  }

  const { data, error } = await client
    .from('profiles')
    .update(updates)
    .eq('id', userId)
    .select('id, username, display_name, avatar_url, created_at, updated_at')
    .single();

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to update your profile.');
  }
  return data as ProfileRow;
}

export async function uploadUserAvatar(
  userId: string,
  file: File,
): Promise<ProfileRow> {
  const client = requireClient();

  if (!ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
    throw new SupabaseServiceError(
      'validation_error',
      'Avatar must be a JPEG, PNG, or WebP image.',
    );
  }
  if (file.size > MAX_AVATAR_BYTES) {
    throw new SupabaseServiceError(
      'validation_error',
      'Avatar image must be 2 MB or smaller.',
    );
  }

  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const objectPath = `${userId}/avatar.${ext}`;

  const { error: uploadError } = await client.storage
    .from('avatars')
    .upload(objectPath, file, {
      upsert: true,
      contentType: file.type,
    });

  if (uploadError) {
    throw normalizeSupabaseError(
      uploadError,
      'Unable to upload avatar image. Verify the "avatars" storage bucket exists in Supabase.',
    );
  }

  const { data: urlData } = client.storage.from('avatars').getPublicUrl(objectPath);
  const cacheBustedUrl = `${urlData.publicUrl}?t=${Date.now()}`;
  return updateUserProfile(userId, { avatar_url: cacheBustedUrl });
}

// ---------------------------------------------------------------------------
// Playlists & Playlist Tracks
// ---------------------------------------------------------------------------

export async function createCloudPlaylist(
  userId: string,
  input: {
    id?: string;
    name: string;
    description?: string;
    artworkUrl?: string | null;
    isPublic?: boolean;
  },
): Promise<PlaylistRow> {
  const client = requireClient();
  const trimmedName = input.name.trim();
  if (!trimmedName || trimmedName.length > 120) {
    throw new SupabaseServiceError(
      'validation_error',
      'Playlist name must be between 1 and 120 characters.',
    );
  }

  const payload: Record<string, unknown> = {
    user_id: userId,
    name: trimmedName,
    description: (input.description ?? '').trim().slice(0, 500),
    artwork_url: validateSafePlaylistArtworkUrl(input.artworkUrl),
    is_public: Boolean(input.isPublic),
  };
  if (input.id && /^[0-9a-f-]{36}$/i.test(input.id)) {
    payload.id = input.id;
  }

  const { data, error } = await client
    .from('playlists')
    .insert(payload)
    .select('id, user_id, name, description, artwork_url, is_public, created_at, updated_at')
    .single();

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to create cloud playlist.');
  }
  return data as PlaylistRow;
}

export async function updateCloudPlaylist(
  userId: string,
  playlistId: string,
  patch: {
    name?: string;
    description?: string;
    artworkUrl?: string | null;
    isPublic?: boolean;
  },
): Promise<PlaylistRow> {
  const client = requireClient();
  const updates: Record<string, unknown> = {};
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed || trimmed.length > 120) {
      throw new SupabaseServiceError(
        'validation_error',
        'Playlist name must be between 1 and 120 characters.',
      );
    }
    updates.name = trimmed;
  }
  if (patch.description !== undefined) {
    updates.description = patch.description.trim().slice(0, 500);
  }
  if (patch.artworkUrl !== undefined) {
    updates.artwork_url = validateSafePlaylistArtworkUrl(patch.artworkUrl);
  }
  if (patch.isPublic !== undefined) {
    updates.is_public = patch.isPublic;
  }

  const { data, error } = await client
    .from('playlists')
    .update(updates)
    .eq('id', playlistId)
    .eq('user_id', userId)
    .select('id, user_id, name, description, artwork_url, is_public, created_at, updated_at')
    .single();

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to update cloud playlist.');
  }
  return data as PlaylistRow;
}

export async function deleteCloudPlaylist(
  userId: string,
  playlistId: string,
): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from('playlists')
    .delete()
    .eq('id', playlistId)
    .eq('user_id', userId);

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to delete cloud playlist.');
  }
}

export async function addTrackToCloudPlaylist(params: {
  playlistId: string;
  trackId: string;
  providerId?: string;
  providerTrackId?: string;
  position: number;
}): Promise<PlaylistTrackRow | null> {
  const client = requireClient();
  const ref = parseProviderEntityRef(params.trackId, params.providerId);
  const providerId = params.providerId ?? ref.providerId;
  const providerTrackId = params.providerTrackId ?? ref.providerEntityId;

  const { data, error } = await client
    .from('playlist_tracks')
    .upsert(
      {
        playlist_id: params.playlistId,
        track_id: params.trackId,
        provider_id: providerId,
        provider_track_id: providerTrackId,
        position: Math.max(0, Math.floor(params.position)),
      },
      {
        onConflict: 'playlist_id,provider_id,provider_track_id',
        ignoreDuplicates: true,
      },
    )
    .select('id, playlist_id, track_id, provider_id, provider_track_id, position, added_at')
    .maybeSingle();

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to add track to cloud playlist.');
  }
  return (data as PlaylistTrackRow | null) ?? null;
}

export async function removeTrackFromCloudPlaylist(params: {
  playlistId: string;
  trackId: string;
  providerId?: string;
  providerTrackId?: string;
}): Promise<void> {
  const client = requireClient();
  const ref = parseProviderEntityRef(params.trackId, params.providerId);
  const providerId = params.providerId ?? ref.providerId;
  const providerTrackId = params.providerTrackId ?? ref.providerEntityId;

  const { error } = await client
    .from('playlist_tracks')
    .delete()
    .eq('playlist_id', params.playlistId)
    .eq('provider_id', providerId)
    .eq('provider_track_id', providerTrackId);

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to remove track from cloud playlist.');
  }
}

export async function reorderCloudPlaylistTracks(
  playlistId: string,
  orderedTrackIds: readonly string[],
): Promise<void> {
  const client = requireClient();

  // Prefer the Phase 7 atomic PostgreSQL RPC when available so all track positions
  // update inside a single transaction with auth.uid() ownership enforcement.
  if (typeof (client as unknown as { rpc?: unknown }).rpc === 'function') {
    const { error: rpcError } = await client.rpc('reorder_playlist_tracks', {
      p_playlist_id: playlistId,
      p_ordered_track_ids: [...orderedTrackIds],
    });
    if (!rpcError) return;
    // Fallback only if the RPC function has not been migrated yet (PGRST202 / 42883)
    const code = (rpcError as { code?: string }).code;
    if (code !== 'PGRST202' && code !== '42883') {
      throw normalizeSupabaseError(rpcError, 'Unable to save new playlist track order.');
    }
  }

  for (let idx = 0; idx < orderedTrackIds.length; idx += 1) {
    const trackId = orderedTrackIds[idx];
    const ref = parseProviderEntityRef(trackId);
    const { error } = await client
      .from('playlist_tracks')
      .update({ position: idx })
      .eq('playlist_id', playlistId)
      .eq('provider_id', ref.providerId)
      .eq('provider_track_id', ref.providerEntityId);

    if (error) {
      throw normalizeSupabaseError(error, 'Unable to save new playlist track order.');
    }
  }
}

export async function fetchUserPlaylistsWithTracks(
  userId: string,
): Promise<readonly CloudPlaylistWithTracks[]> {
  const client = requireClient();
  const { data: playlistRows, error: plError } = await client
    .from('playlists')
    .select('id, user_id, name, description, artwork_url, is_public, created_at, updated_at')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (plError) {
    throw normalizeSupabaseError(plError, 'Unable to load cloud playlists.');
  }

  const playlists = (playlistRows as PlaylistRow[] | null) ?? [];
  if (playlists.length === 0) return [];

  const playlistIds = playlists.map((p) => p.id);
  const { data: trackRows, error: trError } = await client
    .from('playlist_tracks')
    .select('id, playlist_id, track_id, provider_id, provider_track_id, position, added_at')
    .in('playlist_id', playlistIds)
    .order('position', { ascending: true });

  if (trError) {
    throw normalizeSupabaseError(trError, 'Unable to load playlist tracks.');
  }

  const tracksByPlaylist = new Map<string, PlaylistTrackRow[]>();
  for (const row of (trackRows as PlaylistTrackRow[] | null) ?? []) {
    const list = tracksByPlaylist.get(row.playlist_id) ?? [];
    list.push(row);
    tracksByPlaylist.set(row.playlist_id, list);
  }

  return playlists.map((playlist) => ({
    playlist,
    tracks: tracksByPlaylist.get(playlist.id) ?? [],
  }));
}

export async function fetchPublicPlaylists(
  limit = 20,
  offset = 0,
): Promise<readonly PlaylistRow[]> {
  const client = requireClient();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 50);
  const safeOffset = Math.max(0, Math.floor(offset));
  const baseQuery = client
    .from('playlists')
    .select('id, user_id, name, description, artwork_url, is_public, created_at, updated_at')
    .eq('is_public', true)
    .order('updated_at', { ascending: false });

  const { data, error } =
    safeOffset > 0
      ? await baseQuery.range(safeOffset, safeOffset + safeLimit - 1)
      : await baseQuery.limit(safeLimit);

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to load public playlists.');
  }
  return (data as PlaylistRow[] | null) ?? [];
}

// ---------------------------------------------------------------------------
// Favorites, Saved Albums & Followed Artists
// ---------------------------------------------------------------------------

export async function addCloudFavorite(
  userId: string,
  trackId: string,
  providerId?: string,
  providerTrackId?: string,
): Promise<void> {
  const client = requireClient();
  const ref = parseProviderEntityRef(trackId, providerId);
  const { error } = await client.from('favorites').upsert(
    {
      user_id: userId,
      track_id: trackId,
      provider_id: providerId ?? ref.providerId,
      provider_track_id: providerTrackId ?? ref.providerEntityId,
    },
    { onConflict: 'user_id,provider_id,provider_track_id', ignoreDuplicates: true },
  );
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to save favorite track.');
  }
}

export async function removeCloudFavorite(
  userId: string,
  trackId: string,
  providerId?: string,
  providerTrackId?: string,
): Promise<void> {
  const client = requireClient();
  const ref = parseProviderEntityRef(trackId, providerId);
  const { error } = await client
    .from('favorites')
    .delete()
    .eq('user_id', userId)
    .eq('provider_id', providerId ?? ref.providerId)
    .eq('provider_track_id', providerTrackId ?? ref.providerEntityId);

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to remove favorite track.');
  }
}

export async function addCloudSavedAlbum(
  userId: string,
  albumId: string,
  providerId?: string,
  providerAlbumId?: string,
): Promise<void> {
  const client = requireClient();
  const ref = parseProviderEntityRef(albumId, providerId);
  const { error } = await client.from('saved_albums').upsert(
    {
      user_id: userId,
      album_id: albumId,
      provider_id: providerId ?? ref.providerId,
      provider_album_id: providerAlbumId ?? ref.providerEntityId,
    },
    { onConflict: 'user_id,provider_id,provider_album_id', ignoreDuplicates: true },
  );
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to save album to cloud library.');
  }
}

export async function removeCloudSavedAlbum(
  userId: string,
  albumId: string,
  providerId?: string,
  providerAlbumId?: string,
): Promise<void> {
  const client = requireClient();
  const ref = parseProviderEntityRef(albumId, providerId);
  const { error } = await client
    .from('saved_albums')
    .delete()
    .eq('user_id', userId)
    .eq('provider_id', providerId ?? ref.providerId)
    .eq('provider_album_id', providerAlbumId ?? ref.providerEntityId);

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to remove saved album.');
  }
}

export async function addCloudFollowedArtist(
  userId: string,
  artistId: string,
  providerId?: string,
  providerArtistId?: string,
): Promise<void> {
  const client = requireClient();
  const ref = parseProviderEntityRef(artistId, providerId);
  const { error } = await client.from('followed_artists').upsert(
    {
      user_id: userId,
      artist_id: artistId,
      provider_id: providerId ?? ref.providerId,
      provider_artist_id: providerArtistId ?? ref.providerEntityId,
    },
    { onConflict: 'user_id,provider_id,provider_artist_id', ignoreDuplicates: true },
  );
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to follow artist in cloud library.');
  }
}

export async function removeCloudFollowedArtist(
  userId: string,
  artistId: string,
  providerId?: string,
  providerArtistId?: string,
): Promise<void> {
  const client = requireClient();
  const ref = parseProviderEntityRef(artistId, providerId);
  const { error } = await client
    .from('followed_artists')
    .delete()
    .eq('user_id', userId)
    .eq('provider_id', providerId ?? ref.providerId)
    .eq('provider_artist_id', providerArtistId ?? ref.providerEntityId);

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to unfollow artist.');
  }
}

// ---------------------------------------------------------------------------
// Listening History
// ---------------------------------------------------------------------------

const EXTENDED_HISTORY_SELECT =
  'id, user_id, track_id, provider_id, provider_track_id, played_at, duration_played, title, artist, album, artwork_url, genre, total_duration_sec, completed, skipped';
const BASE_HISTORY_SELECT =
  'id, user_id, track_id, provider_id, provider_track_id, played_at, duration_played';

function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: string }).code;
  const message = String((error as { message?: string }).message ?? '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist/i.test(message);
}

function sanitizeHistoryArtworkUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed) || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return trimmed.slice(0, 1024);
  }
  return null;
}

export async function insertListeningHistoryBatch(
  userId: string,
  entries: readonly ListeningHistoryEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  const client = requireClient();

  const extendedRows = entries.map((entry) => {
    const ref = parseProviderEntityRef(entry.trackId, String(entry.providerId));
    return {
      user_id: userId,
      track_id: entry.trackId,
      provider_id: String(entry.providerId || ref.providerId),
      provider_track_id: entry.providerTrackId || ref.providerEntityId,
      played_at: entry.playedAt,
      duration_played: Math.max(0, Math.round(entry.durationPlayed)),
      title: entry.title ? entry.title.slice(0, 300) : null,
      artist: entry.artist ? entry.artist.slice(0, 200) : null,
      album: entry.album ? entry.album.slice(0, 200) : null,
      artwork_url: sanitizeHistoryArtworkUrl(entry.artworkUrl),
      genre: entry.genre ? entry.genre.slice(0, 80) : null,
      total_duration_sec:
        typeof entry.totalDurationSec === 'number' && Number.isFinite(entry.totalDurationSec)
          ? Math.max(0, Math.round(entry.totalDurationSec))
          : null,
      completed: Boolean(entry.completed),
      skipped: Boolean(entry.skipped),
    };
  });

  const { error } = await client.from('listening_history').insert(extendedRows);
  if (!error) return;

  // Backward compatibility if the latest migration hasn't been applied yet
  if (isMissingColumnError(error)) {
    const baseRows = entries.map((entry) => {
      const ref = parseProviderEntityRef(entry.trackId, String(entry.providerId));
      return {
        user_id: userId,
        track_id: entry.trackId,
        provider_id: String(entry.providerId || ref.providerId),
        provider_track_id: entry.providerTrackId || ref.providerEntityId,
        played_at: entry.playedAt,
        duration_played: Math.max(0, Math.round(entry.durationPlayed)),
      };
    });
    const fallback = await client.from('listening_history').insert(baseRows);
    if (!fallback.error) return;
    throw normalizeSupabaseError(fallback.error, 'Unable to sync listening history.');
  }

  throw normalizeSupabaseError(error, 'Unable to sync listening history.');
}

export async function fetchListeningHistoryPage(
  userId: string,
  options?: { limit?: number; offset?: number },
): Promise<readonly ListeningHistoryRow[]> {
  const client = requireClient();
  const safeLimit = Math.min(Math.max(1, Math.floor(options?.limit ?? 40)), 100);
  const safeOffset = Math.max(0, Math.floor(options?.offset ?? 0));
  let { data, error } = await client
    .from('listening_history')
    .select(EXTENDED_HISTORY_SELECT)
    .eq('user_id', userId)
    .order('played_at', { ascending: false })
    .range(safeOffset, safeOffset + safeLimit - 1);

  if (error && isMissingColumnError(error)) {
    const fallback = await client
      .from('listening_history')
      .select(BASE_HISTORY_SELECT)
      .eq('user_id', userId)
      .order('played_at', { ascending: false })
      .range(safeOffset, safeOffset + safeLimit - 1);
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to load listening history.');
  }
  return (data as ListeningHistoryRow[] | null) ?? [];
}

export async function clearCloudListeningHistory(userId: string): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from('listening_history')
    .delete()
    .eq('user_id', userId);

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to clear cloud listening history.');
  }
}

// ---------------------------------------------------------------------------
// User Preferences
// ---------------------------------------------------------------------------

export async function upsertUserPreferences(
  userId: string,
  prefs: {
    theme: AppTheme;
    autoplay: boolean;
    defaultVolume: number;
    preferredProviders: readonly string[];
  },
): Promise<UserPreferencesRow> {
  const client = requireClient();
  const clampedVol = Math.min(1, Math.max(0, Number(prefs.defaultVolume.toFixed(2))));

  const { data, error } = await client
    .from('user_preferences')
    .upsert(
      {
        user_id: userId,
        theme: prefs.theme,
        autoplay: Boolean(prefs.autoplay),
        default_volume: clampedVol,
        preferred_providers: [...prefs.preferredProviders],
      },
      { onConflict: 'user_id' },
    )
    .select('user_id, theme, autoplay, default_volume, preferred_providers, updated_at')
    .single();

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to save cloud preferences.');
  }
  return data as UserPreferencesRow;
}

// ---------------------------------------------------------------------------
// Full Cloud Library Snapshot Pull
// ---------------------------------------------------------------------------

export async function fetchFullCloudLibrary(
  userId: string,
): Promise<CloudLibrarySnapshot> {
  const client = requireClient();

  const [
    playlists,
    favoritesRes,
    albumsRes,
    artistsRes,
    historyRes,
    prefsRes,
  ] = await Promise.all([
    fetchUserPlaylistsWithTracks(userId),
    client
      .from('favorites')
      .select('id, user_id, track_id, provider_id, provider_track_id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    client
      .from('saved_albums')
      .select('id, user_id, album_id, provider_id, provider_album_id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    client
      .from('followed_artists')
      .select('id, user_id, artist_id, provider_id, provider_artist_id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    client
      .from('listening_history')
      .select(EXTENDED_HISTORY_SELECT)
      .eq('user_id', userId)
      .order('played_at', { ascending: false })
      .limit(60),
    client
      .from('user_preferences')
      .select('user_id, theme, autoplay, default_volume, preferred_providers, updated_at')
      .eq('user_id', userId)
      .maybeSingle(),
  ]);

  let resolvedHistoryData = historyRes.data as ListeningHistoryRow[] | null;
  let resolvedHistoryError = historyRes.error;
  if (resolvedHistoryError && isMissingColumnError(resolvedHistoryError)) {
    const fallbackHistory = await client
      .from('listening_history')
      .select(BASE_HISTORY_SELECT)
      .eq('user_id', userId)
      .order('played_at', { ascending: false })
      .limit(60);
    resolvedHistoryData = fallbackHistory.data as ListeningHistoryRow[] | null;
    resolvedHistoryError = fallbackHistory.error;
  }

  if (favoritesRes.error) throw normalizeSupabaseError(favoritesRes.error, 'Unable to load cloud favorites.');
  if (albumsRes.error) throw normalizeSupabaseError(albumsRes.error, 'Unable to load saved albums.');
  if (artistsRes.error) throw normalizeSupabaseError(artistsRes.error, 'Unable to load followed artists.');
  if (resolvedHistoryError) throw normalizeSupabaseError(resolvedHistoryError, 'Unable to load listening history.');
  if (prefsRes.error) throw normalizeSupabaseError(prefsRes.error, 'Unable to load user preferences.');

  return {
    playlists,
    favorites: (favoritesRes.data as FavoriteRow[] | null) ?? [],
    savedAlbums: (albumsRes.data as SavedAlbumRow[] | null) ?? [],
    followedArtists: (artistsRes.data as FollowedArtistRow[] | null) ?? [],
    listeningHistory: resolvedHistoryData ?? [],
    preferences: (prefsRes.data as UserPreferencesRow | null) ?? null,
  };
}
