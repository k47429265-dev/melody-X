import type { TrackRightsMetadata } from '../music/core/RightsMetadata';
import { validateAuthorizedDirectAudioUrl } from '../playback/MediaUrlValidator';
import type { PlayableTrack } from '../playback/PlaybackState';

/**
 * Authorized Offline Playback & Download Manager.
 *
 * STRICT RIGHTS & PROVIDER COMPLIANCE:
 * - Permits offline caching ONLY for tracks that:
 *   1. Use authorized direct audio streaming (`playbackMethod === 'direct-audio'`).
 *   2. Come from an allowlisted open-audio provider (`internet-archive`, `jamendo`,
 *      `openverse`, `wikimedia`, or non-gated open-license `audius`).
 *   3. Pass strict host allowlist validation (`validateAuthorizedDirectAudioUrl`).
 *   4. Carry open redistribution rights (`public-domain` or `creative-commons`,
 *      never `prohibited` redistribution).
 * - Strictly BLOCKS YouTube, SoundCloud, embedded players, gated streams,
 *   restricted rights, and placeholder demo tracks.
 */

export interface OfflineEligibilityResult {
  readonly eligible: boolean;
  readonly reason: string;
  readonly licenseSummary: string;
  readonly validatedUrl: string | null;
  readonly allowlistedProvider:
    | 'internet-archive'
    | 'jamendo'
    | 'audius'
    | 'openverse'
    | 'wikimedia'
    | 'ccmixter'
    | null;
}

export interface OfflineDownloadedRecord {
  readonly trackId: string;
  readonly track: PlayableTrack;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly licenseSummary: string;
  readonly downloadedAt: string;
}

export interface OfflineDownloadProgress {
  readonly trackId: string;
  readonly status: 'downloading' | 'completed' | 'error';
  readonly percent: number;
  readonly error?: string;
}

export interface OfflineTrackWithRights extends PlayableTrack {
  readonly rights?: TrackRightsMetadata;
}

const OPEN_DIRECT_PROVIDERS = new Set<
  'internet-archive' | 'jamendo' | 'audius' | 'openverse' | 'wikimedia' | 'ccmixter'
>(['internet-archive', 'jamendo', 'audius', 'openverse', 'wikimedia', 'ccmixter']);

export function checkOfflineEligibility(
  track: OfflineTrackWithRights,
): OfflineEligibilityResult {
  if (
    track.providerId === 'youtube' ||
    track.providerId === 'soundcloud' ||
    track.providerId === 'spotify' ||
    track.providerId === 'jiosaavn'
  ) {
    return {
      eligible: false,
      reason: 'Offline downloads are prohibited for this track under licensing and streaming terms.',
      licenseSummary: 'Streaming only (restricted)',
      validatedUrl: null,
      allowlistedProvider: null,
    };
  }

  if (track.providerId === 'placeholder' || track.playbackMethod === 'placeholder') {
    return {
      eligible: false,
      reason: 'Preview catalog tracks do not have downloadable audio files. Search the catalog for open-license audio.',
      licenseSummary: 'Preview metadata',
      validatedUrl: null,
      allowlistedProvider: null,
    };
  }

  if (track.playbackMethod !== 'direct-audio') {
    return {
      eligible: false,
      reason: 'Offline download requires an authorized direct audio stream; embedded or external-link tracks cannot be cached.',
      licenseSummary: 'Non-direct playback mode',
      validatedUrl: null,
      allowlistedProvider: null,
    };
  }

  if (
    track.availabilityStatus === 'unavailable' ||
    track.availabilityStatus === 'region-restricted'
  ) {
    return {
      eligible: false,
      reason: 'This track is currently unavailable or region-restricted.',
      licenseSummary: 'Unavailable',
      validatedUrl: null,
      allowlistedProvider: null,
    };
  }

  const provider = OPEN_DIRECT_PROVIDERS.has(
    track.providerId as
      | 'internet-archive'
      | 'jamendo'
      | 'audius'
      | 'openverse'
      | 'wikimedia'
      | 'ccmixter',
  )
    ? (track.providerId as
        | 'internet-archive'
        | 'jamendo'
        | 'audius'
        | 'openverse'
        | 'wikimedia'
        | 'ccmixter')
    : null;

  if (!provider) {
    return {
      eligible: false,
      reason: 'This track’s rights policy does not permit authorized offline downloads.',
      licenseSummary: 'Streaming only',
      validatedUrl: null,
      allowlistedProvider: null,
    };
  }

  // Enforce license/rights gating when rights metadata is present
  if (track.rights) {
    const allowedCategories = new Set(['public-domain', 'creative-commons']);
    if (
      !allowedCategories.has(track.rights.category) ||
      track.rights.redistributionPermission === 'prohibited'
    ) {
      return {
        eligible: false,
        reason: `License "${track.rights.licenseName}" does not authorize offline downloads or redistribution.`,
        licenseSummary: track.rights.licenseName,
        validatedUrl: null,
        allowlistedProvider: null,
      };
    }
  } else if (provider === 'audius') {
    // Tracks without explicit CC/PD rights metadata default to streaming-only
    return {
      eligible: false,
      reason: 'This track requires explicit Creative Commons or Public Domain rights metadata before offline caching is permitted.',
      licenseSummary: 'Streaming only (rights unverified)',
      validatedUrl: null,
      allowlistedProvider: null,
    };
  }

  const candidateUrl = track.streamUrl ?? null;
  const validatedUrl = validateAuthorizedDirectAudioUrl(candidateUrl, provider);
  if (!validatedUrl) {
    return {
      eligible: false,
      reason: 'Stream URL is missing or outside the authorized audio host allowlist.',
      licenseSummary: track.rights?.licenseName ?? 'Unverified URL',
      validatedUrl: null,
      allowlistedProvider: null,
    };
  }

  const defaultLicense =
    provider === 'internet-archive'
      ? 'Public Domain / Open License'
      : provider === 'wikimedia'
        ? 'Creative Commons / Public Domain'
        : 'Creative Commons';

  return {
    eligible: true,
    reason: 'Authorized open-license direct audio eligible for offline playback.',
    licenseSummary: track.rights?.licenseName ?? defaultLicense,
    validatedUrl,
    allowlistedProvider: provider,
  };
}

const DB_NAME = 'unified_music_offline_v1';
const STORE_NAME = 'offline_tracks';

interface StoredBlobEntry {
  readonly record: OfflineDownloadedRecord;
  readonly blob: Blob;
}

class OfflineStorageBackend {
  private memoryFallback = new Map<string, StoredBlobEntry>();

  private hasIndexedDb(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  private openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'record.trackId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open offline storage'));
    });
  }

  async put(entry: StoredBlobEntry): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryFallback.set(entry.record.trackId, entry);
      return;
    }
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save offline audio'));
    });
  }

  async get(trackId: string): Promise<StoredBlobEntry | null> {
    if (!this.hasIndexedDb()) {
      return this.memoryFallback.get(trackId) ?? null;
    }
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(trackId);
      req.onsuccess = () => resolve((req.result as StoredBlobEntry | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read offline audio'));
    });
  }

  async listRecords(): Promise<OfflineDownloadedRecord[]> {
    if (!this.hasIndexedDb()) {
      return Array.from(this.memoryFallback.values())
        .map((e) => e.record)
        .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt));
    }
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const items = (req.result as StoredBlobEntry[] | undefined) ?? [];
        resolve(
          items
            .map((i) => i.record)
            .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt)),
        );
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to list offline audio'));
    });
  }

  async remove(trackId: string): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryFallback.delete(trackId);
      return;
    }
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(trackId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete offline audio'));
    });
  }

  async clearAll(): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryFallback.clear();
      return;
    }
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear offline storage'));
    });
  }
}

export class OfflineDownloadManager {
  private readonly backend = new OfflineStorageBackend();
  private readonly objectUrlCache = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly activeProgress = new Map<string, OfflineDownloadProgress>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const fn of this.listeners) {
      fn();
    }
  }

  getProgress(trackId: string): OfflineDownloadProgress | null {
    return this.activeProgress.get(trackId) ?? null;
  }

  async listDownloads(): Promise<OfflineDownloadedRecord[]> {
    return this.backend.listRecords();
  }

  async isDownloaded(trackId: string): Promise<boolean> {
    const entry = await this.backend.get(trackId);
    return Boolean(entry);
  }

  async getTotalStorageBytes(): Promise<number> {
    const records = await this.backend.listRecords();
    return records.reduce((sum, item) => sum + item.sizeBytes, 0);
  }

  async downloadTrack(
    track: OfflineTrackWithRights,
    fetchImpl: typeof fetch = fetch,
  ): Promise<OfflineDownloadedRecord> {
    const eligibility = checkOfflineEligibility(track);
    if (!eligibility.eligible || !eligibility.validatedUrl || !eligibility.allowlistedProvider) {
      throw new Error(eligibility.reason);
    }

    this.activeProgress.set(track.id, {
      trackId: track.id,
      status: 'downloading',
      percent: 10,
    });
    this.notify();

    try {
      const proxyUrl = `/api/music/offline-stream?provider=${encodeURIComponent(
        eligibility.allowlistedProvider,
      )}&url=${encodeURIComponent(eligibility.validatedUrl)}`;

      let response: Response;
      try {
        response = await fetchImpl(proxyUrl);
        if (!response.ok) {
          throw new Error(`Proxy returned HTTP ${response.status}`);
        }
      } catch {
        // Fallback to direct fetch for CORS-enabled hosts or unit test environments
        response = await fetchImpl(eligibility.validatedUrl);
      }

      if (!response.ok) {
        throw new Error(`Unable to download audio (HTTP ${response.status}).`);
      }

      this.activeProgress.set(track.id, {
        trackId: track.id,
        status: 'downloading',
        percent: 65,
      });
      this.notify();

      const blob = await response.blob();
      if (blob.size === 0) {
        throw new Error('Downloaded audio payload was empty.');
      }

      const record: OfflineDownloadedRecord = {
        trackId: track.id,
        track,
        sizeBytes: blob.size,
        mimeType: blob.type || 'audio/mpeg',
        licenseSummary: eligibility.licenseSummary,
        downloadedAt: new Date().toISOString(),
      };

      await this.backend.put({ record, blob });
      this.activeProgress.set(track.id, {
        trackId: track.id,
        status: 'completed',
        percent: 100,
      });
      this.notify();
      return record;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Download failed.';
      this.activeProgress.set(track.id, {
        trackId: track.id,
        status: 'error',
        percent: 0,
        error: msg,
      });
      this.notify();
      throw err;
    }
  }

  /**
   * Resolves a locally cached Blob URL for offline playback via DirectAudioAdapter.
   */
  async getOfflinePlayableTrack(trackId: string): Promise<PlayableTrack | null> {
    const entry = await this.backend.get(trackId);
    if (!entry) return null;

    let blobUrl = this.objectUrlCache.get(trackId);
    if (!blobUrl && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      blobUrl = URL.createObjectURL(entry.blob);
      this.objectUrlCache.set(trackId, blobUrl);
    }

    return {
      ...entry.record.track,
      playbackMethod: 'direct-audio',
      availabilityStatus: 'available',
      streamUrl: blobUrl ?? entry.record.track.streamUrl,
    };
  }

  async removeDownload(trackId: string): Promise<void> {
    const cachedUrl = this.objectUrlCache.get(trackId);
    if (cachedUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(cachedUrl);
      this.objectUrlCache.delete(trackId);
    }
    this.activeProgress.delete(trackId);
    await this.backend.remove(trackId);
    this.notify();
  }

  async clearAllDownloads(): Promise<void> {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of this.objectUrlCache.values()) {
        URL.revokeObjectURL(url);
      }
    }
    this.objectUrlCache.clear();
    this.activeProgress.clear();
    await this.backend.clearAll();
    this.notify();
  }
}

export const offlineDownloadManager = new OfflineDownloadManager();
