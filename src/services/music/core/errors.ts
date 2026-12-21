import type { MusicErrorCode, MusicProviderId } from './types.ts';

export class MusicEngineError extends Error {
  public readonly code: MusicErrorCode;
  public readonly providerId?: MusicProviderId;
  public readonly retryable: boolean;
  public readonly httpStatus?: number;
  public readonly retryAfterSec?: number;

  constructor(options: {
    code: MusicErrorCode;
    message: string;
    providerId?: MusicProviderId;
    retryable?: boolean;
    httpStatus?: number;
    retryAfterSec?: number;
  }) {
    super(options.message);
    this.name = 'MusicEngineError';
    this.code = options.code;
    this.providerId = options.providerId;
    this.retryable = options.retryable ?? false;
    this.httpStatus = options.httpStatus;
    this.retryAfterSec = options.retryAfterSec;
  }
}

export function parseRetryAfterSeconds(headerValue: string | null | undefined): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 3600) : undefined;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
    return diffSec > 0 ? Math.min(diffSec, 3600) : undefined;
  }
  return undefined;
}

export function classifyHttpStatus(
  status: number,
  providerId: MusicProviderId,
  displayName: string,
  retryAfterHeader?: string | null,
): MusicEngineError {
  if (status === 401 || status === 403) {
    return new MusicEngineError({
      code: 'INVALID_CREDENTIALS',
      message: `${displayName} rejected the configured API credentials or access policy.`,
      providerId,
      retryable: false,
      httpStatus: status,
    });
  }
  if (status === 429) {
    const retryAfterSec = parseRetryAfterSeconds(retryAfterHeader);
    const waitHint = retryAfterSec ? ` Try again in ~${retryAfterSec}s.` : ' Please retry in a moment.';
    return new MusicEngineError({
      code: 'RATE_LIMITED',
      message: `${displayName} rate limit reached.${waitHint}`,
      providerId,
      retryable: true,
      httpStatus: status,
      retryAfterSec,
    });
  }
  if (status === 503 || status === 502 || status === 504) {
    return new MusicEngineError({
      code: 'PROVIDER_MAINTENANCE',
      message: `${displayName} is temporarily unavailable or under maintenance.`,
      providerId,
      retryable: true,
      httpStatus: status,
    });
  }
  if (status >= 500) {
    return new MusicEngineError({
      code: 'PROVIDER_MAINTENANCE',
      message: `${displayName} encountered a temporary upstream service error.`,
      providerId,
      retryable: true,
      httpStatus: status,
    });
  }
  return new MusicEngineError({
    code: 'NETWORK_ERROR',
    message: `${displayName} returned an unexpected response (${status}).`,
    providerId,
    retryable: false,
    httpStatus: status,
  });
}

/**
 * Converts any unknown runtime error into a safe, human-readable MusicEngineError
 * without leaking API keys, raw headers, or stack traces.
 */
export function toSafeMusicError(
  error: unknown,
  providerId: MusicProviderId,
  displayName: string,
): MusicEngineError {
  if (error instanceof MusicEngineError) {
    return error;
  }

  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      const lowerMsg = error.message.toLowerCase();
      const isTimeout = lowerMsg.includes('timeout') || lowerMsg.includes('timed out');
      return new MusicEngineError({
        code: isTimeout ? 'TIMEOUT' : 'CANCELLED',
        message: isTimeout
          ? `${displayName} took too long to respond.`
          : `${displayName} search was cancelled.`,
        providerId,
        retryable: isTimeout,
      });
    }

    if (error.name === 'SyntaxError') {
      return new MusicEngineError({
        code: 'MALFORMED_RESPONSE',
        message: `${displayName} returned an unreadable response payload.`,
        providerId,
        retryable: false,
      });
    }

    return new MusicEngineError({
      code: 'NETWORK_ERROR',
      message: `Unable to reach ${displayName}. Check network connectivity or retry later.`,
      providerId,
      retryable: true,
    });
  }

  return new MusicEngineError({
    code: 'UNKNOWN_ERROR',
    message: `${displayName} failed to complete the request.`,
    providerId,
    retryable: true,
  });
}
