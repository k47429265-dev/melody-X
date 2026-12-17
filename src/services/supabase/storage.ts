/**
 * Cross-platform auth session storage adapter for Supabase JS.
 *
 * - Web: Uses browser session/local storage cleanly through the Supabase storage interface.
 * - Android (Expo): Provides `createExpoSecureStoreAdapter()` for `expo-secure-store`
 *   with automatic chunking (Expo SecureStore has a 2048-byte per-entry limit on Android,
 *   while Supabase JWT sessions often exceed 2KB).
 * - Node / Tests: Safe in-memory storage fallback.
 */

export interface SupabaseAuthStorage {
  getItem: (key: string) => Promise<string | null> | string | null;
  setItem: (key: string, value: string) => Promise<void> | void;
  removeItem: (key: string) => Promise<void> | void;
}

export interface ExpoSecureStoreLike {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
}

const EXPO_CHUNK_SIZE = 1800;

/**
 * Creates a chunked Android-safe Expo SecureStore adapter for Supabase Auth tokens.
 * Wire this in your Expo entry file (`app/_layout.tsx`):
 *   import * as SecureStore from 'expo-secure-store';
 *   configureSupabaseAuthStorage(createExpoSecureStoreAdapter(SecureStore));
 */
export function createExpoSecureStoreAdapter(
  secureStore: ExpoSecureStoreLike,
): SupabaseAuthStorage {
  const countKey = (key: string) => `${key}__chunks`;
  const chunkKey = (key: string, index: number) => `${key}__chunk_${index}`;

  return {
    async getItem(key: string): Promise<string | null> {
      const countRaw = await secureStore.getItemAsync(countKey(key));
      if (!countRaw) {
        return secureStore.getItemAsync(key);
      }
      const count = Number.parseInt(countRaw, 10);
      if (!Number.isFinite(count) || count <= 0) return null;
      const parts: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const part = await secureStore.getItemAsync(chunkKey(key, i));
        if (part === null) return null;
        parts.push(part);
      }
      return parts.join('');
    },

    async setItem(key: string, value: string): Promise<void> {
      await this.removeItem(key);
      if (value.length <= EXPO_CHUNK_SIZE) {
        await secureStore.setItemAsync(key, value);
        return;
      }
      const totalChunks = Math.ceil(value.length / EXPO_CHUNK_SIZE);
      for (let i = 0; i < totalChunks; i += 1) {
        const slice = value.slice(i * EXPO_CHUNK_SIZE, (i + 1) * EXPO_CHUNK_SIZE);
        await secureStore.setItemAsync(chunkKey(key, i), slice);
      }
      await secureStore.setItemAsync(countKey(key), String(totalChunks));
    },

    async removeItem(key: string): Promise<void> {
      const countRaw = await secureStore.getItemAsync(countKey(key));
      if (countRaw) {
        const count = Number.parseInt(countRaw, 10);
        if (Number.isFinite(count) && count > 0) {
          for (let i = 0; i < count; i += 1) {
            await secureStore.deleteItemAsync(chunkKey(key, i));
          }
        }
        await secureStore.deleteItemAsync(countKey(key));
      }
      await secureStore.deleteItemAsync(key);
    },
  };
}

export function createMemoryAuthStorage(): SupabaseAuthStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function createDefaultWebStorage(): SupabaseAuthStorage {
  if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
    return {
      getItem: (key) => {
        try {
          return globalThis.localStorage.getItem(key);
        } catch {
          return null;
        }
      },
      setItem: (key, value) => {
        try {
          globalThis.localStorage.setItem(key, value);
        } catch {
          // Ignore storage quota / private mode failures
        }
      },
      removeItem: (key) => {
        try {
          globalThis.localStorage.removeItem(key);
        } catch {
          // Ignore storage failures
        }
      },
    };
  }
  return createMemoryAuthStorage();
}

let activeAuthStorage: SupabaseAuthStorage = createDefaultWebStorage();

export function configureSupabaseAuthStorage(storage: SupabaseAuthStorage): void {
  activeAuthStorage = storage;
}

export function getSupabaseAuthStorage(): SupabaseAuthStorage {
  return activeAuthStorage;
}
