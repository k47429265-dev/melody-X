import { MusicEngineError } from '../music/core/errors.ts';
import type { MusicProviderId } from '../music/core/types.ts';

export const MAX_QUERY_LENGTH = 120;
export const MAX_ENTITY_ID_LENGTH = 160;

// Reject ASCII control characters, path traversal segments, and slashes in entity IDs
const UNSAFE_ENTITY_ID_PATTERN = /[\u0000-\u001F\u007F\\]|(^|\/)\.\.(\/|$)/;

/**
 * Normalizes a host or URL string (such as Vercel's VERCEL_URL which omits protocol)
 * into an HTTPS/HTTP origin string when valid.
 */
export function normalizeOriginCandidate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') return null;

  const candidate =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Ignore malformed origin/host strings
  }
  return null;
}

/**
 * Parses a comma-separated ALLOWED_ORIGINS env var into normalized origin strings.
 * Also accepts explicit APP_URL and optional Vercel host env vars (e.g. VERCEL_URL).
 * Ignores wildcard '*' entries to prevent accidental open CORS on API endpoints.
 */
export function parseAllowedOrigins(
  rawOrigins: string | undefined,
  appUrl?: string,
  extraHosts?: readonly (string | undefined)[],
): ReadonlySet<string> {
  const allowed = new Set<string>();

  const candidates = [
    ...(rawOrigins ? rawOrigins.split(',') : []),
    ...(appUrl ? [appUrl] : []),
  ];

  for (const item of candidates) {
    const trimmed = item.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin values
    }
  }

  for (const host of extraHosts ?? []) {
    const normalized = normalizeOriginCandidate(host);
    if (normalized) {
      allowed.add(normalized);
    }
  }

  return allowed;
}

function normalizeHostForComparison(host: string): string {
  const first = host.split(',')[0]?.trim().toLowerCase() ?? '';
  return first.replace(/:(?:80|443)$/, '');
}

/**
 * Determines whether a request's Origin header is permitted to access /api/* routes.
 * - Requests with no Origin header (same-origin navigation, mobile native HTTP clients, curl) are allowed.
 * - Same-origin requests (matching Host / X-Forwarded-Host) are always allowed.
 * - Cross-origin requests are allowed only if listed explicitly in `allowedOrigins`.
 */
export function isOriginAllowed(params: {
  originHeader: string | undefined;
  hostHeader: string | undefined;
  allowedOrigins: ReadonlySet<string>;
}): boolean {
  const { originHeader, hostHeader, allowedOrigins } = params;
  if (!originHeader) return true;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
    return false;
  }

  if (hostHeader) {
    const normalizedOriginHost = normalizeHostForComparison(parsedOrigin.host);
    const normalizedRequestHost = normalizeHostForComparison(hostHeader);
    if (normalizedOriginHost && normalizedOriginHost === normalizedRequestHost) {
      return true;
    }
  }

  return allowedOrigins.has(parsedOrigin.origin);
}

/**
 * Validates provider + entity ID route parameters against an explicit allowlist,
 * length bounds, control characters, and traversal sequences.
 */
export function validateSafeEntityParams(
  providerRaw: string,
  entityIdRaw: string,
  allowedProviders: ReadonlySet<MusicProviderId>,
): { providerId: MusicProviderId; entityId: string } {
  const providerId = providerRaw.trim().toLowerCase() as MusicProviderId;
  if (!allowedProviders.has(providerId)) {
    throw new MusicEngineError({
      code: 'INVALID_QUERY',
      message: 'Requested music provider is not recognized.',
    });
  }

  const entityId = entityIdRaw.trim();
  if (
    !entityId ||
    entityId.length > MAX_ENTITY_ID_LENGTH ||
    UNSAFE_ENTITY_ID_PATTERN.test(entityId)
  ) {
    throw new MusicEngineError({
      code: 'INVALID_QUERY',
      message: 'Requested entity identifier is invalid.',
    });
  }

  return { providerId, entityId };
}
