import crypto from 'node:crypto';
import type { CookieOptions } from 'express';
import { getAppUrl, SESSION_TTL_MS } from './spotifyOAuth.ts';
import {
  createPkcePair,
  decryptOAuthToken,
  encryptOAuthToken,
} from './tokenCrypto.ts';

export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const YOUTUBE_CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels';

export const GOOGLE_YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
].join(' ');

export const GOOGLE_STATE_COOKIE_NAME = 'google_oauth_state_nonce';
export const GOOGLE_SESSION_COOKIE_NAME = 'google_oauth_session';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const MAX_SESSIONS = 5000;

export interface GoogleSessionUser {
  readonly id: string;
  readonly displayName: string;
  readonly channelHandle: string | null;
  readonly avatarUrl: string | null;
}

export interface GoogleOAuthSessionEntry {
  sessionId: string;
  accessToken: string;
  encryptedRefreshToken: string | null;
  accessTokenExpiresAtMs: number;
  sessionExpiresAtMs: number;
  scope: string;
  user: GoogleSessionUser;
}

interface PendingStateEntry {
  nonceHash: string;
  codeVerifier: string;
  expiresAt: number;
}

interface GoogleTokenResponse {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface YouTubeChannelsResponse {
  items?: Array<{
    id?: string;
    snippet?: {
      title?: string;
      customUrl?: string;
      thumbnails?: {
        default?: { url?: string };
        medium?: { url?: string };
      };
    };
  }>;
}

const globalStore = globalThis as typeof globalThis & {
  __melodyXGooglePendingStates?: Map<string, PendingStateEntry>;
  __melodyXGoogleSessions?: Map<string, GoogleOAuthSessionEntry>;
};

const pendingStates = (globalStore.__melodyXGooglePendingStates ??= new Map());
const googleSessions = (globalStore.__melodyXGoogleSessions ??= new Map());

export function getGoogleRedirectUri(): string {
  return `${getAppUrl()}/auth/google/callback`;
}

export function getGoogleSessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
  };
}

export function getGoogleStateCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/auth/google/callback',
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createGoogleOAuthState(): {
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

export function consumeGoogleOAuthStateEntry(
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

export function consumeGoogleOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  return consumeGoogleOAuthStateEntry(incomingState, cookieNonce).valid;
}

export function decryptGoogleRefreshToken(
  session: GoogleOAuthSessionEntry | null | undefined,
): string | null {
  if (!session?.encryptedRefreshToken) return null;
  return decryptOAuthToken(session.encryptedRefreshToken);
}

export function saveGoogleSession(entry: GoogleOAuthSessionEntry): void {
  const now = Date.now();
  for (const [key, existing] of googleSessions.entries()) {
    if (existing.sessionExpiresAtMs <= now) googleSessions.delete(key);
  }
  while (googleSessions.size >= MAX_SESSIONS) {
    const oldestKey = googleSessions.keys().next().value;
    if (!oldestKey) break;
    googleSessions.delete(oldestKey);
  }
  googleSessions.set(entry.sessionId, entry);
}

export function getGoogleSession(
  sessionId: string | undefined,
): GoogleOAuthSessionEntry | null {
  if (!sessionId) return null;
  const entry = googleSessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAtMs <= Date.now()) {
    googleSessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteGoogleSession(sessionId: string | undefined): void {
  if (sessionId) googleSessions.delete(sessionId);
}

export function clearGoogleOAuthStoresForTest(): void {
  pendingStates.clear();
  googleSessions.clear();
}

export function buildGoogleAuthorizeUrl(
  clientId: string,
  state: string,
  codeChallenge?: string,
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getGoogleRedirectUri(),
    response_type: 'code',
    scope: GOOGLE_YOUTUBE_SCOPES,
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
  });
  if (codeChallenge) {
    params.set('code_challenge_method', 'S256');
    params.set('code_challenge', codeChallenge);
  }
  return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
}

export async function getValidGoogleSession(
  sessionId: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<GoogleOAuthSessionEntry | null> {
  const session = getGoogleSession(sessionId);
  if (!session) return null;

  if (Date.now() < session.accessTokenExpiresAtMs - 60_000) {
    return session;
  }

  const refreshToken = decryptGoogleRefreshToken(session);
  if (!refreshToken) {
    if (Date.now() >= session.accessTokenExpiresAtMs) {
      googleSessions.delete(session.sessionId);
      return null;
    }
    return session;
  }

  const clientId = process.env['GOOGLE_CLIENT_ID']?.trim();
  const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }

  try {
    const response = await fetchFn(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });

    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        googleSessions.delete(session.sessionId);
        return null;
      }
      return session;
    }

    const tokenData = (await response.json()) as Partial<GoogleTokenResponse>;
    if (!tokenData.access_token) {
      return session;
    }

    const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
    const updated: GoogleOAuthSessionEntry = {
      ...session,
      accessToken: tokenData.access_token,
      encryptedRefreshToken: tokenData.refresh_token
        ? encryptOAuthToken(tokenData.refresh_token)
        : session.encryptedRefreshToken,
      accessTokenExpiresAtMs: Date.now() + expiresInSec * 1000,
      scope: tokenData.scope ?? session.scope,
    };
    googleSessions.set(session.sessionId, updated);
    return updated;
  } catch {
    return session;
  }
}

export async function exchangeGoogleCodeForSession(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  codeVerifier?: string;
  fetchFn?: typeof fetch;
}): Promise<GoogleOAuthSessionEntry> {
  const fetchFn = params.fetchFn ?? fetch;
  const form = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: getGoogleRedirectUri(),
    grant_type: 'authorization_code',
  });
  if (params.codeVerifier) {
    form.set('code_verifier', params.codeVerifier);
  }
  const tokenResp = await fetchFn(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: form,
  });

  const tokenData = (await tokenResp.json().catch(() => null)) as
    | Partial<GoogleTokenResponse>
    | null;

  if (!tokenResp.ok || !tokenData?.access_token) {
    throw new Error(
      tokenData?.error_description || tokenData?.error || 'Google token exchange failed.',
    );
  }

  let user: GoogleSessionUser = {
    id: 'youtube-user',
    displayName: 'YouTube Account',
    channelHandle: null,
    avatarUrl: null,
  };

  try {
    const channelUrl = new URL(YOUTUBE_CHANNELS_URL);
    channelUrl.searchParams.set('part', 'snippet');
    channelUrl.searchParams.set('mine', 'true');
    const channelResp = await fetchFn(channelUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/json',
      },
    });
    if (channelResp.ok) {
      const data = (await channelResp.json()) as YouTubeChannelsResponse;
      const first = data.items?.[0];
      if (first) {
        const avatarCandidate =
          first.snippet?.thumbnails?.medium?.url ??
          first.snippet?.thumbnails?.default?.url ??
          null;
        user = {
          id: first.id || 'youtube-user',
          displayName: first.snippet?.title?.trim() || 'YouTube Account',
          channelHandle: first.snippet?.customUrl?.trim() || null,
          avatarUrl:
            avatarCandidate && avatarCandidate.startsWith('https://')
              ? avatarCandidate
              : null,
        };
      }
    }
  } catch {
    // Channel lookup failure does not abort login
  }

  const now = Date.now();
  const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
  const sessionId = crypto.randomBytes(32).toString('hex');

  const entry: GoogleOAuthSessionEntry = {
    sessionId,
    accessToken: tokenData.access_token,
    encryptedRefreshToken: tokenData.refresh_token
      ? encryptOAuthToken(tokenData.refresh_token)
      : null,
    accessTokenExpiresAtMs: now + expiresInSec * 1000,
    sessionExpiresAtMs: now + SESSION_TTL_MS,
    scope: tokenData.scope ?? GOOGLE_YOUTUBE_SCOPES,
    user,
  };
  saveGoogleSession(entry);
  return entry;
}

export async function revokeGoogleToken(
  token: string | null | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!token) return;
  try {
    await fetchFn(GOOGLE_REVOKE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ token }),
    });
  } catch {
    // Best-effort revocation; local session is always deleted
  }
}

export function renderGoogleOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'GOOGLE_OAUTH_AUTH_SUCCESS' }
    : {
        type: 'GOOGLE_OAUTH_AUTH_ERROR',
        error: errorMessage || 'Google authorization failed',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'YouTube account connected successfully. This window will close automatically.'
    : 'Google sign-in failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Google OAuth Callback</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;background:#050807;color:#eef5f2;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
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

export { SESSION_TTL_MS as GOOGLE_SESSION_TTL_MS };
