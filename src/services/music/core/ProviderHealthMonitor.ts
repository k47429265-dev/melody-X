import { redactSensitiveString } from '../../monitoring/logger.ts';
import type {
  MusicErrorCode,
  MusicProviderId,
  ProviderAvailabilityHealth,
  ProviderHealthSnapshot,
} from './types.ts';

interface MutableHealthRecord {
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastLatencyMs: number | null;
  totalLatencyMs: number;
  requestCount: number;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  rateLimitedUntil: string | null;
  unavailableUntil: string | null;
  lastErrorCode: MusicErrorCode | null;
  lastErrorMessage: string | null;
}

const MAX_SANPLE_WINDOW = 50;
const TIMEOUT_COOLDOWN_THRESHOLD = 2;
const BASE_TIMEOUT_COOLDOWN_MS = 60_000;
const MAX_TIMEOUT_COOLDOWN_MS = 5 * 60_000;

/**
 * Tracks live per-provider health metrics (latency, success/failure timestamps,
 * rate-limit windows, and availability status) without storing sensitive credentials
 * or raw upstream headers.
 */
export class ProviderHealthMonitor {
  private readonly records = new Map<MusicProviderId, MutableHealthRecord>();

  private getOrCreate(providerId: MusicProviderId): MutableHealthRecord {
    let record = this.records.get(providerId);
    if (!record) {
      record = {
        lastSuccessAt: null,
        lastFailureAt: null,
        lastLatencyMs: null,
        totalLatencyMs: 0,
        requestCount: 0,
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        rateLimitedUntil: null,
        unavailableUntil: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      };
      this.records.set(providerId, record);
    }
    return record;
  }

  recordSuccess(providerId: MusicProviderId, latencyMs: number): void {
    const rec = this.getOrCreate(providerId);
    const safeLatency = Math.max(0, Math.round(latencyMs));
    rec.lastSuccessAt = new Date().toISOString();
    rec.lastLatencyMs = safeLatency;

    // Keep moving average bounded so long-running processes stay responsive to recent latency
    if (rec.requestCount >= MAX_SANPLE_WINDOW) {
      rec.totalLatencyMs = Math.round(
        (rec.totalLatencyMs / rec.requestCount) * (MAX_SANPLE_WINDOW - 1) + safeLatency,
      );
      rec.requestCount = MAX_SANPLE_WINDOW;
    } else {
      rec.totalLatencyMs += safeLatency;
      rec.requestCount += 1;
    }

    rec.successCount += 1;
    rec.consecutiveFailures = 0;
    rec.rateLimitedUntil = null;
    rec.unavailableUntil = null;
    rec.lastErrorCode = null;
    rec.lastErrorMessage = null;
  }

  recordFailure(
    providerId: MusicProviderId,
    options: {
      latencyMs: number;
      errorCode: MusicErrorCode;
      errorMessage: string;
      retryAfterSec?: number;
    },
  ): void {
    const rec = this.getOrCreate(providerId);
    const safeLatency = Math.max(0, Math.round(options.latencyMs));
    rec.lastFailureAt = new Date().toISOString();
    rec.lastLatencyMs = safeLatency;
    rec.failureCount += 1;
    rec.consecutiveFailures += 1;
    rec.lastErrorCode = options.errorCode;
    rec.lastErrorMessage = redactSensitiveString(options.errorMessage).slice(0, 240);

    if (options.errorCode === 'RATE_LIMITED') {
      const waitSec = Math.min(Math.max(options.retryAfterSec ?? 60, 5), 3600);
      rec.rateLimitedUntil = new Date(Date.now() + waitSec * 1000).toISOString();
    } else if (
      (options.errorCode === 'TIMEOUT' || options.errorCode === 'NETWORK_ERROR') &&
      rec.consecutiveFailures >= TIMEOUT_COOLDOWN_THRESHOLD
    ) {
      const exponent = Math.min(rec.consecutiveFailures - TIMEOUT_COOLDOWN_THRESHOLD, 3);
      const cooldownMs = Math.min(
        BASE_TIMEOUT_COOLDOWN_MS * 2 ** exponent,
        MAX_TIMEOUT_COOLDOWN_MS,
      );
      rec.unavailableUntil = new Date(Date.now() + cooldownMs).toISOString();
    }
  }

  isRateLimited(providerId: MusicProviderId): boolean {
    const rec = this.records.get(providerId);
    if (!rec?.rateLimitedUntil) return false;
    return Date.parse(rec.rateLimitedUntil) > Date.now();
  }

  isTemporarilyUnavailable(providerId: MusicProviderId): boolean {
    const rec = this.records.get(providerId);
    if (!rec?.unavailableUntil) return false;
    return Date.parse(rec.unavailableUntil) > Date.now();
  }

  getSnapshot(
    providerId: MusicProviderId,
    options: { configured: boolean; enabled: boolean },
  ): ProviderHealthSnapshot {
    const rec = this.records.get(providerId);

    if (!options.configured) {
      return {
        providerId,
        availabilityStatus: 'unconfigured',
        lastSuccessAt: rec?.lastSuccessAt ?? null,
        lastFailureAt: rec?.lastFailureAt ?? null,
        lastLatencyMs: rec?.lastLatencyMs ?? null,
        avgLatencyMs:
          rec && rec.requestCount > 0 ? Math.round(rec.totalLatencyMs / rec.requestCount) : null,
        rateLimitedUntil: rec?.rateLimitedUntil ?? null,
        consecutiveFailures: rec?.consecutiveFailures ?? 0,
        lastErrorCode: rec?.lastErrorCode ?? null,
        lastErrorMessage: rec?.lastErrorMessage ?? null,
      };
    }

    if (!rec) {
      return {
        providerId,
        availabilityStatus: 'unknown',
        lastSuccessAt: null,
        lastFailureAt: null,
        lastLatencyMs: null,
        avgLatencyMs: null,
        rateLimitedUntil: null,
        consecutiveFailures: 0,
        lastErrorCode: null,
        lastErrorMessage: null,
      };
    }

    let availabilityStatus: ProviderAvailabilityHealth = 'unknown';
    const rateLimited =
      Boolean(rec.rateLimitedUntil) && Date.parse(rec.rateLimitedUntil as string) > Date.now();

    if (rateLimited) {
      availabilityStatus = 'rate-limited';
    } else if (rec.consecutiveFailures >= 3) {
      availabilityStatus = 'unavailable';
    } else if (rec.consecutiveFailures > 0) {
      availabilityStatus = 'degraded';
    } else if (rec.lastSuccessAt) {
      availabilityStatus = 'healthy';
    }

    return {
      providerId,
      availabilityStatus,
      lastSuccessAt: rec.lastSuccessAt,
      lastFailureAt: rec.lastFailureAt,
      lastLatencyMs: rec.lastLatencyMs,
      avgLatencyMs:
        rec.requestCount > 0 ? Math.round(rec.totalLatencyMs / rec.requestCount) : null,
      rateLimitedUntil: rateLimited ? rec.rateLimitedUntil : null,
      consecutiveFailures: rec.consecutiveFailures,
      lastErrorCode: rec.lastErrorCode,
      lastErrorMessage: rec.lastErrorMessage,
    };
  }

  reset(providerId?: MusicProviderId): void {
    if (providerId) {
      this.records.delete(providerId);
    } else {
      this.records.clear();
    }
  }
}
