import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { createApiApp } from '../../../server/createApp';
import { MusicEngine } from '../../music/core/MusicEngine';
import { sanitizeExternalUrl } from '../../music/core/MusicNormalizer';
import { MusicRegistry } from '../../music/core/MusicRegistry';
import {
  clearStreamVerificationCache,
  fetchWithSafeRedirects,
  verifyAudioStreamAccessible,
} from '../../music/core/NonYouTubeSourceResolver';
import { ProviderHealthMonitor } from '../../music/core/ProviderHealthMonitor';
import {
  isPrivateHost,
  sanitizeSafeCssArtworkUrl,
  sanitizeSafeImageUrl,
  validateAuthorizedDirectAudioUrl,
  validateSafeExternalPlaybackUrl,
  validateSafePublicHttpsAudioUrl,
} from '../../playback/MediaUrlValidator';
import { createPlaybackError } from '../../playback/PlaybackError';
import { validateSafeAvatarUrl } from '../../supabase/auth';
import { validateSafePlaylistArtworkUrl } from '../../supabase/database';
import { SupabaseServiceError } from '../../supabase/errors';

async function withTestServer(
  app: ReturnType<typeof createApiApp>,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('Security Audit Verification Suite', () => {
  describe('1. SSRF, IPv6/Mapped-IPv4, Credential-URL & Redirect Hardening', () => {
    it('blocks IPv6 ULA, link-local, unspecified, mapped-IPv4, CGNAT, local suffixes, and embedded credentials', () => {
      const blockedUrls = [
        'https://[::]/stream.mp3',
        'https://[0:0:0:0:0:0:0:0]/stream.mp3',
        'https://[::1]/stream.mp3',
        'https://[::ffff:127.0.0.1]/stream.mp3',
        'https://[::ffff:7f00:1]/stream.mp3',
        'https://[::ffff:169.254.169.254]/latest/meta-data/',
        'https://[::ffff:a9fe:a9fe]/latest/meta-data/',
        'https://[fc00::1]/stream.mp3',
        'https://[fd12:3456::1]/stream.mp3',
        'https://[fe80::1]/stream.mp3',
        'https://100.64.0.1/stream.mp3',
        'https://100.127.255.254/stream.mp3',
        'https://api.localhost/stream.mp3',
        'https://metadata.internal/stream.mp3',
        'https://user:pass@stream.jamendo.com/track.mp3',
        'https://user@stream.radiobrowser.info/radio.mp3',
      ];

      for (const candidate of blockedUrls) {
        assert.equal(
          validateSafePublicHttpsAudioUrl(candidate),
          null,
          `Expected validateSafePublicHttpsAudioUrl to block ${candidate}`,
        );
        assert.equal(
          validateSafeExternalPlaybackUrl(candidate),
          null,
          `Expected validateSafeExternalPlaybackUrl to block ${candidate}`,
        );
        assert.throws(
          () => validateSafeAvatarUrl(candidate),
          SupabaseServiceError,
          `Expected validateSafeAvatarUrl to reject ${candidate}`,
        );
      }

      assert.equal(isPrivateHost('100.64.0.5'), true);
      assert.equal(isPrivateHost('::ffff:7f00:1'), true);
      assert.equal(isPrivateHost('::'), true);
      assert.equal(isPrivateHost('audius.co'), false);
      assert.equal(
        validateAuthorizedDirectAudioUrl('https://user:pass@mp3d.jamendo.com/?trackid=1', 'jamendo'),
        null,
      );
    });

    it('blocks unsafe 3xx SSRF redirect targets while permitting safe HTTPS CDN hops', async () => {
      clearStreamVerificationCache();

      const redirectCases = [
        {
          name: 'AWS/GCP cloud metadata redirect',
          location: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
        },
        {
          name: 'loopback redirect',
          location: 'https://127.0.0.1:8080/internal-admin',
        },
        {
          name: 'IPv4-mapped IPv6 loopback redirect',
          location: 'https://[::ffff:127.0.0.1]/secret',
        },
        {
          name: 'HTTP protocol downgrade redirect',
          location: 'http://mp3d.jamendo.com/insecure.mp3',
        },
        {
          name: 'credential-embedded redirect',
          location: 'https://token:secret@mp3d.jamendo.com/track.mp3',
        },
      ];

      for (const testCase of redirectCases) {
        clearStreamVerificationCache();
        const result = await verifyAudioStreamAccessible({
          url: 'https://discoveryprovider.audius.co/v1/tracks/99/stream',
          providerId: 'audius',
          fetchFn: async () =>
            new Response(null, {
              status: 302,
              headers: { Location: testCase.location },
            }),
        });
        assert.equal(
          result.playable,
          false,
          `Expected redirect verification failure for ${testCase.name}`,
        );
      }

      // Safe HTTPS CDN redirect succeeds cleanly
      clearStreamVerificationCache();
      let hopCount = 0;
      const safeResult = await verifyAudioStreamAccessible({
        url: 'https://discoveryprovider.audius.co/v1/tracks/100/stream',
        providerId: 'audius',
        fetchFn: async (input) => {
          hopCount += 1;
          const url = String(input);
          if (url.startsWith('https://discoveryprovider.audius.co/')) {
            return new Response(null, {
              status: 302,
              headers: { Location: 'https://creatornode.audius.co/tracks/100.mp3' },
            });
          }
          return new Response('', {
            status: 200,
            headers: { 'Content-Type': 'audio/mpeg' },
          });
        },
      });
      assert.equal(hopCount, 2);
      assert.equal(safeResult.playable, true);

      // Exceeding maxRedirects rejects cleanly
      await assert.rejects(
        () =>
          fetchWithSafeRedirects({
            url: 'https://discoveryprovider.audius.co/loop',
            method: 'GET',
            maxRedirects: 2,
            fetchFn: async () =>
              new Response(null, {
                status: 302,
                headers: { Location: 'https://discoveryprovider.audius.co/loop' },
              }),
          }),
        /maximum safe redirect limit/i,
      );
    });
  });

  describe('2. API Rate Limiting, Query Limits, Chunked Memory Cap & Error Redaction', () => {
    it('enforces rate limiting on /api/health and /api/music/providers* and validates query length', async () => {
      const registry = new MusicRegistry();
      const engine = new MusicEngine(registry, { enableCache: false });
      const app = createApiApp({
        engine,
        isProduction: true,
        detailRateLimit: 20, // floor in constructor is applied cleanly via options.detailRateLimit
      });

      await withTestServer(app, async (baseUrl) => {
        const statuses: number[] = [];
        for (let i = 0; i < 22; i += 1) {
          const res = await fetch(`${baseUrl}/api/music/providers/health`);
          statuses.push(res.status);
        }
        assert.equal(statuses[0], 200);
        assert.equal(statuses[statuses.length - 1], 429);

        // Unpermitted cross-origin request rejected with 403
        const corsRejected = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: 'https://evil.attacker.invalid' },
        });
        assert.equal(corsRejected.status, 403);
      });
    });

    it('rejects oversized url query params on /api/music/verify-source and /api/music/offline-stream', async () => {
      const registry = new MusicRegistry();
      const engine = new MusicEngine(registry, { enableCache: false });
      const app = createApiApp({ engine, isProduction: false });

      await withTestServer(app, async (baseUrl) => {
        const hugeUrl = `https://mp3d.jamendo.com/?id=${'a'.repeat(2100)}`;
        const verifyRes = await fetch(
          `${baseUrl}/api/music/verify-source?url=${encodeURIComponent(hugeUrl)}&provider=jamendo`,
        );
        assert.equal(verifyRes.status, 400);

        const offlineRes = await fetch(
          `${baseUrl}/api/music/offline-stream?url=${encodeURIComponent(hugeUrl)}&provider=jamendo`,
        );
        assert.equal(offlineRes.status, 400);
      });
    });

    it('aborts chunked /api/music/offline-stream payloads exceeding 25 MB without Content-Length', async () => {
      const registry = new MusicRegistry();
      const engine = new MusicEngine(registry, { enableCache: false });
      const app = createApiApp({ engine, isProduction: false });

      const originalFetch = globalThis.fetch;
      let serverBaseUrl = '';

      try {
        await withTestServer(app, async (baseUrl) => {
          serverBaseUrl = baseUrl;
          let cancelled = false;

          // Intercept only outbound upstream Jamendo fetch while letting local test requests reach Express
          globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            if (urlStr.startsWith(serverBaseUrl)) {
              return originalFetch(input, init);
            }

            let emittedChunks = 0;
            const chunk = new Uint8Array(5 * 1024 * 1024); // 5 MB per chunk -> exceeds 25 MB on chunk 6
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (emittedChunks >= 10) {
                  controller.close();
                  return;
                }
                emittedChunks += 1;
                controller.enqueue(chunk);
              },
              cancel() {
                cancelled = true;
              },
            });

            return new Response(stream, {
              status: 200,
              headers: { 'Content-Type': 'audio/mpeg' }, // Intentionally omit Content-Length
            });
          }) as typeof fetch;

          const res = await originalFetch(
            `${baseUrl}/api/music/offline-stream?url=${encodeURIComponent('https://mp3d.jamendo.com/?trackid=oversize')}&provider=jamendo`,
          );
          assert.equal(res.status, 413);
          const body = (await res.json()) as { error: { code: string } };
          assert.equal(body.error.code, 'FILE_TOO_LARGE');
          assert.equal(cancelled, true);
        });
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('redacts sensitive tokens, API keys, and emails stored in ProviderHealthMonitor', () => {
      const monitor = new ProviderHealthMonitor();
      monitor.recordFailure('jamendo', {
        latencyMs: 120,
        errorCode: 'INVALID_CREDENTIALS',
        errorMessage:
          'Rejected Authorization: Bearer supersecret_token_999 for admin@example.com?api_key=AIzaSyFakeKeyValue123456',
      });

      const snapshot = monitor.getSnapshot('jamendo', { configured: true, enabled: true });
      assert.ok(snapshot.lastErrorMessage);
      assert.ok(!snapshot.lastErrorMessage.includes('supersecret_token_999'));
      assert.ok(!snapshot.lastErrorMessage.includes('admin@example.com'));
      assert.ok(!snapshot.lastErrorMessage.includes('AIzaSyFakeKeyValue123456'));
      assert.ok(snapshot.lastErrorMessage.includes('[REDACTED]'));
    });
  });

  describe('3. Frontend URL, CSS Artwork, Error Link & Playlist Input Sanitization', () => {
    it('blocks XSS schemes, path traversal, and CSS url() breakout in artwork and image helpers', () => {
      assert.equal(sanitizeExternalUrl('/src/assets/../../etc/passwd'), null);
      assert.equal(sanitizeExternalUrl('/src/assets//evil.jpg'), null);
      assert.equal(sanitizeExternalUrl('https://user:pass@example.com/a.jpg'), null);

      assert.equal(
        sanitizeSafeCssArtworkUrl('https://cdn.example.com/cover.jpg");background:url(//evil.com'),
        null,
      );
      assert.equal(sanitizeSafeCssArtworkUrl('javascript:alert(1)'), null);
      assert.equal(sanitizeSafeCssArtworkUrl('blob:https://app.example/123'), null);
      assert.equal(
        sanitizeSafeCssArtworkUrl('https://audius.co/art/cover.webp'),
        'https://audius.co/art/cover.webp',
      );

      assert.equal(sanitizeSafeImageUrl('data:text/html,<script>alert(1)</script>'), null);
      assert.equal(
        sanitizeSafeImageUrl('blob:https://app.example/valid-offline-art', { allowBlob: true }),
        'blob:https://app.example/valid-offline-art',
      );
    });

    it('sanitizes externalUrl in PlaybackError and validates cloud playlist artworkUrl', () => {
      const errWithUnsafeUrl = createPlaybackError({
        code: 'EXTERNAL_ONLY',
        message: 'Track requires external playback.',
        externalUrl: 'javascript:alert(document.cookie)',
      });
      assert.equal(errWithUnsafeUrl.externalUrl, null);

      const errWithSafeUrl = createPlaybackError({
        code: 'EXTERNAL_ONLY',
        message: 'Track requires external playback.',
        externalUrl: 'https://audius.co/artist/track',
      });
      assert.equal(errWithSafeUrl.externalUrl, 'https://audius.co/artist/track');

      assert.equal(
        validateSafePlaylistArtworkUrl('/src/assets/covers/ambient.jpg'),
        '/src/assets/covers/ambient.jpg',
      );
      assert.throws(
        () => validateSafePlaylistArtworkUrl('/src/assets/../../secret'),
        SupabaseServiceError,
      );
      assert.throws(
        () => validateSafePlaylistArtworkUrl('http://127.0.0.1/internal.png'),
        SupabaseServiceError,
      );
    });
  });
});
