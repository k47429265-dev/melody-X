/**
 * Platform-agnostic storage abstraction.
 * Uses browser localStorage on Web and accepts an AsyncStorage-backed adapter on Expo Android.
 */
export interface StorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

function createWebSafeStorage(): StorageAdapter {
  return {
    getItem: (key) => {
      try {
        if (
          typeof globalThis !== 'undefined' &&
          'localStorage' in globalThis &&
          globalThis.localStorage
        ) {
          return globalThis.localStorage.getItem(key);
        }
      } catch {
        return null;
      }
      return null;
    },
    setItem: (key, value) => {
      try {
        if (
          typeof globalThis !== 'undefined' &&
          'localStorage' in globalThis &&
          globalThis.localStorage
        ) {
          globalThis.localStorage.setItem(key, value);
        }
      } catch {
        // Ignore quota or privacy-mode storage errors
      }
    },
    removeItem: (key) => {
      try {
        if (
          typeof globalThis !== 'undefined' &&
          'localStorage' in globalThis &&
          globalThis.localStorage
        ) {
          globalThis.localStorage.removeItem(key);
        }
      } catch {
        // Ignore storage errors
      }
    },
  };
}

let activeStorage: StorageAdapter = createWebSafeStorage();

export function configureStorageAdapter(adapter: StorageAdapter): void {
  activeStorage = adapter;
}

export function getStorageAdapter(): StorageAdapter {
  return activeStorage;
}
