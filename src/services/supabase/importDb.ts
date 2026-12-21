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
import type {
  ConnectedMusicAccountRow,
  ImportedPlaylistTrackRow,
  PlaylistRow,
  ProviderImportHistoryRow,
} from './types';

function sanitizeHttpsUrl(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('https://')) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString().slice(0, 2048) : null;
  } catch {
    return null;
  }
}

function isMissingRelationOrColumnError(code: string | undefined): boolean {
  return code === '42P01' || code === '42703' || code === 'PGRST205';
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
  matchStats?: {
    totalTracks: number;
    matchedCount: number;
    needsReviewCount: number;
    unmatchedCount: number;
    duplicateCount: number;
    unavailableCount: number;
  };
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

  // Upsert summary record into public.imported_playlists (gracefully ignore if migration not yet run)
  const stats = params.matchStats ?? {
    totalTracks: params.importedTracks.length,
    matchedCount: params.importedTracks.filter((t) => t.matchStatus === 'matched').length,
    needsReviewCount: params.importedTracks.filter((t) => t.matchStatus === 'needs_review').length,
    unmatchedCount: params.importedTracks.filter((t) => t.matchStatus === 'unmatched').length,
    duplicateCount: params.importedTracks.filter((t) => t.matchStatus === 'duplicate').length,
    unavailableCount: 0,
  };
  const safeSourceUrl = sanitizeHttpsUrl(params.sourceUrl);
  const { error: metaError } = await client
    .from('imported_playlists')
    .upsert(
      {
        user_id: params.userId,
        playlist_id: playlistRow.id,
        source: params.source,
        source_playlist_id: params.sourcePlaylistId,
        source_name: safeName,
        source_description: safeDescription || null,
        source_artwork_url: safeArtwork,
        source_owner_name: params.sourceOwnerName ? params.sourceOwnerName.slice(0, 200) : null,
        source_url: safeSourceUrl,
        track_count: Math.max(0, Math.floor(stats.totalTracks)),
        matched_count: Math.max(0, Math.floor(stats.matchedCount)),
        needs_review_count: Math.max(0, Math.floor(stats.needsReviewCount)),
        unmatched_count: Math.max(0, Math.floor(stats.unmatchedCount)),
        duplicate_count: Math.max(0, Math.floor(stats.duplicateCount)),
        unavailable_count: Math.max(0, Math.floor(stats.unavailableCount)),
        import_status:
          params.importStatus === 'in_progress'
            ? 'in_progress'
            : stats.unmatchedCount > 0 || stats.needsReviewCount > 0
              ? 'partial'
              : 'completed',
        last_synced_at: params.importedAt,
      },
      { onConflict: 'user_id,source,source_playlist_id' },
    );
  if (metaError && !isMissingRelationOrColumnError(metaError.code)) {
    throw normalizeSupabaseError(metaError, 'Unable to update imported playlist summary.');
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

/**
 * Upserts non-secret metadata for a connected Spotify/YouTube account.
 * Tokens are NEVER stored in this table.
 */
export async function upsertConnectedMusicAccount(params: {
  userId: string;
  provider: ImportSourceProvider;
  providerAccountId: string;
  displayName: string;
  handle?: string | null;
  avatarUrl?: string | null;
  accountTier?: string | null;
  grantedScopes?: readonly string[];
  status?: 'connected' | 'expired' | 'revoked' | 'disconnected';
  lastSyncedAt?: string | null;
}): Promise<ConnectedMusicAccountRow | null> {
  const client = requireClient();
  const { data, error } = await client
    .from('connected_music_accounts')
    .upsert(
      {
        user_id: params.userId,
        provider: params.provider,
        provider_account_id: params.providerAccountId.trim().slice(0, 180) || params.provider,
        display_name: params.displayName.trim().slice(0, 200) || `${params.provider} account`,
        handle: params.handle ? params.handle.trim().slice(0, 120) : null,
        avatar_url: sanitizeHttpsUrl(params.avatarUrl),
        account_tier: params.accountTier ? params.accountTier.trim().slice(0, 64) : null,
        granted_scopes: (params.grantedScopes ?? []).slice(0, 20),
        status: params.status ?? 'connected',
        connected_at: new Date().toISOString(),
        last_synced_at: params.lastSyncedAt ?? new Date().toISOString(),
      },
      { onConflict: 'user_id,provider' },
    )
    .select('*')
    .maybeSingle();

  if (error) {
    if (isMissingRelationOrColumnError(error.code)) return null;
    throw normalizeSupabaseError(error, 'Unable to save connected account metadata.');
  }
  return (data as ConnectedMusicAccountRow | null) ?? null;
}

/**
 * Loads non-secret connected music account records for the current user.
 */
export async function fetchConnectedMusicAccounts(
  userId: string,
): Promise<readonly ConnectedMusicAccountRow[]> {
  const client = requireClient();
  const { data, error } = await client
    .from('connected_music_accounts')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) {
    if (isMissingRelationOrColumnError(error.code)) return [];
    throw normalizeSupabaseError(error, 'Unable to load connected music accounts.');
  }
  return (data as ConnectedMusicAccountRow[] | null) ?? [];
}

/**
 * Marks a connected provider account as disconnected in Supabase (owner-scoped).
 */
export async function markConnectedMusicAccountDisconnected(
  userId: string,
  provider: ImportSourceProvider,
): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from('connected_music_accounts')
    .update({ status: 'disconnected' })
    .eq('user_id', userId)
    .eq('provider', provider);

  if (error && !isMissingRelationOrColumnError(error.code)) {
    throw normalizeSupabaseError(error, 'Unable to update disconnected account status.');
  }
}

/**
 * Appends an import audit entry to provider_import_history (owner-scoped).
 */
export async function recordProviderImportHistory(params: {
  userId: string;
  playlistId?: string | null;
  source: ImportSourceProvider;
  sourcePlaylistId: string;
  sourcePlaylistName: string;
  action: 'imported' | 'updated' | 'skipped' | 'failed';
  status: 'completed' | 'partial' | 'skipped' | 'failed' | 'cancelled';
  totalTracks: number;
  matchedCount: number;
  needsReviewCount: number;
  unmatchedCount: number;
  duplicateCount: number;
  unavailableCount: number;
  errorMessage?: string | null;
  startedAt: string;
  completedAt?: string | null;
}): Promise<ProviderImportHistoryRow | null> {
  const client = requireClient();
  const safePlaylistId =
    params.playlistId && isValidUuid(params.playlistId) ? params.playlistId : null;
  const { data, error } = await client
    .from('provider_import_history')
    .insert({
      user_id: params.userId,
      playlist_id: safePlaylistId,
      source: params.source,
      source_playlist_id: params.sourcePlaylistId.slice(0, 180),
      source_playlist_name: params.sourcePlaylistName.slice(0, 200) || 'Imported Playlist',
      action: params.action,
      status: params.status,
      total_tracks: Math.max(0, Math.floor(params.totalTracks)),
      matched_count: Math.max(0, Math.floor(params.matchedCount)),
      needs_review_count: Math.max(0, Math.floor(params.needsReviewCount)),
      unmatched_count: Math.max(0, Math.floor(params.unmatchedCount)),
      duplicate_count: Math.max(0, Math.floor(params.duplicateCount)),
      unavailable_count: Math.max(0, Math.floor(params.unavailableCount)),
      error_message: params.errorMessage ? params.errorMessage.slice(0, 500) : null,
      started_at: params.startedAt,
      completed_at: params.completedAt ?? new Date().toISOString(),
    })
    .select('*')
    .maybeSingle();

  if (error) {
    if (isMissingRelationOrColumnError(error.code)) return null;
    throw normalizeSupabaseError(error, 'Unable to record import history.');
  }
  return (data as ProviderImportHistoryRow | null) ?? null;
}

/**
 * Fetches recent playlist import history entries owned by the authenticated user.
 */
export async function fetchProviderImportHistory(
  userId: string,
  limit = 20,
): Promise<readonly ProviderImportHistoryRow[]> {
  const client = requireClient();
  const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 100);
  const { data, error } = await client
    .from('provider_import_history')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(safeLimit);

  if (error) {
    if (isMissingRelationOrColumnError(error.code)) return [];
    throw normalizeSupabaseError(error, 'Unable to load import history.');
  }
  return (data as ProviderImportHistoryRow[] | null) ?? [];
}

