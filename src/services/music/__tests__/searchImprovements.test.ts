import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  normalizeSearchText,
  sortAlbums,
  sortArtists,
  sortTracks,
} from '../core/MusicEngine';
import { SearchCache } from '../core/SearchCache';
import {
  buildClientSearchCacheKey,
  clearClientSearchCache,
  musicApiClient,
} from '../client/MusicApiClient';
import type { UnifiedAlbum, UnifiedArtist, UnifiedSearchResponse, UnifiedTrack } from '../core/types';

function makeTrack(overrides: Partial<UnifiedTrack> = {}): UnifiedTrack {
  return {
    id: overrides.id ?? 'jamendo:1',
    providerId: overrides.providerId ?? 'jamendo',
    providerTrackId: overrides.providerTrackId ?? overrides.id ?? '1',
    title: overrides.title ?? 'Default Song',
    artist: overrides.artist ?? 'Default Artist',
    artistId: overrides.artistId ?? null,
    album: overrides.album !== undefined ? overrides.album : 'Studio Album',
    albumId: overrides.albumId ?? null,
    duration: overrides.duration !== undefined ? overrides.duration : 210,
    artworkUrl: overrides.artworkUrl !== undefined ? overrides.artworkUrl : 'https://img.example.com/a.jpg',
    releaseDate: overrides.releaseDate ?? '2024-05-01',
    genre: overrides.genre ?? 'Pop',
    sourceUrl: overrides.sourceUrl !== undefined ? overrides.sourceUrl : 'https://example.com/track/1',
    playbackType: overrides.playbackType ?? 'direct-audio',
    availability: overrides.availability ?? 'available',
    explicit: overrides.explicit ?? false,
    metadata: overrides.metadata ?? {},
    ...overrides,
  };
}

function makeAlbum(overrides: Partial<UnifiedAlbum> = {}): UnifiedAlbum {
  return {
    id: overrides.id ?? 'jamendo:album:1',
    providerId: overrides.providerId ?? 'jamendo',
    providerAlbumId: overrides.providerAlbumId ?? overrides.id ?? 'album-1',
    title: overrides.title ?? 'Default Album',
    artist: overrides.artist ?? 'Default Artist',
    artistId: overrides.artistId ?? null,
    artworkUrl: overrides.artworkUrl !== undefined ? overrides.artworkUrl : 'https://img.example.com/album.jpg',
    releaseDate: overrides.releaseDate ?? '2024-01-01',
    trackCount: overrides.trackCount ?? 10,
    tracks: overrides.tracks ?? [],
    sourceUrl: overrides.sourceUrl ?? null,
    metadata: overrides.metadata ?? {},
    ...overrides,
  };
}

function makeArtist(overrides: Partial<UnifiedArtist> = {}): UnifiedArtist {
  return {
    id: overrides.id ?? 'jamendo:artist:1',
    providerId: overrides.providerId ?? 'jamendo',
    providerArtistId: overrides.providerArtistId ?? overrides.id ?? 'artist-1',
    name: overrides.name ?? 'Default Artist',
    artworkUrl: overrides.artworkUrl !== undefined ? overrides.artworkUrl : 'https://img.example.com/artist.jpg',
    biography: overrides.biography ?? null,
    genres: overrides.genres ?? ['Pop'],
    albums: overrides.albums ?? [],
    sourceUrl: overrides.sourceUrl ?? null,
    metadata: overrides.metadata ?? {},
    ...overrides,
  };
}

// ============================================================================
// 1. Unicode / Multilingual Normalization
// ============================================================================
test('normalizeSearchText preserves non-Latin scripts and Indic combining marks while stripping Latin diacritics', () => {
  assert.equal(normalizeSearchText('Café del Mar!'), 'cafe del mar');
  assert.equal(normalizeSearchText('அனிருத் - Master'), 'அனிருத் master');
  assert.equal(normalizeSearchText('अरिजीत सिंह'), 'अरिजीत सिंह');
  assert.equal(normalizeSearchText('Lo-Fi  Beats'), 'lo fi beats');
});

test('sortTracks ranks non-Latin (Tamil / Hindi) matches accurately instead of dropping them', () => {
  const tracks = [
    makeTrack({ id: 't1', title: 'Random Pop', artist: 'Someone' }),
    makeTrack({ id: 't2', title: 'அரபிக் குத்து', artist: 'அனிருத்' }),
    makeTrack({ id: 't3', title: 'கேஸ்ரியா', artist: 'அரிஜித்' }),
  ];

  const ranked = sortTracks(tracks, 'relevance', 'அனிருத்');
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].id, 't2');
});

// ============================================================================
// 2. Prefix & Fuzzy Typo Matching
// ============================================================================
test('sortTracks keeps and ranks prefix matches (e.g. beethov -> Beethoven)', () => {
  const tracks = [
    makeTrack({ id: 't1', title: 'Evening Jazz', artist: 'Blue Trio' }),
    makeTrack({ id: 't2', title: 'Moonlight Sonata', artist: 'Ludwig van Beethoven' }),
  ];

  const ranked = sortTracks(tracks, 'relevance', 'beethov');
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].id, 't2');
});

test('sortTracks matches minor typos and adjacent transpositions via bounded Damerau-Levenshtein', () => {
  const tracks = [
    makeTrack({ id: 't1', title: 'Totally Unrelated', artist: 'Nobody' }),
    makeTrack({ id: 't2', title: 'Bohemian Rhapsody', artist: 'Queen' }),
    makeTrack({ id: 't3', title: 'Yellow', artist: 'Coldplay' }),
  ];

  const typoSong = sortTracks(tracks, 'relevance', 'bohemien');
  assert.equal(typoSong[0]?.id, 't2');

  const transposedArtist = sortTracks(tracks, 'relevance', 'coldpaly');
  assert.equal(transposedArtist[0]?.id, 't3');
});

test('sortArtists ranks exact match ahead of prefix and fuzzy matches', () => {
  const artists = [
    makeArtist({ id: 'a1', name: 'Coldplayish' }),
    makeArtist({ id: 'a2', name: 'Coldplay' }),
    makeArtist({ id: 'a3', name: 'Goldplay' }),
  ];

  const ranked = sortArtists(artists, 'relevance', 'coldplay');
  assert.equal(ranked[0]?.id, 'a2');
});

// ============================================================================
// 3. Compact / Hyphen-Insensitive Matching
// ============================================================================
test('sortTracks matches space/hyphen-collapsed queries like lofi against Lo-Fi', () => {
  const tracks = [
    makeTrack({ id: 't1', title: 'Heavy Metal Thunder', artist: 'Rock Band' }),
    makeTrack({ id: 't2', title: 'Lo-Fi Midnight Rain', artist: 'Chillhop' }),
  ];

  const ranked = sortTracks(tracks, 'relevance', 'lofi');
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].id, 't2');
});

// ============================================================================
// 4. Combined "Title Artist" Query Boosting
// ============================================================================
test('sortTracks boosts exact combined Title + Artist match to #1', () => {
  const tracks = [
    makeTrack({ id: 't1', title: 'Blinding Lights (Piano Cover)', artist: 'Karaoke Band' }),
    makeTrack({ id: 't2', title: 'Blinding Lights', artist: 'The Weeknd' }),
    makeTrack({ id: 't3', title: 'Starboy', artist: 'The Weeknd' }),
  ];

  const ranked = sortTracks(tracks, 'relevance', 'Blinding Lights Weeknd');
  assert.equal(ranked[0]?.id, 't2');
});

test('sortAlbums boosts exact combined Album + Artist match to #1', () => {
  const albums = [
    makeAlbum({ id: 'al1', title: 'After Hours', artist: 'Tribute Band' }),
    makeAlbum({ id: 'al2', title: 'After Hours', artist: 'The Weeknd' }),
  ];

  const ranked = sortAlbums(albums, 'relevance', 'After Hours Weeknd');
  assert.equal(ranked[0]?.id, 'al2');
});

// ============================================================================
// 5. Cache Normalization, In-Flight Deduplication & bypassCache
// ============================================================================
test('SearchCache and client cache normalize extra whitespace and parameter order', () => {
  const serverKeyA = SearchCache.buildKey({
    query: '  The   Weeknd ',
    types: ['artist', 'track'],
    providers: ['jamendo', 'audius'],
    page: 1,
    limit: 12,
    sort: 'relevance',
    includeMockFallback: false,
  });
  const serverKeyB = SearchCache.buildKey({
    query: 'the weeknd',
    types: ['track', 'artist'],
    providers: ['audius', 'jamendo'],
    page: 1,
    limit: 12,
    sort: 'relevance',
    includeMockFallback: false,
  });
  assert.equal(serverKeyA, serverKeyB);

  const clientKeyA = buildClientSearchCacheKey({
    query: '  Lo-Fi   Beats ',
    types: ['album', 'track'],
    providers: ['jiosaavn', 'audius'],
    page: 1,
    limit: 12,
    sort: 'relevance',
  });
  const clientKeyB = buildClientSearchCacheKey({
    query: 'lo-fi beats',
    types: ['track', 'album'],
    providers: ['audius', 'jiosaavn'],
    page: 1,
    limit: 12,
    sort: 'relevance',
  });
  assert.equal(clientKeyA, clientKeyB);
});

test('musicApiClient.search deduplicates concurrent identical calls and respects bypassCache', async () => {
  clearClientSearchCache();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  const mockPayload: UnifiedSearchResponse = {
    query: 'ambient',
    types: ['track'],
    page: 1,
    limit: 12,
    sort: 'relevance',
    fromCache: false,
    durationMs: 12,
    tracks: [makeTrack({ id: 't1', title: 'Ambient Waves', artist: 'Zen' })],
    albums: [],
    artists: [],
    deduplicatedTracks: 0,
    deduplicatedAlbums: 0,
    deduplicatedArtists: 0,
    partialFailure: false,
    hasMore: false,
    usedMockFallback: false,
    providerStatuses: [],
  };

  globalThis.fetch = (async () => {
    fetchCalls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify(mockPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const [resA, resB] = await Promise.all([
      musicApiClient.search({ query: 'ambient', types: ['track'] }),
      musicApiClient.search({ query: '  ambient ', types: ['track'] }),
    ]);

    assert.equal(fetchCalls, 1, 'concurrent identical searches should share one fetch');
    assert.equal(resA.tracks.length, 1);
    assert.equal(resB.tracks.length, 1);

    // Subsequent call hits client cache
    const resCached = await musicApiClient.search({ query: 'ambient', types: ['track'] });
    assert.equal(fetchCalls, 1, 'repeat search should hit client cache');
    assert.equal(resCached.fromCache, true);

    // bypassCache forces a fresh fetch
    await musicApiClient.search({ query: 'ambient', types: ['track'], bypassCache: true });
    assert.equal(fetchCalls, 2, 'bypassCache should trigger a fresh network request');
  } finally {
    globalThis.fetch = originalFetch;
    clearClientSearchCache();
  }
});

// ============================================================================
// 6. UI Hygiene: No Provider Names Exposed in SearchScreen
// ============================================================================
test('SearchScreen and ExploreScreen remain free of provider label helpers and badges', () => {
  for (const relPath of ['src/screens/SearchScreen.tsx', 'src/screens/ExploreScreen.tsx']) {
    const source = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
    assert.equal(source.includes('ProviderBadge'), false, `${relPath} must not use ProviderBadge`);
    assert.equal(source.includes('formatProviderLabel'), false, `${relPath} must not use formatProviderLabel`);
    assert.equal(source.includes('getMusicProviderLabel'), false, `${relPath} must not use getMusicProviderLabel`);
  }
});
