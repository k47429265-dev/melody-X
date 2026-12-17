import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  resolveAuthRedirectUrl,
  resolveSupabaseConfig,
  type SupabaseClientConfig,
} from './config';
import { getSupabaseAuthStorage } from './storage';

let cachedClient: SupabaseClient | null = null;
let injectedMockClient: SupabaseClient | null = null;
let cachedConfig: SupabaseClientConfig | null = null;

export function getSupabaseConfig(): SupabaseClientConfig {
  if (!cachedConfig) {
    cachedConfig = resolveSupabaseConfig();
  }
  return cachedConfig;
}

export function isSupabaseConfigured(): boolean {
  if (injectedMockClient) return true;
  return getSupabaseConfig().isConfigured;
}

/**
 * Returns the singleton official Supabase client when public credentials are configured,
 * or null in unconfigured Guest-only environments.
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (injectedMockClient) {
    return injectedMockClient;
  }

  const config = getSupabaseConfig();
  if (!config.isConfigured) {
    return null;
  }

  if (!cachedClient) {
    const isBrowser = typeof window !== 'undefined';
    cachedClient = createClient(config.url, config.publicKey, {
      auth: {
        storage: getSupabaseAuthStorage(),
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: isBrowser,
        flowType: 'pkce',
      },
    });
  }

  return cachedClient;
}

/**
 * Test helper for injecting a mocked SupabaseClient without network calls.
 */
export function __setSupabaseClientForTesting(client: SupabaseClient | null): void {
  injectedMockClient = client;
  cachedClient = null;
  cachedConfig = null;
}

export { resolveAuthRedirectUrl };
