import type { UnifiedSearchResponse } from './types.ts';

interface CacheEntry {
  readonly expiresAtMs: number;
  readonly value: UnifiedSearchResponse;
}

export interface SearchCacheOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
}

/**
 * Bounded in-memory TTL cache for normalized unified search responses.
 * Prevents duplicate outbound requests to rate-limited open music APIs during
 * rapid pagination, re-renders, or repeated identical searches.
 */
export class SearchCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: SearchCacheOptions = {}) {
    this.ttlMs = Math.max(1000, options.ttlMs ?? 60_000);
    this.maxEntries = Math.max(10, options.maxEntries ?? 100);
  }

  static buildKey(parts: {
    query: string;
    types: readonly string[];
    providers: readonly string[];
    page: number;
    limit: number;
    sort: string;
    includeMockFallback: boolean;
  }): string {
    const normalizedQuery = parts.query
      .toLowerCase()
      .replace(/[\u2018\u2019\u201C\u201D"']/g, '')
      .replace(/[\u2013\u2014]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return JSON.stringify({
      q: normalizedQuery,
      t: [...parts.types].sort(),
      p: [...parts.providers].sort(),
      pg: parts.page,
      l: parts.limit,
      s: parts.sort,
      m: parts.includeMockFallback,
    });
  }

  get(key: string): UnifiedSearchResponse | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }

    // Refresh insertion order for simple LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: UnifiedSearchResponse): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      expiresAtMs: Date.now() + this.ttlMs,
      value,
    });
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}
