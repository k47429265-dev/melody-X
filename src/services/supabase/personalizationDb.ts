import { getSupabaseClient } from './client';
import type {
  PersistedPersonalization,
  PlaybackDeviceSession,
  SmartPlaylistDefinition,
} from '../personalization/personalizationStore';
import type { Playlist } from '../../core/types/music';
import type {
  AffinityScoreEntry,
  ListeningHistoryEntry,
  RecommendationCacheRow,
  RecommendationHistoryRow,
  UserMusicPreferencesRow,
} from './types';
import type { RecordedPlaybackEvent } from '../stats/ListeningStatsEngine';

/**
 * Optional Supabase sync helpers for Phase 8 tables.
 * Gracefully no-ops when Supabase is unconfigured or user is in guest mode.
 */

export async function syncPersonalizationSettingsToCloud(
  userId: string,
  settings: Pick<
    PersistedPersonalization,
    | 'recommendationsEnabled'
    | 'listeningHistoryEnabled'
    | 'playbackSyncEnabled'
    | 'preferredGenres'
    | 'equalizer'
  >,
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !userId) return false;

  const { error } = await client.from('user_personalization_settings').upsert(
    {
      user_id: userId,
      recommendations_enabled: settings.recommendationsEnabled,
      listening_history_enabled: settings.listeningHistoryEnabled,
      playback_sync_enabled: settings.playbackSyncEnabled,
      preferred_genres: settings.preferredGenres,
      equalizer_config: settings.equalizer,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' },
  );
  return !error;
}

export async function upsertPlaybackSessionToCloud(
  userId: string,
  session: PlaybackDeviceSession,
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !userId) return false;

  const { error } = await client.from('playback_sessions').upsert(
    {
      user_id: userId,
      device_id: session.deviceId,
      device_name: session.deviceName,
      platform: session.platform,
      current_track: session.currentTrack,
      position_sec: Math.max(0, Math.round(session.positionSec)),
      duration_sec: Math.max(0, Math.round(session.durationSec)),
      queue_snapshot: session.queue.slice(0, 30),
      current_index: Math.max(0, session.currentIndex),
      context_label: session.contextLabel,
      volume: Number(session.volume.toFixed(2)),
      repeat_mode: session.repeatMode,
      is_shuffled: session.isShuffled,
      is_active: session.isActive,
      updated_at: session.updatedAt,
    },
    { onConflict: 'user_id,device_id' },
  );
  return !error;
}

export async function fetchCloudPlaybackSessions(
  userId: string,
): Promise<PlaybackDeviceSession[]> {
  const client = getSupabaseClient();
  if (!client || !userId) return [];

  const { data, error } = await client
    .from('playback_sessions')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false })
    .limit(8);

  if (error || !Array.isArray(data)) return [];

  return data.map((row) => ({
    deviceId: String(row.device_id),
    deviceName: String(row.device_name || 'Synced Device'),
    platform: row.platform === 'android' ? 'android' : 'web',
    currentTrack: row.current_track ?? null,
    positionSec: Number(row.position_sec || 0),
    durationSec: Number(row.duration_sec || 0),
    queue: Array.isArray(row.queue_snapshot) ? row.queue_snapshot : [],
    currentIndex: Number(row.current_index || 0),
    contextLabel: String(row.context_label || 'Synced Queue'),
    volume: Number(row.volume ?? 0.78),
    repeatMode:
      row.repeat_mode === 'all' || row.repeat_mode === 'one'
        ? row.repeat_mode
        : 'off',
    isShuffled: Boolean(row.is_shuffled),
    isActive: Boolean(row.is_active),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  }));
}

export async function deleteCloudPlaybackSession(
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !userId) return false;
  const { error } = await client
    .from('playback_sessions')
    .delete()
    .eq('user_id', userId)
    .eq('device_id', deviceId);
  return !error;
}

export async function syncSmartPlaylistToCloud(
  userId: string,
  playlist: SmartPlaylistDefinition,
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !userId) return false;
  const { error } = await client.from('smart_playlists').upsert(
    {
      id: playlist.id,
      user_id: userId,
      name: playlist.name,
      description: playlist.description,
      rule_type: playlist.ruleType,
      genre_filter: playlist.genreFilter ?? null,
      provider_filter: playlist.providerFilter ?? null,
      max_tracks: playlist.maxTracks,
      updated_at: playlist.updatedAt,
    },
    { onConflict: 'user_id,id' },
  );
  return !error;
}

export interface PersonalDataExportPayload {
  readonly schema: 'unified-music-personal-data-v1';
  readonly exportedAt: string;
  readonly privacyNotice: string;
  readonly personalization: {
    readonly recommendationsEnabled: boolean;
    readonly listeningHistoryEnabled: boolean;
    readonly playbackSyncEnabled: boolean;
    readonly preferredGenres: readonly string[];
    readonly dismissedTrackIds: readonly string[];
    readonly equalizer: PersistedPersonalization['equalizer'];
    readonly smartPlaylists: readonly SmartPlaylistDefinition[];
    readonly deviceSessions: readonly PlaybackDeviceSession[];
  };
  readonly library: {
    readonly favoriteTrackIds: readonly string[];
    readonly savedAlbumIds: readonly string[];
    readonly followedArtistIds: readonly string[];
    readonly userPlaylists: readonly Playlist[];
    readonly listeningHistory: readonly ListeningHistoryEntry[];
    readonly playbackEvents: readonly RecordedPlaybackEvent[];
    readonly recentSearches: readonly string[];
  };
}

export interface UserMusicPreferencesPayload {
  readonly topArtists: readonly AffinityScoreEntry[];
  readonly topGenres: readonly AffinityScoreEntry[];
  readonly replayedTrackIds: readonly string[];
  readonly skippedTrackIds: readonly string[];
  readonly skipCounts: Readonly<Record<string, number>>;
  readonly totalListens: number;
  readonly totalSkips: number;
}

export async function fetchUserMusicPreferences(
  userId: string,
): Promise<UserMusicPreferencesRow | null> {
  const client = getSupabaseClient();
  if (!client || !userId) return null;

  const { data, error } = await client
    .from('user_music_preferences')
    .select(
      'user_id, top_artists, top_genres, replayed_track_ids, skipped_track_ids, skip_counts, total_listens, total_skips, updated_at',
    )
    .eq('user_id', userId)
    .maybeSingle();

  if (error || !data) return null;
  return data as UserMusicPreferencesRow;
}

export async function upsertUserMusicPreferences(
  userId: string,
  prefs: UserMusicPreferencesPayload,
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !userId) return false;

  const { error } = await client.from('user_music_preferences').upsert(
    {
      user_id: userId,
      top_artists: prefs.topArtists.slice(0, 25),
      top_genres: prefs.topGenres.slice(0, 20),
      replayed_track_ids: prefs.replayedTrackIds.slice(0, 80),
      skipped_track_ids: prefs.skippedTrackIds.slice(0, 120),
      skip_counts: prefs.skipCounts,
      total_listens: Math.max(0, Math.round(prefs.totalListens)),
      total_skips: Math.max(0, Math.round(prefs.totalSkips)),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' },
  );
  return !error;
}

export async function fetchRecommendationCache(
  userId: string,
): Promise<RecommendationCacheRow | null> {
  const client = getSupabaseClient();
  if (!client || !userId) return null;

  const { data, error } = await client
    .from('recommendation_cache')
    .select(
      'user_id, feed_items, profile_signature, is_discovery_fallback, generated_at, expires_at',
    )
    .eq('user_id', userId)
    .maybeSingle();

  if (error || !data) return null;
  return data as RecommendationCacheRow;
}

export async function upsertRecommendationCache(
  userId: string,
  payload: {
    readonly feedItems: readonly Record<string, unknown>[];
    readonly profileSignature: string;
    readonly isDiscoveryFallback: boolean;
    readonly ttlMinutes?: number;
  },
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !userId) return false;

  const now = new Date();
  const ttlMs = Math.max(5, Math.min(180, payload.ttlMinutes ?? 30)) * 60_000;
  const expiresAt = new Date(now.getTime() + ttlMs);

  const { error } = await client.from('recommendation_cache').upsert(
    {
      user_id: userId,
      feed_items: payload.feedItems.slice(0, 40),
      profile_signature: payload.profileSignature.slice(0, 256),
      is_discovery_fallback: Boolean(payload.isDiscoveryFallback),
      generated_at: now.toISOString(),
      expires_at: expiresAt.toISOString(),
    },
    { onConflict: 'user_id' },
  );
  return !error;
}

export interface RecommendationHistoryUpsertInput {
  readonly canonicalTrackId: string;
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  readonly genre?: string | null;
  readonly providerId?: string | null;
  readonly recommendedAt: string;
  readonly timesRecommended?: number;
  readonly played?: boolean;
  readonly liked?: boolean;
  readonly skipped?: boolean;
  readonly lastInteractionAt?: string | null;
}

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  return Boolean(error.message && /relation .*recommendation_history.* does not exist/i.test(error.message));
}

function sanitizeTextField(value: string | null | undefined, maxLen: number): string {
  return String(value ?? '')
    .trim()
    .slice(0, maxLen);
}

export async function fetchRecommendationHistory(
  userId: string,
  limit = 150,
): Promise<RecommendationHistoryRow[]> {
  const client = getSupabaseClient();
  if (!client || !userId) return [];

  const boundedLimit = Math.max(1, Math.min(250, Math.round(limit)));
  const { data, error } = await client
    .from('recommendation_history')
    .select(
      'user_id, canonical_track_id, track_id, title, artist, genre, provider_id, recommended_at, times_recommended, played, liked, skipped, last_interaction_at',
    )
    .eq('user_id', userId)
    .order('recommended_at', { ascending: false })
    .limit(boundedLimit);

  if (error || !Array.isArray(data)) {
    if (isMissingTableError(error)) return [];
    return [];
  }
  return data as RecommendationHistoryRow[];
}

export async function upsertRecommendationHistoryBatch(
  userId: string,
  entries: readonly RecommendationHistoryUpsertInput[],
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client || !userId || entries.length === 0) return false;

  // Deduplicate by canonicalTrackId before sending so ON CONFLICT never hits duplicate keys in one batch
  const deduped = new Map<string, RecommendationHistoryUpsertInput>();
  for (const entry of entries.slice(0, 80)) {
    const canon = sanitizeTextField(entry.canonicalTrackId, 300);
    const title = sanitizeTextField(entry.title, 300);
    const trackId = sanitizeTextField(entry.trackId, 300);
    if (!canon || !title || !trackId) continue;
    deduped.set(canon, entry);
  }

  if (deduped.size === 0) return false;

  const nowIso = new Date().toISOString();
  const rows = Array.from(deduped.values()).map((entry) => ({
    user_id: userId,
    canonical_track_id: sanitizeTextField(entry.canonicalTrackId, 300),
    track_id: sanitizeTextField(entry.trackId, 300),
    title: sanitizeTextField(entry.title, 300),
    artist: sanitizeTextField(entry.artist, 300),
    genre: entry.genre ? sanitizeTextField(entry.genre, 120) : null,
    provider_id: entry.providerId ? sanitizeTextField(entry.providerId, 80) : null,
    recommended_at:
      entry.recommendedAt && !Number.isNaN(Date.parse(entry.recommendedAt))
        ? new Date(entry.recommendedAt).toISOString()
        : nowIso,
    times_recommended: Math.max(1, Math.min(10_000, Math.round(entry.timesRecommended ?? 1))),
    played: Boolean(entry.played),
    liked: Boolean(entry.liked),
    skipped: Boolean(entry.skipped),
    last_interaction_at:
      entry.lastInteractionAt && !Number.isNaN(Date.parse(entry.lastInteractionAt))
        ? new Date(entry.lastInteractionAt).toISOString()
        : null,
    updated_at: nowIso,
  }));

  const { error } = await client
    .from('recommendation_history')
    .upsert(rows, { onConflict: 'user_id,canonical_track_id' });

  if (error && isMissingTableError(error)) return false;
  return !error;
}

export async function updateRecommendationHistoryFeedback(
  userId: string,
  canonicalTrackId: string,
  feedback: {
    readonly played?: boolean;
    readonly liked?: boolean;
    readonly skipped?: boolean;
  },
): Promise<boolean> {
  const client = getSupabaseClient();
  const canon = sanitizeTextField(canonicalTrackId, 300);
  if (!client || !userId || !canon) return false;

  const patch: Record<string, unknown> = {
    last_interaction_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  if (feedback.played !== undefined) patch.played = Boolean(feedback.played);
  if (feedback.liked !== undefined) patch.liked = Boolean(feedback.liked);
  if (feedback.skipped !== undefined) patch.skipped = Boolean(feedback.skipped);

  const { error } = await client
    .from('recommendation_history')
    .update(patch)
    .eq('user_id', userId)
    .eq('canonical_track_id', canon);

  if (error && isMissingTableError(error)) return false;
  return !error;
}

export function buildPersonalDataExportJson(input: {
  personalization: PersistedPersonalization;
  library: PersonalDataExportPayload['library'];
}): string {
  const payload: PersonalDataExportPayload = {
    schema: 'unified-music-personal-data-v1',
    exportedAt: new Date().toISOString(),
    privacyNotice:
      'Generated locally by Melody X. No third-party tracking or external ad networks receive this data.',
    personalization: {
      recommendationsEnabled: input.personalization.recommendationsEnabled,
      listeningHistoryEnabled: input.personalization.listeningHistoryEnabled,
      playbackSyncEnabled: input.personalization.playbackSyncEnabled,
      preferredGenres: input.personalization.preferredGenres,
      dismissedTrackIds: input.personalization.dismissedTrackIds,
      equalizer: input.personalization.equalizer,
      smartPlaylists: input.personalization.smartPlaylists,
      deviceSessions: input.personalization.deviceSessions,
    },
    library: input.library,
  };

  return JSON.stringify(payload, null, 2);
}
