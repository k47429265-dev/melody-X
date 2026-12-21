import { MusicEngineError, toSafeMusicError } from './errors.ts';
import {
  deduplicateAlbums,
  deduplicateArtists,
  deduplicateTracks,
} from './MusicDeduplicator.ts';
import type { MusicProvider } from './MusicProvider.ts';
import type { MusicRegistry } from './MusicRegistry.ts';
import { ProviderHealthMonitor } from './ProviderHealthMonitor.ts';
import { SearchCache } from './SearchCache.ts';
import type {
  MusicEntityType,
  MusicErrorCode,
  MusicProviderId,
  MusicProviderInfo,
  ProviderHealthSnapshot,
  ProviderListResult,
  ProviderSearchStatus,
  ProviderSingleResult,
  UnifiedAlbum,
  UnifiedArtist,
  UnifiedSearchRequest,
  UnifiedSearchResponse,
  UnifiedSearchSort,
  UnifiedTrack,
} from './types.ts';

const DEFAULT_TYPES: readonly MusicEntityType[] = ['track', 'album', 'artist'];
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 30;
const DEFAULT_TIMEOUT_MS = 7500;

interface SingleProviderExecution {
  readonly status: ProviderSearchStatus;
  readonly tracks: readonly UnifiedTrack[];
  readonly albums: readonly UnifiedAlbum[];
  readonly artists: readonly UnifiedArtist[];
}

function createTimeoutController(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();

  const onParentAbort = () => {
    controller.abort(new DOMException('Cancelled by caller', 'AbortError'));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new DOMException('Provider request timeout', 'AbortError'));
  }, timeoutMs);

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

function parseReleaseTimestamp(dateStr: string | null | undefined): number {
  if (!dateStr) return 0;
  const trimmed = dateStr.trim();
  if (/^\d{4}$/.test(trimmed)) {
    return Date.UTC(Number(trimmed), 0, 1);
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}

const RELEVANCE_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

const DERIVATIVE_TERMS = [
  'remix',
  'cover',
  'karaoke',
  'workout',
  'lullaby',
  'tribute',
  'mashup',
  'ringtone',
  'sped up',
  'slowed',
  '8-bit',
  '8 bit',
  'dj',
  'instrumental',
];

const COVER_SPAM_TERMS = [
  'kidz bop',
  'lullaby',
  'lullapop',
  'rockabye baby',
  'punk goes pop',
  'piano tribute',
  'made famous by',
  'glee cast',
  'vitamin string',
  'music box',
  'karaoke',
  'tribute',
  'workout',
  'cover version',
];

export function normalizeSearchText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactSearchText(normalized: string): string {
  return normalized.replace(/\s+/g, '');
}

function stripTitleSuffixes(value: string | null | undefined): string {
  if (!value) return '';
  return normalizeSearchText(
    value
      .replace(/\s*\([^)]*\)/g, ' ')
      .replace(/\s*\[[^\]]*\]/g, ' ')
      .replace(/\s*-\s*(?:single|ep|deluxe(?:\s+edition)?)$/i, ' '),
  );
}

/**
 * Bounded optimal string alignment (restricted Damerau-Levenshtein) distance.
 * Returns true if `a` and `b` are within `maxDistance` edits (including adjacent transpositions).
 */
function isWithinEditDistance(a: string, b: string, maxDistance: number): boolean {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDistance) return false;
  if (a === b) return true;

  const dp: number[][] = Array.from({ length: lenA + 1 }, () =>
    new Array<number>(lenB + 1).fill(0),
  );
  for (let i = 0; i <= lenA; i += 1) dp[i][0] = i;
  for (let j = 0; j <= lenB; j += 1) dp[0][j] = j;

  for (let i = 1; i <= lenA; i += 1) {
    let rowMin = Number.MAX_SAFE_INTEGER;
    for (let j = 1; j <= lenB; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let cell = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        cell = Math.min(cell, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = cell;
      if (cell < rowMin) rowMin = cell;
    }
    if (rowMin > maxDistance) return false;
  }

  return dp[lenA][lenB] <= maxDistance;
}

function getMaxFuzzyDistance(token: string): number {
  if (token.length >= 7) return 2;
  if (token.length >= 4) return 1;
  return 0;
}

interface ParsedQuery {
  readonly normalized: string;
  readonly compact: string;
  readonly tokens: readonly string[];
  readonly meaningfulTokens: readonly string[];
  readonly shouldFilterUnrelated: boolean;
}

export function parseQueryForRelevance(query: string): ParsedQuery {
  const normalized = normalizeSearchText(query);
  const compact = compactSearchText(normalized);
  const tokens = normalized ? normalized.split(' ').filter(Boolean) : [];
  const filtered = tokens.filter((t) => t.length > 1 && !RELEVANCE_STOPWORDS.has(t));
  const meaningfulTokens = filtered.length > 0 ? filtered : tokens;
  return {
    normalized,
    compact,
    tokens,
    meaningfulTokens,
    shouldFilterUnrelated: meaningfulTokens.some((t) => t.length >= 2),
  };
}

interface TokenMatchSummary {
  readonly exactHits: number;
  readonly prefixHits: number;
  readonly fuzzyHits: number;
  readonly totalHits: number;
  readonly weightedHits: number;
}

function evaluateTokenMatches(
  text: string,
  tokens: readonly string[],
): TokenMatchSummary {
  if (!text || tokens.length === 0) {
    return { exactHits: 0, prefixHits: 0, fuzzyHits: 0, totalHits: 0, weightedHits: 0 };
  }
  const wordList = text.split(' ').filter(Boolean);
  const wordSet = new Set(wordList);
  let exactHits = 0;
  let prefixHits = 0;
  let fuzzyHits = 0;

  for (const token of tokens) {
    if (token.length < 2) {
      if (text.includes(token)) {
        exactHits += 1;
      }
      continue;
    }

    if (wordSet.has(token)) {
      exactHits += 1;
      continue;
    }

    if (token.length >= 3 && wordList.some((word) => word.startsWith(token))) {
      prefixHits += 1;
      continue;
    }

    const maxDist = getMaxFuzzyDistance(token);
    if (
      maxDist > 0 &&
      wordList.some((word) => isWithinEditDistance(token, word, maxDist))
    ) {
      fuzzyHits += 1;
    }
  }

  return {
    exactHits,
    prefixHits,
    fuzzyHits,
    totalHits: exactHits + prefixHits + fuzzyHits,
    weightedHits: exactHits * 1.0 + prefixHits * 0.8 + fuzzyHits * 0.62,
  };
}

function countTokenMatches(text: string, tokens: readonly string[]): number {
  return evaluateTokenMatches(text, tokens).weightedHits;
}

function scoreFieldMatch(
  rawPrimary: string,
  parsed: ParsedQuery,
): { score: number; matchedAnyMeaningful: boolean; matchedAllMeaningful: boolean } {
  const full = normalizeSearchText(rawPrimary);
  const base = stripTitleSuffixes(rawPrimary);
  if (!full || !parsed.normalized) {
    return { score: 0, matchedAnyMeaningful: false, matchedAllMeaningful: false };
  }

  const fullCompact = compactSearchText(full);
  const baseCompact = compactSearchText(base);

  let score = 0;
  if (full === parsed.normalized) {
    score += 500;
  } else if (base && base === parsed.normalized) {
    score += 380;
  } else if (
    full.startsWith(`${parsed.normalized} `) ||
    (base && base.startsWith(`${parsed.normalized} `))
  ) {
    score += 300;
  } else if (full.includes(parsed.normalized)) {
    score += 240;
  } else if (
    parsed.compact.length >= 4 &&
    (fullCompact === parsed.compact ||
      baseCompact === parsed.compact)
  ) {
    score += 320;
  } else if (
    parsed.compact.length >= 4 &&
    fullCompact.includes(parsed.compact)
  ) {
    score += 170;
  }

  const fullMatch = evaluateTokenMatches(full, parsed.tokens);
  if (parsed.tokens.length > 1) {
    if (fullMatch.exactHits === parsed.tokens.length) {
      score += 180;
    } else if (fullMatch.totalHits === parsed.tokens.length) {
      score += 130;
    }
  }

  const meaningfulMatch = evaluateTokenMatches(full, parsed.meaningfulTokens);
  const matchedAllMeaningful =
    parsed.meaningfulTokens.length > 0 &&
    meaningfulMatch.totalHits === parsed.meaningfulTokens.length;

  if (matchedAllMeaningful) {
    score += meaningfulMatch.exactHits === parsed.meaningfulTokens.length ? 110 : 75;
  }
  score += Math.round(meaningfulMatch.weightedHits * 22);

  return {
    score,
    matchedAnyMeaningful: meaningfulMatch.totalHits > 0 || (parsed.compact.length >= 4 && fullCompact.includes(parsed.compact)),
    matchedAllMeaningful,
  };
}

export function computeTrackRelevanceScore(
  track: UnifiedTrack,
  parsed: ParsedQuery,
  providerRank = 99,
): number {
  const titleEval = scoreFieldMatch(track.title, parsed);
  const titleNorm = normalizeSearchText(track.title);
  const artistNorm = normalizeSearchText(track.artist);
  const albumNorm = normalizeSearchText(track.album);
  const genreNorm = normalizeSearchText(track.genre);

  const artistMatch = evaluateTokenMatches(artistNorm, parsed.meaningfulTokens);
  const albumMatch = evaluateTokenMatches(albumNorm, parsed.meaningfulTokens);
  const genreMatch = evaluateTokenMatches(genreNorm, parsed.meaningfulTokens);
  const artistHits = artistMatch.weightedHits;
  const albumHits = albumMatch.weightedHits;
  const genreHits = genreMatch.weightedHits;

  let score = titleEval.score;

  const artistCompact = compactSearchText(artistNorm);
  if (artistNorm && artistNorm === parsed.normalized) {
    score += 260;
  } else if (artistNorm && parsed.normalized && artistNorm.includes(parsed.normalized)) {
    score += 140;
  } else if (artistCompact && parsed.compact.length >= 4 && artistCompact.includes(parsed.compact)) {
    score += 120;
  }
  score += Math.round(artistHits * 16);

  if (albumNorm && albumNorm === parsed.normalized && titleEval.score < 380) {
    score += 120;
  }
  if (titleEval.score < 380) {
    score += Math.round(albumHits * 10);
  }
  score += Math.round(genreHits * 4);

  // Boost combined "Title Artist" queries (e.g. "Blinding Lights Weeknd")
  if (
    parsed.meaningfulTokens.length > 1 &&
    !titleEval.matchedAllMeaningful &&
    titleEval.matchedAnyMeaningful &&
    artistMatch.totalHits > 0
  ) {
    const combinedEval = evaluateTokenMatches(
      `${titleNorm} ${artistNorm}`.trim(),
      parsed.meaningfulTokens,
    );
    if (combinedEval.totalHits === parsed.meaningfulTokens.length) {
      score += combinedEval.exactHits === parsed.meaningfulTokens.length ? 190 : 135;
    } else if (combinedEval.totalHits > 1) {
      score += Math.round(combinedEval.weightedHits * 18);
    }
  }

  const matchedAnyMeaningful =
    titleEval.matchedAnyMeaningful ||
    artistMatch.totalHits > 0 ||
    albumMatch.totalHits > 0 ||
    genreMatch.totalHits > 0 ||
    (parsed.compact.length >= 4 && artistCompact.includes(parsed.compact));

  if (!matchedAnyMeaningful) {
    return -300;
  }

  // Demote short spoken pronunciation / non-musical Wikimedia clips
  const looksLikePronunciation =
    /^(?:en|fr|de|es|it|nl|ru|pt|zh|ja|ko|ll-q\d+)[-_]/i.test(track.title.trim()) ||
    (track.duration !== null && track.duration > 0 && track.duration <= 8);
  if (looksLikePronunciation) {
    score -= 220;
  }

  // Non-YouTube-First quality tie-breakers: full direct-audio > non-YouTube embeds > YouTube fallback
  const isPreviewClip = track.metadata?.isPreviewStream === true;
  if (track.playbackType === 'direct-audio') {
    score += isPreviewClip ? -40 : 52;
  } else if (track.playbackType === 'official-embed') {
    score += track.providerId === 'youtube' ? 14 : 34;
  }
  if (track.artworkUrl) {
    score += 14;
  }
  if (track.duration !== null && track.duration >= 30) {
    score += 16;
  }
  if (
    track.album &&
    track.album !== track.title &&
    track.album !== 'Wikimedia Commons Audio'
  ) {
    score += 18;
  }
  if (track.releaseDate) {
    score += 8;
  }
  if (track.genre) {
    score += 4;
  }

  const combinedTitleAlbumArtist = `${normalizeSearchText(track.title)} ${albumNorm} ${artistNorm}`;
  const isCoverSpam = COVER_SPAM_TERMS.some(
    (term) => combinedTitleAlbumArtist.includes(term) && !parsed.normalized.includes(term),
  );
  if (isCoverSpam) {
    score -= 120;
  }

  // Prefer original studio LP recordings over covers/remixes/singles unless user asked for them
  const combinedTitleAlbum = `${normalizeSearchText(track.title)} ${albumNorm}`;
  const isDerivative = DERIVATIVE_TERMS.some(
    (term) => combinedTitleAlbum.includes(term) && !parsed.normalized.includes(term),
  );
  const rawAlbumLower = (track.album ?? '').trim().toLowerCase();
  const isSingleCoverAlbum =
    rawAlbumLower.endsWith('- single') || rawAlbumLower.endsWith('(single)');

  if (!isDerivative && !isCoverSpam && titleEval.score >= 380) {
    score += 30;
    if (track.album && !isSingleCoverAlbum && track.album !== 'Wikimedia Commons Audio') {
      score += 22;
    } else if (isSingleCoverAlbum && !parsed.normalized.includes('single')) {
      score -= 12;
    }
  } else if (isDerivative) {
    score -= 22;
  }

  if (titleEval.score >= 300) {
    score += Math.max(0, 15 - providerRank);
  }

  return score;
}

function computeAlbumRelevanceScore(
  album: UnifiedAlbum,
  parsed: ParsedQuery,
  providerRank = 99,
): number {
  const titleEval = scoreFieldMatch(album.title, parsed);
  const titleNorm = normalizeSearchText(album.title);
  const artistNorm = normalizeSearchText(album.artist);
  const artistMatch = evaluateTokenMatches(artistNorm, parsed.meaningfulTokens);
  const artistCompact = compactSearchText(artistNorm);

  let score = titleEval.score;
  if (artistNorm && artistNorm === parsed.normalized) {
    score += 220;
  } else if (artistNorm && parsed.normalized && artistNorm.includes(parsed.normalized)) {
    score += 120;
  } else if (artistCompact && parsed.compact.length >= 4 && artistCompact.includes(parsed.compact)) {
    score += 100;
  }
  score += Math.round(artistMatch.weightedHits * 16);

  if (
    parsed.meaningfulTokens.length > 1 &&
    !titleEval.matchedAllMeaningful &&
    titleEval.matchedAnyMeaningful &&
    artistMatch.totalHits > 0
  ) {
    const combinedEval = evaluateTokenMatches(
      `${titleNorm} ${artistNorm}`.trim(),
      parsed.meaningfulTokens,
    );
    if (combinedEval.totalHits === parsed.meaningfulTokens.length) {
      score += combinedEval.exactHits === parsed.meaningfulTokens.length ? 160 : 115;
    }
  }

  if (
    !titleEval.matchedAnyMeaningful &&
    artistMatch.totalHits === 0 &&
    !(parsed.compact.length >= 4 && artistCompact.includes(parsed.compact))
  ) {
    return -300;
  }

  if (album.artworkUrl) score += 14;
  if (album.releaseDate) score += 8;
  if (album.trackCount && album.trackCount > 1) score += 10;

  const combinedAlbumArtist = `${titleNorm} ${artistNorm}`;
  const isCoverSpam = COVER_SPAM_TERMS.some(
    (term) => combinedAlbumArtist.includes(term) && !parsed.normalized.includes(term),
  );
  if (isCoverSpam) {
    score -= 120;
  }
  if (titleEval.score >= 300) {
    score += Math.max(0, 12 - providerRank);
  }

  return score;
}

function computeArtistRelevanceScore(
  artist: UnifiedArtist,
  parsed: ParsedQuery,
  providerRank = 99,
): number {
  const nameEval = scoreFieldMatch(artist.name, parsed);
  if (!nameEval.matchedAnyMeaningful) {
    return -300;
  }
  let score = nameEval.score;
  if (artist.artworkUrl) score += 12;
  if (artist.genres.length > 0) score += 6;
  if (nameEval.score >= 300) {
    score += Math.max(0, 10 - providerRank);
  }
  return score;
}

export function sortTracks(
  items: readonly UnifiedTrack[],
  sort: UnifiedSearchSort,
  query: string,
  providerRanks?: ReadonlyMap<string, number>,
): readonly UnifiedTrack[] {
  if (sort === 'relevance') {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeTrackRelevanceScore(
        item,
        parsed,
        providerRanks?.get(item.canonicalId ?? item.id) ?? 99,
      ),
    }));
    const filtered = parsed.shouldFilterUnrelated
      ? scored.filter((entry) => entry.score > 0)
      : scored;
    return filtered
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((entry) => entry.item);
  }
  const copy = [...items];
  if (sort === 'title') {
    return copy.sort((a, b) => a.title.localeCompare(b.title));
  }
  if (sort === 'duration-asc') {
    return copy.sort(
      (a, b) =>
        (a.duration ?? Number.MAX_SAFE_INTEGER) - (b.duration ?? Number.MAX_SAFE_INTEGER),
    );
  }
  if (sort === 'duration-desc') {
    return copy.sort((a, b) => (b.duration ?? -1) - (a.duration ?? -1));
  }
  if (sort === 'newest') {
    return copy.sort(
      (a, b) => parseReleaseTimestamp(b.releaseDate) - parseReleaseTimestamp(a.releaseDate),
    );
  }
  return items;
}

export function sortAlbums(
  items: readonly UnifiedAlbum[],
  sort: UnifiedSearchSort,
  query: string,
  providerRanks?: ReadonlyMap<string, number>,
): readonly UnifiedAlbum[] {
  if (sort === 'relevance') {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeAlbumRelevanceScore(item, parsed, providerRanks?.get(item.id) ?? 99),
    }));
    const filtered = parsed.shouldFilterUnrelated
      ? scored.filter((entry) => entry.score > 0)
      : scored;
    return filtered
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((entry) => entry.item);
  }
  const copy = [...items];
  if (sort === 'title') {
    return copy.sort((a, b) => a.title.localeCompare(b.title));
  }
  if (sort === 'newest') {
    return copy.sort(
      (a, b) => parseReleaseTimestamp(b.releaseDate) - parseReleaseTimestamp(a.releaseDate),
    );
  }
  return items;
}

export function sortArtists(
  items: readonly UnifiedArtist[],
  sort: UnifiedSearchSort,
  query: string,
  providerRanks?: ReadonlyMap<string, number>,
): readonly UnifiedArtist[] {
  if (sort === 'relevance') {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeArtistRelevanceScore(item, parsed, providerRanks?.get(item.id) ?? 99),
    }));
    const filtered = parsed.shouldFilterUnrelated
      ? scored.filter((entry) => entry.score > 0)
      : scored;
    return filtered
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((entry) => entry.item);
  }
  if (sort === 'title') {
    return [...items].sort((a, b) => a.name.localeCompare(b.name));
  }
  return items;
}

export interface MusicEngineOptions {
  readonly defaultTimeoutMs?: number;
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  readonly enableCache?: boolean;
  readonly healthMonitor?: ProviderHealthMonitor;
}

export class MusicEngine {
  private readonly registry: MusicRegistry;
  private readonly defaultTimeoutMs: number;
  private readonly healthMonitor: ProviderHealthMonitor;
  private readonly searchCache: SearchCache | null;

  constructor(registry: MusicRegistry, options?: MusicEngineOptions) {
    this.registry = registry;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.healthMonitor = options?.healthMonitor ?? new ProviderHealthMonitor();
    this.searchCache =
      options?.enableCache === false
        ? null
        : new SearchCache({
            ttlMs: options?.cacheTtlMs ?? 60_000,
            maxEntries: options?.cacheMaxEntries ?? 100,
          });
  }

  getProviders(): MusicProviderInfo[] {
    return this.registry.getProviderInfos().map((info) => {
      const health = this.healthMonitor.getSnapshot(info.id, {
        configured: info.configured,
        enabled: info.enabled,
      });

      const lifecycleStatus =
        health.availabilityStatus === 'unavailable' ||
        health.availabilityStatus === 'rate-limited'
          ? 'temporarily-unavailable'
          : info.lifecycleStatus;

      return {
        ...info,
        lifecycleStatus,
        health,
      };
    });
  }

  getProviderHealth(): readonly ProviderHealthSnapshot[] {
    return this.registry.getProviderInfos().map((info) =>
      this.healthMonitor.getSnapshot(info.id, {
        configured: info.configured,
        enabled: info.enabled,
      }),
    );
  }

  clearSearchCache(): void {
    this.searchCache?.clear();
  }

  /**
   * Records a measured live latency from stream resolution or detail lookups
   * so ProviderHealthMonitor reflects real end-to-end performance.
   */
  recordProviderSuccess(providerId: MusicProviderId, latencyMs: number): void {
    this.healthMonitor.recordSuccess(providerId, latencyMs);
  }

  recordProviderFailure(
    providerId: MusicProviderId,
    options: {
      latencyMs: number;
      errorCode: MusicErrorCode;
      errorMessage: string;
      retryAfterSec?: number;
    },
  ): void {
    this.healthMonitor.recordFailure(providerId, options);
  }

  async search(request: UnifiedSearchRequest): Promise<UnifiedSearchResponse> {
    const startedAt = Date.now();
    const query = request.query.trim();
    const types: readonly MusicEntityType[] =
      request.types && request.types.length > 0 ? request.types : DEFAULT_TYPES;
    const limit = Math.min(Math.max(1, Math.floor(request.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
    const page = Math.max(1, Math.floor(request.page ?? 1));
    const sort: UnifiedSearchSort = request.sort ?? 'relevance';
    const timeoutMs = Math.min(
      15_000,
      Math.max(500, request.timeoutMs ?? this.defaultTimeoutMs),
    );

    if (!query) {
      return {
        query: '',
        types,
        page,
        limit,
        sort,
        fromCache: false,
        durationMs: Date.now() - startedAt,
        tracks: [],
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
    }

    // Resolve target providers
    const explicitProviders = request.providers && request.providers.length > 0;
    let targetProviders: MusicProvider[];

    if (explicitProviders && request.providers) {
      targetProviders = request.providers
        .map((id) => this.registry.get(id))
        .filter((p): p is MusicProvider => p !== undefined && this.registry.isEnabled(p.id));
    } else {
      targetProviders = this.registry.getEnabledProviders({
        includeMock: Boolean(request.includeMockFallback),
      });
    }

    const cacheKey = SearchCache.buildKey({
      query,
      types,
      providers: targetProviders.map((p) => p.id),
      page,
      limit,
      sort,
      includeMockFallback: Boolean(request.includeMockFallback),
    });

    if (this.searchCache && !request.bypassCache) {
      const cached = this.searchCache.get(cacheKey);
      if (cached) {
        return {
          ...cached,
          fromCache: true,
          durationMs: Date.now() - startedAt,
        };
      }
    }

    const nonYouTubeProviders = explicitProviders
      ? targetProviders
      : targetProviders.filter((p) => p.id !== 'youtube' && p.id !== 'mock');
    const deferredYouTubeProviders = explicitProviders
      ? []
      : targetProviders.filter((p) => p.id === 'youtube');

    let settledEarly = false;
    const executions =
      request.fastSettle && nonYouTubeProviders.length > 1
        ? await this.executeProvidersWithFastSettle(nonYouTubeProviders, {
            query,
            types,
            limit,
            page,
            timeoutMs,
            parentSignal: request.signal,
            onEarlySettle: () => {
              settledEarly = true;
            },
          })
        : await Promise.all(
            nonYouTubeProviders.map((provider) =>
              this.executeProviderSearch(provider, {
                query,
                types,
                limit,
                page,
                timeoutMs,
                parentSignal: request.signal,
              }),
            ),
          );

    const allTracks: UnifiedTrack[] = [];
    const allAlbums: UnifiedAlbum[] = [];
    const allArtists: UnifiedArtist[] = [];
    const providerStatuses: ProviderSearchStatus[] = [];

    const trackProviderRanks = new Map<string, number>();
    const albumProviderRanks = new Map<string, number>();
    const artistProviderRanks = new Map<string, number>();

    const collectExecution = (exec: SingleProviderExecution) => {
      providerStatuses.push(exec.status);
      exec.tracks.forEach((t, idx) => {
        const key = t.canonicalId ?? t.id;
        if (!trackProviderRanks.has(key)) trackProviderRanks.set(key, idx);
      });
      exec.albums.forEach((a, idx) => {
        if (!albumProviderRanks.has(a.id)) albumProviderRanks.set(a.id, idx);
      });
      exec.artists.forEach((a, idx) => {
        if (!artistProviderRanks.has(a.id)) artistProviderRanks.set(a.id, idx);
      });
      allTracks.push(...exec.tracks);
      allAlbums.push(...exec.albums);
      allArtists.push(...exec.artists);
    };

    for (const exec of executions) {
      collectExecution(exec);
    }

    // Non-YouTube-First discovery: only query YouTube if non-YouTube providers failed
    // to yield any relevant playable match for the query.
    if (deferredYouTubeProviders.length > 0 && !request.signal?.aborted) {
      const parsedQuery = parseQueryForRelevance(query);
      const hasPlayableNonYouTubeTrack = allTracks.some(
        (t) =>
          t.providerId !== 'youtube' &&
          t.availability === 'available' &&
          (t.playbackType === 'direct-audio' || t.playbackType === 'official-embed') &&
          (!parsedQuery.shouldFilterUnrelated ||
            computeTrackRelevanceScore(t, parsedQuery) > 0),
      );
      const hasNonTrackResults =
        !types.includes('track') && (allAlbums.length > 0 || allArtists.length > 0);

      if (!hasPlayableNonYouTubeTrack && !hasNonTrackResults) {
        const ytExecutions = await Promise.all(
          deferredYouTubeProviders.map((provider) =>
            this.executeProviderSearch(provider, {
              query,
              types,
              limit,
              page,
              timeoutMs,
              parentSignal: request.signal,
            }),
          ),
        );
        for (const exec of ytExecutions) {
          collectExecution(exec);
        }
      } else {
        for (const provider of deferredYouTubeProviders) {
          const info = provider.getProviderInfo();
          if (!info.configured) {
            providerStatuses.push({
              providerId: info.id,
              displayName: info.displayName,
              status: 'unconfigured',
              durationMs: 0,
              resultCount: 0,
              hasMore: false,
              isMock: info.isMock,
              errorCode: 'PROVIDER_NOT_CONFIGURED',
              errorMessage: `${info.displayName} requires API credentials (${info.requiredEnvVars.join(', ')}) to search live results.`,
            });
          }
        }
      }
    }

    // Optional fallback to Mock provider when all real providers failed or were unconfigured
    let usedMockFallback = false;
    const hasAnyRealResults =
      allTracks.length > 0 || allAlbums.length > 0 || allArtists.length > 0;

    if (
      request.includeMockFallback &&
      !explicitProviders &&
      !hasAnyRealResults &&
      !providerStatuses.some((s) => s.providerId === 'mock')
    ) {
      const mockProvider = this.registry.get('mock');
      if (mockProvider && this.registry.isEnabled('mock')) {
        const mockExec = await this.executeProviderSearch(mockProvider, {
          query,
          types,
          limit,
          page,
          timeoutMs,
          parentSignal: request.signal,
        });
        providerStatuses.push(mockExec.status);
        allTracks.push(...mockExec.tracks);
        allAlbums.push(...mockExec.albums);
        allArtists.push(...mockExec.artists);
        usedMockFallback = mockExec.status.resultCount > 0;
      }
    } else if (
      providerStatuses.some((s) => s.providerId === 'mock' && s.resultCount > 0)
    ) {
      usedMockFallback = true;
    }

    const dedupTracks = deduplicateTracks(allTracks);
    const dedupAlbums = deduplicateAlbums(allAlbums);
    const dedupArtists = deduplicateArtists(allArtists);

    const sortedTracks = sortTracks(dedupTracks.items, sort, query, trackProviderRanks);
    const sortedAlbums = sortAlbums(dedupAlbums.items, sort, query, albumProviderRanks);
    const sortedArtists = sortArtists(dedupArtists.items, sort, query, artistProviderRanks);

    const hadError = providerStatuses.some(
      (s) => s.status === 'error' || s.status === 'timeout',
    );
    const hadSuccess = providerStatuses.some(
      (s) => s.status === 'success' || s.status === 'partial',
    );

    const response: UnifiedSearchResponse = {
      query,
      types,
      page,
      limit,
      sort,
      fromCache: false,
      durationMs: Date.now() - startedAt,
      tracks: sortedTracks,
      albums: sortedAlbums,
      artists: sortedArtists,
      deduplicatedTracks: dedupTracks.removedCount,
      deduplicatedAlbums: dedupAlbums.removedCount,
      deduplicatedArtists: dedupArtists.removedCount,
      partialFailure: hadError && hadSuccess,
      hasMore: providerStatuses.some((s) => s.hasMore),
      usedMockFallback,
      providerStatuses,
    };

    // Only cache complete responses where at least one provider succeeded cleanly
    if (this.searchCache && hadSuccess && !settledEarly && !request.signal?.aborted) {
      this.searchCache.set(cacheKey, response);
    }

    return response;
  }

  /**
   * Queries all enabled providers in parallel and settles early after a short
   * grace window once at least one playable result arrives, so a slow provider
   * never blocks playback or search responsiveness.
   */
  private executeProvidersWithFastSettle(
    providers: readonly MusicProvider[],
    params: {
      query: string;
      types: readonly MusicEntityType[];
      limit: number;
      page: number;
      timeoutMs: number;
      parentSignal?: AbortSignal;
      onEarlySettle?: () => void;
    },
  ): Promise<SingleProviderExecution[]> {
    const graceWindowMs = Math.min(params.timeoutMs, 1200);
    return new Promise((resolve) => {
      const results = new Array<SingleProviderExecution | null>(providers.length).fill(null);
      let completedCount = 0;
      let resolved = false;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const startedAt = Date.now();

      const finish = (early: boolean) => {
        if (resolved) return;
        resolved = true;
        if (graceTimer) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        if (early) {
          params.onEarlySettle?.();
        }
        const elapsed = Date.now() - startedAt;
        const output: SingleProviderExecution[] = results.map((entry, idx) => {
          if (entry) return entry;
          const info = providers[idx].getProviderInfo();
          return {
            tracks: [],
            albums: [],
            artists: [],
            status: {
              providerId: info.id,
              displayName: info.displayName,
              status: 'timeout',
              durationMs: elapsed,
              resultCount: 0,
              hasMore: false,
              isMock: info.isMock,
              errorCode: 'TIMEOUT',
              errorMessage: `${info.displayName} responded too slowly; returned available results first.`,
            },
          };
        });
        resolve(output);
      };

      const hasPlayableTrack = (exec: SingleProviderExecution): boolean =>
        exec.tracks.some(
          (t) =>
            t.availability === 'available' &&
            (t.playbackType === 'direct-audio' || t.playbackType === 'official-embed'),
        );

      providers.forEach((provider, idx) => {
        void this.executeProviderSearch(provider, {
          query: params.query,
          types: params.types,
          limit: params.limit,
          page: params.page,
          timeoutMs: params.timeoutMs,
          parentSignal: params.parentSignal,
        }).then((exec) => {
          results[idx] = exec;
          completedCount += 1;

          if (completedCount === providers.length) {
            finish(false);
            return;
          }

          if (!resolved && !graceTimer && hasPlayableTrack(exec)) {
            graceTimer = setTimeout(() => finish(true), graceWindowMs);
          }
        });
      });
    });
  }

  async getTrack(
    providerId: MusicProviderId,
    providerTrackId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedTrack>> {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: 'UNKNOWN_ERROR',
        message: `Provider "${providerId}" is not registered.`,
        providerId,
      });
    }
    const start = Date.now();
    try {
      const result = await provider.getTrack(providerTrackId, signal);
      this.healthMonitor.recordSuccess(providerId, Date.now() - start);
      return result;
    } catch (error) {
      const info = provider.getProviderInfo();
      const safeErr = toSafeMusicError(error, providerId, info.displayName);
      this.healthMonitor.recordFailure(providerId, {
        latencyMs: Date.now() - start,
        errorCode: safeErr.code,
        errorMessage: safeErr.message,
        retryAfterSec: safeErr.retryAfterSec,
      });
      throw safeErr;
    }
  }

  async getAlbum(
    providerId: MusicProviderId,
    providerAlbumId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedAlbum>> {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: 'UNKNOWN_ERROR',
        message: `Provider "${providerId}" is not registered.`,
        providerId,
      });
    }
    return provider.getAlbum(providerAlbumId, signal);
  }

  async getArtist(
    providerId: MusicProviderId,
    providerArtistId: string,
    signal?: AbortSignal,
  ): Promise<ProviderSingleResult<UnifiedArtist>> {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: 'UNKNOWN_ERROR',
        message: `Provider "${providerId}" is not registered.`,
        providerId,
      });
    }
    return provider.getArtist(providerArtistId, signal);
  }

  private async executeProviderSearch(
    provider: MusicProvider,
    params: {
      query: string;
      types: readonly MusicEntityType[];
      limit: number;
      page: number;
      timeoutMs: number;
      parentSignal?: AbortSignal;
    },
  ): Promise<SingleProviderExecution> {
    const info = provider.getProviderInfo();
    const start = Date.now();

    if (!info.configured) {
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: 'unconfigured',
          durationMs: Date.now() - start,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: 'PROVIDER_NOT_CONFIGURED',
          errorMessage: `${info.displayName} requires API credentials (${info.requiredEnvVars.join(', ')}) to search live results.`,
        },
      };
    }

    if (this.healthMonitor.isRateLimited(info.id)) {
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: 'rate-limited',
          durationMs: Date.now() - start,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: 'RATE_LIMITED',
          errorMessage: `${info.displayName} is temporarily cooling down after a rate limit response.`,
        },
      };
    }

    if (this.healthMonitor.isTemporarilyUnavailable(info.id)) {
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: 'timeout',
          durationMs: 0,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: 'TIMEOUT',
          errorMessage: `${info.displayName} is temporarily paused after repeated timeouts.`,
        },
      };
    }

    const { controller, cleanup } = createTimeoutController(
      params.timeoutMs,
      params.parentSignal,
    );

    try {
      const searchParams = {
        query: params.query,
        limit: params.limit,
        page: params.page,
        signal: controller.signal,
      };

      const wantTracks = params.types.includes('track');
      const wantAlbums = params.types.includes('album');
      const wantArtists = params.types.includes('artist');

      const [tracksOutcome, albumsOutcome, artistsOutcome] = await Promise.allSettled([
        wantTracks
          ? provider.searchTracks(searchParams)
          : Promise.resolve<ProviderListResult<UnifiedTrack>>({
              supported: true,
              items: [],
            }),
        wantAlbums
          ? provider.searchAlbums(searchParams)
          : Promise.resolve<ProviderListResult<UnifiedAlbum>>({
              supported: true,
              items: [],
            }),
        wantArtists
          ? provider.searchArtists(searchParams)
          : Promise.resolve<ProviderListResult<UnifiedArtist>>({
              supported: true,
              items: [],
            }),
      ]);

      const tracks: UnifiedTrack[] = [];
      const albums: UnifiedAlbum[] = [];
      const artists: UnifiedArtist[] = [];
      const errors: MusicEngineError[] = [];
      let supportedCalls = 0;
      let unsupportedCalls = 0;
      let hasMore = false;

      const processOutcome = <T,>(
        wanted: boolean,
        outcome: PromiseSettledResult<ProviderListResult<T>>,
        target: T[],
      ) => {
        if (!wanted) return;
        if (outcome.status === 'rejected') {
          errors.push(toSafeMusicError(outcome.reason, info.id, info.displayName));
          return;
        }
        const value = outcome.value;
        if (!value.supported) {
          unsupportedCalls += 1;
          return;
        }
        supportedCalls += 1;
        target.push(...value.items);
        if (value.hasMore) hasMore = true;
      };

      processOutcome(wantTracks, tracksOutcome, tracks);
      processOutcome(wantAlbums, albumsOutcome, albums);
      processOutcome(wantArtists, artistsOutcome, artists);

      const totalFound = tracks.length + albums.length + artists.length;
      const durationMs = Date.now() - start;

      if (errors.length > 0 && supportedCalls === 0) {
        const primaryError = errors[0];
        const status =
          primaryError.code === 'TIMEOUT'
            ? 'timeout'
            : primaryError.code === 'CANCELLED'
              ? 'cancelled'
              : primaryError.code === 'RATE_LIMITED'
                ? 'rate-limited'
                : 'error';

        if (primaryError.code !== 'CANCELLED') {
          this.healthMonitor.recordFailure(info.id, {
            latencyMs: durationMs,
            errorCode: primaryError.code,
            errorMessage: primaryError.message,
            retryAfterSec: primaryError.retryAfterSec,
          });
        }

        return {
          tracks: [],
          albums: [],
          artists: [],
          status: {
            providerId: info.id,
            displayName: info.displayName,
            status,
            durationMs,
            resultCount: 0,
            hasMore: false,
            isMock: info.isMock,
            errorCode: primaryError.code,
            errorMessage: primaryError.message,
          },
        };
      }

      if (supportedCalls === 0 && unsupportedCalls > 0) {
        return {
          tracks: [],
          albums: [],
          artists: [],
          status: {
            providerId: info.id,
            displayName: info.displayName,
            status: 'unsupported',
            durationMs,
            resultCount: 0,
            hasMore: false,
            isMock: info.isMock,
            errorCode: 'UNSUPPORTED_OPERATION',
            errorMessage: `${info.displayName} does not support the selected search type(s).`,
          },
        };
      }

      this.healthMonitor.recordSuccess(info.id, durationMs);

      return {
        tracks,
        albums,
        artists,
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: errors.length > 0 ? 'partial' : 'success',
          durationMs,
          resultCount: totalFound,
          hasMore,
          isMock: info.isMock,
          errorCode: errors[0]?.code,
          errorMessage: errors[0]?.message,
        },
      };
    } catch (error) {
      const safeErr = toSafeMusicError(error, info.id, info.displayName);
      const durationMs = Date.now() - start;
      if (safeErr.code !== 'CANCELLED') {
        this.healthMonitor.recordFailure(info.id, {
          latencyMs: durationMs,
          errorCode: safeErr.code,
          errorMessage: safeErr.message,
          retryAfterSec: safeErr.retryAfterSec,
        });
      }
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status:
            safeErr.code === 'TIMEOUT'
              ? 'timeout'
              : safeErr.code === 'CANCELLED'
                ? 'cancelled'
                : safeErr.code === 'RATE_LIMITED'
                  ? 'rate-limited'
                  : 'error',
          durationMs,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: safeErr.code,
          errorMessage: safeErr.message,
        },
      };
    } finally {
      cleanup();
    }
  }
}
