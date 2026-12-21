import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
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
import {
  loadServerProviderSettings,
  UNAVAILABLE_RESEARCHED_PROVIDERS,
} from '../services/music/core/ProviderConfig.ts';
import type {
  MusicEntityType,
  MusicProviderId,
  UnifiedSearchSort,
  UnifiedTrack,
} from '../services/music/core/types.ts';
import { createMusicEngine } from '../services/music/createMusicEngine.ts';
import {
  fetchWithSafeRedirects,
  resolveBestNonYouTubePlayableTrack,
  verifyAudioStreamAccessible,
} from '../services/music/core/NonYouTubeSourceResolver.ts';
import { SpotifyProvider } from '../services/music/providers/spotify/SpotifyProvider.ts';
import { findBestYouTubeEmbedForTrack } from '../services/music/providers/youtube/YouTubePublicDiscovery.ts';
import {
  isValidSpotifyBase62Id,
  validateAuthorizedDirectAudioUrl,
} from '../services/playback/MediaUrlValidator.ts';
import {
  matchImportedTrack,
  type ImportTrackInput,
} from '../services/import/TrackMatchingEngine.ts';
import {
  fetchUserYouTubePlaylistsPage,
  fetchYouTubePlaylistItemsPage,
  isValidYouTubePlaylistId,
} from '../services/music/providers/youtube/YouTubePlaylistClient.ts';
import {
  buildGoogleAuthorizeUrl,
  consumeGoogleOAuthStateEntry,
  createGoogleOAuthState,
  deleteGoogleSession,
  exchangeGoogleCodeForSession,
  getGoogleRedirectUri,
  getGoogleSessionCookieOptions,
  getGoogleStateCookieOptions,
  getValidGoogleSession,
  GOOGLE_SESSION_COOKIE_NAME,
  GOOGLE_SESSION_TTL_MS,
  GOOGLE_STATE_COOKIE_NAME,
  renderGoogleOAuthCallbackHtml,
  revokeGoogleToken,
  decryptGoogleRefreshToken,
} from './googleOAuth.ts';
import {
  buildSpotifyAuthorizeUrl,
  consumeOAuthStateEntry,
  createOAuthState,
  deleteSpotifySession,
  exchangeSpotifyCodeForSession,
  extractSpotifyPlaylistId,
  getSessionCookieOptions,
  getSpotifyRedirectUri,
  getStateCookieOptions,
  getValidSpotifySession,
  isAllowedOAuthMutationOrigin,
  renderOAuthCallbackHtml,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  SPOTIFY_PLAYER_PLAY_URL,
  STATE_COOKIE_NAME,
} from './spotifyOAuth.ts';

export const APP_VERSION = '1.0.0';

const ALLOWED_PROVIDERS = new Set<MusicProviderId>([
  'archive',
  'audius',
  'jiosaavn',
  'openverse',
  'wikimedia',
  'ccmixter',
  'radiobrowser',
  'jamendo',
  'spotify',
  'youtube',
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
  readonly spotifyProvider?: SpotifyProvider;
  readonly oauthFetchFn?: typeof fetch;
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
  app.use(cookieParser());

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

  const created = options.engine ? null : createMusicEngine();
  const engine = options.engine ?? created!.engine;
  const serverSettings = loadServerProviderSettings();
  const oauthFetchFn = options.oauthFetchFn ?? fetch;
  const registeredSpotify = created?.registry.get('spotify');
  const spotifyProvider =
    options.spotifyProvider ??
    (registeredSpotify instanceof SpotifyProvider
      ? registeredSpotify
      : new SpotifyProvider({
          clientId: serverSettings.credentials.spotifyClientId,
          clientSecret: serverSettings.credentials.spotifyClientSecret,
          fetchFn: oauthFetchFn,
        }));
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

  // OAuth callback route MUST be registered before /api CORS middleware
  // and handle both /auth/callback and /auth/callback/ with minimal popup HTML
  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, getStateCookieOptions());

    const stateEntry = consumeOAuthStateEntry(state, stateNonce);
    if (oauthError || !code || !stateEntry.valid) {
      res
        .status(400)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            oauthError || 'Invalid or expired Spotify authorization state.',
          ),
        );
      return;
    }

    const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
    const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) {
      res
        .status(500)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            'SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are not configured on the server.',
          ),
        );
      return;
    }

    try {
      const session = await exchangeSpotifyCodeForSession({
        code,
        clientId,
        clientSecret,
        codeVerifier: stateEntry.codeVerifier,
        fetchFn: oauthFetchFn,
      });

      res.cookie(SESSION_COOKIE_NAME, session.sessionId, {
        ...getSessionCookieOptions(),
        maxAge: SESSION_TTL_MS,
      });
      res.status(200).type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      serverLogger.warn('provider_failure', 'Spotify OAuth code exchange failed', {
        error: err instanceof Error ? err.message : 'Unknown error',
      });
      // Avoid 502/503/504 because AI Studio's reverse proxy intercepts those with warmup HTML
      res
        .status(500)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            err instanceof Error ? err.message : 'Spotify token exchange failed.',
          ),
        );
    }
  });

  // Google / YouTube Data API v3 OAuth callback MUST be registered before /api CORS middleware
  app.get(['/auth/google/callback', '/auth/google/callback/'], async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[GOOGLE_STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(GOOGLE_STATE_COOKIE_NAME, getGoogleStateCookieOptions());

    const stateEntry = consumeGoogleOAuthStateEntry(state, stateNonce);
    if (oauthError || !code || !stateEntry.valid) {
      res
        .status(400)
        .type('html')
        .send(
          renderGoogleOAuthCallbackHtml(
            false,
            oauthError || 'Invalid or expired Google authorization state.',
          ),
        );
      return;
    }

    const clientId = process.env['GOOGLE_CLIENT_ID']?.trim();
    const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) {
      res
        .status(500)
        .type('html')
        .send(
          renderGoogleOAuthCallbackHtml(
            false,
            'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the server.',
          ),
        );
      return;
    }

    try {
      const session = await exchangeGoogleCodeForSession({
        code,
        clientId,
        clientSecret,
        codeVerifier: stateEntry.codeVerifier,
        fetchFn: oauthFetchFn,
      });

      res.cookie(GOOGLE_SESSION_COOKIE_NAME, session.sessionId, {
        ...getGoogleSessionCookieOptions(),
        maxAge: GOOGLE_SESSION_TTL_MS,
      });
      res.status(200).type('html').send(renderGoogleOAuthCallbackHtml(true));
    } catch (err) {
      serverLogger.warn('provider_failure', 'Google OAuth code exchange failed', {
        error: err instanceof Error ? err.message : 'Unknown error',
      });
      res
        .status(500)
        .type('html')
        .send(
          renderGoogleOAuthCallbackHtml(
            false,
            err instanceof Error ? err.message : 'Google token exchange failed.',
          ),
        );
    }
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
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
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

  app.get(
    ['/api/auth/url', '/api/auth/spotify/url'],
    createRateLimitMiddleware(detailLimiter, 'spotify-auth'),
    (req, res) => {
      const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
      const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
      if (!clientId || !clientSecret) {
        res.status(503).json({
          error: {
            code: 'PROVIDER_NOT_CONFIGURED',
            message:
              'Spotify OAuth requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Settings > Secrets.',
          },
          callbackUrl: getSpotifyRedirectUri(),
        });
        return;
      }

      const purposeParam =
        typeof req.query.purpose === 'string' &&
        req.query.purpose.trim().toLowerCase() === 'import'
          ? 'import'
          : 'full';

      const { state, nonce, codeChallenge } = createOAuthState();
      res.cookie(STATE_COOKIE_NAME, nonce, {
        ...getStateCookieOptions(),
        maxAge: 10 * 60 * 1000,
      });

      res.json({
        url: buildSpotifyAuthorizeUrl(clientId, state, purposeParam, codeChallenge),
        callbackUrl: getSpotifyRedirectUri(),
      });
    },
  );

  app.get(
    '/api/auth/status',
    createRateLimitMiddleware(detailLimiter, 'spotify-auth'),
    async (req, res) => {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      const configured = Boolean(
        process.env['SPOTIFY_CLIENT_ID']?.trim() &&
          process.env['SPOTIFY_CLIENT_SECRET']?.trim(),
      );

      res.json({
        connected: Boolean(session),
        configured,
        callbackUrl: getSpotifyRedirectUri(),
        scopes: session ? session.scope.split(/\s+/).filter(Boolean) : [],
        user: session ? session.user : null,
      });
    },
  );

  app.post(
    '/api/auth/logout',
    createRateLimitMiddleware(detailLimiter, 'spotify-auth'),
    (req, res) => {
      if (!isAllowedOAuthMutationOrigin(req.headers.origin, allowedOrigins)) {
        res.status(403).json({
          error: {
            code: 'FORBIDDEN_ORIGIN',
            message: 'Origin mismatch on logout request.',
          },
        });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      deleteSpotifySession(sid);
      res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
      res.json({ ok: true });
    },
  );

  app.get(
    '/api/spotify/sdk-token',
    createRateLimitMiddleware(detailLimiter, 'spotify-sdk'),
    async (req, res) => {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Connect your Spotify account to enable Web Playback SDK.',
          },
        });
        return;
      }
      if (!session.user.isPremium) {
        res.status(403).json({
          error: {
            code: 'PREMIUM_REQUIRED',
            message:
              'Spotify Web Playback SDK requires Spotify Premium. Official Spotify Embed will be used instead.',
          },
        });
        return;
      }
      res.json({
        accessToken: session.accessToken,
        expiresAtMs: session.accessTokenExpiresAtMs,
        isPremium: true,
        user: session.user,
      });
    },
  );

  app.post(
    '/api/spotify/play',
    createRateLimitMiddleware(detailLimiter, 'spotify-play'),
    async (req, res) => {
      if (!isAllowedOAuthMutationOrigin(req.headers.origin, allowedOrigins)) {
        res.status(403).json({
          error: {
            code: 'FORBIDDEN_ORIGIN',
            message: 'Origin validation failed for Spotify playback control.',
          },
        });
        return;
      }

      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Connect your Spotify account first.',
          },
        });
        return;
      }

      const body = (req.body ?? {}) as {
        deviceId?: unknown;
        trackUri?: unknown;
        positionMs?: unknown;
      };
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
      const trackUri = typeof body.trackUri === 'string' ? body.trackUri.trim() : '';
      const positionMs =
        typeof body.positionMs === 'number' &&
        Number.isFinite(body.positionMs) &&
        body.positionMs >= 0 &&
        body.positionMs <= 86_400_000
          ? Math.round(body.positionMs)
          : 0;

      if (!/^[a-zA-Z0-9_-]{8,128}$/.test(deviceId)) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Valid Spotify Web Playback deviceId is required.',
          },
        });
        return;
      }

      const uriMatch = /^spotify:track:([a-zA-Z0-9]{15,30})$/.exec(trackUri);
      if (!uriMatch) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Valid Spotify track URI (spotify:track:...) is required.',
          },
        });
        return;
      }

      try {
        const playUrl = `${SPOTIFY_PLAYER_PLAY_URL}?device_id=${encodeURIComponent(deviceId)}`;
        const upstream = await oauthFetchFn(playUrl, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            uris: [trackUri],
            position_ms: positionMs,
          }),
        });

        if (upstream.status === 204 || upstream.ok) {
          res.json({ ok: true });
          return;
        }

        const errPayload = (await upstream.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({
          error: {
            code: 'SPOTIFY_PLAY_FAILED',
            message:
              errPayload?.error?.message ||
              `Spotify player returned HTTP ${upstream.status}.`,
          },
        });
      } catch {
        res.status(500).json({
          error: {
            code: 'SPOTIFY_PLAY_FAILED',
            message: 'Unable to communicate with Spotify playback service.',
          },
        });
      }
    },
  );

  app.get(
    '/api/spotify/features/:id',
    createRateLimitMiddleware(detailLimiter, 'spotify-features'),
    async (req, res) => {
      const trackId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!isValidSpotifyBase62Id(trackId)) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Invalid Spotify Track ID.',
          },
        });
        return;
      }

      try {
        const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
        const session = await getValidSpotifySession(sid, oauthFetchFn);
        const result = await spotifyProvider.getAudioFeatures(trackId, {
          accessToken: session?.accessToken,
        });
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/spotify/playlists',
    createRateLimitMiddleware(detailLimiter, 'spotify-playlists'),
    async (req, res) => {
      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Connect your Spotify account to view your Spotify playlists.',
          },
        });
        return;
      }

      try {
        const fetchAll = req.query.all !== 'false';
        const offset = parseBoundedInt(req.query.offset, 0, 0, 1000);
        const limit = parseBoundedInt(req.query.limit, 50, 1, 50);
        const playlists = await spotifyProvider.getUserPlaylists(
          session.accessToken,
          limit,
          undefined,
          { fetchAll, offset, maxItems: 500 },
        );
        res.json({ playlists, user: session.user, total: playlists.length });
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/spotify/playlists/:id/tracks',
    createRateLimitMiddleware(detailLimiter, 'spotify-playlists'),
    async (req, res) => {
      const rawParam = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      const playlistId = extractSpotifyPlaylistId(rawParam);
      if (!playlistId) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Invalid Spotify Playlist ID or URL.',
          },
        });
        return;
      }

      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Connect your Spotify account to import Spotify playlists.',
          },
        });
        return;
      }

      try {
        const offset = parseBoundedInt(req.query.offset, 0, 0, 5000);
        const limit = parseBoundedInt(req.query.limit, 100, 1, 100);
        const page = await spotifyProvider.getPlaylistTracksPage(playlistId, {
          accessToken: session.accessToken,
          offset,
          limit,
        });
        res.json(page);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/spotify/playlists/:id',
    createRateLimitMiddleware(detailLimiter, 'spotify-playlists'),
    async (req, res) => {
      const rawParam = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      const playlistId = extractSpotifyPlaylistId(rawParam);
      if (!playlistId) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Invalid Spotify Playlist ID or URL.',
          },
        });
        return;
      }

      try {
        const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
        const session = await getValidSpotifySession(sid, oauthFetchFn);
        const playlist = await spotifyProvider.getPlaylist(playlistId, {
          accessToken: session?.accessToken,
        });
        if (!playlist) {
          res.status(404).json({
            error: {
              code: 'NOT_FOUND',
              message: 'Spotify playlist not found.',
            },
          });
          return;
        }
        res.json({ playlist });
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  // Google / YouTube Data API v3 OAuth & Playlist Import routes
  app.get(
    '/api/auth/google/url',
    createRateLimitMiddleware(detailLimiter, 'google-auth'),
    (_req, res) => {
      const clientId = process.env['GOOGLE_CLIENT_ID']?.trim();
      const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim();
      if (!clientId || !clientSecret) {
        res.status(503).json({
          error: {
            code: 'PROVIDER_NOT_CONFIGURED',
            message:
              'Google YouTube import requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server.',
          },
          callbackUrl: getGoogleRedirectUri(),
        });
        return;
      }

      const { state, nonce, codeChallenge } = createGoogleOAuthState();
      res.cookie(GOOGLE_STATE_COOKIE_NAME, nonce, {
        ...getGoogleStateCookieOptions(),
        maxAge: 10 * 60 * 1000,
      });

      res.json({
        url: buildGoogleAuthorizeUrl(clientId, state, codeChallenge),
        callbackUrl: getGoogleRedirectUri(),
      });
    },
  );

  app.get(
    '/api/auth/google/status',
    createRateLimitMiddleware(detailLimiter, 'google-auth'),
    async (req, res) => {
      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      const configured = Boolean(
        process.env['GOOGLE_CLIENT_ID']?.trim() &&
          process.env['GOOGLE_CLIENT_SECRET']?.trim(),
      );

      res.json({
        connected: Boolean(session),
        configured,
        callbackUrl: getGoogleRedirectUri(),
        scopes: session ? session.scope.split(/\s+/).filter(Boolean) : [],
        user: session ? session.user : null,
      });
    },
  );

  app.post(
    '/api/auth/google/logout',
    createRateLimitMiddleware(detailLimiter, 'google-auth'),
    async (req, res) => {
      if (!isAllowedOAuthMutationOrigin(req.headers.origin, allowedOrigins)) {
        res.status(403).json({
          error: {
            code: 'FORBIDDEN_ORIGIN',
            message: 'Origin mismatch on Google logout request.',
          },
        });
        return;
      }
      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      if (session) {
        await revokeGoogleToken(
          decryptGoogleRefreshToken(session) ?? session.accessToken,
          oauthFetchFn,
        );
      }
      deleteGoogleSession(sid);
      res.clearCookie(GOOGLE_SESSION_COOKIE_NAME, getGoogleSessionCookieOptions());
      res.json({ ok: true });
    },
  );

  app.get(
    '/api/youtube/playlists',
    createRateLimitMiddleware(detailLimiter, 'youtube-playlists'),
    async (req, res) => {
      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Connect your Google account to view your YouTube playlists.',
          },
        });
        return;
      }

      try {
        const pageToken =
          typeof req.query.pageToken === 'string' && req.query.pageToken.trim()
            ? req.query.pageToken.trim().slice(0, 200)
            : undefined;
        const maxResults = parseBoundedInt(req.query.maxResults, 50, 1, 50);
        const page = await fetchUserYouTubePlaylistsPage({
          accessToken: session.accessToken,
          pageToken,
          maxResults,
          fetchFn: oauthFetchFn,
        });
        res.json({ ...page, user: session.user });
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/youtube/playlists/:id/items',
    createRateLimitMiddleware(detailLimiter, 'youtube-playlists'),
    async (req, res) => {
      const playlistId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!isValidYouTubePlaylistId(playlistId)) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Invalid YouTube Playlist ID.',
          },
        });
        return;
      }

      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME] as string | undefined;
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: 'UNAUTHORIZED',
            message: 'Connect your Google account to import YouTube playlists.',
          },
        });
        return;
      }

      try {
        const pageToken =
          typeof req.query.pageToken === 'string' && req.query.pageToken.trim()
            ? req.query.pageToken.trim().slice(0, 200)
            : undefined;
        const maxResults = parseBoundedInt(req.query.maxResults, 50, 1, 50);
        const page = await fetchYouTubePlaylistItemsPage({
          accessToken: session.accessToken,
          playlistId,
          pageToken,
          maxResults,
          fetchFn: oauthFetchFn,
        });
        res.json(page);
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  // Small-batch track matching endpoint (max 6 tracks/request so Vercel 10s limit is respected)
  app.post(
    '/api/import/match',
    createRateLimitMiddleware(searchLimiter, 'import-match'),
    async (req, res) => {
      const body = (req.body ?? {}) as {
        tracks?: unknown;
        allowYouTubeFallback?: unknown;
      };
      if (!Array.isArray(body.tracks) || body.tracks.length === 0) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Provide a non-empty "tracks" array to match.',
          },
        });
        return;
      }

      if (body.tracks.length > 6) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Maximum 6 tracks may be matched per request batch.',
          },
        });
        return;
      }

      const sanitizedInputs: ImportTrackInput[] = [];
      for (const raw of body.tracks) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const source = item.source === 'youtube' ? 'youtube' : 'spotify';
        const sourceTrackId =
          typeof item.sourceTrackId === 'string'
            ? item.sourceTrackId.trim().slice(0, 180)
            : '';
        const title =
          typeof item.title === 'string' ? item.title.trim().slice(0, 200) : '';
        const artist =
          typeof item.artist === 'string' ? item.artist.trim().slice(0, 200) : '';
        const position =
          typeof item.position === 'number' &&
          Number.isFinite(item.position) &&
          item.position >= 0
            ? Math.floor(item.position)
            : sanitizedInputs.length;
        const album =
          typeof item.album === 'string' && item.album.trim()
            ? item.album.trim().slice(0, 200)
            : null;
        const durationSec =
          typeof item.durationSec === 'number' &&
          Number.isFinite(item.durationSec) &&
          item.durationSec > 0 &&
          item.durationSec < 86_400
            ? Math.round(item.durationSec)
            : null;
        const isrc =
          typeof item.isrc === 'string' && item.isrc.trim()
            ? item.isrc.trim().slice(0, 20)
            : null;
        const artworkUrl =
          typeof item.artworkUrl === 'string' &&
          item.artworkUrl.trim().startsWith('https://')
            ? item.artworkUrl.trim().slice(0, 2048)
            : null;

        if (!sourceTrackId || !title) continue;
        sanitizedInputs.push({
          source,
          sourceTrackId,
          position,
          title,
          artist,
          album,
          durationSec,
          isrc,
          artworkUrl,
        });
      }

      if (sanitizedInputs.length === 0) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'No valid track metadata items found in request.',
          },
        });
        return;
      }

      const allowYouTubeFallback = body.allowYouTubeFallback !== false;
      const batchSignal = AbortSignal.timeout(process.env.VERCEL ? 6500 : 12_000);

      try {
        const results = await Promise.all(
          sanitizedInputs.map((track) =>
            matchImportedTrack({
              engine,
              track,
              allowYouTubeFallback,
              signal: batchSignal,
            }),
          ),
        );
        res.json({ results });
      } catch (error) {
        sendSafeError(res, error);
      }
    },
  );

  app.get(
    '/api/health',
    createRateLimitMiddleware(detailLimiter, 'status'),
    (_req, res) => {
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
    },
  );

  app.get(
    '/api/music/providers',
    createRateLimitMiddleware(detailLimiter, 'status'),
    (_req, res) => {
      res.json({
        providers: engine.getProviders(),
        unavailableProviders: UNAVAILABLE_RESEARCHED_PROVIDERS,
      });
    },
  );

  app.get(
    '/api/music/providers/health',
    createRateLimitMiddleware(detailLimiter, 'status'),
    (_req, res) => {
      res.json({
        checkedAt: new Date().toISOString(),
        health: engine.getProviderHealth(),
      });
    },
  );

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
        const bypassCache = req.query.bypassCache === 'true';
        const fastSettle = req.query.fastSettle === 'true';
        const rawTimeoutMs =
          typeof req.query.timeoutMs === 'string'
            ? Number.parseInt(req.query.timeoutMs, 10)
            : Number.NaN;
        const timeoutMs = Number.isFinite(rawTimeoutMs)
          ? Math.min(Math.max(rawTimeoutMs, 1500), 15_000)
          : undefined;

        const result = await engine.search({
          query: rawQuery,
          types,
          providers: providers ?? undefined,
          sort,
          limit,
          page,
          includeMockFallback,
          bypassCache,
          timeoutMs,
          fastSettle,
          signal: abortController.signal,
        });

        if (!result.fromCache) {
          const hardFailures = result.providerStatuses.filter(
            (p) => (p.status === 'error' || p.status === 'timeout') && p.durationMs > 0,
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
        const resolveStartedAt = Date.now();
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

        if (track) {
          engine.recordProviderSuccess(track.providerId, Date.now() - resolveStartedAt);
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

      if (!url || url.length > 2048 || !provider || provider.length > 40) {
        res.status(400).json({
          error: {
            code: 'INVALID_QUERY',
            message: 'Valid "url" and "provider" query parameters are required.',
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

  // Authorized open-license offline audio fetch (strict allowlisted hosts only — blocks YouTube/private IPs)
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

      if (!rawUrl || rawUrl.length > 2048 || !ALLOWED_OFFLINE_PROVIDERS.has(rawProvider)) {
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
        const { response: upstream } = await fetchWithSafeRedirects({
          url: validatedUrl,
          method: 'GET',
          headers: {
            'User-Agent': 'MelodyX/1.0 (Authorized Open-License Offline Cache)',
          },
          signal: AbortSignal.timeout(process.env.VERCEL ? 8_000 : 25_000),
          maxRedirects: 3,
          requireHttps: true,
        });

        if (!upstream.ok) {
          await upstream.body?.cancel().catch(() => {});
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
          await upstream.body?.cancel().catch(() => {});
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
          await upstream.body?.cancel().catch(() => {});
          res.status(413).json({
            error: {
              code: 'FILE_TOO_LARGE',
              message: 'Audio file exceeds the 25 MB browser offline storage limit.',
            },
          });
          return;
        }

        const reader = upstream.body?.getReader();
        let buffer: Buffer;
        if (reader) {
          const chunks: Uint8Array[] = [];
          let totalBytes = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > MAX_OFFLINE_BYTES) {
                await reader.cancel().catch(() => {});
                res.status(413).json({
                  error: {
                    code: 'FILE_TOO_LARGE',
                    message: 'Audio file exceeds the 25 MB browser offline storage limit.',
                  },
                });
                return;
              }
              chunks.push(value);
            }
          }
          buffer = Buffer.concat(chunks, totalBytes);
        } else {
          buffer = Buffer.from(await upstream.arrayBuffer());
          if (buffer.byteLength > MAX_OFFLINE_BYTES) {
            res.status(413).json({
              error: {
                code: 'FILE_TOO_LARGE',
                message: 'Audio file exceeds the 25 MB browser offline storage limit.',
              },
            });
            return;
          }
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
