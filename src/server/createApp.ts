import express from 'express';
import {
  fetchAuthorizedLyricsFromLrclib,
  type LyricsLookupResult,
} from '../services/lyrics/LyricsService.ts';
import { serverLogger } from '../services/monitoring/logger.ts';
import { InMemoryRateLimiter } from '../services/monitoring/rateLimiter.ts';
import {
  isOriginAllowed,
  MAX_QUERY_LENGTH,
  parseAllowedOrigins,
  validateSafeEntityParams,
} from '../services/monitoring/serverSecurity.ts';
import { LatestSongsReferenceService } from '../services/music/charts/LatestSongsReferenceService.ts';
import { MusicEngineError } from '../services/music/core/errors.ts';
import type { MusicEngine } from '../services/music/core/MusicEngine.ts';
import { UNAVAILABLE_RESEARCHED_PROVIDERS } from '../services/music/core/ProviderConfig.ts';
import type {
  MusicEntityType,
  MusicProviderId,
  UnifiedSearchSort,
  UnifiedTrack,
} from '../services/music/core/types.ts';
import { createMusicEngine } from '../services/music/createMusicEngine.ts';
import {
  resolveBestNonYouTubePlayableTrack,
  verifyAudioStreamAccessible,
} from '../services/music/core/NonYouTubeSourceResolver.ts';
import { findBestYouTubeEmbedForTrack } from '../services/music/providers/youtube/YouTubePublicDiscovery.ts';
import { validateAuthorizedDirectAudioUrl } from '../services/playback/MediaUrlValidator.ts';

export const APP_VERSION = '1.0.0';

const ALLOWED_PROVIDERS = new Set<MusicProviderId>([
  'archive',
  'audius',
  'openverse',
  'wikimedia',
  'ccmixter',
  'radiobrowser',
  'jamendo',
  'youtube',
  'soundcloud',
  'mock',
]);

const ALLOWED_TYPES = new Set<MusicEntityType>(['track', 'album', 'artist']);

const ALLOWED_SORTS = new Set<UnifiedSearchSort>([
  'relevance',
  'title',
  'duration-asc',
  'duration-desc',
  'newest',
]);

const MIN_LIMIT = 1;
const MAX_LIMIT = 30;
const MIN_PAGE = 1;
const MAX_PAGE = 20;

export interface CreateApiAppOptions {
  readonly engine?: MusicEngine;
  readonly latestSongsService?: LatestSongsReferenceService;
  readonly resolveFullSourceTrack?: typeof findBestYouTubeEmbedForTrack;
  readonly isProduction?: boolean;
  readonly searchRateLimit?: number;
  readonly detailRateLimit?: number;
  readonly allowedOriginsOverride?: ReadonlySet<string>;
}

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseProviderList(raw: unknown): MusicProviderId[] | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const valid: MusicProviderId[] = [];
  for (const item of parsed) {
    if (!ALLOWED_PROVIDERS.has(item as MusicProviderId)) {
      throw new MusicEngineError({
        code: 'INVALID_QUERY',
        message: `Unsupported provider filter "${item}".`,
      });
    }
    if (!valid.includes(item as MusicProviderId)) {
      valid.push(item as MusicProviderId);
    }
  }
  return valid.length > 0 ? valid : null;
}

function parseTypeList(raw: unknown): MusicEntityType[] {
  if (typeof raw !== 'string' || !raw.trim()) {
    return ['track', 'album', 'artist'];
  }
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const valid: MusicEntityType[] = [];
  for (const item of parsed) {
    if (!ALLOWED_TYPES.has(item as MusicEntityType)) {
      throw new MusicEngineError({
        code: 'INVALID_QUERY',
        message: `Unsupported entity type "${item}".`,
      });
    }
    if (!valid.includes(item as MusicEntityType)) {
      valid.push(item as MusicEntityType);
    }
  }
  return valid.length > 0 ? valid : ['track', 'album', 'artist'];
}

function parseSort(raw: unknown): UnifiedSearchSort {
  if (typeof raw !== 'string' || !raw.trim()) return 'relevance';
  const normalized = raw.trim().toLowerCase() as UnifiedSearchSort;
  if (!ALLOWED_SORTS.has(normalized)) {
    throw new MusicEngineError({
      code: 'INVALID_QUERY',
      message: `Unsupported sort option "${normalized}".`,
    });
  }
  return normalized;
}

function sendSafeError(res: express.Response, error: unknown): void {
  if (error instanceof MusicEngineError) {
    const status =
      error.code === 'INVALID_QUERY'
        ? 400
        : error.code === 'PROVIDER_NOT_CONFIGURED'
          ? 503
          : error.code === 'RATE_LIMITED'
            ? 429
            : error.code === 'INVALID_CREDENTIALS'
              ? 502
              : 500;
    res.status(status).json({
      error: {
        code: error.code,
        message: error.message,
      },
    });
    return;
  }

  serverLogger.error('app_error', 'Unhandled discovery API exception', {
    error: error instanceof Error ? error.message : 'Unknown error',
  });

  res.status(500).json({
    error: {
      code: 'UNKNOWN_ERROR',
      message: 'An unexpected error occurred while querying music providers.',
    },
  });
}

function createRateLimitMiddleware(
  limiter: InMemoryRateLimiter,
  routeGroup: string,
): express.RequestHandler {
  return (req, res, next) => {
    const forwardedFor = req.headers['x-forwarded-for'];
    const forwardedIp =
      typeof forwardedFor === 'string'
        ? forwardedFor.split(',')[0]?.trim()
        : Array.isArray(forwardedFor)
          ? forwardedFor[0]?.trim()
          : undefined;
    const clientIp = req.ip || forwardedIp || req.socket?.remoteAddress || 'unknown';
    const decision = limiter.check(`${routeGroup}:${clientIp}`);

    res.setHeader('RateLimit-Limit', String(decision.limit));
    res.setHeader('RateLimit-Remaining', String(decision.remaining));
    res.setHeader('RateLimit-Reset', String(Math.ceil(decision.resetAtMs / 1000)));

    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSec));
      serverLogger.warn('rate_limit', 'Client exceeded API rate limit', {
        routeGroup,
        retryAfterSec: decision.retryAfterSec,
      });
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: `Too many requests. Please wait ${decision.retryAfterSec}s before trying again.`,
        },
      });
      return;
    }

    next();
  };
}

/**
 * Builds the Express application with all `/api/*` security middleware,
 * music discovery endpoints, charts, lyrics, and health checks.
 * Shared identically by standalone Node/Docker (`server.ts`) and Vercel Serverless (`src/server/vercelHandler.ts` -> `api/index.mjs`).
 */
export function createApiApp(options: CreateApiAppOptions = {}): express.Express {
  const app = express();
  const isProd =
    options.isProduction ??
    (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL));

  // Trust single reverse-proxy hop (Vercel Edge, Cloud Run, Render, Fly.io, Nginx)
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  const allowedOrigins =
    options.allowedOriginsOverride ??
    parseAllowedOrigins(process.env.ALLOWED_ORIGINS, process.env.APP_URL, [
      process.env.VERCEL_URL,
      process.env.VERCEL_BRANCH_URL,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
    ]);

  // Baseline security headers for all responses
  // Note: X-Frame-Options is omitted so embedded preview hosts remain functional
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isProd) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains',
      );
    }
    next();
  });

  const engine = options.engine ?? createMusicEngine().engine;
  const latestSongsService =
    options.latestSongsService ?? new LatestSongsReferenceService();

  const searchLimiter = new InMemoryRateLimiter({
    windowMs: 60_000,
    maxRequests:
      options.searchRateLimit ??
      parseBoundedInt(process.env.API_SEARCH_RATE_LIMIT, 60, 10, 600),
  });
  const detailLimiter = new InMemoryRateLimiter({
    windowMs: 60_000,
    maxRequests:
      options.detailRateLimit ??
      parseBoundedInt(process.env.API_DETAIL_RATE_LIMIT, 120, 20, 1000),
  });

  // Strict CORS, Cache-Control, and latency metrics for all /api/* routes
  app.use('/api', (req, res, next) => {
    const startMs = Date.now();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');

    const originHeader = req.headers.origin;
    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0]
        : req.headers.host;

    if (
      !isOriginAllowed({
        originHeader,
        hostHeader: forwardedHost,
        allowedOrigins,
      })
    ) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN_ORIGIN',
          message: 'Cross-origin API access from this origin is not permitted.',
        },
      });
      return;
    }

    if (originHeader) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    res.on('finish', () => {
      serverLogger.recordHttpMetric({
        route: req.path,
        status: res.statusCode,
        durationMs: Date.now() - startMs,
        isSearch: req.path === '/music/search',
      });
    });

    next();
  });

  app.get('/api/health', (_req, res) => {
    const providers = engine.getProviders();
    const health = engine.getProviderHealth();
    const configuredCount = providers.filter(
      (p) => p.enabled && p.id !== 'mock' && p.lifecycleStatus !== 'requires-credentials',
    ).length;
    const degradedCount = health.filter(
      (h) =>
        h.availabilityStatus === 'degraded' ||
        h.availabilityStatus === 'unavailable' ||
        h.availabilityStatus === 'rate-limited',
    ).length;

    res.json({
      status: 'ok',
      service: 'melody-x-api',
      version: APP_VERSION,
      environment: isProd ? 'production' : 'development',
      runtime: process.env.VERCEL ? 'vercel-serverless' : 'node-server',
      uptimeSec: Math.round(process.uptime()),
      providers: {
        total: providers.length,
        configuredReal: configuredCount,
        degradedOrDown: degradedCount,
      },
      metrics: serverLogger.getMetrics(),
    });
  });

  app.get('/api/music/providers', (_req, res) => {
    res.json({
      providers: engine.getProviders(),
      unavailableProviders: UNAVAILABLE_RESEARCHED_PROVIDERS,
    });
  });

  app.get('/api/music/providers/health', (_req, res) => {
    res.json({
      checkedAt: new Date().toISOString(),
      health: engine.getProviderHealth(),
    });
  });

  app.get(
    '/api/music/latest',
    createRateLimitMiddleware(detailLimiter, 'latest'),
    async (req, res) => {
      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded && !res.headersSent) {
          abortController.abort();
        }
      });

      try {
        const bypassCache = req.query.refresh === 'true';
        const payload = await latestSongsService.getLatestSongs({
          bypassCache,
          signal: abortController.signal,
        });
        res.json(payload);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/music/search',
    createRateLimitMiddleware(searchLimiter, 'search'),
    async (req, res) => {
      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded && !res.headersSent) {
          abortController.abort();
        }
      });

      try {
        const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        if (rawQuery.length > MAX_QUERY_LENGTH) {
          throw new MusicEngineError({
            code: 'INVALID_QUERY',
            message: `Search query must be ${MAX_QUERY_LENGTH} characters or fewer.`,
          });
        }

        const providers = parseProviderList(req.query.providers);
        const types = parseTypeList(req.query.types);
        const sort = parseSort(req.query.sort);
        const limit = parseBoundedInt(req.query.limit, 12, MIN_LIMIT, MAX_LIMIT);
        const page = parseBoundedInt(req.query.page, 1, MIN_PAGE, MAX_PAGE);
        const includeMockFallback = req.query.includeMockFallback === 'true';

        const result = await engine.search({
          query: rawQuery,
          types,
          providers: providers ?? undefined,
          sort,
          limit,
          page,
          includeMockFallback,
          signal: abortController.signal,
        });

        if (!result.fromCache) {
          const hardFailures = result.providerStatuses.filter(
            (p) => p.status === 'error' || p.status === 'timeout',
          );
          const hasSuccessfulProvider = result.providerStatuses.some(
            (p) => p.status === 'success' || p.status === 'partial',
          );

          if (hardFailures.length > 0) {
            const payload = {
              failedProviders: hardFailures.map((p) => ({
                providerId: p.providerId,
                status: p.status,
                durationMs: p.durationMs,
              })),
              fromCache: false,
            };
            if (hasSuccessfulProvider) {
              serverLogger.info(
                'provider_failure',
                'Partial provider failure during search',
                payload,
              );
            } else {
              serverLogger.warn(
                'provider_failure',
                'All queried providers failed during search',
                payload,
              );
            }
          }

          const freshRateLimits = result.providerStatuses.filter(
            (p) => p.status === 'rate-limited' && p.durationMs > 0,
          );
          if (freshRateLimits.length > 0) {
            serverLogger.info(
              'search',
              'Upstream provider rate-limited; cooldown active',
              {
                rateLimitedProviders: freshRateLimits.map((p) => ({
                  providerId: p.providerId,
                  durationMs: p.durationMs,
                })),
              },
            );
          }
        }

        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/music/track/:providerId/:id',
    createRateLimitMiddleware(detailLimiter, 'detail'),
    async (req, res) => {
      try {
        const { providerId, entityId } = validateSafeEntityParams(
          req.params.providerId,
          req.params.id,
          ALLOWED_PROVIDERS,
        );
        const result = await engine.getTrack(providerId, entityId);
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/music/album/:providerId/:id',
    createRateLimitMiddleware(detailLimiter, 'detail'),
    async (req, res) => {
      try {
        const { providerId, entityId } = validateSafeEntityParams(
          req.params.providerId,
          req.params.id,
          ALLOWED_PROVIDERS,
        );
        const result = await engine.getAlbum(providerId, entityId);
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/music/artist/:providerId/:id',
    createRateLimitMiddleware(detailLimiter, 'detail'),
    async (req, res) => {
      try {
        const { providerId, entityId } = validateSafeEntityParams(
          req.params.providerId,
          req.params.id,
          ALLOWED_PROVIDERS,
        );
        const result = await engine.getArtist(providerId, entityId);
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  const fullSourceCache = new Map<
    string,
    { expiresAt: number; track: UnifiedTrack | null }
  >();
  const FULL_SOURCE_CACHE_TTL_MS = 10 * 60_000;
  const MAX_FULL_SOURCE_CACHE_SIZE = 200;

  app.get(
    '/api/music/full-source',
    createRateLimitMiddleware(detailLimiter, 'full-source'),
    async (req, res) => {
      const title =
        typeof req.query.title === 'string' ? req.query.title.trim().slice(0, 140) : '';
      const artist =
        typeof req.query.artist === 'string' ? req.query.artist.trim().slice(0, 140) : '';
      const durationRaw =
        typeof req.query.duration === 'string' ? Number.parseInt(req.query.duration, 10) : 0;
      const durationSec =
        Number.isFinite(durationRaw) && durationRaw > 0 && durationRaw < 14_400
          ? durationRaw
          : undefined;
      const rawMode =
        typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'auto';
      const mode: 'non-youtube' | 'youtube-fallback' | 'auto' =
        rawMode === 'non-youtube'
          ? 'non-youtube'
          : rawMode === 'youtube-fallback'
            ? 'youtube-fallback'
            : 'auto';
      const fullLengthOnly = req.query.fullLengthOnly === 'true';
      const excludeProviders =
        typeof req.query.exclude === 'string'
          ? req.query.exclude
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean)
              .slice(0, 15)
          : [];

      if (!title || !artist) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Both "title" and "artist" query parameters are required.',
          },
        });
        return;
      }

      const excludeKey = [...excludeProviders].sort().join(',');
      const cacheKey = `${mode}::${fullLengthOnly ? 'full' : 'any'}::${excludeKey}::${title.toLowerCase()}::${artist.toLowerCase()}`;
      const cached = fullSourceCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({
          track: cached.track,
          fromCache: true,
          sourceStage:
            cached.track?.providerId === 'youtube'
              ? 'youtube-fallback'
              : cached.track
                ? 'non-youtube'
                : 'none',
        });
        return;
      }

      try {
        const timeoutMs = process.env.VERCEL ? 4500 : 6000;
        const signal = AbortSignal.timeout(timeoutMs);
        let track: UnifiedTrack | null = null;

        if (mode === 'youtube-fallback') {
          const resolveYtFn = options.resolveFullSourceTrack ?? findBestYouTubeEmbedForTrack;
          track = await resolveYtFn({
            title,
            artist,
            durationSec,
            signal,
          });
        } else if (mode === 'non-youtube') {
          track = await resolveBestNonYouTubePlayableTrack({
            engine,
            title,
            artist,
            durationSec,
            excludeProviders,
            preferFullLengthOnly: fullLengthOnly,
            signal,
          });
        } else if (options.resolveFullSourceTrack) {
          track = await options.resolveFullSourceTrack({
            title,
            artist,
            durationSec,
            signal,
          });
        } else {
          // Default auto mode: search & verify ALL non-YouTube providers first,
          // and only use YouTube as final fallback if none can supply playable audio.
          track = await resolveBestNonYouTubePlayableTrack({
            engine,
            title,
            artist,
            durationSec,
            excludeProviders,
            preferFullLengthOnly: fullLengthOnly,
            signal,
          });
          if (!track) {
            track = await findBestYouTubeEmbedForTrack({
              title,
              artist,
              durationSec,
              signal,
            });
          }
        }

        if (fullSourceCache.size >= MAX_FULL_SOURCE_CACHE_SIZE) {
          const oldest = fullSourceCache.keys().next().value;
          if (oldest) fullSourceCache.delete(oldest);
        }
        fullSourceCache.set(cacheKey, {
          expiresAt: Date.now() + FULL_SOURCE_CACHE_TTL_MS,
          track,
        });

        res.json({
          track,
          fromCache: false,
          sourceStage:
            track?.providerId === 'youtube'
              ? 'youtube-fallback'
              : track
                ? 'non-youtube'
                : 'none',
        });
      } catch {
        res.json({ track: null, fromCache: false, sourceStage: 'none' });
      }
    },
  );

  app.get(
    '/api/music/verify-source',
    createRateLimitMiddleware(detailLimiter, 'verify-source'),
    async (req, res) => {
      const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const provider =
        typeof req.query.provider === 'string' ? req.query.provider.trim().toLowerCase() : '';

      if (!url || !provider) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Both "url" and "provider" query parameters are required.',
          },
        });
        return;
      }

      try {
        const result = await verifyAudioStreamAccessible({
          url,
          providerId: provider,
          signal: AbortSignal.timeout(process.env.VERCEL ? 2500 : 3000),
        });
        res.json(result);
      } catch {
        res.json({
          playable: false,
          normalizedUrl: null,
          reason: 'Unable to verify audio source accessibility.',
        });
      }
    },
  );

  const lyricsCache = new Map<string, { expiresAt: number; payload: LyricsLookupResult }>();
  const LYRICS_CACHE_TTL_MS = 10 * 60_000;
  const MAX_LYRICS_CACHE_SIZE = 200;

  app.get(
    '/api/lyrics',
    createRateLimitMiddleware(detailLimiter, 'lyrics'),
    async (req, res) => {
      const title =
        typeof req.query.title === 'string' ? req.query.title.trim().slice(0, 140) : '';
      const artist =
        typeof req.query.artist === 'string' ? req.query.artist.trim().slice(0, 140) : '';
      const album =
        typeof req.query.album === 'string' ? req.query.album.trim().slice(0, 140) : '';
      const durationRaw =
        typeof req.query.duration === 'string' ? Number.parseInt(req.query.duration, 10) : 0;
      const durationSec =
        Number.isFinite(durationRaw) && durationRaw > 0 && durationRaw < 14_400
          ? durationRaw
          : undefined;

      if (!title || !artist) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Both "title" and "artist" query parameters are required for lyrics lookup.',
          },
        });
        return;
      }

      const cacheKey = `${title.toLowerCase()}::${artist.toLowerCase()}::${album.toLowerCase()}`;
      const cached = lyricsCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json(cached.payload);
        return;
      }

      try {
        const payload = await fetchAuthorizedLyricsFromLrclib({
          title,
          artist,
          album: album || undefined,
          durationSec,
        });

        if (lyricsCache.size >= MAX_LYRICS_CACHE_SIZE) {
          const oldestKey = lyricsCache.keys().next().value;
          if (oldestKey) lyricsCache.delete(oldestKey);
        }
        lyricsCache.set(cacheKey, {
          expiresAt: Date.now() + LYRICS_CACHE_TTL_MS,
          payload,
        });

        res.json(payload);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  // Authorized open-license offline audio fetch (strict allowlisted hosts only — blocks YouTube/SoundCloud/private IPs)
  const ALLOWED_OFFLINE_PROVIDERS = new Set([
    'internet-archive',
    'jamendo',
    'audius',
    'openverse',
    'wikimedia',
    'ccmixter',
  ]);
  const MAX_OFFLINE_BYTES = 25 * 1024 * 1024; // 25 MB safety limit per track

  app.get(
    '/api/music/offline-stream',
    createRateLimitMiddleware(detailLimiter, 'offline'),
    async (req, res) => {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const rawProvider =
        typeof req.query.provider === 'string' ? req.query.provider.trim().toLowerCase() : '';

      if (!rawUrl || !ALLOWED_OFFLINE_PROVIDERS.has(rawProvider)) {
        res.status(400).json({
          error: {
            code: 'OFFLINE_NOT_PERMITTED',
            message:
              'Offline download proxy only accepts allowlisted open-license direct audio providers.',
          },
        });
        return;
      }

      const validatedUrl = validateAuthorizedDirectAudioUrl(
        rawUrl,
        rawProvider as
          | 'internet-archive'
          | 'jamendo'
          | 'audius'
          | 'openverse'
          | 'wikimedia'
          | 'ccmixter',
      );
      if (!validatedUrl) {
        res.status(403).json({
          error: {
            code: 'OFFLINE_URL_REJECTED',
            message: 'The requested audio URL is not on the authorized host allowlist.',
          },
        });
        return;
      }

      try {
        const upstream = await fetch(validatedUrl, {
          headers: {
            'User-Agent': 'MelodyX/1.0 (Authorized Open-License Offline Cache)',
          },
          signal: AbortSignal.timeout(process.env.VERCEL ? 8_000 : 25_000),
        });

        if (!upstream.ok) {
          res.status(502).json({
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: `Provider returned HTTP ${upstream.status} while fetching authorized audio.`,
            },
          });
          return;
        }

        const contentType = upstream.headers.get('content-type') || '';
        if (
          !contentType.toLowerCase().startsWith('audio/') &&
          !contentType.toLowerCase().includes('octet-stream') &&
          !contentType.toLowerCase().includes('ogg')
        ) {
          res.status(415).json({
            error: {
              code: 'UNSUPPORTED_MEDIA_TYPE',
              message: 'Upstream resource did not return a valid audio content type.',
            },
          });
          return;
        }

        const declaredLength = Number(upstream.headers.get('content-length') || '0');
        if (declaredLength > MAX_OFFLINE_BYTES) {
          res.status(413).json({
            error: {
              code: 'FILE_TOO_LARGE',
              message: 'Audio file exceeds the 25 MB browser offline storage limit.',
            },
          });
          return;
        }

        const buffer = Buffer.from(await upstream.arrayBuffer());
        if (buffer.byteLength > MAX_OFFLINE_BYTES) {
          res.status(413).json({
            error: {
              code: 'FILE_TOO_LARGE',
              message: 'Audio file exceeds the 25 MB browser offline storage limit.',
            },
          });
          return;
        }

        res.setHeader('Content-Type', contentType || 'audio/mpeg');
        res.setHeader('Content-Length', String(buffer.byteLength));
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.send(buffer);
      } catch {
        res.status(502).json({
          error: {
            code: 'OFFLINE_FETCH_FAILED',
            message: 'Failed to retrieve authorized audio stream for offline caching.',
          },
        });
      }
    },
  );

  // Return JSON 404 for unknown /api/* routes instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Requested API endpoint does not exist.',
      },
    });
  });

  return app;
}
