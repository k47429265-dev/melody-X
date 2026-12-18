import type { MusicProviderId, UnavailableProviderRecord } from './types.ts';

export interface ProviderCredentialsConfig {
  readonly jamendoClientId?: string;
  readonly youtubeApiKey?: string;
  readonly soundcloudClientId?: string;
  readonly soundcloudClientSecret?: string;
  readonly openverseClientId?: string;
  readonly openverseClientSecret?: string;
  readonly spotifyClientId?: string;
  readonly spotifyClientSecret?: string;
  readonly jiosaavnApiBaseUrl?: string;
  readonly audiusAppName?: string;
}

export interface ProviderRuntimeSettings {
  readonly enabledProviders: Readonly<Record<MusicProviderId, boolean>>;
  readonly defaultTimeoutMs: number;
  readonly defaultLimit: number;
  readonly cacheTtlMs?: number;
  readonly credentials: ProviderCredentialsConfig;
}

/**
 * Researched music platforms & tools deliberately NOT integrated because they lack
 * an open public search/streaming API or perform unauthorized stream extraction.
 */
export const UNAVAILABLE_RESEARCHED_PROVIDERS: readonly UnavailableProviderRecord[] = [
  {
    id: 'yt-dlp',
    displayName: 'yt-dlp (Media Extraction)',
    status: 'not-implemented',
    reason:
      'yt-dlp audio ripping/extraction is intentionally excluded. It cannot execute in serverless Node deployments, violates YouTube Terms of Service, and Melody X enforces non-extraction playback via official YouTube IFrame Embed, Spotify Web Playback SDK, and authorized direct-audio APIs (JioSaavn, Audius, Jamendo, Internet Archive).',
    officialDocsUrl: 'https://developers.google.com/youtube/terms/api-services-terms-of-service',
    licensingNote: 'Unauthorized stream extraction prohibited; official embedded players used instead.',
  },
  {
    id: 'bandcamp',
    displayName: 'Bandcamp',
    status: 'not-implemented',
    reason:
      'Bandcamp APIs are limited to registered labels/merch/sales partners and do not provide an open public search or streaming API. Scraping is prohibited.',
    officialDocsUrl: 'https://bandcamp.com/developer',
    licensingNote: 'Artist-controlled commercial & promotional streams; no public redistribution API.',
  },
  {
    id: 'fma',
    displayName: 'Free Music Archive (FMA)',
    status: 'not-implemented',
    reason:
      'The legacy Free Music Archive public REST API was discontinued/made unreliable after its ownership transition. Creative Commons works archived from FMA remain legally discoverable via Internet Archive and Openverse.',
    officialDocsUrl: 'https://freemusicarchive.org/',
    licensingNote: 'Per-track Creative Commons licenses (accessible legitimately via Openverse / Internet Archive mirrors).',
  },
  {
    id: 'musopen',
    displayName: 'Musopen',
    status: 'not-implemented',
    reason:
      'Musopen does not publish an official public REST discovery or streaming API. Public domain classical recordings are legally discoverable via Wikimedia Commons and Internet Archive.',
    officialDocsUrl: 'https://musopen.org/',
    licensingNote: 'Public Domain & Creative Commons classical recordings (website-only catalog).',
  },
];

function readEnv(key: string): string | undefined {
  if (typeof process === 'undefined' || !process.env) {
    return undefined;
  }
  const value = process.env[key]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function resolveDefaultTimeoutMs(): number {
  const rawOverride = readEnv('PROVIDER_TIMEOUT_MS');
  if (rawOverride) {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isFinite(parsed)) {
      return Math.min(Math.max(parsed, 1500), 15_000);
    }
  }
  const isServerless = Boolean(readEnv('VERCEL') || readEnv('AWS_LAMBDA_FUNCTION_NAME'));
  return isServerless ? 5500 : 7500;
}

/**
 * Reads provider configuration exclusively from server-side environment variables.
 * Never exposes secret values in browser bundles or public config responses.
 */
export function loadServerProviderSettings(): ProviderRuntimeSettings {
  const jamendoClientId = readEnv('JAMENDO_CLIENT_ID');
  const youtubeApiKey = readEnv('YOUTUBE_DATA_API_KEY');
  const soundcloudClientId = readEnv('SOUNDCLOUD_CLIENT_ID');
  const soundcloudClientSecret = readEnv('SOUNDCLOUD_CLIENT_SECRET');
  const openverseClientId = readEnv('OPENVERSE_CLIENT_ID');
  const openverseClientSecret = readEnv('OPENVERSE_CLIENT_SECRET');
  const spotifyClientId = readEnv('SPOTIFY_CLIENT_ID');
  const spotifyClientSecret = readEnv('SPOTIFY_CLIENT_SECRET');
  const jiosaavnApiBaseUrl = readEnv('JIOSAAVN_API_BASE_URL');
  const audiusAppName = readEnv('AUDIUS_APP_NAME') ?? 'UnifiedMusic';

  return {
    enabledProviders: {
      archive: true,
      audius: true,
      openverse: true,
      wikimedia: true,
      ccmixter: true,
      radiobrowser: true,
      jiosaavn: true,
      spotify: true,
      jamendo: true,
      youtube: true,
      soundcloud: true,
      mock: true,
    },
    defaultTimeoutMs: resolveDefaultTimeoutMs(),
    defaultLimit: 12,
    cacheTtlMs: 60_000,
    credentials: {
      jamendoClientId,
      youtubeApiKey,
      soundcloudClientId,
      soundcloudClientSecret,
      openverseClientId,
      openverseClientSecret,
      spotifyClientId,
      spotifyClientSecret,
      jiosaavnApiBaseUrl,
      audiusAppName,
    },
  };
}
