export interface RateLimitConfig {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly maxTrackedKeys?: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtMs: number;
  readonly retryAfterSec: number;
}

interface BucketEntry {
  count: number;
  resetAtMs: number;
}

/**
 * Bounded in-memory fixed-window rate limiter designed for single-instance
 * Express deployments (Cloud Run / Render / Node). Protects upstream free
 * music API quotas without leaking memory under high IP cardinality.
 */
export class InMemoryRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxTrackedKeys: number;
  private readonly buckets = new Map<string, BucketEntry>();

  constructor(config: RateLimitConfig) {
    this.windowMs = Math.max(1000, config.windowMs);
    this.maxRequests = Math.max(1, config.maxRequests);
    this.maxTrackedKeys = Math.max(100, config.maxTrackedKeys ?? 5000);
  }

  check(key: string, nowMs = Date.now()): RateLimitDecision {
    const cleanKey = key.trim().slice(0, 128) || 'unknown';
    const existing = this.buckets.get(cleanKey);

    if (!existing || nowMs >= existing.resetAtMs) {
      this.evictIfNeeded(nowMs);
      const resetAtMs = nowMs + this.windowMs;
      this.buckets.set(cleanKey, { count: 1, resetAtMs });
      return {
        allowed: true,
        limit: this.maxRequests,
        remaining: Math.max(0, this.maxRequests - 1),
        resetAtMs,
        retryAfterSec: 0,
      };
    }

    if (existing.count >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000));
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs: existing.resetAtMs,
        retryAfterSec,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - existing.count),
      resetAtMs: existing.resetAtMs,
      retryAfterSec: 0,
    };
  }

  getTrackedKeyCount(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
  }

  private evictIfNeeded(nowMs: number): void {
    if (this.buckets.size < this.maxTrackedKeys) return;

    // First sweep expired buckets
    for (const [k, entry] of this.buckets.entries()) {
      if (nowMs >= entry.resetAtMs) {
        this.buckets.delete(k);
      }
    }

    // If still at capacity, evict oldest entries (Map preserves insertion order)
    while (this.buckets.size >= this.maxTrackedKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }
}
