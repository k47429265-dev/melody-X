import type { Playlist } from '../../core/types/music';

/**
 * Generates an RFC 4122 UUID v4 suitable for Supabase playlists.id primary keys
 * across both Web (crypto.randomUUID) and React Native / Expo runtimes.
 */
export function generatePlaylistUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function formatPlaylistSyncLabel(playlist: Playlist): string {
  if (playlist.ownerMode === 'curated') {
    return `${playlist.curatorName ?? 'Editorial'} Playlist`;
  }
  const visibility = playlist.isPublic ? 'Public' : 'Private';
  if (playlist.ownerMode === 'account') {
    if (playlist.cloudSyncState === 'pending') {
      return `Your Playlist · ${visibility} · Syncing`;
    }
    return `Your Playlist · ${visibility} · Cloud Synced`;
  }
  return `Your Playlist · ${visibility} · Local`;
}
