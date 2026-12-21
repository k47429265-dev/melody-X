import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeTopSearchResult,
  computeTrackRelevanceScore,
  extractTrackPopularityScore,
  normalizeQueryForSearch,
  parseQueryForRelevance,
  sortAlbums,
  sortArtists,
  sortTracks,
} from '../core/MusicEngine.ts';
import { deduplicateTracks } from '../core/MusicDeduplicator.ts';
import { SearchCache } from '../core/SearchCache.ts';
import { buildClientSearchCacheKey } from '../client/MusicApiClient.ts';
import type { UnifiedAlbum, UnifiedArtist, UnifiedTrack } from '../core/types.ts';

function makeTrack(overrides: Partial<UnifiedTrack> = {}): UnifiedTrack {
  return {
    id: overrides.id ?? 'jiosaavn:1',
    providerId: overrides.providerId ?? 'jiosaavn',
    providerTrackId: overrides.providerTrackId ?? overrides.id ?? '1',
    title: overrides.title ?? 'Default Song',
    artist: overrides.artist ?? 'Default Artist',
    artistId: overrides.artistId ?? null,
    album: overrides.album !== undefined ? overrides.album : 'Studio Album',
    albumId: overrides.albumId ?? null,
    duration: overrides.duration !== undefined ? overrides.duration : 205,
    artworkUrl:
      overrides.artworkUrl !== undefined ? overrides.artworkUrl : 'https://img.example.com/cover.jpg',
    releaseDate: overrides.releaseDate ?? '2020-01-01',
    genre: overrides.genre ?? 'Pop',
    sourceUrl: overrides.sourceUrl !== undefined ? overrides.sourceUrl : 'https://example.com/t/1',
    playbackType: overrides.playbackType ?? 'direct-audio',
    availability: overrides.availability ?? 'available',
    explicit: overrides.explicit ?? false,
    metadata: overrides.metadata ?? {},
    ...overrides,
  };
}

function makeArtist(overrides: Partial<UnifiedArtist> = {}): UnifiedArtist {
  return {
    id: overrides.id ?? 'audius:artist:1',
    providerId: overrides.providerId ?? 'audius',
    providerArtistId: overrides.providerArtistId ?? overrides.id ?? 'a1',
    name: overrides.name ?? 'Default Artist',
    artworkUrl:
      overrides.artworkUrl !== undefined ? overrides.artworkUrl : 'https://img.example.com/a.jpg',
    biography: overrides.biography ?? null,
    genres: overrides.genres ?? ['Pop'],
    albums: overrides.albums ?? [],
    sourceUrl: overrides.sourceUrl ?? null,
    metadata: overrides.metadata ?? {},
    ...overrides,
  };
}

function makeAlbum(overrides: Partial<UnifiedAlbum> = {}): UnifiedAlbum {
  return {
    id: overrides.id ?? 'jiosaavn:album:1',
    providerId: overrides.providerId ?? 'jiosaavn',
    providerAlbumId: overrides.providerAlbumId ?? overrides.id ?? 'al1',
    title: overrides.title ?? 'Default Album',
    artist: overrides.artist ?? 'Default Artist',
    artistId: overrides.artistId ?? null,
    artworkUrl:
      overrides.artworkUrl !== undefined ? overrides.artworkUrl : 'https://img.example.com/al.jpg',
    releaseDate: overrides.releaseDate ?? '2020-03-20',
    trackCount: overrides.trackCount ?? 12,
    tracks: overrides.tracks ?? [],
    sourceUrl: overrides.sourceUrl ?? null,
    metadata: overrides.metadata ?? {},
    ...overrides,
  };
}

test('Believer prioritizes Imagine Dragons original over obscure same-title tracks and partials', () => {
  const candidates = [
    makeTrack({
      id: 'partial',
      title: 'I Am A True Believer Tonight',
      artist: 'Someone Else',
      metadata: { playCount: 1_000_000 },
    }),
    makeTrack({
      id: 'obscure',
      title: 'Believer',
      artist: 'Bedroom Indie Band',
      metadata: { playCount: 120 },
    }),
    makeTrack({
      id: 'cover',
      title: 'Believer (Karaoke Tribute)',
      artist: 'Karaoke Stars',
      metadata: { playCount: 500_000 },
    }),
    makeTrack({
      id: 'id-believer',
      title: 'Believer',
      artist: 'Imagine Dragons',
      album: 'Evolve',
      metadata: { playCount: 1_800_000_000, isVerified: true },
    }),
  ];

  const ranked = sortTracks(candidates, 'relevance', 'Believer');
  assert.equal(ranked[0]?.id, 'id-believer');
  assert.equal(ranked[1]?.id, 'obscure');
  assert.ok(ranked.findIndex((t) => t.id === 'cover') > ranked.findIndex((t) => t.id === 'obscure'));
});

test('Believer Imagine Dragons, reversed order, and "by" connector beat title-stuffed cover spam', () => {
  const original = makeTrack({
    id: 'orig',
    title: 'Believer',
    artist: 'Imagine Dragons',
    album: 'Evolve',
    metadata: { playCount: 1_200_000_000, isVerified: true },
  });
  const spam = makeTrack({
    id: 'spam',
    title: 'Believer Imagine Dragons Cover',
    artist: 'Random Cover Guy',
    album: 'YouTube Covers',
    metadata: { playCount: 250_000 },
  });
  const lyricReupload = makeTrack({
    id: 'lyric',
    title: 'Believer Imagine Dragons Lyric Video',
    artist: 'Lyrics Hub',
    metadata: { playCount: 8_000_000 },
  });

  for (const query of [
    'Believer Imagine Dragons',
    'imagine dragons believer',
    'Believer by Imagine Dragons',
    '  "BELIEVER"  —  Imagine   Dragons  ',
  ]) {
    const ranked = sortTracks([spam, lyricReupload, original], 'relevance', query);
    assert.equal(ranked[0]?.id, 'orig', `Expected original track first for "${query}"`);
  }
});

test('Popularity alone never overrides an exact artist match (Perfect Ed Sheeran)', () => {
  const exactArtist = makeTrack({
    id: 'ed-perfect',
    title: 'Perfect',
    artist: 'Ed Sheeran',
    album: 'Divide',
    metadata: { playCount: 500 },
  });
  const megaPopularWrongArtist = makeTrack({
    id: 'wrong-artist',
    title: 'Perfect',
    artist: 'Mega Pop Star',
    album: 'Greatest Hits',
    metadata: { playCount: 5_000_000_000, popularity: 100, isVerified: true },
  });

  const ranked = sortTracks([megaPopularWrongArtist, exactArtist], 'relevance', 'Perfect Ed Sheeran');
  assert.equal(ranked[0]?.id, 'ed-perfect');
});

test('Required test queries rank expected originals first (Shape of You, Faded, Blinding Lights, Stay)', () => {
  const shapeOrig = makeTrack({
    id: 'shape-orig',
    title: 'Shape of You',
    artist: 'Ed Sheeran',
    album: 'Divide',
    metadata: { playCount: 3_500_000_000, isVerified: true },
  });
  const shapeLullaby = makeTrack({
    id: 'shape-lullaby',
    title: 'Shape of You (Lullaby Version)',
    artist: 'Rockabye Baby',
    metadata: { playCount: 50_000 },
  });
  assert.equal(sortTracks([shapeLullaby, shapeOrig], 'relevance', 'Shape of You')[0]?.id, 'shape-orig');

  const fadedOrig = makeTrack({
    id: 'faded-orig',
    title: 'Faded',
    artist: 'Alan Walker',
    album: 'Different World',
    metadata: { playCount: 2_100_000_000 },
  });
  const fadedCover = makeTrack({
    id: 'faded-cover',
    title: 'Faded Alan Walker Piano Cover',
    artist: 'Piano Tutor',
    metadata: { playCount: 90_000 },
  });
  assert.equal(sortTracks([fadedCover, fadedOrig], 'relevance', 'Faded Alan Walker')[0]?.id, 'faded-orig');

  const blindingOrig = makeTrack({
    id: 'bl-orig',
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    metadata: { playCount: 4_000_000_000, isVerified: true },
  });
  const blindingRemix = makeTrack({
    id: 'bl-8d',
    title: 'Blinding Lights (8D Audio Bass Boosted)',
    artist: 'Random DJ',
    metadata: { playCount: 500_000 },
  });
  assert.equal(sortTracks([blindingRemix, blindingOrig], 'relevance', 'Blinding Lights')[0]?.id, 'bl-orig');

  const stayOrig = makeTrack({
    id: 'stay-orig',
    title: 'Stay',
    artist: 'The Kid LAROI & Justin Bieber',
    album: 'F*CK LOVE 3',
    metadata: { playCount: 2_800_000_000 },
  });
  const stayPartial = makeTrack({
    id: 'stay-partial',
    title: 'Stay With Me Forever Tonight',
    artist: 'Unknown',
    metadata: { playCount: 1_000_000 },
  });
  assert.equal(sortTracks([stayPartial, stayOrig], 'relevance', 'Stay')[0]?.id, 'stay-orig');
});

test('Fuzzy typo matching resolves misspelled "Beliver" to "Believer"', () => {
  const tracks = [
    makeTrack({ id: 'unrelated', title: 'Midnight Highway', artist: 'Neon Cars' }),
    makeTrack({
      id: 'believer',
      title: 'Believer',
      artist: 'Imagine Dragons',
      album: 'Evolve',
      metadata: { playCount: 1_800_000_000 },
    }),
  ];

  const ranked = sortTracks(tracks, 'relevance', 'Beliver');
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0]?.id, 'believer');
});

test('computeTopSearchResult picks Artist for artist name, Song for song query, Album for album query', () => {
  const idArtist = makeArtist({
    id: 'a-id',
    name: 'Imagine Dragons',
    genres: ['Pop Rock'],
    metadata: { followerCount: 50_000_000, isVerified: true },
  });
  const idTrack = makeTrack({
    id: 't-believer',
    title: 'Believer',
    artist: 'Imagine Dragons',
    album: 'Evolve',
    metadata: { playCount: 1_800_000_000, isVerified: true },
  });
  const afterHoursAlbum = makeAlbum({
    id: 'al-after',
    title: 'After Hours',
    artist: 'The Weeknd',
    trackCount: 14,
  });

  const artistTop = computeTopSearchResult({
    query: 'Imagine Dragons',
    tracks: [idTrack],
    albums: [],
    artists: [idArtist],
  });
  assert.equal(artistTop?.kind, 'artist');
  assert.equal(artistTop?.item.id, 'a-id');

  const songTop = computeTopSearchResult({
    query: 'Believer',
    tracks: [idTrack],
    albums: [],
    artists: [idArtist],
  });
  assert.equal(songTop?.kind, 'track');
  assert.equal(songTop?.item.id, 't-believer');

  const albumTop = computeTopSearchResult({
    query: 'After Hours',
    tracks: [],
    albums: [afterHoursAlbum],
    artists: [],
  });
  assert.equal(albumTop?.kind, 'album');
  assert.equal(albumTop?.item.id, 'al-after');
});

test('Cross-provider deduplication keeps best playable source AND highest popularity metadata', () => {
  const ytPopular = makeTrack({
    id: 'youtube:believer',
    providerId: 'youtube',
    providerTrackId: 'yt-believer',
    title: 'Believer',
    artist: 'Imagine Dragons',
    album: 'Evolve',
    duration: 204,
    playbackType: 'official-embed',
    sourceUrl: 'https://www.youtube.com/watch?v=7wtfhZwyrcc',
    metadata: {
      embedUrl: 'https://www.youtube-nocookie.com/embed/7wtfhZwyrcc',
      viewCount: 2_500_000_000,
      isVerified: true,
    },
  });
  const jioDirect = makeTrack({
    id: 'jiosaavn:believer',
    providerId: 'jiosaavn',
    providerTrackId: 'jio-believer',
    title: 'Believer',
    artist: 'Imagine Dragons',
    album: 'Evolve',
    duration: 204,
    playbackType: 'direct-audio',
    metadata: {
      audioStreamUrl: 'https://cdn.example.com/believer.mp3',
      playCount: 40_000,
    },
  });

  const result = deduplicateTracks([ytPopular, jioDirect]);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.providerId, 'jiosaavn');
  assert.equal(result.items[0]?.metadata.viewCount, 2_500_000_000);
  assert.equal(result.items[0]?.metadata.isVerified, true);
  assert.equal(result.items[0]?.alternateSources?.[0]?.providerId, 'youtube');
});

test('Personalization breaks ties without overriding explicit exact query intent', () => {
  const trackA = makeTrack({
    id: 'track-a',
    title: 'Horizon',
    artist: 'Artist A',
    metadata: { playCount: 1000 },
  });
  const trackB = makeTrack({
    id: 'track-b',
    title: 'Horizon',
    artist: 'Artist B',
    metadata: { playCount: 1000 },
  });

  const personalized = sortTracks([trackA, trackB], 'relevance', 'Horizon', undefined, {
    topArtistNames: ['Artist B'],
    favoriteTrackIds: ['track-b'],
  });
  assert.equal(personalized[0]?.id, 'track-b');

  // Must NOT override an exact title+artist match
  const exactOther = makeTrack({
    id: 'exact-a',
    title: 'Horizon',
    artist: 'Artist A',
    metadata: { playCount: 100 },
  });
  const wrongFavorite = makeTrack({
    id: 'wrong-b',
    title: 'Horizon Dreams',
    artist: 'Artist B',
    metadata: { playCount: 1_000_000 },
  });
  const explicitQuery = sortTracks(
    [wrongFavorite, exactOther],
    'relevance',
    'Horizon Artist A',
    undefined,
    {
      topArtistNames: ['Artist B'],
      favoriteTrackIds: ['wrong-b'],
    },
  );
  assert.equal(explicitQuery[0]?.id, 'exact-a');
});

test('normalizeQueryForSearch and cache keys harmonize spacing, quotes, dashes, and ampersands', () => {
  assert.equal(normalizeQueryForSearch('  "Imagine   Dragons"  —  Believer  '), 'Imagine Dragons Believer');
  assert.equal(normalizeQueryForSearch('Calvin Harris & Dua Lipa'), 'Calvin Harris and Dua Lipa');
  assert.equal(normalizeQueryForSearch('Stay ft. Justin Bieber'), 'Stay feat Justin Bieber');

  const keyA = SearchCache.buildKey({
    query: '  "Believer"   Imagine Dragons ',
    types: ['artist', 'track'],
    providers: ['jiosaavn', 'audius'],
    page: 1,
    limit: 12,
    sort: 'relevance',
    includeMockFallback: false,
  });
  const keyB = SearchCache.buildKey({
    query: 'believer imagine dragons',
    types: ['track', 'artist'],
    providers: ['audius', 'jiosaavn'],
    page: 1,
    limit: 12,
    sort: 'relevance',
    includeMockFallback: false,
  });
  assert.equal(keyA, keyB);

  const clientA = buildClientSearchCacheKey({
    query: '  "Shape — of You" ',
    types: ['track', 'album'],
    providers: ['jiosaavn'],
    page: 1,
    limit: 12,
    sort: 'relevance',
  });
  const clientB = buildClientSearchCacheKey({
    query: 'shape of you',
    types: ['album', 'track'],
    providers: ['jiosaavn'],
    page: 1,
    limit: 12,
    sort: 'relevance',
  });
  assert.equal(clientA, clientB);
});

test('extractTrackPopularityScore is strictly bounded and album/artist sorts accept personalization', () => {
  const high = makeTrack({
    metadata: { playCount: 999_999_999_999, viewCount: 999_999_999_999, popularity: 100, isVerified: true },
  });
  assert.ok(extractTrackPopularityScore(high) <= 48);

  const parsed = parseQueryForRelevance('Believer Imagine Dragons');
  const exactScore = computeTrackRelevanceScore(
    makeTrack({ title: 'Believer', artist: 'Imagine Dragons' }),
    parsed,
  );
  assert.ok(exactScore > 600);

  const albums = sortAlbums([makeAlbum({ title: 'Evolve', artist: 'Imagine Dragons' })], 'relevance', 'Evolve', undefined, {
    topArtistNames: ['Imagine Dragons'],
  });
  assert.equal(albums.length, 1);

  const artists = sortArtists([makeArtist({ name: 'Imagine Dragons' })], 'relevance', 'Imagine Dragons', undefined, {
    topArtistNames: ['Imagine Dragons'],
  });
  assert.equal(artists.length, 1);
});

test('TopResultCard never leaks backend provider names or badges', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/music/TopResultCard.tsx'),
    'utf8',
  );
  assert.doesNotMatch(source, /ProviderBadge|formatProviderLabel|getMusicProviderLabel|providerId/);
});
