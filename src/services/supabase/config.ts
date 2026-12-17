/**
 * Cross-platform Supabase public configuration resolver.
 * Supports Vite (VITE_SUPABASE_*) and Expo / React Native (EXPO_PUBLIC_SUPABASE_*),
 * including both modern Supabase Publishable Keys and legacy Anon Keys.
 *
 * SECURITY: Never reads or accepts service-role keys or database passwords on the client.
 */

export interface SupabaseClientConfig {
  readonly url: string;
  readonly publicKey: string;
  readonly keyKind: 'publishable' | 'anon' | 'unconfigured';
  readonly isConfigured: boolean;
}

type EnvRecord = Record<string, string | undefined>;

function readRuntimeEnv(): EnvRecord {
  const result: EnvRecord = {};

  // Vite build/runtime env (Web)
  try {
    const metaEnv = (import.meta as unknown as { env?: EnvRecord })?.env;
    if (metaEnv && typeof metaEnv === 'object') {
      Object.assign(result, metaEnv);
    }
  } catch {
    // Ignore when running outside Vite ESM
  }

  // Node / Expo Metro process.env
  if (typeof process !== 'undefined' && process.env) {
    Object.assign(result, process.env);
  }

  return result;
}

function isValidSupabaseUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'));
  } catch {
    return false;
  }
}

function isObviouslyServiceRoleKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.startsWith('sb_secret_')) return true;
  // Detect JWTs carrying role=service_role without exposing payload
  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const decoded =
        typeof atob === 'function'
          ? atob(normalized)
          : Buffer.from(normalized, 'base64').toString('utf8');
      if (decoded.includes('"role":"service_role"') || decoded.includes('"role": "service_role"')) {
        return true;
      }
    } catch {
      // Ignore malformed JWT segment
    }
  }
  return false;
}

export function resolveSupabaseConfig(envOverride?: EnvRecord): SupabaseClientConfig {
  const env = envOverride ?? readRuntimeEnv();

  const rawUrl = (
    env.EXPO_PUBLIC_SUPABASE_URL ??
    env.VITE_SUPABASE_URL ??
    ''
  ).trim();

  const publishableKey = (
    env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    env.VITE_SUPABASE_PUBLISHABLE_KEY ??
    ''
  ).trim();

  const anonKey = (
    env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??
    env.VITE_SUPABASE_ANON_KEY ??
    ''
  ).trim();

  const chosenKey = publishableKey || anonKey;
  const keyKind: SupabaseClientConfig['keyKind'] = publishableKey
    ? 'publishable'
    : anonKey
      ? 'anon'
      : 'unconfigured';

  if (!isValidSupabaseUrl(rawUrl) || !chosenKey || isObviouslyServiceRoleKey(chosenKey)) {
    return {
      url: '',
      publicKey: '',
      keyKind: 'unconfigured',
      isConfigured: false,
    };
  }

  return {
    url: rawUrl,
    publicKey: chosenKey,
    keyKind,
    isConfigured: true,
  };
}

/**
 * Returns the OAuth / email-verification / password-reset redirect URL
 * appropriate for the active platform (Web origin or Expo deep link).
 */
export function resolveAuthRedirectUrl(path = '/auth/callback'): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${path.startsWith('/') ? path : `/${path}`}`;
  }
  // Expo / Android deep-link scheme (paired with app.json "scheme": "unifiedmusic")
  return `unifiedmusic://${path.replace(/^\/+/, '')}`;
}
