import type {
  ImportedTrackRecord,
  ImportSourceProvider,
  PlaylistImportState,
} from '../../core/types/music';
import { getSupabaseClient } from './client';
import {
  addTrackToCloudPlaylist,
  parseProviderEntityRef,
  validateSafePlaylistArtworkUrl,
} from './database';
import { normalizeSupabaseError, SupabaseServiceError } from './errors';
import type { ImportedPlaylistTrackRow, PlaylistRow } from './types';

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

function isValidUuid(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Checks whether the current user has already imported this exact external playlist.
 */
export async function findExistingImportedPlaylist(
  userId: string,
  source: ImportSourceProvider,
  sourcePlaylistId: string,
): Promise<PlaylistRow | null> {
  const client = requireClient();
  const { data, error } = await client
    .from('playlists')
    .select(
      'id, user_id, name, description, artwork_url, is_public, source, source_playlist_id, source_url, source_owner_name, imported_at, import_status, created_at, updated_at',
    )
    .eq('user_id', userId)
    .eq('source', source)
    .eq('source_playlist_id', sourcePlaylistId)
    .maybeSingle();

  if (error) {
    // Gracefully handle schema before import migration is applied
    if (error.code === '42703') return null;
    throw normalizeSupabaseError(error, 'Unable to check existing imported playlists.');
  }
  return (data as PlaylistRow | null) ?? null;
}

/**
 * Inserts or updates an imported playlist record and its ordered matched/unmatched tracks.
 * Enforces owner scoping (`user_id`) and prevents duplicate external imports via
 * the partial unique index `(user_id, source, source_playlist_id)`.
 */
export async function saveImportedPlaylistToCloud(params: {
  userId: string;
  playlistId?: string;
  name: string;
  description: string;
  artworkUrl: string | null;
  source: ImportSourceProvider;
  sourcePlaylistId: string;
  sourceUrl: string | null;
  sourceOwnerName: string | null;
  importedAt: string;
  importStatus: PlaylistImportState;
  matchedTrackIds: readonly string[];
  importedTracks: readonly ImportedTrackRecord[];
}): Promise<{ playlist: PlaylistRow; created: boolean }> {
  const client = requireClient();
  const safeName = params.name.trim().slice(0, 120) || 'Imported Playlist';
  const safeDescription = params.description.trim().slice(0, 500);
  const safeArtwork = validateSafePlaylistArtworkUrl(params.artworkUrl);

  const existing = await findExistingImportedPlaylist(
    params.userId,
    params.source,
    params.sourcePlaylistId,
  );

  let playlistRow: PlaylistRow;
  let created = false;

  if (existing) {
    const { data, error } = await client
      .from('playlists')
      .update({
        name: safeName,
        description: safeDescription,
        artwork_url: safeArtwork,
        imported_at: params.importedAt,
        import_status: params.importStatus,
        source_url: params.sourceUrl,
        source_owner_name: params.sourceOwnerName,
      })
      .eq('id', existing.id)
      .eq('user_id', params.userId)
      .select(
        'id, user_id, name, description, artwork_url, is_public, source, source_playlist_id, source_url, source_owner_name, imported_at, import_status, created_at, updated_at',
      )
      .single();

    if (error) {
      throw normalizeSupabaseError(error, 'Unable to update imported playlist.');
    }
    playlistRow = data as PlaylistRow;
  } else {
    const insertPayload: Record<string, unknown> = {
      user_id: params.userId,
      name: safeName,
      description: safeDescription,
      artwork_url: safeArtwork,
      is_public: false,
      source: params.source,
      source_playlist_id: params.sourcePlaylistId,
      source_url: params.sourceUrl,
      source_owner_name: params.sourceOwnerName,
      imported_at: params.importedAt,
      import_status: params.importStatus,
    };
    if (params.playlistId && isValidUuid(params.playlistId)) {
      insertPayload.id = params.playlistId;
    }

    const { data, error } = await client
      .from('playlists')
      .insert(insertPayload)
      .select(
        'id, user_id, name, description, artwork_url, is_public, source, source_playlist_id, source_url, source_owner_name, imported_at, import_status, created_at, updated_at',
      )
      .single();

    if (error) {
      throw normalizeSupabaseError(error, 'Unable to save imported playlist.');
    }
    playlistRow = data as PlaylistRow;
    created = true;
  }

  // Upsert matched tracks into standard playlist_tracks preserving order
  const uniqueMatchedIds = Array.from(new Set(params.matchedTrackIds));
  for (let i = 0; i < uniqueMatchedIds.length; i += 1) {
    const trackId = uniqueMatchedIds[i];
    const ref = parseProviderEntityRef(trackId);
    await addTrackToCloudPlaylist({
      playlistId: playlistRow.id,
      trackId,
      providerId: ref.providerId,
      providerTrackId: ref.providerEntityId,
      position: i,
    });
  }

  // Upsert detailed imported_playlist_tracks metadata (including unmatched/needs_review/duplicate)
  if (params.importedTracks.length > 0) {
    const rows = params.importedTracks.map((item) => ({
      playlist_id: playlistRow.id,
      user_id: params.userId,
      position: Math.max(0, Math.floor(item.position)),
      source: item.source,
      source_track_id: item.sourceTrackId.slice(0, 180),
      title: item.title.slice(0, 300) || 'Untitled Track',
      artist: item.artist.slice(0, 300),
      album: item.album ? item.album.slice(0, 300) : null,
      duration_sec:
        typeof item.durationSec === 'number' && Number.isFinite(item.durationSec)
          ? Math.max(0, Math.min(86_400, Math.round(item.durationSec)))
          : null,
      isrc: item.isrc ? item.isrc.slice(0, 20) : null,
      artwork_url:
        item.artworkUrl && item.artworkUrl.startsWith('https://')
          ? item.artworkUrl.slice(0, 2048)
          : null,
      match_status: item.matchStatus,
      match_confidence:
        typeof item.matchConfidence === 'number' && Number.isFinite(item.matchConfidence)
          ? Math.max(0, Math.min(1, Number(item.matchConfidence.toFixed(3))))
          : null,
      match_reason: item.matchReason ? item.matchReason.slice(0, 500) : null,
      matched_track_id: item.matchedTrackId ? item.matchedTrackId.slice(0, 240) : null,
      matched_provider_id: item.matchedProviderId
        ? item.matchedProviderId.slice(0, 64)
        : null,
      matched_provider_track_id: item.matchedProviderTrackId
        ? item.matchedProviderTrackId.slice(0, 240)
        : null,
    }));

    // Batch upsert in chunks of 100
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const { error } = await client
        .from('imported_playlist_tracks')
        .upsert(chunk, { onConflict: 'playlist_id,position' });
      if (error) {
        throw normalizeSupabaseError(error, 'Unable to store imported track statuses.');
      }
    }
  }

  return { playlist: playlistRow, created };
}

/**
 * Fetches imported track metadata/match status rows for a user-owned playlist.
 */
export async function fetchImportedTracksForPlaylist(
  userId: string,
  playlistId: string,
): Promise<readonly ImportedPlaylistTrackRow[]> {
  const client = requireClient();
  const { data, error } = await client
    .from('imported_playlist_tracks')
    .select('*')
    .eq('user_id', userId)
    .eq('playlist_id', playlistId)
    .order('position', { ascending: true });

  if (error) {
    if (error.code === '42P01') return [];
    throw normalizeSupabaseError(error, 'Unable to load imported track metadata.');
  }
  return (data as ImportedPlaylistTrackRow[] | null) ?? [];
}

/**
 * Updates a single imported track's match status after a retry.
 */
export async function updateImportedTrackMatchInCloud(params: {
  userId: string;
  playlistId: string;
  record: ImportedTrackRecord;
}): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from('imported_playlist_tracks')
    .update({
      match_status: params.record.matchStatus,
      match_confidence:
        typeof params.record.matchConfidence === 'number'
          ? Math.max(0, Math.min(1, Number(params.record.matchConfidence.toFixed(3))))
          : null,
      match_reason: params.record.matchReason
        ? params.record.matchReason.slice(0, 500)
        : null,
      matched_track_id: params.record.matchedTrackId,
      matched_provider_id: params.record.matchedProviderId,
      matched_provider_track_id: params.record.matchedProviderTrackId,
    })
    .eq('user_id', params.userId)
    .eq('playlist_id', params.playlistId)
    .eq('position', params.record.position);

  if (error && error.code !== '42P01') {
    throw normalizeSupabaseError(error, 'Unable to update track match result.');
  }

  if (params.record.matchStatus === 'matched' && params.record.matchedTrackId) {
    await addTrackToCloudPlaylist({
      playlistId: params.playlistId,
      trackId: params.record.matchedTrackId,
      providerId: params.record.matchedProviderId ?? undefined,
      providerTrackId: params.record.matchedProviderTrackId ?? undefined,
      position: params.record.position,
    });
  }
}
