import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import createExpoConfig from '../../../../app.config';
import { useNavigationStore } from '../../../core/store/navigationStore';
import type { MusicProviderId } from '../../music/core/types';
import { type AdapterEvent, PlaybackEventBus } from '../../playback/PlaybackEvents';
import { PlaybackManager } from '../../playback/PlaybackManager';
import type { PlaybackAdapter, PlaybackLoadOptions } from '../../playback/PlaybackProvider';
import { PlaybackRegistry } from '../../playback/PlaybackRegistry';
import {
  FULL_DIRECT_AUDIO_CAPABILITIES,
  type PlayableTrack,
} from '../../playback/PlaybackState';
import { validateSafeAvatarUrl } from '../../supabase/auth';
import { StructuredLogger } from '../logger';
import { InMemoryRateLimiter } from '../rateLimiter';
import {
  isOriginAllowed,
  parseAllowedOrigins,
  validateSafeEntityParams,
} from '../serverSecurity';

function createTrackingAdapter(
  id: string,
  providerMatch: PlayableTrack['providerId'],
): PlaybackAdapter & {
  isCurrentlyPlaying: boolean;
  stopCalls: number;
  lastVolume: number;
} {
  const bus = new PlaybackEventBus<AdapterEvent>();
  const adapter = {
    id,
    displayName: `Test ${id}`,
    supportedModes: ['direct-audio'] as const,
    isCurrentlyPlaying: false,
    stopCalls: 0,
    lastVolume: 1,
    canHandle: (track: PlayableTrack) => track.providerId === providerMatch,
    getCapabilities: () => FULL_DIRECT_AUDIO_CAPABILITIES,
    subscribe: (listener: (event: AdapterEvent) => void) => bus.subscribe(listener),
    async load(_track: PlayableTrack, options: PlaybackLoadOptions) {
      adapter.lastVolume = options.volume;
      adapter.isCurrentlyPlaying = options.autoPlay;
      bus.emit({ type: 'status', status: options.autoPlay ? 'playing' : 'paused' });
    },
    async play() {
      adapter.isCurrentlyPlaying = true;
      bus.emit({ type: 'status', status: 'playing' });
    },
    async pause() {
      adapter.isCurrentlyPlaying = false;
      bus.emit({ type: 'status', status: 'paused' });
    },
    async resume() {
      adapter.isCurrentlyPlaying = true;
      bus.emit({ type: 'status', status: 'playing' });
    },
    async seek() {},
    async setVolume(volume: number) {
      adapter.lastVolume = volume;
    },
    async setMuted() {},
    async stop() {
      adapter.stopCalls += 1;
      adapter.isCurrentlyPlaying = false;
    },
    async dispose() {
      await adapter.stop();
      bus.clear();
    },
  };
  return adapter;
}

function makeTrack(
  id: string,
  providerId: PlayableTrack['providerId'],
): PlayableTrack {
  return {
    id,
    providerId,
    providerTrackId: id,
    title: `Track ${id}`,
    artist: 'Test Artist',
    artistId: 'artist-1',
    album: 'Test Album',
    albumId: 'album-1',
    artworkUrl: null,
    durationSec: 180,
    playbackMethod: 'direct-audio',
    streamUrl: 'https://archive.org/download/sample/test.mp3',
    sourceUrl: 'https://archive.org/details/sample',
    availabilityStatus: 'available',
    genre: 'Ambient',
    releaseYear: 2026,
    plays: 0,
    addedAt: '2026-01-01',
  };
}

describe('Phase 7: Production Readiness, Security, Reliability & Deployment', () => {
  describe('1. Rate Limiter & Structured Safe Logging', () => {
    it('enforces per-key quotas, resets after window, and bounds tracked key cardinality', () => {
      const limiter = new InMemoryRateLimiter({
        windowMs: 10_000,
        maxRequests: 2,
        maxTrackedKeys: 100,
      });

      const t0 = 1_000_000;
      const first = limiter.check('search:1.2.3.4', t0);
      const second = limiter.check('search:1.2.3.4', t0 + 100);
      const third = limiter.check('search:1.2.3.4', t0 + 200);
      const otherIp = limiter.check('search:5.6.7.8', t0 + 200);

      assert.equal(first.allowed, true);
      assert.equal(first.remaining, 1);
      assert.equal(second.allowed, true);
      assert.equal(second.remaining, 0);
      assert.equal(third.allowed, false);
      assert.ok(third.retryAfterSec >= 9);
      assert.equal(otherIp.allowed, true);

      // Resets cleanly after window elapses
      const afterWindow = limiter.check('search:1.2.3.4', t0 + 10_001);
      assert.equal(afterWindow.allowed, true);

      // Bounds tracked keys when many distinct IPs arrive
      for (let i = 0; i < 150; i += 1) {
        limiter.check(`search:10.0.0.${i}`, t0 + 10_002);
      }
      assert.ok(limiter.getTrackedKeyCount() <= 100);
    });

    it('redacts secrets, tokens, passwords, and emails from structured logs and tracks latency', () => {
      const captured: unknown[] = [];
      const logger = new StructuredLogger({
        sink: (entry) => captured.push(entry),
      });

      const entry = logger.error('auth_error', 'Failed for user@example.com with Bearer supersecretjwtvalue123', {
        password: 'MyPassword123!',
        client_secret: 'sb_secret_superprivatekey',
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYXV0aCJ9.signaturetoken123',
        nested: {
          apiKey: 'AIzaSyFakeKeyValue123456789012345678',
          safeField: 'audius',
        },
      });

      const serialized = JSON.stringify(entry);
      assert.ok(!serialized.includes('MyPassword123!'));
      assert.ok(!serialized.includes('sb_secret_superprivatekey'));
      assert.ok(!serialized.includes('AIzaSyFakeKeyValue'));
      assert.ok(!serialized.includes('user@example.com'));
      assert.ok(!serialized.includes('supersecretjwtvalue123'));
      assert.ok(serialized.includes('[REDACTED]'));
      assert.ok(serialized.includes('audius'));
      assert.equal(captured.length, 1);

      logger.recordHttpMetric({ route: '/music/search', status: 200, durationMs: 120, isSearch: true });
      logger.recordHttpMetric({ route: '/music/search', status: 200, durationMs: 380, isSearch: true });
      const metrics = logger.getMetrics();
      assert.equal(metrics.totalRequests, 2);
      assert.equal(metrics.searchRequests, 2);
      assert.equal(metrics.avgLatencyMs, 250);
      assert.equal(metrics.p95LatencyMs, 380);
    });
  });

  describe('2. Server Security: CORS, Entity Params & Avatar URL Hardening', () => {
    it('enforces explicit CORS allowlist and rejects wildcard or unauthorized origins', () => {
      const allowed = parseAllowedOrigins(
        '*, https://unifiedmusic.app, http://localhost:5173',
        'https://api.unifiedmusic.app',
      );
      assert.equal(allowed.has('*'), false);
      assert.equal(allowed.has('https://unifiedmusic.app'), true);
      assert.equal(allowed.has('https://api.unifiedmusic.app'), true);

      assert.equal(
        isOriginAllowed({
          originHeader: undefined,
          hostHeader: 'localhost:3000',
          allowedOrigins: allowed,
        }),
        true,
      );
      assert.equal(
        isOriginAllowed({
          originHeader: 'http://localhost:3000',
          hostHeader: 'localhost:3000',
          allowedOrigins: allowed,
        }),
        true,
      );
      assert.equal(
        isOriginAllowed({
          originHeader: 'https://unifiedmusic.app',
          hostHeader: 'api.unifiedmusic.app',
          allowedOrigins: allowed,
        }),
        true,
      );
      assert.equal(
        isOriginAllowed({
          originHeader: 'https://evil-attacker.example',
          hostHeader: 'api.unifiedmusic.app',
          allowedOrigins: allowed,
        }),
        false,
      );
    });

    it('rejects path traversal, control characters, and unknown providers in entity routes', () => {
      const allowedProviders = new Set<MusicProviderId>([
        'archive',
        'audius',
        'openverse',
        'wikimedia',
      ]);

      const valid = validateSafeEntityParams('audius', 'track_12345', allowedProviders);
      assert.equal(valid.providerId, 'audius');
      assert.equal(valid.entityId, 'track_12345');

      assert.throws(() =>
        validateSafeEntityParams('audius', '../../etc/passwd', allowedProviders),
      );
      assert.throws(() =>
        validateSafeEntityParams('audius', 'bad\u0000id', allowedProviders),
      );
      assert.throws(() =>
        validateSafeEntityParams('audius', 'foo\\bar', allowedProviders),
      );
      assert.throws(() =>
        validateSafeEntityParams('unknown-provider', '123', allowedProviders),
      );
    });

    it('blocks private IPv4/IPv6 ranges and non-HTTP schemes in avatar URLs', () => {
      assert.equal(
        validateSafeAvatarUrl('https://cdn.example.com/avatar.webp'),
        'https://cdn.example.com/avatar.webp',
      );

      for (const unsafe of [
        'http://127.0.0.1/a.png',
        'http://172.16.0.5/internal.png',
        'http://172.31.255.1/internal.png',
        'http://169.254.169.254/latest/meta-data/',
        'http://0.0.0.0/avatar.png',
        'http://printer.local/a.png',
        'http://[fc00::1]/a.png',
        'javascript:alert(1)',
      ]) {
        assert.throws(() => validateSafeAvatarUrl(unsafe), `Expected ${unsafe} to be rejected`);
      }
    });
  });

  describe('3. Playback Exclusivity & Audio Interruption Handling', () => {
    it('guarantees only one provider adapter can ever play at a time when switching sources', async () => {
      const registry = new PlaybackRegistry();
      const archiveAdapter = createTrackingAdapter('archive-a', 'internet-archive');
      const audiusAdapter = createTrackingAdapter('audius-a', 'audius');
      const wikimediaAdapter = createTrackingAdapter('wikimedia-a', 'wikimedia');

      registry.register(archiveAdapter);
      registry.register(audiusAdapter);
      registry.register(wikimediaAdapter);

      const manager = new PlaybackManager({ registry });

      const t1 = makeTrack('t1', 'internet-archive');
      const t2 = makeTrack('t2', 'audius');
      const t3 = makeTrack('t3', 'wikimedia');

      await manager.playTrack(t1, [t1, t2, t3]);
      assert.equal(archiveAdapter.isCurrentlyPlaying, true);
      assert.equal(audiusAdapter.isCurrentlyPlaying, false);
      assert.equal(wikimediaAdapter.isCurrentlyPlaying, false);

      await manager.nextTrack();
      assert.equal(archiveAdapter.isCurrentlyPlaying, false);
      assert.equal(audiusAdapter.isCurrentlyPlaying, true);
      assert.equal(wikimediaAdapter.isCurrentlyPlaying, false);

      await manager.nextTrack();
      assert.equal(archiveAdapter.isCurrentlyPlaying, false);
      assert.equal(audiusAdapter.isCurrentlyPlaying, false);
      assert.equal(wikimediaAdapter.isCurrentlyPlaying, true);

      // Android audio focus interruption (phone call -> pause -> resume)
      await manager.handleAudioInterruption({ type: 'interruption-began' });
      assert.equal(manager.getSnapshot().status, 'paused');
      assert.equal(wikimediaAdapter.isCurrentlyPlaying, false);

      await manager.handleAudioInterruption({
        type: 'interruption-ended',
        shouldResume: true,
      });
      assert.equal(manager.getSnapshot().status, 'playing');
      assert.equal(wikimediaAdapter.isCurrentlyPlaying, true);

      // Ducking & unducking restores volume cleanly
      await manager.setVolume(0.8);
      await manager.handleAudioInterruption({ type: 'duck' });
      assert.ok(manager.getSnapshot().volume < 0.5);
      await manager.handleAudioInterruption({ type: 'unduck' });
      assert.equal(manager.getSnapshot().volume, 0.8);

      // Headphone unplug (becoming-noisy) pauses and does NOT auto-resume
      await manager.handleAudioInterruption({ type: 'becoming-noisy' });
      assert.equal(manager.getSnapshot().status, 'paused');
      await manager.handleAudioInterruption({
        type: 'interruption-ended',
        shouldResume: true,
      });
      assert.equal(manager.getSnapshot().status, 'paused');

      await manager.dispose();
    });
  });

  describe('4. Phase 7 Database Migration, Navigation & Deployment Configs', () => {
    it('verifies Phase 7 SQL migration includes atomic RPC, indexes, search_path, and non-destructive updates', () => {
      const sqlPath = path.resolve(
        process.cwd(),
        'supabase/migrations/20261215000400_phase7_production_optimization.sql',
      );
      const sql = fs.readFileSync(sqlPath, 'utf8');

      assert.ok(sql.includes('SET search_path = public'));
      assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.reorder_playlist_tracks'));
      assert.ok(sql.includes('SECURITY INVOKER'));
      assert.ok(sql.includes('auth.uid()'));
      assert.ok(sql.includes('idx_listening_history_user_provider_played'));
      assert.ok(sql.includes('idx_playlist_tracks_playlist_track_id'));
      assert.ok(!/\bDROP\s+TABLE\b/i.test(sql));
      assert.ok(!/\bTRUNCATE\b/i.test(sql));
    });

    it('verifies Expo Android config, EAS profiles, and referenced icon/splash assets exist', () => {
      const config = createExpoConfig();
      assert.equal(config.name, 'Melody X');
      assert.equal(config.slug, 'melody-x');
      assert.equal(config.scheme, 'unifiedmusic');
      assert.equal(config.android.package, 'com.unifiedmusic.app');
      assert.ok(
        config.android.permissions.includes(
          'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
        ),
      );
      assert.ok(
        config.android.blockedPermissions.includes('android.permission.RECORD_AUDIO'),
      );

      for (const relAsset of [
        config.icon,
        config.splash.image,
        config.android.adaptiveIcon.foregroundImage,
      ]) {
        const fullPath = path.resolve(process.cwd(), relAsset);
        assert.ok(fs.existsSync(fullPath), `Missing Expo asset: ${relAsset}`);
      }

      const easRaw = fs.readFileSync(path.resolve(process.cwd(), 'eas.json'), 'utf8');
      const eas = JSON.parse(easRaw) as {
        build: {
          development: { android: { buildType: string } };
          preview: { android: { buildType: string } };
          production: { android: { buildType: string } };
        };
      };
      assert.equal(eas.build.development.android.buildType, 'apk');
      assert.equal(eas.build.preview.android.buildType, 'apk');
      assert.equal(eas.build.production.android.buildType, 'app-bundle');
    });

    it('verifies shared Web/Android navigation stack, modals, and back-button unwinding', () => {
      const nav = useNavigationStore.getState();
      nav.navigate('home');
      nav.navigate('search');
      nav.openAlbum('alb-01');
      nav.setExpandedPlayerOpen(true);

      assert.equal(useNavigationStore.getState().isExpandedPlayerOpen, true);
      assert.equal(useNavigationStore.getState().canGoBack(), true);

      // First back closes expanded player without popping screen stack
      useNavigationStore.getState().goBack();
      assert.equal(useNavigationStore.getState().isExpandedPlayerOpen, false);
      assert.equal(useNavigationStore.getState().currentView.name, 'album');

      // Second back returns to Search
      useNavigationStore.getState().goBack();
      assert.equal(useNavigationStore.getState().currentView.name, 'search');
    });
  });
});
