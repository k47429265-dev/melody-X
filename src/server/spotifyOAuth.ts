import crypto from 'node:crypto';
import type { CookieOptions } from 'express';
import { isOriginAllowed } from '../services/monitoring/serverSecurity.ts';
import { isValidSpotifyBase62Id } from '../services/playback/MediaUrlValidator.ts';
import type { SpotifyTokenResponse, SpotifyUserProfileRaw } from '../services/music/providers/spotify/spotify.types.ts';
import {
  createPkcePair,
  decryptOAuthToken,
  encryptOAuthToken,
} from './tokenCrypto.ts';

export const SPOTIFY_AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
export const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const SPOTIFY_ME_URL = 'https://api.spotify.com/v1/me';
export const SPOTIFY_PLAYER_PLAY_URL = 'https://api.spotify.com/v1/me/player/play';

export const SPOTIFY_IMPORT_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
].join(' ');

export const SPOTIFY_SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-modify-playback-state',
  'user-read-playback-state',
].join(' ');

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

export interface SpotifySessionUser {
  readonly id: string;
  readonly displayName: string;
  readonly product: string;
  readonly isPremium: boolean;
  readonly country: string | null;
}

export interface SpotifyOAuthSessionEntry {
  sessionId: string;
  accessToken: string;
  encryptedRefreshToken: string | null;
  accessTokenExpiresAtMs: number;
  sessionExpiresAtMs: number;
  scope: string;
  user: SpotifySessionUser;
}

interface PendingStateEntry {
  nonceHash: string;
  codeVerifier: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __melodyXSpotifyPendingStates?: Map<string, PendingStateEntry>;
  __melodyXSpotifySessions?: Map<string, SpotifyOAuthSessionEntry>;
};

const pendingStates = (globalStore.__melodyXSpotifyPendingStates ??= new Map());
const spotifySessions = (globalStore.__melodyXSpotifySessions ??= new Map());

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.trim().replace(/\/+$/, '');
}

export function getExpectedAppOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function getSpotifyRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

export function isAllowedOAuthMutationOrigin(
  originHeader: string | undefined,
  allowedOrigins?: ReadonlySet<string>,
): boolean {
  if (!originHeader || typeof originHeader !== 'string') return false;
  if (originHeader === getExpectedAppOrigin()) return true;
  if (allowedOrigins && allowedOrigins.size > 0) {
    return isOriginAllowed({ originHeader, hostHeader: undefined, allowedOrigins });
  }
  return false;
}

export function getSessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
  };
}

export function getStateCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/auth/callback',
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(): {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const { codeVerifier, codeChallenge } = createPkcePair();
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce, codeVerifier, codeChallenge };
}

export function consumeOAuthStateEntry(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; codeVerifier?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const valid =
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);
  return valid ? { valid: true, codeVerifier: entry.codeVerifier } : { valid: false };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  return consumeOAuthStateEntry(incomingState, cookieNonce).valid;
}

export function decryptSpotifyRefreshToken(
  session: SpotifyOAuthSessionEntry | null | undefined,
): string | null {
  if (!session?.encryptedRefreshToken) return null;
  return decryptOAuthToken(session.encryptedRefreshToken);
}

export function saveSpotifySession(entry: SpotifyOAuthSessionEntry): void {
  const now = Date.now();
  for (const [key, existing] of spotifySessions.entries()) {
    if (existing.sessionExpiresAtMs <= now) spotifySessions.delete(key);
  }
  while (spotifySessions.size >= MAX_SESSIONS) {
    const oldestKey = spotifySessions.keys().next().value;
    if (!oldestKey) break;
    spotifySessions.delete(oldestKey);
  }
  spotifySessions.set(entry.sessionId, entry);
}

export function getSpotifySession(
  sessionId: string | undefined,
): SpotifyOAuthSessionEntry | null {
  if (!sessionId) return null;
  const entry = spotifySessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAtMs <= Date.now()) {
    spotifySessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteSpotifySession(sessionId: string | undefined): void {
  if (sessionId) spotifySessions.delete(sessionId);
}

export function clearSpotifyOAuthStoresForTest(): void {
  pendingStates.clear();
  spotifySessions.clear();
}

export function encodeBasicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`;
}

export async function getValidSpotifySession(
  sessionId: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<SpotifyOAuthSessionEntry | null> {
  const session = getSpotifySession(sessionId);
  if (!session) return null;

  if (Date.now() < session.accessTokenExpiresAtMs - 60_000) {
    return session;
  }

  const refreshToken = decryptSpotifyRefreshToken(session);
  if (!refreshToken) {
    return session;
  }

  const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
  const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }

  try {
    const response = await fetchFn(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: encodeBasicAuthHeader(clientId, clientSecret),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });

    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        spotifySessions.delete(session.sessionId);
        return null;
      }
      return session;
    }

    const tokenData = (await response.json()) as Partial<SpotifyTokenResponse>;
    if (!tokenData.access_token) {
      return session;
    }

    const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
    const updated: SpotifyOAuthSessionEntry = {
      ...session,
      accessToken: tokenData.access_token,
      encryptedRefreshToken: tokenData.refresh_token
        ? encryptOAuthToken(tokenData.refresh_token)
        : session.encryptedRefreshToken,
      accessTokenExpiresAtMs: Date.now() + expiresInSec * 1000,
      scope: tokenData.scope ?? session.scope,
    };
    spotifySessions.set(session.sessionId, updated);
    return updated;
  } catch {
    return session;
  }
}

export function buildSpotifyAuthorizeUrl(
  clientId: string,
  state: string,
  purpose: 'full' | 'import' = 'full',
  codeChallenge?: string,
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: getSpotifyRedirectUri(),
    scope: purpose === 'import' ? SPOTIFY_IMPORT_SCOPES : SPOTIFY_SCOPES,
    state,
    show_dialog: 'true',
  });
  if (codeChallenge) {
    params.set('code_challenge_method', 'S256');
    params.set('code_challenge', codeChallenge);
  }
  return `${SPOTIFY_AUTHORIZE_URL}?${params.toString()}`;
}

export async function exchangeSpotifyCodeForSession(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  codeVerifier?: string;
  fetchFn?: typeof fetch;
}): Promise<SpotifyOAuthSessionEntry> {
  const fetchFn = params.fetchFn ?? fetch;
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: getSpotifyRedirectUri(),
  });
  if (params.codeVerifier) {
    form.set('code_verifier', params.codeVerifier);
  }
  const tokenResp = await fetchFn(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: encodeBasicAuthHeader(params.clientId, params.clientSecret),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form,
  });

  const tokenData = (await tokenResp.json().catch(() => null)) as
    | (Partial<SpotifyTokenResponse> & { error?: string; error_description?: string })
    | null;

  if (!tokenResp.ok || !tokenData?.access_token) {
    throw new Error(
      tokenData?.error_description || tokenData?.error || 'Spotify token exchange failed.',
    );
  }

  let user: SpotifySessionUser = {
    id: 'spotify-user',
    displayName: 'Spotify Account',
    product: 'open',
    isPremium: false,
    country: null,
  };

  try {
    const profileResp = await fetchFn(SPOTIFY_ME_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
    });
    if (profileResp.ok) {
      const profile = (await profileResp.json()) as SpotifyUserProfileRaw;
      const product = (profile.product || 'open').toLowerCase();
      user = {
        id: profile.id || 'spotify-user',
        displayName: profile.display_name?.trim() || profile.id || 'Spotify Account',
        product,
        isPremium: product === 'premium',
        country: profile.country ?? null,
      };
    }
  } catch {
    // Profile fetch failure does not abort login; default free-tier profile kept
  }

  const now = Date.now();
  const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
  const sessionId = crypto.randomBytes(32).toString('hex');

  const entry: SpotifyOAuthSessionEntry = {
    sessionId,
    accessToken: tokenData.access_token,
    encryptedRefreshToken: tokenData.refresh_token
      ? encryptOAuthToken(tokenData.refresh_token)
      : null,
    accessTokenExpiresAtMs: now + expiresInSec * 1000,
    sessionExpiresAtMs: now + SESSION_TTL_MS,
    scope: tokenData.scope ?? SPOTIFY_IMPORT_SCOPES,
    user,
  };
  saveSpotifySession(entry);
  return entry;
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Spotify connected successfully. This window will close automatically.'
    : 'Spotify sign-in failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Spotify OAuth Callback</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;background:#0a0b0e;color:#f4f4f5;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
    <div>
      <p style="font-size:15px;margin:0;">${statusText}</p>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}

export function extractSpotifyPlaylistId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('spotify:playlist:')) {
    const id = trimmed.slice('spotify:playlist:'.length).trim();
    return isValidSpotifyBase62Id(id) ? id : null;
  }
  if (isValidSpotifyBase62Id(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.hostname.toLowerCase() === 'open.spotify.com' ||
      parsed.hostname.toLowerCase().endsWith('.spotify.com')
    ) {
      const segments = parsed.pathname.split('/').filter(Boolean);
      const idx = segments.indexOf('playlist');
      const candidate = idx !== -1 ? segments[idx + 1] : undefined;
      return candidate && isValidSpotifyBase62Id(candidate) ? candidate : null;
    }
  } catch {
    return null;
  }
  return null;
}

export { SESSION_TTL_MS };
