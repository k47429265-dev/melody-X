import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';
import { getSupabaseClient, resolveAuthRedirectUrl } from './client';
import { normalizeSupabaseError, SupabaseServiceError } from './errors';

export const USERNAME_REGEX = /^[a-z0-9_]{3,24}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AuthActionResult {
  readonly user: User | null;
  readonly session: Session | null;
  readonly requiresEmailVerification: boolean;
}

export function validateEmailAddress(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalized)) {
    throw new SupabaseServiceError(
      'invalid_email',
      'Please enter a valid email address.',
    );
  }
  return normalized;
}

export function validatePasswordStrength(password: string): string {
  if (typeof password !== 'string' || password.length < 8) {
    throw new SupabaseServiceError(
      'weak_password',
      'Password must be at least 8 characters long.',
    );
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    throw new SupabaseServiceError(
      'weak_password',
      'Password must include at least one letter and one number.',
    );
  }
  return password;
}

export function validateUsernameInput(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (!USERNAME_REGEX.test(normalized)) {
    throw new SupabaseServiceError(
      'validation_error',
      'Username must be 3–24 characters using lowercase letters, numbers, or underscores.',
    );
  }
  return normalized;
}

export function validateSafeAvatarUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return null;
  }
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Invalid protocol');
    }
    const host = parsed.hostname.toLowerCase();
    const is172Private = /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      is172Private ||
      host === '::1' ||
      host === '[::1]' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:') ||
      host.startsWith('[fc') ||
      host.startsWith('[fd') ||
      host.startsWith('[fe80:')
    ) {
      throw new Error('Disallowed local host');
    }
    return parsed.toString();
  } catch {
    throw new SupabaseServiceError(
      'validation_error',
      'Avatar URL must be a valid public http(s) image address.',
    );
  }
}

function requireClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new SupabaseServiceError(
      'not_configured',
      'Cloud accounts are not yet configured. Add your Supabase URL and publishable/anon key in .env to enable sign-in.',
    );
  }
  return client;
}

export async function signUpWithEmail(params: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<AuthActionResult> {
  const client = requireClient();
  const email = validateEmailAddress(params.email);
  const password = validatePasswordStrength(params.password);
  const displayName = (params.displayName ?? '').trim().slice(0, 80);

  const { data, error } = await client.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: resolveAuthRedirectUrl('/auth/callback'),
      data: {
        display_name: displayName || email.split('@')[0],
      },
    },
  });

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to create your account right now.');
  }

  return {
    user: data.user ?? null,
    session: data.session ?? null,
    requiresEmailVerification: Boolean(data.user && !data.session),
  };
}

export async function signInWithEmail(params: {
  email: string;
  password: string;
}): Promise<AuthActionResult> {
  const client = requireClient();
  const email = validateEmailAddress(params.email);
  if (!params.password) {
    throw new SupabaseServiceError('invalid_credentials', 'Please enter your password.');
  }

  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: params.password,
  });

  if (error) {
    throw normalizeSupabaseError(error, 'Unable to sign in right now.');
  }

  return {
    user: data.user ?? null,
    session: data.session ?? null,
    requiresEmailVerification: false,
  };
}

export async function signOutAccount(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  const { error } = await client.auth.signOut();
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to sign out cleanly.');
  }
}

export async function sendPasswordResetEmail(email: string): Promise<void> {
  const client = requireClient();
  const normalizedEmail = validateEmailAddress(email);
  const { error } = await client.auth.resetPasswordForEmail(normalizedEmail, {
    redirectTo: resolveAuthRedirectUrl('/auth/reset'),
  });
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to send password reset email.');
  }
}

export async function updateAccountPassword(newPassword: string): Promise<void> {
  const client = requireClient();
  const validPassword = validatePasswordStrength(newPassword);
  const { error } = await client.auth.updateUser({ password: validPassword });
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to update your password.');
  }
}

export async function resendVerificationEmail(email: string): Promise<void> {
  const client = requireClient();
  const normalizedEmail = validateEmailAddress(email);
  const { error } = await client.auth.resend({
    type: 'signup',
    email: normalizedEmail,
    options: {
      emailRedirectTo: resolveAuthRedirectUrl('/auth/callback'),
    },
  });
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to resend verification email.');
  }
}

export async function getCurrentSession(): Promise<Session | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await client.auth.getSession();
  if (error) {
    throw normalizeSupabaseError(error, 'Unable to restore your saved session.');
  }
  return data.session ?? null;
}

/**
 * Handles PKCE auth callback URLs on both Web (`window.location.href`)
 * and Android Expo deep links (`unifiedmusic://auth/callback?code=...`).
 */
export async function handleAuthRedirectUrl(rawUrl: string): Promise<{
  handled: boolean;
  isPasswordRecovery: boolean;
  session: Session | null;
}> {
  const client = getSupabaseClient();
  if (!client || !rawUrl) {
    return { handled: false, isPasswordRecovery: false, session: null };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { handled: false, isPasswordRecovery: false, session: null };
  }

  const code = parsed.searchParams.get('code');
  const typeParam = parsed.searchParams.get('type');
  const isPasswordRecovery =
    parsed.pathname.includes('/auth/reset') ||
    typeParam === 'recovery' ||
    parsed.hash.includes('type=recovery');

  if (!code) {
    return { handled: isPasswordRecovery, isPasswordRecovery, session: null };
  }

  const { data, error } = await client.auth.exchangeCodeForSession(code);
  if (error) {
    throw normalizeSupabaseError(error, 'This verification or sign-in link has expired.');
  }

  return {
    handled: true,
    isPasswordRecovery,
    session: data.session ?? null,
  };
}

export function subscribeToAuthStateChanges(
  listener: (event: AuthChangeEvent, session: Session | null) => void,
): () => void {
  const client = getSupabaseClient();
  if (!client) {
    return () => {};
  }
  const { data } = client.auth.onAuthStateChange((event, session) => {
    listener(event, session);
  });
  return () => {
    data.subscription.unsubscribe();
  };
}
