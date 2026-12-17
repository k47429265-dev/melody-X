export type LogLevel = 'info' | 'warn' | 'error';

export type LogCategory =
  | 'http_request'
  | 'search'
  | 'provider_failure'
  | 'playback_error'
  | 'auth_error'
  | 'app_error'
  | 'rate_limit'
  | 'system';

export interface StructuredLogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly category: LogCategory;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

export interface OperationalMetricsSnapshot {
  readonly startedAt: string;
  readonly totalRequests: number;
  readonly searchRequests: number;
  readonly rateLimitedRequests: number;
  readonly errorCount: number;
  readonly providerFailureCount: number;
  readonly avgLatencyMs: number | null;
  readonly p95LatencyMs: number | null;
}

const SENSITIVE_KEY_PATTERN =
  /(pass(word|phrase)?|secret|token|authorization|cookie|api[-_]?key|client[-_]?secret|service[-_]?role|private[-_]?key|jwt|session|email|credential|bearer)/i;

const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsb_secret_[A-Za-z0-9_-]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bsk-[A-Za-z0-9]{16,}/g,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
];

const MAX_STRING_LEN = 300;
const MAX_DEPTH = 4;
const MAX_LATENCY_SAMPLES = 200;

export function redactSensitiveString(input: string): string {
  let clean = input.replace(/[\r\n\t]+/g, ' ').trim();
  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED]');
  }
  if (clean.length > MAX_STRING_LEN) {
    clean = `${clean.slice(0, MAX_STRING_LEN)}…`;
  }
  return clean;
}

export function sanitizeLogPayload(
  value: unknown,
  depth = 0,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveString(value.message),
    };
  }

  if (depth >= MAX_DEPTH) {
    return '[TRUNCATED]';
  }

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogPayload(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeLogPayload(val, depth + 1);
      }
    }
    return out;
  }

  return String(value);
}

export class StructuredLogger {
  private readonly startedAt = new Date().toISOString();
  private readonly sink: (entry: StructuredLogEntry) => void;
  private readonly latencies: number[] = [];

  private totalRequests = 0;
  private searchRequests = 0;
  private rateLimitedRequests = 0;
  private errorCount = 0;
  private providerFailureCount = 0;

  constructor(options?: {
    sink?: (entry: StructuredLogEntry) => void;
    silent?: boolean;
  }) {
    if (options?.sink) {
      this.sink = options.sink;
    } else if (options?.silent) {
      this.sink = () => {};
    } else {
      this.sink = (entry) => {
        const line = JSON.stringify(entry);
        if (entry.level === 'error') {
          console.error(line);
        } else if (entry.level === 'warn') {
          console.warn(line);
        } else {
          console.log(line);
        }
      };
    }
  }

  log(
    level: LogLevel,
    category: LogCategory,
    message: string,
    data?: Record<string, unknown>,
  ): StructuredLogEntry {
    if (level === 'error') {
      this.errorCount += 1;
    }
    if (category === 'provider_failure') {
      this.providerFailureCount += 1;
    }
    if (category === 'rate_limit') {
      this.rateLimitedRequests += 1;
    }

    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      category,
      message: redactSensitiveString(message),
      ...(data
        ? { data: sanitizeLogPayload(data) as Record<string, unknown> }
        : {}),
    };

    this.sink(entry);
    return entry;
  }

  info(category: LogCategory, message: string, data?: Record<string, unknown>) {
    return this.log('info', category, message, data);
  }

  warn(category: LogCategory, message: string, data?: Record<string, unknown>) {
    return this.log('warn', category, message, data);
  }

  error(category: LogCategory, message: string, data?: Record<string, unknown>) {
    return this.log('error', category, message, data);
  }

  recordHttpMetric(params: {
    route: string;
    status: number;
    durationMs: number;
    isSearch?: boolean;
  }): void {
    this.totalRequests += 1;
    if (params.isSearch) {
      this.searchRequests += 1;
    }
    const cleanDuration = Math.max(0, Math.round(params.durationMs));
    this.latencies.push(cleanDuration);
    if (this.latencies.length > MAX_LATENCY_SAMPLES) {
      this.latencies.shift();
    }

    if (params.status >= 500) {
      this.error('http_request', 'API request failed', {
        route: params.route,
        status: params.status,
        durationMs: cleanDuration,
      });
    } else if (params.status === 429) {
      this.warn('rate_limit', 'API request rate-limited', {
        route: params.route,
        status: params.status,
        durationMs: cleanDuration,
      });
    }
  }

  getMetrics(): OperationalMetricsSnapshot {
    if (this.latencies.length === 0) {
      return {
        startedAt: this.startedAt,
        totalRequests: this.totalRequests,
        searchRequests: this.searchRequests,
        rateLimitedRequests: this.rateLimitedRequests,
        errorCount: this.errorCount,
        providerFailureCount: this.providerFailureCount,
        avgLatencyMs: null,
        p95LatencyMs: null,
      };
    }

    const sum = this.latencies.reduce((acc, n) => acc + n, 0);
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const p95Idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(sorted.length * 0.95) - 1),
    );

    return {
      startedAt: this.startedAt,
      totalRequests: this.totalRequests,
      searchRequests: this.searchRequests,
      rateLimitedRequests: this.rateLimitedRequests,
      errorCount: this.errorCount,
      providerFailureCount: this.providerFailureCount,
      avgLatencyMs: Math.round(sum / this.latencies.length),
      p95LatencyMs: sorted[p95Idx],
    };
  }
}

export const serverLogger = new StructuredLogger();
