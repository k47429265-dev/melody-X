import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Mail, UserPlus, X } from 'lucide-react';
import { useAuthStore } from './authStore';

export function AuthModal() {
  const authModalMode = useAuthStore((s) => s.authModalMode);
  const isConfigured = useAuthStore((s) => s.isConfigured);
  const isBusy = useAuthStore((s) => s.isBusy);
  const error = useAuthStore((s) => s.error);
  const notice = useAuthStore((s) => s.notice);
  const pendingVerificationEmail = useAuthStore((s) => s.pendingVerificationEmail);

  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const closeAuthModal = useAuthStore((s) => s.closeAuthModal);
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const requestPasswordReset = useAuthStore((s) => s.requestPasswordReset);
  const submitNewPassword = useAuthStore((s) => s.submitNewPassword);
  const resendVerification = useAuthStore((s) => s.resendVerification);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (authModalMode !== 'closed') {
      setLocalError('');
      setPassword('');
      setConfirmPassword('');
      if (pendingVerificationEmail && !email) {
        setEmail(pendingVerificationEmail);
      }
    }
  }, [authModalMode, pendingVerificationEmail, email]);

  if (authModalMode === 'closed') return null;

  const displayedError = localError || error;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError('');

    if (authModalMode === 'login') {
      await login(email, password);
      return;
    }

    if (authModalMode === 'register') {
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.');
        return;
      }
      await register(email, password, displayName);
      return;
    }

    if (authModalMode === 'reset') {
      await requestPasswordReset(email);
      return;
    }

    if (authModalMode === 'update-password') {
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.');
        return;
      }
      await submitNewPassword(password);
    }
  };

  const title =
    authModalMode === 'login'
      ? 'Sign in to Unified Music'
      : authModalMode === 'register'
        ? 'Create your account'
        : authModalMode === 'reset'
          ? 'Reset your password'
          : authModalMode === 'update-password'
            ? 'Choose a new password'
            : 'Verify your email';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="auth-modal-title"
              className="font-display text-[20px] font-semibold text-[var(--text-primary)]"
            >
              {title}
            </h2>
            <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
              {authModalMode === 'verify-email'
                ? 'Confirm your inbox to enable cross-device library sync.'
                : 'Sync playlists, favorites, and listening history across Web and Android.'}
            </p>
          </div>
          <button
            type="button"
            onClick={closeAuthModal}
            aria-label="Close authentication dialog"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!isConfigured && (
          <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-[12px] leading-relaxed text-amber-200">
            <p className="font-semibold text-amber-100">Supabase credentials not configured yet</p>
            <p className="mt-1">
              Add <code className="font-mono-tabular">EXPO_PUBLIC_SUPABASE_URL</code> and{' '}
              <code className="font-mono-tabular">EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> (or{' '}
              <code className="font-mono-tabular">EXPO_PUBLIC_SUPABASE_ANON_KEY</code>) to{' '}
              <code className="font-mono-tabular">.env</code> to activate live sign-in. You can
              continue using Guest Mode locally right now.
            </p>
          </div>
        )}

        {displayedError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#EF4444]/35 bg-[#DC2626]/10 p-3 text-[13px] text-[#FCA5A5]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#EF4444]" />
            <span>{displayedError}</span>
          </div>
        )}

        {notice && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-[13px] text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>{notice}</span>
          </div>
        )}

        {authModalMode === 'verify-email' ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 text-[13px] text-[var(--text-secondary)]">
              <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                <Mail className="h-4 w-4 text-[var(--accent-text)]" />
                <span>{pendingVerificationEmail || email || 'Your email address'}</span>
              </div>
              <p className="mt-2 leading-relaxed">
                Open the verification link we sent to your inbox, then return here and sign in.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={isBusy || !isConfigured}
                onClick={() => void resendVerification(pendingVerificationEmail || email)}
                className="inline-flex h-10 items-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              >
                {isBusy ? 'Sending...' : 'Resend verification email'}
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="inline-flex h-10 items-center rounded-xl bg-[var(--accent)] px-4 text-[13px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
              >
                Back to Sign In
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
            {authModalMode === 'register' && (
              <div>
                <label
                  htmlFor="auth-display-name"
                  className="block text-[13px] font-medium text-[var(--text-secondary)]"
                >
                  Display Name
                </label>
                <input
                  id="auth-display-name"
                  type="text"
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="How should we greet you?"
                  className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            )}

            {authModalMode !== 'update-password' && (
              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-[13px] font-medium text-[var(--text-secondary)]"
                >
                  Email Address
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            )}

            {(authModalMode === 'login' ||
              authModalMode === 'register' ||
              authModalMode === 'update-password') && (
              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-[13px] font-medium text-[var(--text-secondary)]"
                >
                  {authModalMode === 'update-password' ? 'New Password' : 'Password'}
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete={authModalMode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters with letters & numbers"
                  className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            )}

            {(authModalMode === 'register' || authModalMode === 'update-password') && (
              <div>
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-[13px] font-medium text-[var(--text-secondary)]"
                >
                  Confirm Password
                </label>
                <input
                  id="auth-confirm-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="mt-1.5 h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={isBusy || !isConfigured}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-[14px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {authModalMode === 'register' && <UserPlus className="h-4 w-4" />}
              {authModalMode === 'reset' && <KeyRound className="h-4 w-4" />}
              <span>
                {isBusy
                  ? 'Please wait...'
                  : authModalMode === 'login'
                    ? 'Sign In'
                    : authModalMode === 'register'
                      ? 'Create Account'
                      : authModalMode === 'reset'
                        ? 'Send Reset Link'
                        : 'Update Password'}
              </span>
            </button>
          </form>
        )}

        {/* Mode switchers + Guest mode escape */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-4 text-[12px]">
          <div className="flex flex-wrap items-center gap-3">
            {authModalMode === 'login' && (
              <>
                <button
                  type="button"
                  onClick={() => openAuthModal('register')}
                  className="font-medium text-[var(--accent-text)] hover:underline"
                >
                  Create account
                </button>
                <button
                  type="button"
                  onClick={() => openAuthModal('reset')}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Forgot password?
                </button>
              </>
            )}
            {authModalMode === 'register' && (
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="font-medium text-[var(--accent-text)] hover:underline"
              >
                Already have an account? Sign in
              </button>
            )}
            {authModalMode === 'reset' && (
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="font-medium text-[var(--accent-text)] hover:underline"
              >
                Back to Sign In
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={closeAuthModal}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            Continue as Guest
          </button>
        </div>
      </div>
    </div>
  );
}
