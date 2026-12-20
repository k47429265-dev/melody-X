import { create } from 'zustand';
import type {
  ImportedTrackRecord,
  ImportSourceProvider,
  Playlist,
  PlaylistImportState,
} from '../types/music';
import { getStorageAdapter } from './storage';
import {
  getActiveCloudUserId,
  syncAlbumSaveToggle,
  syncArtistFollowToggle,
  syncClearHistory,
  syncFavoriteToggle,
  syncPlaylistCreate,
  syncPlaylistDelete,
  syncPlaylistTrackAdd,
  syncPlaylistTrackRemove,
  syncPlaylistTrackReorder,
  syncPlaylistUpdate,
} from '../../features/favorites/libraryCloudBridge';
import { generatePlaylistUuid } from '../../features/playlists/playlistSync';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import type {
  LocalLibraryData,
  MergedLibraryData,
} from '../../services/supabase/sync';
import type { ListeningHistoryEntry } from '../../services/supabase/types';
import type { RecordedPlaybackEvent } from '../../services/stats/ListeningStatsEngine';
import { validateSafeAvatarUrl } from '../../services/supabase/auth';

const LIBRARY_STORAGE_KEY = 'unified_music_library_v2';
const LEGACY_SEED_CLEANUP_KEY = 'unified_music_seed_removed_v1';
const GUEST_BACKUP_STORAGE_KEY = 'unified_music_guest_library_backup_v1';

interface PersistedLibrary {
  favoriteTrackIds: string[];
  savedAlbumIds: string[];
  followedArtistIds: string[];
  recentlyPlayedTrackIds: string[];
  listeningHistory: ListeningHistoryEntry[];
  playbackEvents: RecordedPlaybackEvent[];
  recentSearches: string[];
  userPlaylists: Playlist[];
}

const DEFAULT_HISTORY: ListeningHistoryEntry[] = [];

const DEFAULT_LIBRARY: PersistedLibrary = {
  favoriteTrackIds: [],
  savedAlbumIds: [],
  followedArtistIds: [],
  recentlyPlayedTrackIds: [],
  listeningHistory: DEFAULT_HISTORY,
  playbackEvents: [],
  recentSearches: [],
  userPlaylists: [],
};

const LEGACY_SEED_TRACK_ID_PATTERN = /^trk-\d{2}$/;
const LEGACY_SEED_ALBUM_IDS = new Set(['alb-violet-horizon', 'alb-velvet-nocturne']);
const LEGACY_SEED_ARTIST_IDS = new Set(['art-soren-vale', 'art-mira-chen', 'art-miles-harbor']);
const LEGACY_SEED_HISTORY_IDS = new Set(['hist-seed-1', 'hist-seed-2', 'hist-seed-3']);
const LEGACY_SEED_SEARCHES = new Set(['Soren Vale', 'Late Night Jazz', 'Violet Horizon']);

function findDiscoveredTrackById(trackId: string) {
  return usePersonalizationStore
    .getState()
    .discoveredTracks.find((t) => t.id === trackId || t.canonicalId === trackId);
}

function stripLegacySeedData(lib: PersistedLibrary): PersistedLibrary {
  return {
    favoriteTrackIds: lib.favoriteTrackIds.filter((id) => !LEGACY_SEED_TRACK_ID_PATTERN.test(id)),
    savedAlbumIds: lib.savedAlbumIds.filter((id) => !LEGACY_SEED_ALBUM_IDS.has(id)),
    followedArtistIds: lib.followedArtistIds.filter((id) => !LEGACY_SEED_ARTIST_IDS.has(id)),
    recentlyPlayedTrackIds: lib.recentlyPlayedTrackIds.filter(
      (id) => !LEGACY_SEED_TRACK_ID_PATTERN.test(id),
    ),
    listeningHistory: lib.listeningHistory.filter(
      (entry) =>
        !LEGACY_SEED_HISTORY_IDS.has(entry.id) &&
        entry.providerId !== 'placeholder' &&
        !LEGACY_SEED_TRACK_ID_PATTERN.test(entry.trackId),
    ),
    playbackEvents: lib.playbackEvents.filter(
      (ev) => !LEGACY_SEED_TRACK_ID_PATTERN.test(ev.trackId),
    ),
    recentSearches: lib.recentSearches.filter((q) => !LEGACY_SEED_SEARCHES.has(q)),
    userPlaylists: lib.userPlaylists
      .filter((pl) => pl.id !== 'user-pl-late-study')
      .map((pl) => ({
        ...pl,
        trackIds: pl.trackIds.filter((id) => !LEGACY_SEED_TRACK_ID_PATTERN.test(id)),
      })),
  };
}

function dedupeStringIds(ids: readonly unknown[]): string[] {
  return Array.from(
    new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0)),
  );
}

function sanitizePlaylists(playlists: readonly unknown[]): Playlist[] {
  const seenPlaylistIds = new Set<string>();
  const result: Playlist[] = [];
  for (const item of playlists) {
    if (!item || typeof item !== 'object') continue;
    const pl = item as Playlist;
    if (typeof pl.id !== 'string' || !pl.id || seenPlaylistIds.has(pl.id)) continue;
    seenPlaylistIds.add(pl.id);
    result.push({
      ...pl,
      trackIds: Array.isArray(pl.trackIds) ? dedupeStringIds(pl.trackIds) : [],
    });
  }
  return result;
}

export function parseLibraryJson(raw: string | null): PersistedLibrary {
  if (!raw) return DEFAULT_LIBRARY;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedLibrary>;
    return {
      favoriteTrackIds: Array.isArray(parsed.favoriteTrackIds)
        ? dedupeStringIds(parsed.favoriteTrackIds)
        : DEFAULT_LIBRARY.favoriteTrackIds,
      savedAlbumIds: Array.isArray(parsed.savedAlbumIds)
        ? dedupeStringIds(parsed.savedAlbumIds)
        : DEFAULT_LIBRARY.savedAlbumIds,
      followedArtistIds: Array.isArray(parsed.followedArtistIds)
        ? dedupeStringIds(parsed.followedArtistIds)
        : DEFAULT_LIBRARY.followedArtistIds,
      recentlyPlayedTrackIds: Array.isArray(parsed.recentlyPlayedTrackIds)
        ? dedupeStringIds(parsed.recentlyPlayedTrackIds)
        : DEFAULT_LIBRARY.recentlyPlayedTrackIds,
      listeningHistory: Array.isArray(parsed.listeningHistory)
        ? parsed.listeningHistory
        : DEFAULT_LIBRARY.listeningHistory,
      playbackEvents: Array.isArray(parsed.playbackEvents)
        ? parsed.playbackEvents
        : DEFAULT_LIBRARY.playbackEvents,
      recentSearches: Array.isArray(parsed.recentSearches)
        ? dedupeStringIds(parsed.recentSearches)
        : DEFAULT_LIBRARY.recentSearches,
      userPlaylists: Array.isArray(parsed.userPlaylists)
        ? sanitizePlaylists(parsed.userPlaylists)
        : DEFAULT_LIBRARY.userPlaylists,
    };
  } catch {
    return DEFAULT_LIBRARY;
  }
}

function loadPersistedLibrary(): PersistedLibrary {
  const storage = getStorageAdapter();
  const parsed = parseLibraryJson(storage.getItem(LIBRARY_STORAGE_KEY));
  if (!storage.getItem(LEGACY_SEED_CLEANUP_KEY)) {
    const cleaned = stripLegacySeedData(parsed);
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(cleaned));
    storage.setItem(LEGACY_SEED_CLEANUP_KEY, '1');
    return cleaned;
  }
  return parsed;
}

function persistLibrary(state: PersistedLibrary): void {
  getStorageAdapter().setItem(LIBRARY_STORAGE_KEY, JSON.stringify(state));
}

export interface LibraryState extends PersistedLibrary {
  isTrackFavorite: (trackId: string) => boolean;
  toggleFavoriteTrack: (trackId: string) => void;
  isAlbumSaved: (albumId: string) => boolean;
  toggleSaveAlbum: (albumId: string) => void;
  isArtistFollowed: (artistId: string) => boolean;
  toggleFollowArtist: (artistId: string) => void;
  recordPlayedTrack: (trackId: string) => void;
  recordListeningEntry: (entry: ListeningHistoryEntry) => void;
  recordPlaybackEvent: (event: RecordedPlaybackEvent) => void;
  clearListeningHistory: () => void;
  addRecentSearch: (query: string) => void;
  removeRecentSearch: (query: string) => void;
  clearRecentSearches: () => void;
  createPlaylist: (
    name: string,
    description: string,
    initialTrackIds?: string[],
    isPublic?: boolean,
  ) => Playlist;
  upsertImportedPlaylist: (input: {
    id?: string;
    name: string;
    description: string;
    artworkUrl: string | null;
    source: ImportSourceProvider;
    sourcePlaylistId: string;
    sourceUrl: string | null;
    sourceOwnerName: string | null;
    importedAt: string;
    importStatus: PlaylistImportState;
    trackIds: readonly string[];
    importedTracks: readonly ImportedTrackRecord[];
    cloudSyncState?: 'local' | 'synced' | 'pending';
  }) => Playlist;
  updateImportedTrackMatch: (
    playlistId: string,
    updatedRecord: ImportedTrackRecord,
  ) => void;
  updatePlaylist: (
    playlistId: string,
    name: string,
    description: string,
    isPublic?: boolean,
  ) => void;
  updatePlaylistArtwork: (playlistId: string, artworkUrl: string | null) => boolean;
  duplicatePlaylist: (source: Playlist, customName?: string) => Playlist;
  togglePlaylistVisibility: (playlistId: string) => void;
  deletePlaylist: (playlistId: string) => void;
  addTrackToPlaylist: (playlistId: string, trackId: string) => void;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => void;
  bulkRemoveTracksFromPlaylist: (playlistId: string, trackIds: readonly string[]) => void;
  reorderPlaylistTrack: (playlistId: string, fromIndex: number, toIndex: number) => void;
  getUserPlaylistById: (playlistId: string) => Playlist | undefined;
  getLocalLibrarySnapshot: () => LocalLibraryData;
  backupGuestLibraryBeforeAuth: () => void;
  hydrateFromCloud: (merged: MergedLibraryData) => void;
  restoreGuestLibraryOnSignOut: () => void;
}

const initialLibrary = loadPersistedLibrary();

function extractPersisted(s: LibraryState): PersistedLibrary {
  return {
    favoriteTrackIds: s.favoriteTrackIds,
    savedAlbumIds: s.savedAlbumIds,
    followedArtistIds: s.followedArtistIds,
    recentlyPlayedTrackIds: s.recentlyPlayedTrackIds,
    listeningHistory: s.listeningHistory,
    playbackEvents: s.playbackEvents,
    recentSearches: s.recentSearches,
    userPlaylists: s.userPlaylists,
  };
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  ...initialLibrary,

  isTrackFavorite: (trackId) => get().favoriteTrackIds.includes(trackId),

  toggleFavoriteTrack: (trackId) => {
    const previous = get().favoriteTrackIds;
    const exists = previous.includes(trackId);
    const favoriteTrackIds = exists
      ? previous.filter((id) => id !== trackId)
      : dedupeStringIds([trackId, ...previous]);

    set((state) => {
      const next = { ...state, favoriteTrackIds };
      persistLibrary(extractPersisted(next));
      return { favoriteTrackIds };
    });

    void syncFavoriteToggle({
      trackId,
      nowFavorite: !exists,
      onRollback: () => {
        set((state) => {
          const next = { ...state, favoriteTrackIds: previous };
          persistLibrary(extractPersisted(next));
          return { favoriteTrackIds: previous };
        });
      },
    });
  },

  isAlbumSaved: (albumId) => get().savedAlbumIds.includes(albumId),

  toggleSaveAlbum: (albumId) => {
    const previous = get().savedAlbumIds;
    const exists = previous.includes(albumId);
    const savedAlbumIds = exists
      ? previous.filter((id) => id !== albumId)
      : dedupeStringIds([albumId, ...previous]);

    set((state) => {
      const next = { ...state, savedAlbumIds };
      persistLibrary(extractPersisted(next));
      return { savedAlbumIds };
    });

    void syncAlbumSaveToggle({
      albumId,
      nowSaved: !exists,
      onRollback: () => {
        set((state) => {
          const next = { ...state, savedAlbumIds: previous };
          persistLibrary(extractPersisted(next));
          return { savedAlbumIds: previous };
        });
      },
    });
  },

  isArtistFollowed: (artistId) => get().followedArtistIds.includes(artistId),

  toggleFollowArtist: (artistId) => {
    const previous = get().followedArtistIds;
    const exists = previous.includes(artistId);
    const followedArtistIds = exists
      ? previous.filter((id) => id !== artistId)
      : dedupeStringIds([artistId, ...previous]);

    set((state) => {
      const next = { ...state, followedArtistIds };
      persistLibrary(extractPersisted(next));
      return { followedArtistIds };
    });

    void syncArtistFollowToggle({
      artistId,
      nowFollowed: !exists,
      onRollback: () => {
        set((state) => {
          const next = { ...state, followedArtistIds: previous };
          persistLibrary(extractPersisted(next));
          return { followedArtistIds: previous };
        });
      },
    });
  },

  recordPlayedTrack: (trackId) => {
    set((state) => {
      const recentlyPlayedTrackIds = dedupeStringIds([
        trackId,
        ...state.recentlyPlayedTrackIds.filter((id) => id !== trackId),
      ]).slice(0, 20);
      const next = { ...state, recentlyPlayedTrackIds };
      persistLibrary(extractPersisted(next));
      return { recentlyPlayedTrackIds };
    });
  },

  recordListeningEntry: (entry) => {
    set((state) => {
      const existingIdx = state.listeningHistory.findIndex((item) => item.id === entry.id);
      const listeningHistory =
        existingIdx !== -1
          ? state.listeningHistory.map((item) =>
              item.id === entry.id
                ? {
                    ...item,
                    ...entry,
                    durationPlayed: Math.max(item.durationPlayed, entry.durationPlayed),
                    completed: Boolean(item.completed || entry.completed),
                  }
                : item,
            )
          : [entry, ...state.listeningHistory].slice(0, 100);
      const recentlyPlayedTrackIds = dedupeStringIds([
        entry.trackId,
        ...state.recentlyPlayedTrackIds.filter((id) => id !== entry.trackId),
      ]).slice(0, 20);
      const next = { ...state, listeningHistory, recentlyPlayedTrackIds };
      persistLibrary(extractPersisted(next));
      return { listeningHistory, recentlyPlayedTrackIds };
    });
  },

  recordPlaybackEvent: (event) => {
    set((state) => {
      const playbackEvents = [event, ...state.playbackEvents].slice(0, 300);
      const next = { ...state, playbackEvents };
      persistLibrary(extractPersisted(next));
      return { playbackEvents };
    });
  },

  clearListeningHistory: () => {
    const prevHistory = get().listeningHistory;
    const prevEvents = get().playbackEvents;
    const prevRecent = get().recentlyPlayedTrackIds;

    set((state) => {
      const next = {
        ...state,
        listeningHistory: [],
        playbackEvents: [],
        recentlyPlayedTrackIds: [],
      };
      persistLibrary(extractPersisted(next));
      return { listeningHistory: [], playbackEvents: [], recentlyPlayedTrackIds: [] };
    });

    void syncClearHistory({
      onRollback: () => {
        set((state) => {
          const next = {
            ...state,
            listeningHistory: prevHistory,
            playbackEvents: prevEvents,
            recentlyPlayedTrackIds: prevRecent,
          };
          persistLibrary(extractPersisted(next));
          return {
            listeningHistory: prevHistory,
            playbackEvents: prevEvents,
            recentlyPlayedTrackIds: prevRecent,
          };
        });
      },
    });
  },

  addRecentSearch: (query) => {
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    set((state) => {
      const recentSearches = [
        trimmed,
        ...state.recentSearches.filter(
          (item) => item.toLowerCase() !== trimmed.toLowerCase(),
        ),
      ].slice(0, 8);
      const next = { ...state, recentSearches };
      persistLibrary(extractPersisted(next));
      return { recentSearches };
    });
  },

  removeRecentSearch: (query) => {
    set((state) => {
      const recentSearches = state.recentSearches.filter((item) => item !== query);
      const next = { ...state, recentSearches };
      persistLibrary(extractPersisted(next));
      return { recentSearches };
    });
  },

  clearRecentSearches: () => {
    set((state) => {
      const next = { ...state, recentSearches: [] };
      persistLibrary(extractPersisted(next));
      return { recentSearches: [] };
    });
  },

  createPlaylist: (name, description, initialTrackIds = [], isPublic = false) => {
    const isSignedIn = Boolean(getActiveCloudUserId());
    const now = new Date().toISOString();
    const dedupedTracks = Array.from(new Set(initialTrackIds));
    const firstTrack = dedupedTracks[0] ? findDiscoveredTrackById(dedupedTracks[0]) : undefined;
    const previousPlaylists = get().userPlaylists;

    const newPlaylist: Playlist = {
      id: isSignedIn
        ? generatePlaylistUuid()
        : `user-pl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim() || 'Untitled Playlist',
      description: description.trim(),
      ownerMode: isSignedIn ? 'account' : 'guest',
      artworkUrl: firstTrack?.artworkUrl ?? null,
      isPublic: Boolean(isPublic),
      cloudSyncState: isSignedIn ? 'pending' : 'local',
      trackIds: dedupedTracks,
      createdAt: now,
      updatedAt: now,
    };

    set((state) => {
      const userPlaylists = [newPlaylist, ...state.userPlaylists];
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    if (isSignedIn) {
      void syncPlaylistCreate({
        playlist: newPlaylist,
        onCloudIdAssigned: (localId, cloudId) => {
          set((state) => {
            const userPlaylists = state.userPlaylists.map((pl) =>
              pl.id === localId
                ? { ...pl, id: cloudId, cloudSyncState: 'synced' as const }
                : pl,
            );
            const next = { ...state, userPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists };
          });
        },
        onRollback: () => {
          set((state) => {
            const next = { ...state, userPlaylists: previousPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists: previousPlaylists };
          });
        },
      }).then((ok) => {
        if (ok) {
          set((state) => {
            const userPlaylists = state.userPlaylists.map((pl) =>
              pl.id === newPlaylist.id
                ? { ...pl, cloudSyncState: 'synced' as const }
                : pl,
            );
            const next = { ...state, userPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists };
          });
        }
      });
    }

    return newPlaylist;
  },

  upsertImportedPlaylist: (input) => {
    const isSignedIn = Boolean(getActiveCloudUserId());
    const now = new Date().toISOString();
    const dedupedTracks = dedupeStringIds(input.trackIds);
    const existing = get().userPlaylists.find(
      (pl) =>
        (input.id && pl.id === input.id) ||
        (pl.source === input.source && pl.sourcePlaylistId === input.sourcePlaylistId),
    );

    const savedPlaylist: Playlist = {
      id:
        input.id ||
        existing?.id ||
        (isSignedIn
          ? generatePlaylistUuid()
          : `imp-pl-${input.source}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
      name: input.name.trim() || existing?.name || 'Imported Playlist',
      description: input.description.trim(),
      ownerMode: isSignedIn ? 'account' : 'guest',
      artworkUrl: input.artworkUrl ?? existing?.artworkUrl ?? null,
      isPublic: existing?.isPublic ?? false,
      cloudSyncState:
        input.cloudSyncState ?? (isSignedIn ? 'synced' : 'local'),
      trackIds: dedupedTracks,
      source: input.source,
      sourcePlaylistId: input.sourcePlaylistId,
      sourceUrl: input.sourceUrl,
      sourceOwnerName: input.sourceOwnerName,
      importedAt: input.importedAt,
      importStatus: input.importStatus,
      importedTracks: [...input.importedTracks],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    set((state) => {
      const existsById = state.userPlaylists.some(
        (pl) =>
          pl.id === savedPlaylist.id ||
          (pl.source === input.source &&
            pl.sourcePlaylistId === input.sourcePlaylistId),
      );
      const userPlaylists = existsById
        ? state.userPlaylists.map((pl) =>
            pl.id === savedPlaylist.id ||
            (pl.source === input.source &&
              pl.sourcePlaylistId === input.sourcePlaylistId)
              ? savedPlaylist
              : pl,
          )
        : [savedPlaylist, ...state.userPlaylists];
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    return savedPlaylist;
  },

  updateImportedTrackMatch: (playlistId, updatedRecord) => {
    const now = new Date().toISOString();
    set((state) => {
      const userPlaylists = state.userPlaylists.map((pl) => {
        if (pl.id !== playlistId) return pl;
        const importedTracks = (pl.importedTracks ?? []).map((item) =>
          item.position === updatedRecord.position ? updatedRecord : item,
        );
        const nextTrackIds =
          updatedRecord.matchStatus === 'matched' && updatedRecord.matchedTrackId
            ? dedupeStringIds([...pl.trackIds, updatedRecord.matchedTrackId])
            : pl.trackIds;
        const hasPending = importedTracks.some(
          (item) =>
            item.matchStatus === 'unmatched' ||
            item.matchStatus === 'needs_review',
        );
        return {
          ...pl,
          trackIds: nextTrackIds,
          importedTracks,
          importStatus: hasPending ? ('partial' as const) : ('completed' as const),
          updatedAt: now,
        };
      });
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });
  },

  updatePlaylist: (playlistId, name, description, isPublic) => {
    const now = new Date().toISOString();
    const previousPlaylists = get().userPlaylists;
    const existing = previousPlaylists.find((pl) => pl.id === playlistId);
    if (!existing) return;

    const nextName = name.trim() || existing.name;
    const nextDescription = description.trim();
    const nextIsPublic = isPublic !== undefined ? isPublic : Boolean(existing.isPublic);

    set((state) => {
      const userPlaylists = state.userPlaylists.map((pl) =>
        pl.id === playlistId
          ? {
              ...pl,
              name: nextName,
              description: nextDescription,
              isPublic: nextIsPublic,
              updatedAt: now,
            }
          : pl,
      );
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    if (getActiveCloudUserId() && existing.ownerMode === 'account') {
      void syncPlaylistUpdate({
        playlistId,
        name: nextName,
        description: nextDescription,
        isPublic: nextIsPublic,
        onRollback: () => {
          set((state) => {
            const next = { ...state, userPlaylists: previousPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists: previousPlaylists };
          });
        },
      });
    }
  },

  updatePlaylistArtwork: (playlistId, artworkUrl) => {
    const existing = get().userPlaylists.find((pl) => pl.id === playlistId);
    if (!existing) return false;

    let safeArt: string | null = null;
    if (artworkUrl && artworkUrl.trim()) {
      const trimmed = artworkUrl.trim();
      if (trimmed.startsWith('/src/assets/')) {
        safeArt = trimmed;
      } else {
        try {
          safeArt = validateSafeAvatarUrl(trimmed);
        } catch {
          return false;
        }
      }
    }

    const now = new Date().toISOString();
    set((state) => {
      const userPlaylists = state.userPlaylists.map((pl) =>
        pl.id === playlistId ? { ...pl, artworkUrl: safeArt, updatedAt: now } : pl,
      );
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });
    return true;
  },

  duplicatePlaylist: (source, customName) => {
    const name = customName?.trim() || `${source.name} (Copy)`;
    const created = get().createPlaylist(
      name,
      source.description,
      [...source.trackIds],
      false,
    );
    if (source.artworkUrl) {
      get().updatePlaylistArtwork(created.id, source.artworkUrl);
    }
    return get().getUserPlaylistById(created.id) ?? created;
  },

  togglePlaylistVisibility: (playlistId) => {
    const existing = get().userPlaylists.find((pl) => pl.id === playlistId);
    if (!existing) return;
    get().updatePlaylist(
      playlistId,
      existing.name,
      existing.description,
      !existing.isPublic,
    );
  },

  deletePlaylist: (playlistId) => {
    const previousPlaylists = get().userPlaylists;
    const existing = previousPlaylists.find((pl) => pl.id === playlistId);

    set((state) => {
      const userPlaylists = state.userPlaylists.filter((pl) => pl.id !== playlistId);
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    if (getActiveCloudUserId() && existing?.ownerMode === 'account') {
      void syncPlaylistDelete({
        playlistId,
        onRollback: () => {
          set((state) => {
            const next = { ...state, userPlaylists: previousPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists: previousPlaylists };
          });
        },
      });
    }
  },

  addTrackToPlaylist: (playlistId, trackId) => {
    const previousPlaylists = get().userPlaylists;
    const target = previousPlaylists.find((pl) => pl.id === playlistId);
    if (!target || target.trackIds.includes(trackId)) return;

    const now = new Date().toISOString();
    const track = findDiscoveredTrackById(trackId);
    const nextPosition = target.trackIds.length;

    set((state) => {
      const userPlaylists = state.userPlaylists.map((pl) => {
        if (pl.id !== playlistId) return pl;
        const nextTracks = dedupeStringIds([...pl.trackIds, trackId]);
        return {
          ...pl,
          trackIds: nextTracks,
          artworkUrl: pl.artworkUrl ?? track?.artworkUrl ?? null,
          updatedAt: now,
        };
      });
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    if (getActiveCloudUserId() && target.ownerMode === 'account') {
      void syncPlaylistTrackAdd({
        playlistId,
        trackId,
        position: nextPosition,
        onRollback: () => {
          set((state) => {
            const next = { ...state, userPlaylists: previousPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists: previousPlaylists };
          });
        },
      });
    }
  },

  removeTrackFromPlaylist: (playlistId, trackId) => {
    const previousPlaylists = get().userPlaylists;
    const target = previousPlaylists.find((pl) => pl.id === playlistId);
    if (!target) return;

    const now = new Date().toISOString();
    set((state) => {
      const userPlaylists = state.userPlaylists.map((pl) => {
        if (pl.id !== playlistId) return pl;
        const nextTracks = pl.trackIds.filter((id) => id !== trackId);
        const firstTrack = nextTracks[0] ? findDiscoveredTrackById(nextTracks[0]) : undefined;
        return {
          ...pl,
          trackIds: nextTracks,
          artworkUrl: firstTrack?.artworkUrl ?? null,
          updatedAt: now,
        };
      });
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    if (getActiveCloudUserId() && target.ownerMode === 'account') {
      void syncPlaylistTrackRemove({
        playlistId,
        trackId,
        onRollback: () => {
          set((state) => {
            const next = { ...state, userPlaylists: previousPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists: previousPlaylists };
          });
        },
      });
    }
  },

  bulkRemoveTracksFromPlaylist: (playlistId, trackIds) => {
    if (trackIds.length === 0) return;
    const removeSet = new Set(trackIds);
    const previousPlaylists = get().userPlaylists;
    const target = previousPlaylists.find((pl) => pl.id === playlistId);
    if (!target) return;

    const now = new Date().toISOString();
    const remainingTracks = target.trackIds.filter((id) => !removeSet.has(id));
    if (remainingTracks.length === target.trackIds.length) return;

    set((state) => {
      const userPlaylists = state.userPlaylists.map((pl) => {
        if (pl.id !== playlistId) return pl;
        const firstTrack = remainingTracks[0] ? findDiscoveredTrackById(remainingTracks[0]) : undefined;
        return {
          ...pl,
          trackIds: remainingTracks,
          artworkUrl: pl.artworkUrl ?? firstTrack?.artworkUrl ?? null,
          updatedAt: now,
        };
      });
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    if (getActiveCloudUserId() && target.ownerMode === 'account') {
      for (const removedId of trackIds) {
        void syncPlaylistTrackRemove({
          playlistId,
          trackId: removedId,
          onRollback: () => {
            set((state) => {
              const next = { ...state, userPlaylists: previousPlaylists };
              persistLibrary(extractPersisted(next));
              return { userPlaylists: previousPlaylists };
            });
          },
        });
      }
    }
  },

  reorderPlaylistTrack: (playlistId, fromIndex, toIndex) => {
    const previousPlaylists = get().userPlaylists;
    const target = previousPlaylists.find((pl) => pl.id === playlistId);
    if (
      !target ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= target.trackIds.length ||
      toIndex >= target.trackIds.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const reordered = [...target.trackIds];
    const [moved] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, moved);
    const now = new Date().toISOString();
    const firstTrack = reordered[0] ? findDiscoveredTrackById(reordered[0]) : undefined;

    set((state) => {
      const userPlaylists = state.userPlaylists.map((pl) =>
        pl.id === playlistId
          ? {
              ...pl,
              trackIds: reordered,
              artworkUrl: firstTrack?.artworkUrl ?? pl.artworkUrl,
              updatedAt: now,
            }
          : pl,
      );
      const next = { ...state, userPlaylists };
      persistLibrary(extractPersisted(next));
      return { userPlaylists };
    });

    if (getActiveCloudUserId() && target.ownerMode === 'account') {
      void syncPlaylistTrackReorder({
        playlistId,
        trackIds: reordered,
        onRollback: () => {
          set((state) => {
            const next = { ...state, userPlaylists: previousPlaylists };
            persistLibrary(extractPersisted(next));
            return { userPlaylists: previousPlaylists };
          });
        },
      });
    }
  },

  getUserPlaylistById: (playlistId) =>
    get().userPlaylists.find((pl) => pl.id === playlistId),

  getLocalLibrarySnapshot: () => {
    const s = get();
    return {
      favoriteTrackIds: [...s.favoriteTrackIds],
      savedAlbumIds: [...s.savedAlbumIds],
      followedArtistIds: [...s.followedArtistIds],
      userPlaylists: [...s.userPlaylists],
      listeningHistory: [...s.listeningHistory],
    };
  },

  backupGuestLibraryBeforeAuth: () => {
    const persisted = extractPersisted(get());
    getStorageAdapter().setItem(GUEST_BACKUP_STORAGE_KEY, JSON.stringify(persisted));
  },

  hydrateFromCloud: (merged) => {
    const favoriteTrackIds = dedupeStringIds(merged.favoriteTrackIds);
    const savedAlbumIds = dedupeStringIds(merged.savedAlbumIds);
    const followedArtistIds = dedupeStringIds(merged.followedArtistIds);
    const userPlaylists = sanitizePlaylists(merged.userPlaylists);
    const recentlyPlayedTrackIds = dedupeStringIds(merged.recentlyPlayedTrackIds);

    set((state) => {
      const next: LibraryState = {
        ...state,
        favoriteTrackIds,
        savedAlbumIds,
        followedArtistIds,
        userPlaylists,
        listeningHistory: merged.listeningHistory,
        recentlyPlayedTrackIds,
      };
      persistLibrary(extractPersisted(next));
      return {
        favoriteTrackIds,
        savedAlbumIds,
        followedArtistIds,
        userPlaylists,
        listeningHistory: merged.listeningHistory,
        recentlyPlayedTrackIds,
      };
    });
  },

  restoreGuestLibraryOnSignOut: () => {
    const backupRaw = getStorageAdapter().getItem(GUEST_BACKUP_STORAGE_KEY);
    const restored = backupRaw ? parseLibraryJson(backupRaw) : DEFAULT_LIBRARY;
    persistLibrary(restored);
    set(restored);
  },
}));
