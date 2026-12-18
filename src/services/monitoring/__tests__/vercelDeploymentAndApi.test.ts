import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import vercelHandler, { normalizeVercelRequestUrl } from '../../../server/vercelHandler';
import { createApiApp } from '../../../server/createApp';
import {
  buildApiUrl,
  musicApiClient,
  resolveApiBaseUrl,
} from '../../music/client/MusicApiClient';
import { MusicEngine } from '../../music/core/MusicEngine';
import { normalizeTrack } from '../../music/core/MusicNormalizer';
import type { MusicProvider } from '../../music/core/MusicProvider';
import { loadServerProviderSettings } from '../../music/core/ProviderConfig';
import { MusicRegistry } from '../../music/core/MusicRegistry';
import type { MusicProviderId, UnifiedTrack } from '../../music/core/types';
import { createMusicEngine } from '../../music/createMusicEngine';
import { OpenverseProvider } from '../../music/providers/openverse/OpenverseProvider';
import { parseAllowedOrigins, isOriginAllowed } from '../serverSecurity';

function createStubProvider(options: {
  id: MusicProviderId;
  displayName: string;
  configured?: boolean;
  requiresCredentials?: boolean;
  searchTracksFn?: MusicProvider['searchTracks'];
}): MusicProvider {
  const configured = options.configured ?? true;
  const requiresCredentials = options.requiresCredentials ?? false;

  return {
    id: options.id,
    getCapabilities: () => ({
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: false,
      getAlbum: false,
      getArtist: false,
      pagination: false,
      directAudioMetadata: true,
      officialEmbed: false,
    }),
    getProviderInfo: () => ({
      id: options.id,
      displayName: options.displayName,
      description: `${options.displayName} test adapter`,
      officialDocsUrl: 'https://example.com',
      integrationStatus: configured ? 'configured-and-tested' : 'implemented-not-configured',
      lifecycleStatus: configured ? 'configured' : 'requires-credentials',
      licensingSummary: 'Test license',
      attributionPolicy: 'Test attribution',
      rateLimitSummary: 'Test',
      enabled: true,
      configured,
      requiresCredentials,
      requiredEnvVars: requiresCredentials ? [`${options.id.toUpperCase()}_KEY`] : [],
      optionalEnvVars: [],
      limitations: [],
      isMock: options.id === 'mock',
      capabilities: {
        searchTracks: true,
        searchAlbums: false,
        searchArtists: false,
        getTrack: false,
        getAlbum: false,
        getArtist: false,
        pagination: false,
        directAudioMetadata: true,
        officialEmbed: false,
      },
    }),
    searchTracks:
      options.searchTracksFn ??
      (async () => ({ supported: true, items: [], hasMore: false })),
    searchAlbums: async () => ({ supported: false, reason: 'Tracks only', items: [] }),
    searchArtists: async () => ({ supported: false, reason: 'Tracks only', items: [] }),
    getTrack: async () => ({ supported: false, reason: 'Not needed', item: null }),
    getAlbum: async () => ({ supported: false, reason: 'Not needed', item: null }),
    getArtist: async () => ({ supported: false, reason: 'Not needed', item: null }),
  };
}

async function withTestServer<T>(
  handler: http.RequestListener,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await run(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

function makeDemoTrack(
  providerId: MusicProviderId,
  id: string,
  title: string,
  artist: string,
  album: string,
  duration: number,
): UnifiedTrack {
  return normalizeTrack({
    providerId,
    providerTrackId: id,
    title,
    artist,
    album,
    duration,
    artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/Music/600x600bb.jpg',
    sourceUrl: `https://example.com/${providerId}/${id}`,
    playbackType: 'direct-audio',
    availability: 'available',
    metadata: {
      directAudioUrl: `https://audio-ssl.itunes.apple.com/sample-${id}.m4a`,
    },
  });
}

describe('Vercel Production Search & Serverless API Deployment', () => {
  it('verifies vercel.json routing, SPA fallback exclusions, and bundled api/index.mjs serverless function', () => {
    const vercelPath = path.resolve(process.cwd(), 'vercel.json');
    const apiEntryPath = path.resolve(process.cwd(), 'api/index.mjs');
    const vercelHandlerSourcePath = path.resolve(process.cwd(), 'src/server/vercelHandler.ts');

    assert.ok(fs.existsSync(vercelPath), 'Missing vercel.json');
    assert.ok(fs.existsSync(vercelHandlerSourcePath), 'Missing src/server/vercelHandler.ts');
    assert.ok(fs.existsSync(apiEntryPath), 'Missing bundled api/index.mjs serverless entry point');

    const bundleSource = fs.readFileSync(apiEntryPath, 'utf8');
    assert.equal(
      /\.\.\/src\//.test(bundleSource),
      false,
      'Bundled api/index.mjs must not contain unbundled relative ../src/ imports',
    );

    const config = JSON.parse(fs.readFileSync(vercelPath, 'utf8')) as {
      outputDirectory: string;
      functions?: Record<string, { maxDuration?: number }>;
      rewrites?: Array<{ source: string; destination: string }>;
    };

    assert.equal(config.outputDirectory, 'dist');
    assert.ok(config.functions?.['api/index.mjs']);
    assert.equal(config.functions?.['api/index.mjs']?.maxDuration, 10);

    const apiRewrite = config.rewrites?.find((r) => r.source === '/api/(.*)');
    assert.ok(apiRewrite, 'Missing /api/(.*) rewrite in vercel.json');
    assert.equal(apiRewrite.destination, '/api');

    const spaRewrite = config.rewrites?.find((r) => r.destination === '/index.html');
    assert.ok(spaRewrite, 'Missing SPA fallback rewrite in vercel.json');
    assert.ok(spaRewrite.source.includes('api/'), 'SPA rewrite must exclude /api/');
    assert.ok(
      spaRewrite.source.includes('manifest\\.webmanifest'),
      'SPA rewrite must exclude manifest.webmanifest',
    );
    assert.ok(
      spaRewrite.source.includes('robots\\.txt'),
      'SPA rewrite must exclude robots.txt',
    );

    const fakeReq1 = {
      url: '/api?__path=music/search&q=shape+of+you&limit=5',
      headers: {},
    } as unknown as http.IncomingMessage;
    assert.equal(
      normalizeVercelRequestUrl(fakeReq1),
      '/api/music/search?q=shape+of+you&limit=5',
    );

    const fakeReq2 = {
      url: '/api',
      headers: { 'x-vercel-original-url': '/api/health' },
    } as unknown as http.IncomingMessage;
    assert.equal(normalizeVercelRequestUrl(fakeReq2), '/api/health');

    const fakeReq3 = {
      url: '/api/music/search?q=believer',
      headers: {},
    } as unknown as http.IncomingMessage;
    assert.equal(normalizeVercelRequestUrl(fakeReq3), '/api/music/search?q=believer');
  });

  it('serves production /api/health and /api/music/search via Vercel serverless handler without listener conflicts', async () => {
    await withTestServer(
      (req, res) => vercelHandler(req, res),
      async (baseUrl) => {
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.headers.get('cache-control'), 'no-store');
        assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');

        const health = (await healthRes.json()) as {
          status: string;
          service: string;
          version: string;
          providers: { total: number; configuredReal: number };
        };
        assert.equal(health.status, 'ok');
        assert.equal(health.service, 'melody-x-api');
        assert.equal(health.version, '1.0.0');
        assert.ok(health.providers.configuredReal >= 7);

        // Unknown /api route must return JSON 404 rather than HTML
        const unknownRes = await fetch(`${baseUrl}/api/does-not-exist`);
        assert.equal(unknownRes.status, 404);
        const unknownBody = (await unknownRes.json()) as { error: { code: string } };
        assert.equal(unknownBody.error.code, 'NOT_FOUND');
      },
    );
  });

  it('executes the bundled api/index.mjs module in pure Node ESM for /api/health and /api/music/providers', async () => {
    const bundleUrl = new URL('../../../../api/index.mjs', import.meta.url).href;
    const mod = (await import(bundleUrl)) as {
      default: (req: http.IncomingMessage, res: http.ServerResponse) => void;
    };

    await withTestServer(
      (req, res) => mod.default(req, res),
      async (baseUrl) => {
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        const health = (await healthRes.json()) as { service: string; status: string };
        assert.equal(health.status, 'ok');
        assert.equal(health.service, 'melody-x-api');

        const providersRes = await fetch(`${baseUrl}/api/music/providers`);
        assert.equal(providersRes.status, 200);
        const providersPayload = (await providersRes.json()) as {
          providers: Array<{ id: string }>;
        };
        assert.ok(providersPayload.providers.length >= 10);
      },
    );
  });

  it('handles multi-word searches, empty queries, provider timeouts/failures, partial availability, missing keys, and deduplication', async () => {
    const registry = new MusicRegistry();

    // Healthy provider returning multi-word hits + duplicate across providers
    registry.register(
      createStubProvider({
        id: 'itunes',
        displayName: 'Apple Previews',
        searchTracksFn: async ({ query }) => {
          const catalog = [
            makeDemoTrack('itunes', '101', 'Shape of You', 'Ed Sheeran', 'Divide', 234),
            makeDemoTrack('itunes', '102', 'Blinding Lights', 'The Weeknd', 'After Hours', 200),
            makeDemoTrack('itunes', '103', 'Believer', 'Imagine Dragons', 'Evolve', 204),
            makeDemoTrack('itunes', '104', 'Faded', 'Alan Walker', 'Different World', 212),
          ];
          const q = query.toLowerCase();
          return {
            supported: true,
            items: catalog.filter((t) => t.title.toLowerCase().includes(q)),
            hasMore: false,
          };
        },
      }),
      true,
    );

    // Second healthy provider returning the same recording (must deduplicate)
    registry.register(
      createStubProvider({
        id: 'audius',
        displayName: 'Audius',
        searchTracksFn: async ({ query }) => {
          if (query.toLowerCase().includes('shape of you')) {
            return {
              supported: true,
              items: [
                makeDemoTrack('audius', 'aud-101', 'Shape of You', 'Ed Sheeran', 'Divide', 235),
              ],
              hasMore: false,
            };
          }
          return { supported: true, items: [], hasMore: false };
        },
      }),
      true,
    );

    // Failing provider (network error)
    registry.register(
      createStubProvider({
        id: 'openverse',
        displayName: 'Openverse Audio',
        searchTracksFn: async () => {
          throw new Error('Upstream 503');
        },
      }),
      true,
    );

    // Timing-out provider (respects AbortSignal timeout)
    registry.register(
      createStubProvider({
        id: 'ccmixter',
        displayName: 'ccMixter',
        searchTracksFn: async ({ signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new DOMException('Provider timeout', 'AbortError'));
            });
          }),
      }),
      true,
    );

    // Unconfigured optional-credential providers (must not trigger partialFailure or break free sources)
    registry.register(
      createStubProvider({
        id: 'youtube',
        displayName: 'YouTube',
        configured: false,
        requiresCredentials: true,
      }),
      true,
    );
    registry.register(
      createStubProvider({
        id: 'jamendo',
        displayName: 'Jamendo',
        configured: false,
        requiresCredentials: true,
      }),
      true,
    );

    const engine = new MusicEngine(registry, { defaultTimeoutMs: 500, enableCache: false });
    const app = createApiApp({ engine, isProduction: true });

    await withTestServer(app, async (baseUrl) => {
      // Production /api/health assertion
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as {
        environment: string;
        providers: { configuredReal: number };
      };
      assert.equal(healthJson.environment, 'production');
      assert.equal(healthJson.providers.configuredReal, 4);

      // Multi-word searches + partial failure resilience + deduplication
      for (const query of ['Shape of You', 'Blinding Lights', 'Believer', 'Faded']) {
        const res = await fetch(
          `${baseUrl}/api/music/search?q=${encodeURIComponent(query)}&limit=5`,
        );
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          tracks: UnifiedTrack[];
          partialFailure: boolean;
          deduplicatedTracks: number;
          providerStatuses: Array<{ providerId: string; status: string }>;
        };
        assert.ok(body.tracks.length >= 1, `Expected results for "${query}"`);
        assert.equal(body.tracks[0].title, query);
        assert.equal(body.partialFailure, true);
        if (query === 'Shape of You') {
          assert.equal(body.tracks.length, 1);
          assert.ok(body.deduplicatedTracks >= 1);
        }
        const ytStatus = body.providerStatuses.find((s) => s.providerId === 'youtube');
        assert.equal(ytStatus?.status, 'unconfigured');
      }

      // Empty query returns HTTP 200 with empty lists
      const emptyRes = await fetch(`${baseUrl}/api/music/search?q=`);
      assert.equal(emptyRes.status, 200);
      const emptyBody = (await emptyRes.json()) as {
        tracks: UnifiedTrack[];
        partialFailure: boolean;
      };
      assert.equal(emptyBody.tracks.length, 0);
      assert.equal(emptyBody.partialFailure, false);
    });
  });

  it('enforces Vercel CORS origin matching without wildcard and blocks localhost API URLs in production frontend builds', async () => {
    const allowed = parseAllowedOrigins('', undefined, [
      'melody-x.vercel.app',
      'melody-x-git-main.vercel.app',
    ]);
    assert.equal(allowed.has('*'), false);
    assert.equal(allowed.has('https://melody-x.vercel.app'), true);
    assert.equal(allowed.has('https://melody-x-git-main.vercel.app'), true);

    assert.equal(
      isOriginAllowed({
        originHeader: 'https://melody-x.vercel.app',
        hostHeader: 'melody-x.vercel.app:443',
        allowedOrigins: allowed,
      }),
      true,
    );
    assert.equal(
      isOriginAllowed({
        originHeader: 'https://untrusted-site.example',
        hostHeader: 'melody-x.vercel.app',
        allowedOrigins: allowed,
      }),
      false,
    );

    const app = createApiApp({
      engine: createMusicEngine().engine,
      isProduction: true,
      allowedOriginsOverride: allowed,
    });

    await withTestServer(app, async (baseUrl) => {
      const forbiddenRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(forbiddenRes.status, 403);
    });

    // Frontend URL resolution: production same-origin and localhost guard
    assert.equal(
      resolveApiBaseUrl({
        env: { VITE_API_BASE_URL: 'http://localhost:3000', PROD: true },
        browserLocation: {
          origin: 'https://melody-x.vercel.app',
          hostname: 'melody-x.vercel.app',
        },
      }),
      '',
    );

    const prodSameOriginUrl = buildApiUrl('/api/music/search', {
      env: { VITE_API_BASE_URL: 'http://localhost:3000', PROD: true },
      browserLocation: {
        origin: 'https://melody-x.vercel.app',
        hostname: 'melody-x.vercel.app',
      },
    });
    assert.equal(prodSameOriginUrl.toString(), 'https://melody-x.vercel.app/api/music/search');

    const devLocalUrl = buildApiUrl('/api/music/search', {
      env: { VITE_API_BASE_URL: '', PROD: false },
      browserLocation: {
        origin: 'http://localhost:3000',
        hostname: 'localhost',
      },
    });
    assert.equal(devLocalUrl.toString(), 'http://localhost:3000/api/music/search');

    // Diagnostic error when a deployment misconfiguration returns HTML instead of JSON
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;

    try {
      musicApiClient.clearCache();
      await assert.rejects(
        () => musicApiClient.search({ query: 'Shape of You' }),
        /returned HTML instead of JSON/i,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Missing optional credentials keep all 7 zero-key providers configured
    const settings = loadServerProviderSettings();
    const { engine } = createMusicEngine({ settings });
    const configuredIds = engine
      .getProviders()
      .filter((p) => p.configured && !p.isMock)
      .map((p) => p.id);
    for (const freeId of [
      'itunes',
      'audius',
      'archive',
      'wikimedia',
      'ccmixter',
      'openverse',
      'radiobrowser',
    ] as const) {
      assert.ok(configuredIds.includes(freeId), `Expected free provider ${freeId} configured`);
    }
  });

  it('suppresses console.warn spam on Openverse anonymous rate limits, cooldown skips, and cached searches', async () => {
    const registry = new MusicRegistry();
    registry.register(
      createStubProvider({
        id: 'itunes',
        displayName: 'iTunes Search',
        searchTracksFn: async ({ query }) => ({
          supported: true,
          items: [makeDemoTrack('itunes', 'it-901', query, 'Ed Sheeran', 'Divide', 233)],
          hasMore: false,
        }),
      }),
      true,
    );
    registry.register(
      new OpenverseProvider({
        fetchFn: async () =>
          new Response('Too Many Requests', {
            status: 429,
          }),
      }),
      true,
    );

    const engine = new MusicEngine(registry, {
      defaultTimeoutMs: 500,
      enableCache: true,
      cacheTtlMs: 30_000,
    });
    const app = createApiApp({ engine, isProduction: true });

    const originalWarn = console.warn;
    const capturedWarnings: unknown[] = [];
    console.warn = (...args: unknown[]) => {
      capturedWarnings.push(args);
    };

    try {
      await withTestServer(app, async (baseUrl) => {
        // 1. Live query triggers Openverse 429 while iTunes succeeds
        const firstRes = await fetch(
          `${baseUrl}/api/music/search?q=${encodeURIComponent('Shape of You')}&limit=5`,
        );
        assert.equal(firstRes.status, 200);
        const firstBody = (await firstRes.json()) as {
          tracks: UnifiedTrack[];
          partialFailure: boolean;
          fromCache: boolean;
          providerStatuses: Array<{ providerId: string; status: string }>;
        };
        assert.equal(firstBody.tracks.length, 1);
        assert.equal(firstBody.partialFailure, false);
        assert.equal(firstBody.fromCache, false);
        assert.equal(
          firstBody.providerStatuses.find((s) => s.providerId === 'openverse')?.status,
          'rate-limited',
        );

        // 2. Different query during cooldown short-circuits Openverse without warnings
        const secondRes = await fetch(
          `${baseUrl}/api/music/search?q=${encodeURIComponent('Blinding Lights')}&limit=5`,
        );
        assert.equal(secondRes.status, 200);
        const secondBody = (await secondRes.json()) as {
          tracks: UnifiedTrack[];
          partialFailure: boolean;
          fromCache: boolean;
        };
        assert.equal(secondBody.tracks.length, 1);
        assert.equal(secondBody.partialFailure, false);
        assert.equal(secondBody.fromCache, false);

        // 3. Repeated identical query serves from cache cleanly with zero warnings
        const cachedRes = await fetch(
          `${baseUrl}/api/music/search?q=${encodeURIComponent('Shape of You')}&limit=5`,
        );
        assert.equal(cachedRes.status, 200);
        const cachedBody = (await cachedRes.json()) as {
          tracks: UnifiedTrack[];
          fromCache: boolean;
        };
        assert.equal(cachedBody.tracks.length, 1);
        assert.equal(cachedBody.fromCache, true);
      });

      assert.equal(
        capturedWarnings.length,
        0,
        `Expected zero console.warn emissions, got: ${JSON.stringify(capturedWarnings)}`,
      );

      // Verify anonymous 429 applied polite >= 180s cooldown
      const openverseHealth = engine
        .getProviderHealth()
        .find((h) => h.providerId === 'openverse');
      assert.equal(openverseHealth?.availabilityStatus, 'rate-limited');
      assert.ok(openverseHealth?.rateLimitedUntil);
      const cooldownRemainingMs =
        Date.parse(openverseHealth.rateLimitedUntil) - Date.now();
      assert.ok(cooldownRemainingMs > 120_000, 'Expected >=180s anonymous cooldown floor');
    } finally {
      console.warn = originalWarn;
    }
  });

  it('starts natively via `node server.ts` in production mode and answers /api/health on configured PORT', async () => {
    const testPort = 3947;
    const child = spawn(process.execPath, ['server.ts'], {
      cwd: process.cwd(),
      env: { ...process.env, NODE_ENV: 'production', PORT: String(testPort) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    try {
      let healthy = false;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        if (child.exitCode !== null) {
          assert.fail(`node server.ts exited early (${child.exitCode}): ${stderr}`);
        }
        try {
          const res = await fetch(`http://127.0.0.1:${testPort}/api/health`);
          if (res.status === 200) {
            const payload = (await res.json()) as { status: string; service: string };
            assert.equal(payload.status, 'ok');
            assert.equal(payload.service, 'melody-x-api');
            healthy = true;
            break;
          }
        } catch {
          // Retry until server binds
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.equal(healthy, true, `Server did not become healthy in time. stderr: ${stderr}`);
    } finally {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        if (child.exitCode !== null) {
          resolve(undefined);
          return;
        }
        child.once('exit', () => resolve(undefined));
        setTimeout(() => {
          child.kill('SIGKILL');
          resolve(undefined);
        }, 2000);
      });
    }
  });
});
