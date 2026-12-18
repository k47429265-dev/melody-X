import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  LogOut,
  RefreshCw,
  Upload,
  User as UserIcon,
} from 'lucide-react';
import { useNavigationStore } from '../../core';
import { validateSafeExternalPlaybackUrl } from '../../services/playback/MediaUrlValidator';
import { useAuthStore } from '../authentication/authStore';
import { ProtectedAccountGate } from '../authentication/ProtectedAccountGate';

export function ProfileScreen() {
  const goBack = useNavigationStore((s) => s.goBack);
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const isBusy = useAuthStore((s) => s.isBusy);
  const error = useAuthStore((s) => s.error);
  const notice = useAuthStore((s) => s.notice);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const lastSyncedAt = useAuthStore((s) => s.lastSyncedAt);

  const saveProfile = useAuthStore((s) => s.saveProfile);
  const uploadAvatar = useAuthStore((s) => s.uploadAvatar);
  const requestPasswordReset = useAuthStore((s) => s.requestPasswordReset);
  const syncNow = useAuthStore((s) => s.syncNow);
  const logout = useAuthStore((s) => s.logout);
  const clearFeedback = useAuthStore((s) => s.clearFeedback);

  const [displayName, setDisplayName] = useState(profile?.display_name ?? '');
  const [username, setUsername] = useState(profile?.username ?? '');
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatar_url ?? '');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const safePreviewAvatarUrl = validateSafeExternalPlaybackUrl(avatarUrl);

  useEffect(() => {
    setDisplayName(profile?.display_name ?? '');
    setUsername(profile?.username ?? '');
    setAvatarUrl(profile?.avatar_url ?? '');
  }, [profile]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    await saveProfile({
      display_name: displayName,
      username: username.trim() ? username.trim().toLowerCase() : null,
      avatar_url: avatarUrl.trim() || null,
    });
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadAvatar(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-8 max-w-2xl">
      <div className="hidden md:flex">
        <button
          type="button"
          onClick={goBack}
          className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back</span>
        </button>
      </div>

      <header className="border-b border-[var(--border-subtle)] pb-5">
        <h1 className="font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
          Account Profile
        </h1>
        <p className="mt-1 text-[14px] text-[var(--text-secondary)]">
          Manage your Melody X identity, username, avatar, and cloud account security.
        </p>
      </header>

      <ProtectedAccountGate>
        <div className="space-y-6">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-[#EF4444]/35 bg-[#DC2626]/10 p-3.5 text-[13px] text-[#FCA5A5]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#EF4444]" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-[13px] text-emerald-200">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span>{notice}</span>
            </div>
          )}

          {/* Profile Form */}
          <form
            onSubmit={(e) => void handleSave(e)}
            className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center gap-4 border-b border-[var(--border-subtle)] pb-5">
              <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)]">
                {safePreviewAvatarUrl ? (
                  <img
                    src={safePreviewAvatarUrl}
                    alt={displayName || 'Profile avatar'}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <UserIcon className="h-7 w-7 text-[var(--text-muted)]" />
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate font-display text-[17px] font-semibold text-[var(--text-primary)]">
                  {profile?.display_name || user?.email?.split('@')[0] || 'Listener'}
                </p>
                <p className="truncate text-[13px] text-[var(--text-secondary)]">
                  {profile?.username ? `@${profile.username}` : 'No username set yet'}
                </p>
              </div>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handleFileChange(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Upload Avatar</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="profile-display-name"
                  className="block text-[13px] font-medium text-[var(--text-secondary)]"
                >
                  Display Name
                </label>
                <input
                  id="profile-display-name"
                  type="text"
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="profile-username"
                  className="block text-[13px] font-medium text-[var(--text-secondary)]"
                >
                  Username
                </label>
                <input
                  id="profile-username"
                  type="text"
                  maxLength={24}
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase())}
                  placeholder="lowercase_letters_123"
                  className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                  3–24 chars: lowercase letters, numbers, underscores. Unique across accounts.
                </p>
              </div>
            </div>

            <div>
              <label
                htmlFor="profile-avatar-url"
                className="block text-[13px] font-medium text-[var(--text-secondary)]"
              >
                Avatar Image URL (Optional)
              </label>
              <input
                id="profile-avatar-url"
                type="url"
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                placeholder="https://..."
                className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={isBusy}
                className="inline-flex h-10 items-center rounded-xl bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {isBusy ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>

          {/* Account Details & Actions */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4">
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
              Account Details
            </h2>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-[13px]">
              <div>
                <dt className="text-[var(--text-muted)]">Email</dt>
                <dd className="mt-0.5 font-medium text-[var(--text-primary)]">
                  {user?.email ?? '—'}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Email Verification</dt>
                <dd className="mt-0.5 font-medium text-[var(--text-primary)]">
                  {user?.email_confirmed_at ? 'Verified' : 'Pending verification'}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Cloud Sync Status</dt>
                <dd className="mt-0.5 font-medium capitalize text-[var(--text-primary)]">
                  {syncStatus}
                  {lastSyncedAt
                    ? ` · ${new Date(lastSyncedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : ''}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--text-muted)]">Member Since</dt>
                <dd className="mt-0.5 font-medium text-[var(--text-primary)]">
                  {profile?.created_at
                    ? new Date(profile.created_at).toLocaleDateString()
                    : '—'}
                </dd>
              </div>
            </dl>

            <div className="flex flex-wrap items-center gap-2.5 border-t border-[var(--border-subtle)] pt-4">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void syncNow()}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />
                <span>Sync Library Now</span>
              </button>

              {user?.email && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void requestPasswordReset(user.email!)}
                  className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Send Password Reset</span>
                </button>
              )}

              <button
                type="button"
                disabled={isBusy}
                onClick={() => void logout()}
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#EF4444]/30 bg-[#DC2626]/10 px-4 text-[13px] font-medium text-[#FCA5A5] hover:bg-[#DC2626]/20 disabled:opacity-50 sm:ml-auto"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      </ProtectedAccountGate>
    </div>
  );
}
