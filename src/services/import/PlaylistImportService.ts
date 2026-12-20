import { useLibraryStore } from '../../core/store/libraryStore';
import type {
  ImportedTrackRecord,
  ImportSourceProvider,
  Playlist,
  PlaylistImportState,
} from '../../core/types/music';
import { getActiveCloudUserId } from '../../features/favorites/libraryCloudBridge';
import { generatePlaylistUuid } from '../../features/playlists/playlistSync';
import { musicApiClient } from '../music/client/MusicApiClient';
import {
  computeCanonicalTrackId,
  extractEmbedUrlFromMetadata,
  extractStreamUrlFromMetadata,
  isPreviewPlaybackSource,
} from '../music/core/CanonicalTrackIdentity';
import type { UnifiedTrack } from '../music/core/types';
import type { PlayableTrack } from '../playback/PlaybackState';
import { usePersonalizationStore } from '../personalization/personalizationStore';
import {
  saveImportedPlaylistToCloud,
  updateImportedTrackMatchInCloud,
} from '../supabase/importDb';
import type { ImportTrackInput } from './TrackMatchingEngine';

function unifiedTrackToPlayableTrack(track: UnifiedTrack): PlayableTrack {
  const providerId: PlayableTrack['providerId'] =
    track.providerId === 'archive'
      ? 'internet-archive'
      : track.providerId === 'mock'
        ? 'placeholder'
        : track.providerId;
  const playbackMethod: PlayableTrack['playbackMethod'] =
    track.playbackType === 'direct-audio'
      ? 'direct-audio'
      : track.playbackType === 'official-embed'
        ? 'official-embed'
        : track.playbackType === 'external-link'
          ? 'external-link'
          : 'placeholder';
  const availabilityStatus: PlayableTrack['availabilityStatus'] =
    track.availability === 'available'
      ? 'available'
      : track.availability === 'region-restricted'
        ? 'region-restricted'
        : track.availability === 'mock'
          ? 'placeholder'
          : 'unavailable';
  const releaseYear = track.releaseDate
    ? Number.parseInt(track.releaseDate.slice(0, 4), 10) || new Date().getFullYear()
    : new Date().getFullYear();

  return {
    id: track.id,
    canonicalId: track.canonicalId,
    isrc: track.isrc ?? null,
    providerId,
    musicProviderId: track.providerId,
    providerTrackId: track.providerTrackId,
    title: track.title,
    artist: track.artist,
    artistId: track.artistId || `${track.providerId}:artist:unknown`,
    album: track.album || 'Single',
    albumId: track.albumId || `${track.providerId}:album:unknown`,
    artworkUrl: track.artworkUrl,
    durationSec: track.duration ?? 0,
    playbackMethod,
    sourceUrl: track.sourceUrl,
    streamUrl: extractStreamUrlFromMetadata(track.metadata),
    embedUrl: extractEmbedUrlFromMetadata(track.metadata),
    isPreviewOnly: isPreviewPlaybackSource(track),
    availabilityStatus,
    genre: track.genre || 'Music',
    releaseYear,
    plays: 0,
    addedAt: new Date().toISOString(),
    alternateSources: track.alternateSources,
  };
}

export interface ExternalPlaylistCandidate {
  readonly id: string;
  readonly source: ImportSourceProvider;
  readonly name: string;
  readonly description: string | null;
  readonly artworkUrl: string | null;
  readonly ownerName: string;
  readonly trackCount: number;
  readonly visibilityLabel: string;
  readonly externalUrl: string | null;
}

export interface PlaylistImportProgress {
  readonly currentPlaylistIndex: number;
  readonly totalPlaylists: number;
  readonly currentPlaylistName: string;
  readonly phase: 'fetching' | 'matching' | 'saving' | 'completed' | 'error' | 'cancelled';
  readonly processedTracks: number;
  readonly totalTracks: number;
  readonly matchedCount: number;
  readonly needsReviewCount: number;
  readonly unmatchedCount: number;
  readonly duplicateCount: number;
  readonly unavailableCount: number;
  readonly statusMessage: string;
}

export interface PlaylistImportSummary {
  readonly playlist: Playlist | null;
  readonly source: ImportSourceProvider;
  readonly sourcePlaylistId: string;
  readonly sourcePlaylistName: string;
  readonly totalFetched: number;
  readonly matchedCount: number;
  readonly needsReviewCount: number;
  readonly unmatchedCount: number;
  readonly duplicateCount: number;
  readonly unavailableCount: number;
  readonly cloudSaved: boolean;
  readonly error: string | null;
}

const MATCH_BATCH_SIZE = 4;
const MAX_IMPORT_TRACKS_PER_PLAYLIST = 500;

async function withRateLimitRetry<T>(
  operation: () => Promise<T>,
  attempts = 3,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const message = err instanceof Error ? err.message : '';
      const isRetryable =
        message.includes('429') ||
        message.toLowerCase().includes('rate') ||
        message.includes('503') ||
        message.toLowerCase().includes('timeout');
      if (!isRetryable || i === attempts - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 750 * (i + 1)));
    }
  }
  throw lastError;
}

/**
 * Fetches all track metadata pages from an external Spotify or YouTube playlist
 * without downloading or extracting any external audio.
 */
export async function fetchAllExternalPlaylistTracks(params: {
  source: ImportSourceProvider;
  playlistId: string;
  signal?: AbortSignal;
  onPageLoaded?: (count: number, totalEstimate: number | null) => void;
}): Promise<{
  tracks: ImportTrackInput[];
  unavailableCount: number;
}> {
  const tracks: ImportTrackInput[] = [];
  let unavailableCount = 0;

  if (params.source === 'spotify') {
    let offset = 0;
    let hasMore = true;

    while (hasMore && tracks.length < MAX_IMPORT_TRACKS_PER_PLAYLIST) {
      if (params.signal?.aborted) {
        throw new DOMException('Import cancelled', 'AbortError');
      }
      const page = await withRateLimitRetry(() =>
        musicApiClient.getSpotifyPlaylistTracksPage(params.playlistId, {
          offset,
          limit: 100,
          signal: params.signal,
        }),
      );
      unavailableCount += page.skippedUnavailableCount;
      for (const item of page.items) {
        if (tracks.length >= MAX_IMPORT_TRACKS_PER_PLAYLIST) break;
        tracks.push({
          source: 'spotify',
          sourceTrackId: item.id,
          position: tracks.length,
          title: item.title,
          artist: item.artist,
          album: item.album,
          durationSec: item.durationSec,
          isrc: item.isrc,
          artworkUrl: item.artworkUrl,
        });
      }
      params.onPageLoaded?.(tracks.length, page.total);
      hasMore = page.hasMore && page.nextOffset !== null;
      offset = page.nextOffset ?? offset + 100;
    }
  } else {
    let pageToken: string | undefined;
    let hasMore = true;

    while (hasMore && tracks.length < MAX_IMPORT_TRACKS_PER_PLAYLIST) {
      if (params.signal?.aborted) {
        throw new DOMException('Import cancelled', 'AbortError');
      }
      const page = await withRateLimitRetry(() =>
        musicApiClient.getYouTubePlaylistItemsPage(params.playlistId, {
          pageToken,
          maxResults: 50,
          signal: params.signal,
        }),
      );
      for (const item of page.items) {
        if (tracks.length >= MAX_IMPORT_TRACKS_PER_PLAYLIST) break;
        if (item.availability === 'unavailable') {
          unavailableCount += 1;
          tracks.push({
            source: 'youtube',
            sourceTrackId: item.videoId,
            position: tracks.length,
            title: item.title,
            artist: item.artist,
            album: null,
            durationSec: null,
            isrc: null,
            artworkUrl: null,
          });
          continue;
        }
        tracks.push({
          source: 'youtube',
          sourceTrackId: item.videoId,
          position: tracks.length,
          title: item.title,
          artist: item.artist,
          album: item.album,
          durationSec: item.durationSec,
          isrc: null,
          artworkUrl: item.artworkUrl,
        });
      }
      params.onPageLoaded?.(tracks.length, page.totalResults);
      hasMore = Boolean(page.nextPageToken);
      pageToken = page.nextPageToken ?? undefined;
    }
  }

  return { tracks, unavailableCount };
}

/**
 * Imports one external playlist: paginates items, detects duplicates, batch-matches
 * tracks against Melody X providers, saves locally, and syncs to Supabase when signed in.
 */
export async function importSingleExternalPlaylist(params: {
  candidate: ExternalPlaylistCandidate;
  currentIndex: number;
  totalPlaylists: number;
  allowYouTubeFallback?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: PlaylistImportProgress) => void;
}): Promise<PlaylistImportSummary> {
  const { candidate } = params;
  const emit = (
    phase: PlaylistImportProgress['phase'],
    counts: {
      processedTracks: number;
      totalTracks: number;
      matchedCount: number;
      needsReviewCount: number;
      unmatchedCount: number;
      duplicateCount: number;
      unavailableCount: number;
      statusMessage: string;
    },
  ) => {
    params.onProgress?.({
      currentPlaylistIndex: params.currentIndex,
      totalPlaylists: params.totalPlaylists,
      currentPlaylistName: candidate.name,
      phase,
      ...counts,
    });
  };

  try {
    emit('fetching', {
      processedTracks: 0,
      totalTracks: candidate.trackCount,
      matchedCount: 0,
      needsReviewCount: 0,
      unmatchedCount: 0,
      duplicateCount: 0,
      unavailableCount: 0,
      statusMessage: `Fetching tracks from "${candidate.name}"...`,
    });

    const { tracks: rawTracks, unavailableCount } = await fetchAllExternalPlaylistTracks({
      source: candidate.source,
      playlistId: candidate.id,
      signal: params.signal,
      onPageLoaded: (loaded, total) => {
        emit('fetching', {
          processedTracks: 0,
          totalTracks: total ?? Math.max(loaded, candidate.trackCount),
          matchedCount: 0,
          needsReviewCount: 0,
          unmatchedCount: 0,
          duplicateCount: 0,
          unavailableCount,
          statusMessage: `Loaded ${loaded} tracks from "${candidate.name}"...`,
        });
      },
    });

    const importedRecords: ImportedTrackRecord[] = [];
    const matchedTrackIds: string[] = [];
    const seenSourceIds = new Set<string>();
    const seenCanonicalIds = new Set<string>();
    const tracksToMatch: ImportTrackInput[] = [];

    let duplicateCount = 0;
    let unmatchedCount = 0;
    let matchedCount = 0;
    let needsReviewCount = 0;

    // Pre-pass: identify inaccessible YouTube placeholders & duplicate source items
    for (const item of rawTracks) {
      const isUnavailablePlaceholder =
        item.title === 'Deleted video' ||
        item.title === 'Private video' ||
        item.sourceTrackId.startsWith('unavailable-');

      if (isUnavailablePlaceholder) {
        unmatchedCount += 1;
        importedRecords.push({
          position: item.position,
          source: item.source,
          sourceTrackId: item.sourceTrackId,
          title: item.title,
          artist: item.artist,
          album: null,
          durationSec: null,
          isrc: null,
          artworkUrl: null,
          matchStatus: 'unmatched',
          matchConfidence: 0,
          matchReason:
            item.title === 'Private video'
              ? 'Private video cannot be accessed via the YouTube API.'
              : 'Deleted or unavailable video.',
          matchedTrackId: null,
          matchedProviderId: null,
          matchedProviderTrackId: null,
        });
        continue;
      }

      if (seenSourceIds.has(item.sourceTrackId)) {
        duplicateCount += 1;
        importedRecords.push({
          position: item.position,
          source: item.source,
          sourceTrackId: item.sourceTrackId,
          title: item.title,
          artist: item.artist,
          album: item.album ?? null,
          durationSec: item.durationSec ?? null,
          isrc: item.isrc ?? null,
          artworkUrl: item.artworkUrl ?? null,
          matchStatus: 'duplicate',
          matchConfidence: 1,
          matchReason: 'Duplicate entry already present in this playlist.',
          matchedTrackId: null,
          matchedProviderId: null,
          matchedProviderTrackId: null,
        });
        continue;
      }
      seenSourceIds.add(item.sourceTrackId);
      tracksToMatch.push(item);
    }

    const totalTracks = rawTracks.length;
    let processedTracks = unmatchedCount + duplicateCount;

    const recordDiscoveredTrack = usePersonalizationStore.getState().recordDiscoveredTrack;

    // Small-batch matching loop (stays safely within Vercel 10s serverless limit)
    for (let i = 0; i < tracksToMatch.length; i += MATCH_BATCH_SIZE) {
      if (params.signal?.aborted) {
        throw new DOMException('Import cancelled', 'AbortError');
      }
      const batch = tracksToMatch.slice(i, i + MATCH_BATCH_SIZE);
      emit('matching', {
        processedTracks,
        totalTracks,
        matchedCount,
        needsReviewCount,
        unmatchedCount,
        duplicateCount,
        unavailableCount,
        statusMessage: `Matching tracks ${processedTracks + 1}–${Math.min(
          processedTracks + batch.length,
          totalTracks,
        )} of ${totalTracks}...`,
      });

      const response = await withRateLimitRetry(() =>
        musicApiClient.matchImportTracks({
          tracks: batch,
          allowYouTubeFallback: params.allowYouTubeFallback !== false,
          signal: params.signal,
        }),
      );

      for (const result of response.results) {
        processedTracks += 1;

        if (result.status === 'matched' && result.matchedTrack) {
          const playable = unifiedTrackToPlayableTrack(result.matchedTrack);
          const canonKey =
            playable.canonicalId ??
            computeCanonicalTrackId({
              id: playable.id,
              title: playable.title,
              artist: playable.artist,
              album: playable.album,
              durationSec: playable.durationSec,
              isrc: playable.isrc,
            });

          if (seenCanonicalIds.has(canonKey)) {
            duplicateCount += 1;
            importedRecords.push({
              position: result.position,
              source: result.source,
              sourceTrackId: result.sourceTrackId,
              title: result.title,
              artist: result.artist,
              album: result.album,
              durationSec: result.durationSec,
              isrc: result.isrc,
              artworkUrl: result.artworkUrl,
              matchStatus: 'duplicate',
              matchConfidence: result.confidence,
              matchReason: 'Matched recording already added earlier in this playlist.',
              matchedTrackId: playable.id,
              matchedProviderId: playable.providerId,
              matchedProviderTrackId: result.matchedTrack.providerTrackId,
            });
            continue;
          }

          seenCanonicalIds.add(canonKey);
          recordDiscoveredTrack(playable);
          matchedTrackIds.push(playable.id);
          matchedCount += 1;

          importedRecords.push({
            position: result.position,
            source: result.source,
            sourceTrackId: result.sourceTrackId,
            title: result.title,
            artist: result.artist,
            album: result.album,
            durationSec: result.durationSec,
            isrc: result.isrc,
            artworkUrl: result.artworkUrl ?? playable.artworkUrl,
            matchStatus: 'matched',
            matchConfidence: result.confidence,
            matchReason: result.reason,
            matchedTrackId: playable.id,
            matchedProviderId: playable.providerId,
            matchedProviderTrackId: result.matchedTrack.providerTrackId,
          });
        } else if (result.status === 'needs_review' && result.matchedTrack) {
          const playable = unifiedTrackToPlayableTrack(result.matchedTrack);
          recordDiscoveredTrack(playable);
          needsReviewCount += 1;
          importedRecords.push({
            position: result.position,
            source: result.source,
            sourceTrackId: result.sourceTrackId,
            title: result.title,
            artist: result.artist,
            album: result.album,
            durationSec: result.durationSec,
            isrc: result.isrc,
            artworkUrl: result.artworkUrl ?? playable.artworkUrl,
            matchStatus: 'needs_review',
            matchConfidence: result.confidence,
            matchReason: result.reason,
            matchedTrackId: playable.id,
            matchedProviderId: playable.providerId,
            matchedProviderTrackId: result.matchedTrack.providerTrackId,
          });
        } else {
          unmatchedCount += 1;
          importedRecords.push({
            position: result.position,
            source: result.source,
            sourceTrackId: result.sourceTrackId,
            title: result.title,
            artist: result.artist,
            album: result.album,
            durationSec: result.durationSec,
            isrc: result.isrc,
            artworkUrl: result.artworkUrl,
            matchStatus: 'unmatched',
            matchConfidence: result.confidence,
            matchReason: result.reason,
            matchedTrackId: null,
            matchedProviderId: null,
            matchedProviderTrackId: null,
          });
        }
      }
    }

    importedRecords.sort((a, b) => a.position - b.position);
    const importStatus: PlaylistImportState =
      unmatchedCount > 0 || needsReviewCount > 0 ? 'partial' : 'completed';
    const importedAt = new Date().toISOString();

    emit('saving', {
      processedTracks: totalTracks,
      totalTracks,
      matchedCount,
      needsReviewCount,
      unmatchedCount,
      duplicateCount,
      unavailableCount,
      statusMessage: `Saving "${candidate.name}" to your library...`,
    });

    const activeUserId = getActiveCloudUserId();
    let cloudSaved = false;
    let resolvedPlaylistId: string | undefined;

    if (activeUserId) {
      try {
        const cloudRes = await saveImportedPlaylistToCloud({
          userId: activeUserId,
          playlistId: generatePlaylistUuid(),
          name: candidate.name,
          description: candidate.description ?? '',
          artworkUrl: candidate.artworkUrl,
          source: candidate.source,
          sourcePlaylistId: candidate.id,
          sourceUrl: candidate.externalUrl,
          sourceOwnerName: candidate.ownerName,
          importedAt,
          importStatus,
          matchedTrackIds,
          importedTracks: importedRecords,
        });
        resolvedPlaylistId = cloudRes.playlist.id;
        cloudSaved = true;
      } catch {
        // Keep local library copy even if cloud migration hasn't run yet
        cloudSaved = false;
      }
    }

    const savedPlaylist = useLibraryStore.getState().upsertImportedPlaylist({
      id: resolvedPlaylistId,
      name: candidate.name,
      description: candidate.description ?? '',
      artworkUrl: candidate.artworkUrl,
      source: candidate.source,
      sourcePlaylistId: candidate.id,
      sourceUrl: candidate.externalUrl,
      sourceOwnerName: candidate.ownerName,
      importedAt,
      importStatus,
      trackIds: matchedTrackIds,
      importedTracks: importedRecords,
      cloudSyncState: activeUserId ? (cloudSaved ? 'synced' : 'pending') : 'local',
    });

    emit('completed', {
      processedTracks: totalTracks,
      totalTracks,
      matchedCount,
      needsReviewCount,
      unmatchedCount,
      duplicateCount,
      unavailableCount,
      statusMessage: `Imported "${candidate.name}": ${matchedCount} matched${
        needsReviewCount > 0 ? `, ${needsReviewCount} to review` : ''
      }${unmatchedCount > 0 ? `, ${unmatchedCount} unmatched` : ''}.`,
    });

    return {
      playlist: savedPlaylist,
      source: candidate.source,
      sourcePlaylistId: candidate.id,
      sourcePlaylistName: candidate.name,
      totalFetched: totalTracks,
      matchedCount,
      needsReviewCount,
      unmatchedCount,
      duplicateCount,
      unavailableCount,
      cloudSaved,
      error: null,
    };
  } catch (err) {
    const isCancelled = err instanceof DOMException && err.name === 'AbortError';
    const message = isCancelled
      ? 'Import cancelled.'
      : err instanceof Error
        ? err.message
        : 'Unable to import playlist right now.';

    emit(isCancelled ? 'cancelled' : 'error', {
      processedTracks: 0,
      totalTracks: candidate.trackCount,
      matchedCount: 0,
      needsReviewCount: 0,
      unmatchedCount: 0,
      duplicateCount: 0,
      unavailableCount: 0,
      statusMessage: message,
    });

    return {
      playlist: null,
      source: candidate.source,
      sourcePlaylistId: candidate.id,
      sourcePlaylistName: candidate.name,
      totalFetched: 0,
      matchedCount: 0,
      needsReviewCount: 0,
      unmatchedCount: 0,
      duplicateCount: 0,
      unavailableCount: 0,
      cloudSaved: false,
      error: message,
    };
  }
}

/**
 * Retries matching for a single unmatched or needs_review imported track record.
 */
export async function retryImportedTrackMatch(
  playlistId: string,
  record: ImportedTrackRecord,
): Promise<ImportedTrackRecord> {
  const response = await musicApiClient.matchImportTracks({
    tracks: [
      {
        source: record.source,
        sourceTrackId: record.sourceTrackId,
        position: record.position,
        title: record.title,
        artist: record.artist,
        album: record.album,
        durationSec: record.durationSec,
        isrc: record.isrc,
        artworkUrl: record.artworkUrl,
      },
    ],
    allowYouTubeFallback: true,
  });

  const result = response.results[0];
  let updated: ImportedTrackRecord = {
    ...record,
    matchStatus: 'unmatched',
    matchConfidence: 0,
    matchReason: 'Still no matching full-length track found.',
  };

  if (result && result.matchedTrack && (result.status === 'matched' || result.status === 'needs_review')) {
    const playable = unifiedTrackToPlayableTrack(result.matchedTrack);
    usePersonalizationStore.getState().recordDiscoveredTrack(playable);
    updated = {
      ...record,
      matchStatus: result.status,
      matchConfidence: result.confidence,
      matchReason: result.reason,
      matchedTrackId: playable.id,
      matchedProviderId: playable.providerId,
      matchedProviderTrackId: result.matchedTrack.providerTrackId,
      artworkUrl: record.artworkUrl ?? playable.artworkUrl,
    };
  }

  useLibraryStore.getState().updateImportedTrackMatch(playlistId, updated);

  const activeUserId = getActiveCloudUserId();
  if (activeUserId) {
    await updateImportedTrackMatchInCloud({
      userId: activeUserId,
      playlistId,
      record: updated,
    }).catch(() => {});
  }

  return updated;
}

/**
 * Confirms a needs_review match so its playable track enters the main playlist tracklist.
 */
export async function approveNeedsReviewTrack(
  playlistId: string,
  record: ImportedTrackRecord,
): Promise<void> {
  if (!record.matchedTrackId) return;
  const approved: ImportedTrackRecord = {
    ...record,
    matchStatus: 'matched',
    matchReason: 'Confirmed by listener.',
  };
  useLibraryStore.getState().updateImportedTrackMatch(playlistId, approved);

  const activeUserId = getActiveCloudUserId();
  if (activeUserId) {
    await updateImportedTrackMatchInCloud({
      userId: activeUserId,
      playlistId,
      record: approved,
    }).catch(() => {});
  }
}
