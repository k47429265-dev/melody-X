/**
 * Safe, user-facing error normalization for Supabase Auth, PostgreSQL, PostgREST,
 * Row Level Security, and network failures.
 *
 * SECURITY: Never expose raw PostgreSQL internals, table/constraint names, or stack traces
 * directly in user-facing messages.
 */

export type SupabaseErrorCode =
  | 'not_configured'
  | 'invalid_credentials'
  | 'email_not_confirmed'
  | 'user_already_exists'
  | 'weak_password'
  | 'invalid_email'
  | 'rate_limited'
  | 'session_expired'
  | 'rls_denied'
  | 'username_taken'
  | 'duplicate_entry'
  | 'missing_profile'
  | 'validation_error'
  | 'network_error'
  | 'sync_conflict'
  | 'migration_failed'
  | 'unknown_error';

export class SupabaseServiceError extends Error {
  readonly code: SupabaseErrorCode;
  readonly retryable: boolean;

  constructor(code: SupabaseErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'SupabaseServiceError';
    this.code = code;
    this.retryable = retryable;
  }
}

interface RawSupabaseErrorLike {
  code?: string;
  message?: string;
  status?: number;
  details?: string;
}

export function normalizeSupabaseError(
  err: unknown,
  fallbackMessage = 'Something went wrong while communicating with cloud sync. Please try again.',
): SupabaseServiceError {
  if (err instanceof SupabaseServiceError) {
    return err;
  }

  const raw = (err ?? {}) as RawSupabaseErrorLike;
  const code = String(raw.code ?? '').toLowerCase();
  const message = String(raw.message ?? '').toLowerCase();
  const status = typeof raw.status === 'number' ? raw.status : undefined;

  // Network / offline errors
  if (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network request failed') ||
    message.includes('load failed') ||
    message.includes('offline') ||
    status === 0
  ) {
    return new SupabaseServiceError(
      'network_error',
      'Unable to reach the cloud service. Check your connection — your changes stay saved locally.',
      true,
    );
  }

  // Auth errors
  if (
    message.includes('invalid login credentials') ||
    code === 'invalid_credentials'
  ) {
    return new SupabaseServiceError(
      'invalid_credentials',
      'Incorrect email or password. Please check your credentials and try again.',
    );
  }

  if (
    message.includes('email not confirmed') ||
    code === 'email_not_confirmed'
  ) {
    return new SupabaseServiceError(
      'email_not_confirmed',
      'Please verify your email address before signing in. Check your inbox for the confirmation link.',
    );
  }

  if (
    message.includes('user already registered') ||
    code === 'user_already_exists'
  ) {
    return new SupabaseServiceError(
      'user_already_exists',
      'An account with this email already exists. Try signing in or resetting your password.',
    );
  }

  if (
    message.includes('password should be at least') ||
    code === 'weak_password'
  ) {
    return new SupabaseServiceError(
      'weak_password',
      'Password must be at least 8 characters long and include a mix of letters and numbers.',
    );
  }

  if (
    message.includes('invalid email') ||
    message.includes('unable to validate email')
  ) {
    return new SupabaseServiceError(
      'invalid_email',
      'Please enter a valid email address.',
    );
  }

  if (
    status === 429 ||
    message.includes('rate limit') ||
    code === 'over_email_send_rate_limit'
  ) {
    return new SupabaseServiceError(
      'rate_limited',
      'Too many requests in a short time. Please wait a moment and try again.',
      true,
    );
  }

  if (
    status === 401 ||
    message.includes('jwt expired') ||
    message.includes('refresh token') ||
    message.includes('session_not_found') ||
    message.includes('invalid jwt')
  ) {
    return new SupabaseServiceError(
      'session_expired',
      'Your session has expired. Please sign in again to continue syncing.',
    );
  }

  // PostgreSQL & RLS errors
  if (
    code === '42501' ||
    status === 403 ||
    message.includes('row-level security') ||
    message.includes('permission denied')
  ) {
    return new SupabaseServiceError(
      'rls_denied',
      'You do not have permission to modify this cloud record.',
    );
  }

  if (code === '23505' || message.includes('duplicate key')) {
    if (message.includes('username')) {
      return new SupabaseServiceError(
        'username_taken',
        'That username is already taken. Please choose a different username.',
      );
    }
    return new SupabaseServiceError(
      'duplicate_entry',
      'This item is already saved in your cloud library.',
    );
  }

  if (code === 'pgrst116' || message.includes('no rows')) {
    return new SupabaseServiceError(
      'missing_profile',
      'Requested cloud record was not found.',
    );
  }

  if (code === '23514' || code === '22p02') {
    return new SupabaseServiceError(
      'validation_error',
      'Some fields did not meet validation requirements. Please check your input and try again.',
    );
  }

  return new SupabaseServiceError('unknown_error', fallbackMessage, status !== undefined && status >= 500);
}
