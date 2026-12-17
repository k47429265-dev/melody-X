import type { ReactNode } from 'react';
import { Lock, LogIn, UserPlus } from 'lucide-react';
import { useAuthStore } from './authStore';

interface ProtectedAccountGateProps {
  title?: string;
  description?: string;
  children: ReactNode;
}

/**
 * Protects account-only screens (e.g. Profile editing) while preserving full Guest Mode
 * access to discovery, local playback, and local playlists across the rest of the app.
 */
export function ProtectedAccountGate({
  title = 'Sign in to manage your account',
  description = 'Guest Mode keeps your local library on this device. Sign in or create an account to edit your cloud profile and sync across Web and Android.',
  children,
}: ProtectedAccountGateProps) {
  const mode = useAuthStore((s) => s.mode);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  if (mode === 'authenticated') {
    return <>{children}</>;
  }

  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center space-y-5">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
        <Lock className="h-5 w-5" />
      </div>
      <div className="space-y-2">
        <h2 className="font-display text-[20px] font-semibold text-[var(--text-primary)]">
          {title}
        </h2>
        <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
        <button
          type="button"
          onClick={() => openAuthModal('login')}
          className="inline-flex h-10 items-center gap-2 rounded-xl bg-[var(--accent)] px-5 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
        >
          <LogIn className="h-4 w-4" />
          <span>Sign In</span>
        </button>
        <button
          type="button"
          onClick={() => openAuthModal('register')}
          className="inline-flex h-10 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-5 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
        >
          <UserPlus className="h-4 w-4" />
          <span>Create Account</span>
        </button>
      </div>
    </div>
  );
}
