import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { configureStorageAdapter } from '../../../core/store/storage';
import { useLibraryStore } from '../../../core/store/libraryStore';
import { useAuthStore } from '../../../features/authentication/authStore';
import {
  getMeaningfulListenThresholdSec,
  ListeningHistoryTracker,
} from '../../../features/history/listeningTracker';
import {
  handleAuthRedirectUrl,
  sendPasswordResetEmail,
  signInWithEmail,
  signOutAccount,
  signUpWithEmail,
  validateSafeAvatarUrl,
  validateUsernameInput,
} from '../auth';
import { __setSupabaseClientForTesting } from '../client';
import { resolveSupabaseConfig } from '../config';
import {
  addCloudFavorite,
  addCloudFollowedArtist,
  addCloudSavedAlbum,
  addTrackToCloudPlaylist,
  clearCloudListeningHistory,
  createCloudPlaylist,
  deleteCloudPlaylist,
  ensureUserProfile,
  fetchFullCloudLibrary,
  fetchPublicPlaylists,
  insertListeningHistoryBatch,
  removeCloudFavorite,
  removeTrackFromCloudPlaylist,
  reorderCloudPlaylistTracks,
  updateCloudPlaylist,
  updateUserProfile,
  upsertUserPreferences,
} from '../database';
import { normalizeSupabaseError, SupabaseServiceError } from '../errors';
import { createExpoSecureStoreAdapter } from '../storage';
import {
  CloudSyncEngine,
  inspectGuestLibraryForMigration,
  mergeCloudAndLocalLibrary,
  migrateGuestLibraryToCloud,
} from '../sync';

// ---------------------------------------------------------------------------
// In-Memory RLS-Enforcing Mock Supabase Client (Simulates Two Separate Users)
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

interface MockDbState {
  activeUserId: string | null;
  activeEmail: string | null;
  tables: Record<string, Row[]>;
  failNextTableOp?: { table: string; error: { code?: string; message: string; status?: number } };
}

function createInMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

function createRlsMockSupabaseClient(state: MockDbState): SupabaseClient {
  let uuidCounter = 1;
  const nextUuid = () => `00000000-0000-4000-8000-${String(uuidCounter++).padStart(12, '0')}`;

  const canSelectRow = (table: string, row: Row): boolean => {
    const uid = state.activeUserId;
    if (table === 'profiles') return uid !== null && row.id === uid;
    if (table === 'playlists') return row.is_public === true || (uid !== null && row.user_id === uid);
    if (table === 'playlist_tracks') {
      const parent = state.tables.playlists.find((p) => p.id === row.playlist_id);
      return Boolean(parent && (parent.is_public === true || (uid !== null && parent.user_id === uid)));
    }
    return uid !== null && row.user_id === uid;
  };

  const canWriteRow = (table: string, row: Row): boolean => {
    const uid = state.activeUserId;
    if (!uid) return false;
    if (table === 'profiles') return row.id === uid;
    if (table === 'playlists') return row.user_id === uid;
    if (table === 'playlist_tracks') {
      const parent = state.tables.playlists.find((p) => p.id === row.playlist_id);
      return Boolean(parent && parent.user_id === uid);
    }
    return row.user_id === uid;
  };

  const makeQueryBuilder = (table: string) => {
    let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
    let payload: Row | Row[] | null = null;
    let conflictCols: string[] = [];
    let ignoreDuplicates = false;
    const eqFilters: Array<[string, unknown]> = [];
    const inFilters: Array<[string, unknown[]]> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let expectSingle: 'none' | 'single' | 'maybeSingle' = 'none';

    const matches = (row: Row) => {
      for (const [col, val] of eqFilters) {
        if (row[col] !== val) return false;
      }
      for (const [col, vals] of inFilters) {
        if (!vals.includes(row[col])) return false;
      }
      return true;
    };

    const run = async () => {
      if (state.failNextTableOp && state.failNextTableOp.table === table) {
        const err = state.failNextTableOp.error;
        state.failNextTableOp = undefined;
        return { data: null, error: err };
      }

      const rows = state.tables[table] ?? [];
      state.tables[table] = rows;

      if (op === 'select') {
        let filtered = rows.filter((r) => canSelectRow(table, r) && matches(r));
        if (orderCol) {
          filtered = [...filtered].sort((a, b) => {
            const av = a[orderCol!];
            const bv = b[orderCol!];
            if (typeof av === 'number' && typeof bv === 'number') {
              return orderAsc ? av - bv : bv - av;
            }
            return orderAsc
              ? String(av ?? '').localeCompare(String(bv ?? ''))
              : String(bv ?? '').localeCompare(String(av ?? ''));
          });
        }
        if (limitCount !== null) filtered = filtered.slice(0, limitCount);
        if (expectSingle === 'single') {
          if (filtered.length === 0) return { data: null, error: { code: 'PGRST116', message: 'No rows' } };
          return { data: { ...filtered[0] }, error: null };
        }
        if (expectSingle === 'maybeSingle') {
          return { data: filtered[0] ? { ...filtered[0] } : null, error: null };
        }
        return { data: filtered.map((r) => ({ ...r })), error: null };
      }

      if (op === 'insert' || op === 'upsert') {
        const items = Array.isArray(payload) ? payload : payload ? [payload] : [];
        const inserted: Row[] = [];
        for (const item of items) {
          if (!canWriteRow(table, item)) {
            return {
              data: null,
              error: { code: '42501', message: 'new row violates row-level security policy', status: 403 },
            };
          }
          // Check unique username constraint on profiles
          if (table === 'profiles' && item.username) {
            const taken = rows.find(
              (r) => r.id !== item.id && String(r.username ?? '').toLowerCase() === String(item.username).toLowerCase(),
            );
            if (taken) {
              return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_profiles_username_lower_unique"' } };
            }
          }

          const existingIdx =
            conflictCols.length > 0
              ? rows.findIndex((r) => conflictCols.every((c) => r[c] === item[c]))
              : -1;

          if (existingIdx !== -1) {
            if (op === 'upsert') {
              if (ignoreDuplicates) {
                continue;
              }
              rows[existingIdx] = {
                ...rows[existingIdx],
                ...item,
                updated_at: new Date().toISOString(),
              };
              inserted.push(rows[existingIdx]);
              continue;
            }
            return { data: null, error: { code: '23505', message: 'duplicate key violation' } };
          }

          const now = new Date().toISOString();
          const newRow: Row = {
            id: table === 'user_preferences' ? undefined : item.id ?? nextUuid(),
            created_at: now,
            updated_at: now,
            added_at: now,
            ...item,
          };
          rows.push(newRow);
          inserted.push(newRow);
        }
        if (expectSingle === 'single') return { data: inserted[0] ? { ...inserted[0] } : null, error: null };
        if (expectSingle === 'maybeSingle') return { data: inserted[0] ? { ...inserted[0] } : null, error: null };
        return { data: inserted.map((r) => ({ ...r })), error: null };
      }

      if (op === 'update') {
        const patch = (payload as Row) ?? {};
        const targets = rows.filter((r) => matches(r));
        if (targets.some((r) => !canWriteRow(table, r))) {
          return {
            data: null,
            error: { code: '42501', message: 'row-level security policy violation', status: 403 },
          };
        }
        if (table === 'profiles' && patch.username) {
          const taken = rows.find(
            (r) => !targets.includes(r) && String(r.username ?? '').toLowerCase() === String(patch.username).toLowerCase(),
          );
          if (taken) {
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint "username"' },
            };
          }
        }
        const updated: Row[] = [];
        for (const r of targets) {
          Object.assign(r, patch, { updated_at: new Date().toISOString() });
          updated.push({ ...r });
        }
        if (expectSingle === 'single') {
          if (updated.length === 0) return { data: null, error: { code: '42501', message: 'row-level security policy denied update', status: 403 } };
          return { data: updated[0], error: null };
        }
        return { data: updated, error: null };
      }

      if (op === 'delete') {
        const targets = rows.filter((r) => matches(r));
        if (targets.some((r) => !canWriteRow(table, r))) {
          return {
            data: null,
            error: { code: '42501', message: 'row-level security policy denied delete', status: 403 },
          };
        }
        // Cascade delete playlist_tracks when deleting playlists
        if (table === 'playlists') {
          const deletedIds = new Set(targets.map((t) => t.id));
          state.tables.playlist_tracks = (state.tables.playlist_tracks ?? []).filter(
            (pt) => !deletedIds.has(pt.playlist_id),
          );
        }
        state.tables[table] = rows.filter((r) => !targets.includes(r));
        return { data: null, error: null };
      }

      return { data: null, error: null };
    };

    const builder: Record<string, unknown> = {
      select: () => builder,
      insert: (data: Row | Row[]) => {
        op = 'insert';
        payload = data;
        return builder;
      },
      upsert: (data: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        op = 'upsert';
        payload = data;
        conflictCols = opts?.onConflict ? opts.onConflict.split(',').map((s) => s.trim()) : [];
        ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
        return builder;
      },
      update: (data: Row) => {
        op = 'update';
        payload = data;
        return builder;
      },
      delete: () => {
        op = 'delete';
        return builder;
      },
      eq: (col: string, val: unknown) => {
        eqFilters.push([col, val]);
        return builder;
      },
      in: (col: string, vals: unknown[]) => {
        inFilters.push([col, vals]);
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: () => {
        expectSingle = 'single';
        return builder;
      },
      maybeSingle: () => {
        expectSingle = 'maybeSingle';
        return builder;
      },
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        run().then(resolve, reject),
    };

    return builder;
  };

  const mockAuth = {
    async signUp({ email, password, options }: { email: string; password: string; options?: { data?: { display_name?: string } } }) {
      if (email === 'exists@example.com') {
        return { data: { user: null, session: null }, error: { message: 'User already registered' } };
      }
      if (password.length < 8) {
        return { data: { user: null, session: null }, error: { message: 'Password should be at least 8 characters' } };
      }
      const user = {
        id: 'user-a',
        email,
        user_metadata: { display_name: options?.data?.display_name ?? 'Alex' },
      };
      // Simulate Supabase email-verification-required signup (user returned, session null)
      if (email === 'verify@example.com') {
        return { data: { user, session: null }, error: null };
      }
      state.activeUserId = user.id;
      state.activeEmail = email;
      return { data: { user, session: { access_token: 'tok-a', user } }, error: null };
    },
    async signInWithPassword({ email, password }: { email: string; password: string }) {
      if (password === 'wrongpass1') {
        return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
      }
      if (email === 'unconfirmed@example.com') {
        return { data: { user: null, session: null }, error: { message: 'Email not confirmed' } };
      }
      const id = email.startsWith('bob') ? 'user-b' : 'user-a';
      state.activeUserId = id;
      state.activeEmail = email;
      const user = { id, email, email_confirmed_at: new Date().toISOString(), user_metadata: {} };
      return { data: { user, session: { access_token: `tok-${id}`, user } }, error: null };
    },
    async signOut() {
      state.activeUserId = null;
      state.activeEmail = null;
      return { error: null };
    },
    async resetPasswordForEmail() {
      return { data: {}, error: null };
    },
    async updateUser() {
      return { data: { user: { id: state.activeUserId } }, error: null };
    },
    async resend() {
      return { data: {}, error: null };
    },
    async getSession() {
      if (!state.activeUserId) return { data: { session: null }, error: null };
      const user = { id: state.activeUserId, email: state.activeEmail };
      return { data: { session: { access_token: `tok-${state.activeUserId}`, user } }, error: null };
    },
    async exchangeCodeForSession(code: string) {
      if (code === 'expired-code') {
        return { data: { session: null }, error: { message: 'JWT expired', status: 401 } };
      }
      state.activeUserId = 'user-a';
      state.activeEmail = 'alice@example.com';
      return {
        data: { session: { access_token: 'tok-pkce', user: { id: 'user-a', email: 'alice@example.com' } } },
        error: null,
      };
    },
    onAuthStateChange() {
      return { data: { subscription: { unsubscribe: () => {} } } };
    },
  };

  return {
    auth: mockAuth,
    from: (table: string) => makeQueryBuilder(table),
  } as unknown as SupabaseClient;
}

describe('Phase 5: Supabase, Authentication, Sync & RLS', () => {
  let dbState: MockDbState;

  beforeEach(() => {
    configureStorageAdapter(createInMemoryStorage());
    dbState = {
      activeUserId: 'user-a',
      activeEmail: 'alice@example.com',
      tables: {
        profiles: [],
        playlists: [],
        playlist_tracks: [],
        favorites: [],
        saved_albums: [],
        followed_artists: [],
        listening_history: [],
        user_preferences: [],
      },
    };
    __setSupabaseClientForTesting(createRlsMockSupabaseClient(dbState));
  });

  describe('1. Config, Publishable Key Guard & Android Expo SecureStore Chunking', () => {
    it('accepts publishable/anon keys and strictly rejects service_role or sb_secret keys', () => {
      const validPublishable = resolveSupabaseConfig({
        EXPO_PUBLIC_SUPABASE_URL: 'https://demo.supabase.co',
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo12345',
      });
      assert.equal(validPublishable.isConfigured, true);
      assert.equal(validPublishable.keyKind, 'publishable');

      const validAnon = resolveSupabaseConfig({
        VITE_SUPABASE_URL: 'https://demo.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig',
      });
      assert.equal(validAnon.isConfigured, true);
      assert.equal(validAnon.keyKind, 'anon');

      const rejectedSecret = resolveSupabaseConfig({
        EXPO_PUBLIC_SUPABASE_URL: 'https://demo.supabase.co',
        EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_never_allow_in_client',
      });
      assert.equal(rejectedSecret.isConfigured, false);

      const rejectedServiceRoleJwt = resolveSupabaseConfig({
        EXPO_PUBLIC_SUPABASE_URL: 'https://demo.supabase.co',
        EXPO_PUBLIC_SUPABASE_ANON_KEY:
          'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig',
      });
      assert.equal(rejectedServiceRoleJwt.isConfigured, false);
    });

    it('chunks large Supabase JWT sessions safely for Android Expo SecureStore', async () => {
      const backing = new Map<string, string>();
      const secureStore = createExpoSecureStoreAdapter({
        getItemAsync: async (k) => backing.get(k) ?? null,
        setItemAsync: async (k, v) => {
          backing.set(k, v);
        },
        deleteItemAsync: async (k) => {
          backing.delete(k);
        },
      });

      const largeSession = JSON.stringify({ token: 'x'.repeat(4500), refresh: 'y'.repeat(1000) });
      await secureStore.setItem('sb-session', largeSession);
      assert.ok(backing.has('sb-session__chunks'));
      assert.equal(await secureStore.getItem('sb-session'), largeSession);

      await secureStore.removeItem('sb-session');
      assert.equal(await secureStore.getItem('sb-session'), null);
      assert.equal(backing.size, 0);
    });
  });

  describe('2. Authentication, Verification, Password Reset & Redirects', () => {
    it('supports registration with email verification, login, password reset, PKCE callback, and logout', async () => {
      const verifySignup = await signUpWithEmail({
        email: 'verify@example.com',
        password: 'Password123',
        displayName: 'Alice',
      });
      assert.equal(verifySignup.requiresEmailVerification, true);
      assert.equal(verifySignup.session, null);

      await assert.rejects(
        () => signInWithEmail({ email: 'alice@example.com', password: 'wrongpass1' }),
        (err: unknown) =>
          err instanceof SupabaseServiceError && err.code === 'invalid_credentials',
      );

      await assert.rejects(
        () => signInWithEmail({ email: 'unconfirmed@example.com', password: 'Password123' }),
        (err: unknown) =>
          err instanceof SupabaseServiceError && err.code === 'email_not_confirmed',
      );

      const signedIn = await signInWithEmail({
        email: 'alice@example.com',
        password: 'Password123',
      });
      assert.equal(signedIn.user?.id, 'user-a');

      await sendPasswordResetEmail('alice@example.com');

      const callback = await handleAuthRedirectUrl(
        'unifiedmusic://auth/callback?code=valid-pkce-code&type=recovery',
      );
      assert.equal(callback.handled, true);
      assert.equal(callback.isPasswordRecovery, true);
      assert.ok(callback.session);

      await signOutAccount();
      assert.equal(dbState.activeUserId, null);
    });
  });

  describe('3. Profiles, Username Uniqueness & Safe Avatar URL Validation', () => {
    it('creates missing profiles, enforces username rules & uniqueness, and rejects unsafe avatar URLs', async () => {
      const created = await ensureUserProfile({
        userId: 'user-a',
        email: 'alice@example.com',
        displayName: 'Alice',
      });
      assert.equal(created.display_name, 'Alice');

      const updated = await updateUserProfile('user-a', {
        display_name: 'Alice Synth',
        username: 'alice_synth',
        avatar_url: 'https://cdn.example.com/alice.png',
      });
      assert.equal(updated.username, 'alice_synth');
      assert.equal(updated.display_name, 'Alice Synth');

      // Validate bad username & unsafe avatar URLs
      assert.throws(() => validateUsernameInput('Bad Name!'), SupabaseServiceError);
      assert.throws(() => validateSafeAvatarUrl('javascript:alert(1)'), SupabaseServiceError);
      assert.throws(() => validateSafeAvatarUrl('http://127.0.0.1/internal.png'), SupabaseServiceError);

      // User B trying to claim Alice's username fails with username_taken
      dbState.activeUserId = 'user-b';
      await ensureUserProfile({ userId: 'user-b', email: 'bob@example.com' });
      await assert.rejects(
        () => updateUserProfile('user-b', { username: 'alice_synth' }),
        (err: unknown) => err instanceof SupabaseServiceError && err.code === 'username_taken',
      );
    });
  });

  describe('4. Cloud Playlists CRUD, Track Deduplication, Reordering & Preferences', () => {
    it('creates, updates, toggles visibility, deduplicates tracks, reorders, and deletes playlists', async () => {
      const pl = await createCloudPlaylist('user-a', {
        name: 'Night Drive',
        description: 'Synthwave classics',
        isPublic: false,
      });

      await addTrackToCloudPlaylist({
        playlistId: pl.id,
        trackId: 'archive:track:DWK123',
        position: 0,
      });
      // Duplicate add of same provider track must not create duplicate row
      await addTrackToCloudPlaylist({
        playlistId: pl.id,
        trackId: 'archive:track:DWK123',
        position: 1,
      });
      await addTrackToCloudPlaylist({
        playlistId: pl.id,
        trackId: 'trk-01',
        position: 1,
      });

      assert.equal(dbState.tables.playlist_tracks.length, 2);

      await reorderCloudPlaylistTracks(pl.id, ['trk-01', 'archive:track:DWK123']);
      const reordered = dbState.tables.playlist_tracks
        .filter((r) => r.playlist_id === pl.id)
        .sort((a, b) => Number(a.position) - Number(b.position));
      assert.equal(reordered[0].track_id, 'trk-01');
      assert.equal(reordered[1].track_id, 'archive:track:DWK123');

      const madePublic = await updateCloudPlaylist('user-a', pl.id, {
        name: 'Night Drive Deluxe',
        isPublic: true,
      });
      assert.equal(madePublic.is_public, true);
      assert.equal(madePublic.name, 'Night Drive Deluxe');

      await removeTrackFromCloudPlaylist({
        playlistId: pl.id,
        trackId: 'trk-01',
      });
      assert.equal(dbState.tables.playlist_tracks.length, 1);

      await upsertUserPreferences('user-a', {
        theme: 'dark-obsidian',
        autoplay: false,
        defaultVolume: 0.65,
        preferredProviders: ['internet-archive', 'jamendo'],
      });

      const snapshot = await fetchFullCloudLibrary('user-a');
      assert.equal(snapshot.playlists.length, 1);
      assert.equal(snapshot.preferences?.theme, 'dark-obsidian');

      await deleteCloudPlaylist('user-a', pl.id);
      assert.equal(dbState.tables.playlists.length, 0);
      assert.equal(dbState.tables.playlist_tracks.length, 0);
    });
  });

  describe('5. Favorites, Saved Albums, Followed Artists & Optimistic Rollback', () => {
    it('syncs favorites/albums/artists and rolls back optimistic UI on non-retryable RLS failure', async () => {
      await addCloudFavorite('user-a', 'archive:track:DWK123');
      await addCloudSavedAlbum('user-a', 'alb-violet-horizon');
      await addCloudFollowedArtist('user-a', 'art-soren-vale');

      const snap = await fetchFullCloudLibrary('user-a');
      assert.equal(snap.favorites.length, 1);
      assert.equal(snap.favorites[0].provider_id, 'internet-archive');
      assert.equal(snap.favorites[0].provider_track_id, 'DWK123');
      assert.equal(snap.savedAlbums.length, 1);
      assert.equal(snap.followedArtists.length, 1);

      await removeCloudFavorite('user-a', 'archive:track:DWK123');
      assert.equal(dbState.tables.favorites.length, 0);

      // Simulate authenticated Zustand optimistic favorite toggle + RLS rejection rollback
      useAuthStore.setState({
        mode: 'authenticated',
        user: { id: 'user-a', email: 'alice@example.com' } as never,
      });
      useLibraryStore.setState({ favoriteTrackIds: ['trk-01'] });
      dbState.failNextTableOp = {
        table: 'favorites',
        error: { code: '42501', message: 'row-level security violation', status: 403 },
      };

      useLibraryStore.getState().toggleFavoriteTrack('trk-99');
      // Immediately optimistic:
      assert.ok(useLibraryStore.getState().favoriteTrackIds.includes('trk-99'));
      // Wait for async server rejection rollback:
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(useLibraryStore.getState().favoriteTrackIds.includes('trk-99'), false);
    });
  });

  describe('6. Listening History Threshold Rule, Batching & Clear History', () => {
    it('ignores brief clicks below threshold, records meaningful listens, batches writes, and clears history', async () => {
      assert.equal(getMeaningfulListenThresholdSec(240), 30);
      assert.equal(getMeaningfulListenThresholdSec(40), 20);
      assert.equal(getMeaningfulListenThresholdSec(6), 5);

      const recordedLocal: string[] = [];
      const tracker = new ListeningHistoryTracker();
      tracker.configure({
        onRecordLocal: (entry) => recordedLocal.push(entry.trackId),
        getAuthenticatedUserId: () => 'user-a',
      });

      const track = {
        id: 'archive:track:DWK123',
        providerId: 'internet-archive' as const,
        providerTrackId: 'DWK123',
        title: 'April Showers',
        artist: 'ProleteR',
        artistId: 'art-1',
        album: 'Curses From Past Times',
        albumId: 'alb-1',
        artworkUrl: null,
        durationSec: 200,
        playbackMethod: 'direct-audio' as const,
        sourceUrl: 'https://archive.org/details/DWK123',
        availabilityStatus: 'available' as const,
        genre: 'Jazz',
        releaseYear: 2012,
        plays: 10,
        addedAt: new Date().toISOString(),
      };

      // Simulate brief 8-second listen -> MUST NOT record
      for (let sec = 0; sec <= 8; sec += 2) {
        tracker.observePlayback({ track, isPlaying: true, positionSec: sec, durationSec: 200 });
      }
      assert.equal(recordedLocal.length, 0);

      // Continue playing up to 32 seconds -> MUST record once
      for (let sec = 10; sec <= 34; sec += 2) {
        tracker.observePlayback({ track, isPlaying: true, positionSec: sec, durationSec: 200 });
      }
      assert.equal(recordedLocal.length, 1);
      assert.equal(tracker.getPendingBatchCount(), 1);

      const flushed = await tracker.flushCloudBatch('user-a');
      assert.equal(flushed, 1);
      assert.equal(dbState.tables.listening_history.length, 1);
      assert.equal(dbState.tables.listening_history[0].provider_track_id, 'DWK123');

      await clearCloudListeningHistory('user-a');
      assert.equal(dbState.tables.listening_history.length, 0);
      tracker.reset();
    });
  });

  describe('7. Guest-to-Account Migration & Offline Synchronization', () => {
    it('imports guest playlists/favorites/albums/artists/history without duplicates or cloud overwrites', async () => {
      // Pre-existing cloud data that MUST be preserved
      await createCloudPlaylist('user-a', {
        name: 'Existing Cloud Mix',
        description: 'Do not overwrite',
      });
      await addCloudFavorite('user-a', 'trk-01');
      const existingCloud = await fetchFullCloudLibrary('user-a');

      const guestLocal = {
        favoriteTrackIds: ['trk-01', 'trk-02'], // trk-01 already in cloud!
        savedAlbumIds: ['alb-violet-horizon'],
        followedArtistIds: ['art-soren-vale'],
        userPlaylists: [
          {
            id: 'user-pl-1',
            name: 'Existing Cloud Mix', // duplicate name -> skipped, cloud preserved
            description: 'Guest duplicate',
            ownerMode: 'guest' as const,
            artworkUrl: null,
            trackIds: ['trk-04'],
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 'user-pl-2',
            name: 'Guest Roadtrip',
            description: 'Imported from guest mode',
            ownerMode: 'guest' as const,
            artworkUrl: null,
            trackIds: ['trk-02', 'trk-04'],
            createdAt: '2026-12-02T00:00:00.000Z',
            updatedAt: '2026-12-02T00:00:00.000Z',
          },
        ],
        listeningHistory: [
          {
            id: 'h-1',
            trackId: 'trk-02',
            providerId: 'placeholder',
            providerTrackId: 'trk-02',
            playedAt: '2026-12-14T12:00:00.000Z',
            durationPlayed: 95,
          },
        ],
      };

      const summary = inspectGuestLibraryForMigration(guestLocal, existingCloud);
      assert.equal(summary.playlistsCount, 1);
      assert.equal(summary.favoritesCount, 1);
      assert.equal(summary.hasMigratableData, true);

      const stages: string[] = [];
      const result = await migrateGuestLibraryToCloud(
        'user-a',
        guestLocal,
        existingCloud,
        {
          importPlaylists: true,
          importFavorites: true,
          importSavedAlbums: true,
          importFollowedArtists: true,
          importHistory: true,
        },
        (p) => stages.push(p.stage),
      );

      assert.equal(result.playlistsImported, 1);
      assert.equal(result.favoritesImported, 1);
      assert.equal(result.savedAlbumsImported, 1);
      assert.equal(result.followedArtistsImported, 1);
      assert.equal(result.historyImported, 1);
      assert.equal(result.skippedDuplicates, 2);
      assert.equal(result.failures.length, 0);
      assert.ok(stages.includes('completed'));
      // Verify existing cloud playlist remained intact
      const cloudMix = dbState.tables.playlists.find((p) => p.name === 'Existing Cloud Mix');
      assert.equal(cloudMix?.description, 'Do not overwrite');
    });

    it('coalesces offline mutations and flushes queued operations cleanly when reconnected', async () => {
      const engine = new CloudSyncEngine();
      engine.clearQueueForUser();

      // Add then remove same favorite offline -> should cancel out!
      engine.enqueueMutation('user-a', 'favorite_add', { trackId: 'trk-09' });
      engine.enqueueMutation('user-a', 'favorite_remove', { trackId: 'trk-09' });
      assert.equal(engine.getPendingQueue().length, 0);

      // Queue real offline favorite + two preference updates (coalesced to 1)
      engine.enqueueMutation('user-a', 'favorite_add', { trackId: 'trk-07' });
      engine.enqueueMutation('user-a', 'preferences_upsert', {
        theme: 'light',
        autoplay: false,
        defaultVolume: 0.5,
        preferredProviders: ['internet-archive'],
      });
      engine.enqueueMutation('user-a', 'preferences_upsert', {
        theme: 'dark-violet',
        autoplay: true,
        defaultVolume: 0.8,
        preferredProviders: ['internet-archive', 'jamendo'],
      });
      assert.equal(engine.getPendingQueue().length, 2);

      const flushed = await engine.flushOfflineQueue('user-a');
      assert.equal(flushed.flushed, 2);
      assert.equal(flushed.remaining, 0);
      assert.equal(dbState.tables.favorites.length, 1);
      assert.equal(dbState.tables.user_preferences[0].theme, 'dark-violet');

      // Non-destructive merge preserves both cloud playlists and pending local playlists
      const cloud = await fetchFullCloudLibrary('user-a');
      const merged = mergeCloudAndLocalLibrary(
        {
          favoriteTrackIds: [],
          savedAlbumIds: [],
          followedArtistIds: [],
          userPlaylists: [
            {
              id: 'pending-local-1',
              name: 'Offline Draft',
              description: '',
              ownerMode: 'account',
              artworkUrl: null,
              cloudSyncState: 'pending',
              trackIds: ['trk-01'],
              createdAt: '2026-12-15T00:00:00.000Z',
              updatedAt: '2026-12-15T00:00:00.000Z',
            },
          ],
          listeningHistory: [],
        },
        cloud,
      );
      assert.ok(merged.userPlaylists.some((p) => p.id === 'pending-local-1'));
      assert.ok(merged.favoriteTrackIds.includes('trk-07'));
    });
  });

  describe('8. Multi-User Row Level Security (RLS) & SQL Migration Verification', () => {
    it('isolates private user records between User A and User B and keeps public playlists read-only for non-owners', async () => {
      // User A creates a private playlist, a public playlist, a favorite, and history
      dbState.activeUserId = 'user-a';
      const privatePl = await createCloudPlaylist('user-a', {
        name: 'Alice Secret Mix',
        isPublic: false,
      });
      const publicPl = await createCloudPlaylist('user-a', {
        name: 'Alice Public Radio',
        isPublic: true,
      });
      await addTrackToCloudPlaylist({
        playlistId: publicPl.id,
        trackId: 'trk-01',
        position: 0,
      });
      await addCloudFavorite('user-a', 'trk-01');
      await insertListeningHistoryBatch('user-a', [
        {
          id: 'h-a',
          trackId: 'trk-01',
          providerId: 'placeholder',
          providerTrackId: 'trk-01',
          playedAt: '2026-12-15T00:00:00.000Z',
          durationPlayed: 120,
        },
      ]);

      // Switch to User B
      dbState.activeUserId = 'user-b';

      // User B sees 0 of User A's private playlists, favorites, or history
      const bobLibrary = await fetchFullCloudLibrary('user-b');
      assert.equal(bobLibrary.playlists.length, 0);
      assert.equal(bobLibrary.favorites.length, 0);
      assert.equal(bobLibrary.listeningHistory.length, 0);

      // User B CAN read public playlists read-only
      const publicLists = await fetchPublicPlaylists(10);
      assert.equal(publicLists.length, 1);
      assert.equal(publicLists[0].id, publicPl.id);
      assert.equal(
        publicLists.some((p) => p.id === privatePl.id),
        false,
      );

      // User B CANNOT modify or delete User A's public or private playlist or add tracks to it
      await assert.rejects(
        () => updateCloudPlaylist('user-a', publicPl.id, { name: 'Hacked' }),
        (err: unknown) => err instanceof SupabaseServiceError && err.code === 'rls_denied',
      );
      await assert.rejects(
        () =>
          addTrackToCloudPlaylist({
            playlistId: publicPl.id,
            trackId: 'trk-02',
            position: 1,
          }),
        (err: unknown) => err instanceof SupabaseServiceError && err.code === 'rls_denied',
      );
      await assert.rejects(
        () => deleteCloudPlaylist('user-a', privatePl.id),
        (err: unknown) => err instanceof SupabaseServiceError && err.code === 'rls_denied',
      );

      // Raw DB errors are sanitized without leaking PostgreSQL internals
      const sanitized = normalizeSupabaseError({
        code: '42501',
        message: 'new row violates row-level security policy for table "playlists"',
      });
      assert.equal(sanitized.code, 'rls_denied');
      assert.equal(sanitized.message.includes('playlists'), false);
    });

    it('contains valid SQL migrations covering all 8 required tables and RLS policies', () => {
      const schemaSql = fs.readFileSync(
        path.resolve('supabase/migrations/20261215000100_initial_schema.sql'),
        'utf8',
      );
      const rlsSql = fs.readFileSync(
        path.resolve('supabase/migrations/20261215000200_rls_and_storage_policies.sql'),
        'utf8',
      );

      const requiredTables = [
        'profiles',
        'playlists',
        'playlist_tracks',
        'favorites',
        'saved_albums',
        'followed_artists',
        'listening_history',
        'user_preferences',
      ];

      for (const table of requiredTables) {
        assert.ok(
          schemaSql.includes(`CREATE TABLE IF NOT EXISTS public.${table}`),
          `Missing CREATE TABLE for ${table}`,
        );
        assert.ok(
          rlsSql.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`),
          `Missing ENABLE ROW LEVEL SECURITY for ${table}`,
        );
      }

      assert.ok(rlsSql.includes('auth.uid() = user_id OR is_public = TRUE'));
      assert.ok(rlsSql.includes('p.user_id = auth.uid()'));
    });
  });
});
