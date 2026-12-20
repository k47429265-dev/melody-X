import type { Session, User } from '@supabase/supabase-js';
import { create } from 'zustand';
import { useLibraryStore } from '../../core/store/libraryStore';
import { usePreferencesStore } from '../../core/store/preferencesStore';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import {
  getCurrentSession,
  handleAuthRedirectUrl,
  resendVerificationEmail,
  sendPasswordResetEmail,
  signInWithEmail,
  signOutAccount,
  signUpWithEmail,
  subscribeToAuthStateChanges,
  updateAccountPassword,
} from '../../services/supabase/auth';
import { isSupabaseConfigured } from '../../services/supabase/client';
import {
  ensureUserProfile,
  updateUserProfile,
  uploadUserAvatar,
} from '../../services/supabase/database';
import { normalizeSupabaseError } from '../../services/supabase/errors';
import {
  cloudSyncEngine,
  inspectGuestLibraryForMigration,
  mergeCloudAndLocalLibrary,
  migrateGuestLibraryToCloud,
  type LocalLibraryData,
} from '../../services/supabase/sync';
import type {
  CloudLibrarySnapshot,
  GuestMigrationProgress,
  GuestMigrationResult,
  GuestMigrationSelection,
  GuestMigrationSummary,
  ProfileRow,
  ProfileUpdateInput,
  SyncStatus,
} from '../../services/supabase/types';
import { registerCloudBridgeContext } from '../favorites/libraryCloudBridge';
import { listeningHistoryTracker } from '../history/listeningTracker';

export type AuthModalMode =
  | 'closed'
  | 'login'
  | 'register'
  | 'reset'
  | 'update-password'
  | 'verify-email';

export interface GuestMigrationPromptState {
  readonly summary: GuestMigrationSummary;
  readonly guestSnapshot: LocalLibraryData;
  readonly cloudSnapshot: CloudLibrarySnapshot;
}

export interface AuthState {
  mode: 'guest' | 'authenticated';
  isConfigured: boolean;
  isInitializing: boolean;
  isBusy: boolean;
  user: User | null;
  session: Session | null;
  profile: ProfileRow | null;
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  pendingSyncCount: number;
  syncError: string | null;
  authModalMode: AuthModalMode;
  pendingVerificationEmail: string | null;
  notice: string | null;
  error: string | null;
  guestMigrationPrompt: GuestMigrationPromptState | null;

  initialize: () => Promise<void>;
  openAuthModal: (mode?: Exclude<AuthModalMode, 'closed'>) => void;
  closeAuthModal: () => void;
  clearFeedback: () => void;
  login: (email: string, password: string) => Promise<boolean>;
  register: (email: string, password: string, displayName: string) => Promise<boolean>;
  logout: () => Promise<void>;
  requestPasswordReset: (email: string) => Promise<boolean>;
  submitNewPassword: (newPassword: string) => Promise<boolean>;
  resendVerification: (email?: string) => Promise<boolean>;
  refreshProfile: () => Promise<void>;
  saveProfile: (patch: ProfileUpdateInput) => Promise<boolean>;
  uploadAvatar: (file: File) => Promise<boolean>;
  syncNow: () => Promise<void>;
  dismissMigrationPrompt: () => void;
  runGuestMigration: (
    selection: GuestMigrationSelection,
    onProgress?: (progress: GuestMigrationProgress) => void,
  ) => Promise<GuestMigrationResult | null>;
}

let authUnsubscribe: (() => void) | null = null;
let syncUnsubscribe: (() => void) | null = null;
let onlineListenerAttached = false;

export const useAuthStore = create<AuthState>((set, get) => {
  // Wire cloud bridge & listening history tracker immediately
  registerCloudBridgeContext({
    getUserId: () => get().user?.id ?? null,
    onSyncError: (message) => set({ syncError: message }),
  });

  listeningHistoryTracker.configure({
    onRecordLocal: (entry) => {
      useLibraryStore.getState().recordListeningEntry(entry);
    },
    onUpdateLocal: (entry) => {
      useLibraryStore.getState().recordListeningEntry(entry);
    },
    onRecordPlaybackEvent: (event) => {
      useLibraryStore.getState().recordPlaybackEvent(event);
    },
    onBatchFlushed: (userId) => {
      const lib = useLibraryStore.getState();
      const pers = usePersonalizationStore.getState();
      void import('../../services/recommendations/RecommendationEngine').then(
        ({ computeUserMusicPreferences }) =>
          import('../../services/supabase/personalizationDb').then(
            ({ upsertUserMusicPreferences }) => {
              const prefs = computeUserMusicPreferences({
                listeningHistory: lib.listeningHistory,
                playbackEvents: lib.playbackEvents,
                catalogTracks: pers.discoveredTracks,
                favoriteTrackIds: lib.favoriteTrackIds,
                followedArtistIds: lib.followedArtistIds,
                userPlaylists: lib.userPlaylists,
                preferredGenres: pers.preferredGenres,
              });
              void upsertUserMusicPreferences(userId, prefs);
            },
          ),
      );
    },
    isTrackingEnabled: () =>
      usePersonalizationStore.getState().listeningHistoryEnabled,
    getAuthenticatedUserId: () => get().user?.id ?? null,
  });

  const hydrateAuthenticatedSession = async (
    session: Session,
    options?: { offerGuestMigration?: boolean },
  ) => {
    const user = session.user;
    const libraryStore = useLibraryStore.getState();
    const prefsStore = usePreferencesStore.getState();

    // Preserve guest library snapshot before replacing active store with cloud library
    const guestSnapshot = libraryStore.getLocalLibrarySnapshot();
    if (get().mode === 'guest') {
      libraryStore.backupGuestLibraryBeforeAuth();
    }

    set({
      mode: 'authenticated',
      session,
      user,
      error: null,
    });
    prefsStore.setSessionMode('authenticated');

    try {
      const profile = await ensureUserProfile({
        userId: user.id,
        email: user.email,
        displayName:
          typeof user.user_metadata?.display_name === 'string'
            ? user.user_metadata.display_name
            : null,
      });
      set({ profile });
    } catch (err) {
      set({ syncError: normalizeSupabaseError(err).message });
    }

    try {
      await cloudSyncEngine.flushOfflineQueue(user.id);
      const cloudSnapshot = await cloudSyncEngine.pullCloudLibrary(user.id);

      const merged = mergeCloudAndLocalLibrary(guestSnapshot, cloudSnapshot);
      libraryStore.hydrateFromCloud(merged);
      prefsStore.hydrateCloudPreferences(cloudSnapshot.preferences);

      if (options?.offerGuestMigration) {
        const summary = inspectGuestLibraryForMigration(guestSnapshot, cloudSnapshot);
        if (summary.hasMigratableData) {
          set({
            guestMigrationPrompt: {
              summary,
              guestSnapshot,
              cloudSnapshot,
            },
          });
        }
      }
    } catch (err) {
      set({ syncError: normalizeSupabaseError(err).message });
    }
  };

  return {
    mode: 'guest',
    isConfigured: isSupabaseConfigured(),
    isInitializing: true,
    isBusy: false,
    user: null,
    session: null,
    profile: null,
    syncStatus: 'idle',
    lastSyncedAt: null,
    pendingSyncCount: cloudSyncEngine.getSnapshot().pendingCount,
    syncError: null,
    authModalMode: 'closed',
    pendingVerificationEmail: null,
    notice: null,
    error: null,
    guestMigrationPrompt: null,

    initialize: async () => {
      const configured = isSupabaseConfigured();
      set({ isConfigured: configured, isInitializing: true });

      if (!syncUnsubscribe) {
        syncUnsubscribe = cloudSyncEngine.subscribe((snap) => {
          set({
            syncStatus: snap.status,
            lastSyncedAt: snap.lastSyncedAt,
            pendingSyncCount: snap.pendingCount,
            syncError: snap.lastError,
          });
        });
      }

      if (!configured) {
        set({ isInitializing: false, mode: 'guest' });
        usePreferencesStore.getState().setSessionMode('guest');
        return;
      }

      try {
        // Handle Web PKCE auth callback or password recovery URLs cleanly
        if (typeof window !== 'undefined' && window.location?.href) {
          const redirectOutcome = await handleAuthRedirectUrl(window.location.href);
          if (redirectOutcome.handled) {
            if (redirectOutcome.isPasswordRecovery) {
              set({
                authModalMode: 'update-password',
                notice: 'Set a new password for your Melody X account.',
              });
            } else {
              set({ notice: 'Email verified. Welcome to Melody X.' });
            }
            // Strip auth query params from URL without reloading the SPA
            try {
              const cleanUrl = `${window.location.origin}${window.location.pathname}`;
              window.history.replaceState({}, document.title, cleanUrl);
            } catch {
              // Ignore history errors in sandboxed iframes
            }
          }
        }

        const existingSession = await getCurrentSession();
        if (existingSession) {
          await hydrateAuthenticatedSession(existingSession, { offerGuestMigration: false });
        } else {
          set({ mode: 'guest', user: null, session: null, profile: null });
          usePreferencesStore.getState().setSessionMode('guest');
        }
      } catch (err) {
        set({
          error: normalizeSupabaseError(err).message,
          mode: 'guest',
        });
      } finally {
        set({ isInitializing: false });
      }

      if (!authUnsubscribe) {
        authUnsubscribe = subscribeToAuthStateChanges((event, nextSession) => {
          if (event === 'PASSWORD_RECOVERY') {
            set({
              session: nextSession,
              user: nextSession?.user ?? null,
              authModalMode: 'update-password',
              notice: 'Enter your new password below.',
            });
            return;
          }

          if (event === 'SIGNED_OUT' || !nextSession) {
            set({
              mode: 'guest',
              user: null,
              session: null,
              profile: null,
              guestMigrationPrompt: null,
            });
            usePreferencesStore.getState().setSessionMode('guest');
            return;
          }

          if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
            set({ session: nextSession, user: nextSession.user });
            return;
          }

          if (event === 'SIGNED_IN') {
            const wasGuest = get().mode === 'guest';
            void hydrateAuthenticatedSession(nextSession, {
              offerGuestMigration: wasGuest,
            });
          }
        });
      }

      if (!onlineListenerAttached && typeof window !== 'undefined') {
        onlineListenerAttached = true;
        window.addEventListener('online', () => {
          const userId = get().user?.id;
          if (userId) {
            void get().syncNow();
          }
        });
      }
    },

    openAuthModal: (mode = 'login') =>
      set({ authModalMode: mode, error: null, notice: null }),

    closeAuthModal: () =>
      set({ authModalMode: 'closed', error: null }),

    clearFeedback: () =>
      set({ error: null, notice: null, syncError: null }),

    login: async (email, password) => {
      set({ isBusy: true, error: null, notice: null });
      try {
        const result = await signInWithEmail({ email, password });
        if (result.session) {
          await hydrateAuthenticatedSession(result.session, { offerGuestMigration: true });
          set({ authModalMode: 'closed', notice: 'Signed in and cloud library synced.' });
          return true;
        }
        return false;
      } catch (err) {
        const normalized = normalizeSupabaseError(err);
        if (normalized.code === 'email_not_confirmed') {
          set({
            pendingVerificationEmail: email.trim().toLowerCase(),
            authModalMode: 'verify-email',
            error: normalized.message,
          });
        } else {
          set({ error: normalized.message });
        }
        return false;
      } finally {
        set({ isBusy: false });
      }
    },

    register: async (email, password, displayName) => {
      set({ isBusy: true, error: null, notice: null });
      try {
        const result = await signUpWithEmail({ email, password, displayName });
        if (result.requiresEmailVerification) {
          set({
            pendingVerificationEmail: email.trim().toLowerCase(),
            authModalMode: 'verify-email',
            notice:
              'Account created! Check your inbox and click the verification link to activate cloud sync.',
          });
          return true;
        }
        if (result.session) {
          await hydrateAuthenticatedSession(result.session, { offerGuestMigration: true });
          set({ authModalMode: 'closed', notice: 'Account created and signed in.' });
          return true;
        }
        return false;
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
        return false;
      } finally {
        set({ isBusy: false });
      }
    },

    logout: async () => {
      set({ isBusy: true, error: null, notice: null });
      const activeUserId = get().user?.id;
      try {
        if (activeUserId) {
          await listeningHistoryTracker.flushCloudBatch(activeUserId);
        }
        await signOutAccount();
        useLibraryStore.getState().restoreGuestLibraryOnSignOut();
        usePreferencesStore.getState().setSessionMode('guest');
        set({
          mode: 'guest',
          user: null,
          session: null,
          profile: null,
          guestMigrationPrompt: null,
          notice: 'Signed out. Returned to Guest Mode with your local library.',
        });
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
      } finally {
        set({ isBusy: false });
      }
    },

    requestPasswordReset: async (email) => {
      set({ isBusy: true, error: null, notice: null });
      try {
        await sendPasswordResetEmail(email);
        set({
          notice:
            'If an account exists for that email, a password reset link has been sent.',
        });
        return true;
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
        return false;
      } finally {
        set({ isBusy: false });
      }
    },

    submitNewPassword: async (newPassword) => {
      set({ isBusy: true, error: null, notice: null });
      try {
        await updateAccountPassword(newPassword);
        set({
          authModalMode: 'closed',
          notice: 'Password updated successfully.',
        });
        return true;
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
        return false;
      } finally {
        set({ isBusy: false });
      }
    },

    resendVerification: async (emailOverride) => {
      const targetEmail = emailOverride ?? get().pendingVerificationEmail ?? get().user?.email;
      if (!targetEmail) {
        set({ error: 'Enter your email address to resend verification.' });
        return false;
      }
      set({ isBusy: true, error: null, notice: null });
      try {
        await resendVerificationEmail(targetEmail);
        set({ notice: `Verification email resent to ${targetEmail}.` });
        return true;
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
        return false;
      } finally {
        set({ isBusy: false });
      }
    },

    refreshProfile: async () => {
      const user = get().user;
      if (!user) return;
      try {
        const profile = await ensureUserProfile({
          userId: user.id,
          email: user.email,
        });
        set({ profile });
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
      }
    },

    saveProfile: async (patch) => {
      const user = get().user;
      if (!user) return false;
      set({ isBusy: true, error: null, notice: null });
      try {
        const updated = await updateUserProfile(user.id, patch);
        set({ profile: updated, notice: 'Profile saved.' });
        return true;
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
        return false;
      } finally {
        set({ isBusy: false });
      }
    },

    uploadAvatar: async (file) => {
      const user = get().user;
      if (!user) return false;
      set({ isBusy: true, error: null, notice: null });
      try {
        const updated = await uploadUserAvatar(user.id, file);
        set({ profile: updated, notice: 'Avatar updated.' });
        return true;
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
        return false;
      } finally {
        set({ isBusy: false });
      }
    },

    syncNow: async () => {
      const user = get().user;
      if (!user) return;
      await listeningHistoryTracker.flushCloudBatch(user.id);
      await cloudSyncEngine.flushOfflineQueue(user.id);
      try {
        const cloud = await cloudSyncEngine.pullCloudLibrary(user.id);
        const local = useLibraryStore.getState().getLocalLibrarySnapshot();
        const merged = mergeCloudAndLocalLibrary(local, cloud);
        useLibraryStore.getState().hydrateFromCloud(merged);
        usePreferencesStore.getState().hydrateCloudPreferences(cloud.preferences);
      } catch (err) {
        set({ syncError: normalizeSupabaseError(err).message });
      }
    },

    dismissMigrationPrompt: () => set({ guestMigrationPrompt: null }),

    runGuestMigration: async (selection, onProgress) => {
      const user = get().user;
      const prompt = get().guestMigrationPrompt;
      if (!user || !prompt) return null;

      set({ isBusy: true, error: null });
      try {
        const result = await migrateGuestLibraryToCloud(
          user.id,
          prompt.guestSnapshot,
          prompt.cloudSnapshot,
          selection,
          onProgress,
        );
        // Pull fresh unified cloud state after migration
        const freshCloud = await cloudSyncEngine.pullCloudLibrary(user.id);
        const merged = mergeCloudAndLocalLibrary(
          useLibraryStore.getState().getLocalLibrarySnapshot(),
          freshCloud,
        );
        useLibraryStore.getState().hydrateFromCloud(merged);
        set({
          notice:
            result.failures.length > 0
              ? `Imported local data with ${result.failures.length} skipped item(s).`
              : 'Guest library successfully imported into your cloud account.',
        });
        return result;
      } catch (err) {
        set({ error: normalizeSupabaseError(err).message });
        return null;
      } finally {
        set({ isBusy: false });
      }
    },
  };
});
