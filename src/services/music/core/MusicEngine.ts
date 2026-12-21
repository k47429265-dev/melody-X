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
  'nightcore',
  'chipmunk',
  '8-bit',
  '8 bit',
  '8d audio',
  'bass boosted',
  'dj',
  'instrumental',
  'parody',
];

const LYRIC_UPLOAD_TERMS = [
  'lyric video',
  'lyrics video',
  'with lyrics',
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
  'cover by',
  'drum cover',
  'vocal cover',
  'guitar cover',
  'piano cover',
  'acoustic cover',
  'guitar lesson',
  'piano lesson',
  'tutorial',
  'reaction',
  'music video reaction',
  'backing track',
  'ringtone',
  '8d audio',
  'bass boosted',
  'nightcore',
  'chipmunk',
  'parody',
];

export interface SearchPersonalizationContext {
  readonly topArtistNames?: readonly string[];
  readonly favoriteTrackIds?: ReadonlySet<string> | readonly string[];
  readonly recentTrackIds?: ReadonlySet<string> | readonly string[];
  readonly recentSearches?: readonly string[];
  readonly preferredGenres?: readonly string[];
}

export type TopSearchResult =
  | { readonly kind: 'track'; readonly item: UnifiedTrack; readonly score: number }
  | { readonly kind: 'artist'; readonly item: UnifiedArtist; readonly score: number }
  | { readonly kind: 'album'; readonly item: UnifiedAlbum; readonly score: number };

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

/**
 * Normalizes a raw user search query before caching or dispatching to providers.
 * Preserves non-Latin scripts while harmonizing whitespace, smart quotes, dashes,
 * ampersands, and featuring connectors.
 */
export function normalizeQueryForSearch(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .trim()
    .replace(/[\u201C\u201D"]/g, '')
    .replace(/^[\s'\u2018\u2019]+|[\s'\u2018\u2019]+$/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]+/g, ' ')
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\b(?:ft|feat|featuring)\.?\s+/gi, 'feat ')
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
      .replace(/\s*-\s*(?:single|ep|deluxe(?:\s+edition)?|remaster(?:ed)?(?:\s+\d{4})?)$/i, ' '),
  );
}

/**
 * Extracts a strictly bounded (0..48) popularity & verified signal from real
 * provider metadata so popular originals break ties among equal exact matches
 * without ever overriding an explicit exact artist or title+artist match.
 */
export function extractTrackPopularityScore(track: UnifiedTrack): number {
  const meta = track.metadata;
  if (!meta) return 0;

  let score = 0;

  const playCount =
    typeof meta.playCount === 'number' && Number.isFinite(meta.playCount)
      ? meta.playCount
      : typeof meta.plays === 'number' && Number.isFinite(meta.plays)
        ? meta.plays
        : null;
  if (playCount !== null && playCount > 0) {
    // 1K -> ~15, 100K -> ~25, 10M -> ~35, 1B -> ~45 (clamped to 42)
    score = Math.max(score, Math.min(42, Math.round(Math.log10(playCount + 1) * 5)));
  }

  if (typeof meta.viewCount === 'number' && Number.isFinite(meta.viewCount) && meta.viewCount > 0) {
    score = Math.max(score, Math.min(38, Math.round(Math.log10(meta.viewCount + 1) * 4.5)));
  }

  if (typeof meta.popularity === 'number' && Number.isFinite(meta.popularity) && meta.popularity > 0) {
    score = Math.max(score, Math.min(40, Math.round((meta.popularity / 100) * 40)));
  }

  if (
    typeof meta.favoriteCount === 'number' &&
    Number.isFinite(meta.favoriteCount) &&
    meta.favoriteCount > 0
  ) {
    score = Math.max(score, Math.min(30, Math.round(Math.log10(meta.favoriteCount + 1) * 4.5)));
  }

  if (meta.isVerified === true) {
    score += 6;
  }

  return Math.min(48, score);
}

export function extractArtistPopularityScore(artist: UnifiedArtist): number {
  const meta = artist.metadata;
  if (!meta) return 0;

  let score = 0;
  if (
    typeof meta.followerCount === 'number' &&
    Number.isFinite(meta.followerCount) &&
    meta.followerCount > 0
  ) {
    score = Math.max(score, Math.min(34, Math.round(Math.log10(meta.followerCount + 1) * 4.8)));
  }
  if (typeof meta.playCount === 'number' && Number.isFinite(meta.playCount) && meta.playCount > 0) {
    score = Math.max(score, Math.min(32, Math.round(Math.log10(meta.playCount + 1) * 4)));
  }
  if (typeof meta.popularity === 'number' && Number.isFinite(meta.popularity) && meta.popularity > 0) {
    score = Math.max(score, Math.min(34, Math.round((meta.popularity / 100) * 34)));
  }
  if (meta.isVerified === true) {
    score += 6;
  }
  return Math.min(40, score);
}

function toNormalizedSet(input: ReadonlySet<string> | readonly string[] | undefined): Set<string> {
  const out = new Set<string>();
  if (!input) return out;
  for (const item of input) {
    if (typeof item === 'string' && item.trim()) {
      out.add(item.trim().toLowerCase());
    }
  }
  return out;
}

function computePersonalizationBoostForTrack(
  track: UnifiedTrack,
  parsed: ParsedQuery,
  personalization?: SearchPersonalizationContext,
): number {
  if (!personalization) return 0;
  let boost = 0;

  const favoriteIds = toNormalizedSet(personalization.favoriteTrackIds);
  const recentIds = toNormalizedSet(personalization.recentTrackIds);
  const trackIdLower = track.id.toLowerCase();
  const canonicalLower = track.canonicalId?.toLowerCase();

  if (favoriteIds.has(trackIdLower) || (canonicalLower && favoriteIds.has(canonicalLower))) {
    boost += 14;
  } else if (recentIds.has(trackIdLower) || (canonicalLower && recentIds.has(canonicalLower))) {
    boost += 6;
  }

  const artistNorm = normalizeSearchText(track.artist);
  if (artistNorm && personalization.topArtistNames && personalization.topArtistNames.length > 0) {
    const matchesTopArtist = personalization.topArtistNames.some((name) => {
      const n = normalizeSearchText(name);
      return n.length >= 2 && (artistNorm === n || artistNorm.includes(n));
    });
    if (matchesTopArtist) boost += 12;
  }

  const genreNorm = normalizeSearchText(track.genre);
  if (genreNorm && personalization.preferredGenres && personalization.preferredGenres.length > 0) {
    const matchesGenre = personalization.preferredGenres.some((g) => {
      const n = normalizeSearchText(g);
      return n.length >= 2 && genreNorm.includes(n);
    });
    if (matchesGenre) boost += 4;
  }

  if (personalization.recentSearches && personalization.recentSearches.length > 0 && parsed.normalized) {
    const exactRecent = personalization.recentSearches.some(
      (s) => normalizeSearchText(s) === parsed.normalized,
    );
    if (exactRecent && (normalizeSearchText(track.title) === parsed.normalized || artistNorm === parsed.normalized)) {
      boost += 4;
    }
  }

  // Strictly bounded so personalization can never override explicit search intent.
  return Math.min(32, boost);
}

function computePersonalizationBoostForArtist(
  artist: UnifiedArtist,
  personalization?: SearchPersonalizationContext,
): number {
  if (!personalization) return 0;
  let boost = 0;
  const nameNorm = normalizeSearchText(artist.name);
  if (nameNorm && personalization.topArtistNames && personalization.topArtistNames.length > 0) {
    if (
      personalization.topArtistNames.some((name) => {
        const n = normalizeSearchText(name);
        return n.length >= 2 && (nameNorm === n || nameNorm.includes(n));
      })
    ) {
      boost += 18;
    }
  }
  if (artist.genres.length > 0 && personalization.preferredGenres?.length) {
    const lowerPreferred = new Set(
      personalization.preferredGenres.map((g) => normalizeSearchText(g)).filter(Boolean),
    );
    if (artist.genres.some((g) => lowerPreferred.has(normalizeSearchText(g)))) {
      boost += 6;
    }
  }
  return Math.min(24, boost);
}

function computePersonalizationBoostForAlbum(
  album: UnifiedAlbum,
  personalization?: SearchPersonalizationContext,
): number {
  if (!personalization) return 0;
  let boost = 0;
  const artistNorm = normalizeSearchText(album.artist);
  if (artistNorm && personalization.topArtistNames?.length) {
    if (
      personalization.topArtistNames.some((name) => {
        const n = normalizeSearchText(name);
        return n.length >= 2 && (artistNorm === n || artistNorm.includes(n));
      })
    ) {
      boost += 14;
    }
  }
  return Math.min(20, boost);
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

const CONNECTOR_TOKENS = new Set(['by', 'ft', 'feat', 'featuring']);

interface ParsedQuery {
  readonly normalized: string;
  readonly normalizedNoConnectors: string;
  readonly compact: string;
  readonly tokens: readonly string[];
  readonly meaningfulTokens: readonly string[];
  readonly bySplit: { readonly left: string; readonly right: string } | null;
  readonly shouldFilterUnrelated: boolean;
}

export function parseQueryForRelevance(query: string): ParsedQuery {
  const cleaned = normalizeQueryForSearch(query);
  const normalized = normalizeSearchText(cleaned);
  const compact = compactSearchText(normalized);
  const tokens = normalized ? normalized.split(' ').filter(Boolean) : [];
  const noConnectorTokens = tokens.filter((t) => !CONNECTOR_TOKENS.has(t));
  const normalizedNoConnectors = (noConnectorTokens.length > 0 ? noConnectorTokens : tokens).join(' ');

  const byMatch = cleaned.match(/^(.+?)\s+\bby\b\s+(.+)$/i);
  const bySplit =
    byMatch && byMatch[1].trim() && byMatch[2].trim()
      ? {
          left: normalizeSearchText(byMatch[1]),
          right: normalizeSearchText(byMatch[2]),
        }
      : null;

  const filtered = tokens.filter(
    (t) => t.length > 1 && !RELEVANCE_STOPWORDS.has(t) && !CONNECTOR_TOKENS.has(t),
  );
  const meaningfulTokens = filtered.length > 0 ? filtered : tokens;
  return {
    normalized,
    normalizedNoConnectors,
    compact,
    tokens,
    meaningfulTokens,
    bySplit,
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

function evaluateCombinedTitleArtistMatch(
  titleNorm: string,
  titleBase: string,
  artistNorm: string,
  parsed: ParsedQuery,
): { bonus: number; isExactCombined: boolean; matchedArtistAndTitle: boolean } {
  if (!titleNorm || !artistNorm || parsed.meaningfulTokens.length < 2) {
    return { bonus: 0, isExactCombined: false, matchedArtistAndTitle: false };
  }

  // Handle explicit "Song by Artist" syntax
  if (parsed.bySplit) {
    const { left, right } = parsed.bySplit;
    const exactTitleArtist = titleNorm === left && artistNorm === right;
    const baseTitleExactArtist = titleBase === left && artistNorm === right;
    const titleMatchesAndArtistIncludes =
      (titleNorm === left || titleBase === left) && artistNorm.includes(right);
    if (exactTitleArtist) {
      return { bonus: 640, isExactCombined: true, matchedArtistAndTitle: true };
    }
    if (baseTitleExactArtist) {
      return { bonus: 590, isExactCombined: true, matchedArtistAndTitle: true };
    }
    if (titleMatchesAndArtistIncludes) {
      return { bonus: 440, isExactCombined: false, matchedArtistAndTitle: true };
    }
  }

  const qNoConn = parsed.normalizedNoConnectors;
  const artistSegments = artistNorm
    .split(/\s+(?:and|feat|ft|with)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const artistExactCandidates = new Set([artistNorm, ...artistSegments]);

  // Exact combined in either order: "Believer Imagine Dragons" OR "Imagine Dragons Believer"
  for (const candArtist of artistExactCandidates) {
    if (
      qNoConn === `${titleNorm} ${candArtist}` ||
      qNoConn === `${candArtist} ${titleNorm}` ||
      parsed.normalized === `${titleNorm} ${candArtist}` ||
      parsed.normalized === `${candArtist} ${titleNorm}`
    ) {
      return { bonus: 640, isExactCombined: true, matchedArtistAndTitle: true };
    }
    if (
      titleBase &&
      (qNoConn === `${titleBase} ${candArtist}` ||
        qNoConn === `${candArtist} ${titleBase}` ||
        parsed.normalized === `${titleBase} ${candArtist}` ||
        parsed.normalized === `${candArtist} ${titleBase}`)
    ) {
      return { bonus: 590, isExactCombined: true, matchedArtistAndTitle: true };
    }
  }

  // Exact title prefix/suffix + remaining query tokens match artist cleanly
  const titleStartsMatch =
    qNoConn.startsWith(`${titleBase || titleNorm} `) && (titleBase || titleNorm).length >= 2;
  const titleEndsMatch =
    qNoConn.endsWith(` ${titleBase || titleNorm}`) && (titleBase || titleNorm).length >= 2;
  if (titleStartsMatch || titleEndsMatch) {
    const activeTitle = titleBase || titleNorm;
    const remainder = titleStartsMatch
      ? qNoConn.slice(activeTitle.length).trim()
      : qNoConn.slice(0, qNoConn.length - activeTitle.length).trim();
    if (remainder.length >= 2) {
      if (artistExactCandidates.has(remainder)) {
        return { bonus: 580, isExactCombined: true, matchedArtistAndTitle: true };
      }
      if (artistNorm.includes(remainder)) {
        return { bonus: 420, isExactCombined: false, matchedArtistAndTitle: true };
      }
      const remTokens = remainder.split(' ').filter((t) => t.length > 1 && !RELEVANCE_STOPWORDS.has(t));
      const remMatch = evaluateTokenMatches(artistNorm, remTokens);
      if (remTokens.length > 0 && remMatch.totalHits === remTokens.length) {
        return {
          bonus: remMatch.exactHits === remTokens.length ? 360 : 250,
          isExactCombined: false,
          matchedArtistAndTitle: true,
        };
      }
    }
  }

  // General split across title + artist where both fields contribute meaningfully
  const titleTokens = evaluateTokenMatches(titleNorm, parsed.meaningfulTokens);
  const artistTokens = evaluateTokenMatches(artistNorm, parsed.meaningfulTokens);
  if (titleTokens.totalHits > 0 && artistTokens.totalHits > 0) {
    const combinedEval = evaluateTokenMatches(
      `${titleNorm} ${artistNorm}`.trim(),
      parsed.meaningfulTokens,
    );
    if (combinedEval.totalHits === parsed.meaningfulTokens.length) {
      return {
        bonus: combinedEval.exactHits === parsed.meaningfulTokens.length ? 310 : 200,
        isExactCombined: false,
        matchedArtistAndTitle: true,
      };
    }
    if (combinedEval.totalHits > 1) {
      return {
        bonus: Math.round(combinedEval.weightedHits * 24),
        isExactCombined: false,
        matchedArtistAndTitle: true,
      };
    }
  }

  return { bonus: 0, isExactCombined: false, matchedArtistAndTitle: false };
}

export function computeTrackRelevanceScore(
  track: UnifiedTrack,
  parsed: ParsedQuery,
  providerRank = 99,
  personalization?: SearchPersonalizationContext,
): number {
  const titleEval = scoreFieldMatch(track.title, parsed);
  const titleNorm = normalizeSearchText(track.title);
  const titleBase = stripTitleSuffixes(track.title);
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

  // Boost combined "Title Artist", "Artist Title", and "Title by Artist" queries
  // decisively above spam tracks that stuff the artist name into the title field.
  const combinedResult = evaluateCombinedTitleArtistMatch(titleNorm, titleBase, artistNorm, parsed);
  score += combinedResult.bonus;

  const matchedAnyMeaningful =
    titleEval.matchedAnyMeaningful ||
    artistMatch.totalHits > 0 ||
    albumMatch.totalHits > 0 ||
    genreMatch.totalHits > 0 ||
    combinedResult.matchedArtistAndTitle ||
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

  const combinedTitleAlbumArtist = `${titleNorm} ${albumNorm} ${artistNorm}`;
  const isCoverSpam = COVER_SPAM_TERMS.some(
    (term) => combinedTitleAlbumArtist.includes(term) && !parsed.normalized.includes(term),
  );
  if (isCoverSpam) {
    score -= 160;
  }

  // Prefer original studio LP recordings over covers/remixes/lyric-uploads/singles unless queried
  const combinedTitleAlbum = `${titleNorm} ${albumNorm}`;
  const isDerivative = DERIVATIVE_TERMS.some(
    (term) => combinedTitleAlbum.includes(term) && !parsed.normalized.includes(term),
  );
  const isLyricUpload =
    !parsed.normalized.includes('lyric') &&
    LYRIC_UPLOAD_TERMS.some((term) => combinedTitleAlbum.includes(term));

  const rawAlbumLower = (track.album ?? '').trim().toLowerCase();
  const isSingleCoverAlbum =
    rawAlbumLower.endsWith('- single') || rawAlbumLower.endsWith('(single)');

  const isExactSongIntent = titleEval.score >= 380 || combinedResult.isExactCombined;
  if (!isDerivative && !isCoverSpam && isExactSongIntent) {
    score += 30;
    if (track.album && !isSingleCoverAlbum && track.album !== 'Wikimedia Commons Audio') {
      score += 22;
    } else if (isSingleCoverAlbum && !parsed.normalized.includes('single')) {
      score -= 12;
    }
  } else if (isDerivative) {
    score -= 36;
  }
  if (isLyricUpload) {
    score -= 28;
  }

  // Bounded popularity signal breaks ties among equal exact matches (e.g. Imagine Dragons
  // "Believer" over obscure same-title tracks) without overriding exact artist/title intent.
  score += extractTrackPopularityScore(track);

  // Bounded personalization boost aligns ties with listener history & preferences.
  score += computePersonalizationBoostForTrack(track, parsed, personalization);

  if (titleEval.score >= 300 || combinedResult.isExactCombined) {
    score += Math.max(0, 15 - providerRank);
  }

  return score;
}

function computeAlbumRelevanceScore(
  album: UnifiedAlbum,
  parsed: ParsedQuery,
  providerRank = 99,
  personalization?: SearchPersonalizationContext,
): number {
  const titleEval = scoreFieldMatch(album.title, parsed);
  const titleNorm = normalizeSearchText(album.title);
  const titleBase = stripTitleSuffixes(album.title);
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

  const combined = evaluateCombinedTitleArtistMatch(titleNorm, titleBase, artistNorm, parsed);
  score += Math.round(combined.bonus * 0.85);

  if (
    !titleEval.matchedAnyMeaningful &&
    artistMatch.totalHits === 0 &&
    !combined.matchedArtistAndTitle &&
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
    score -= 140;
  }
  score += computePersonalizationBoostForAlbum(album, personalization);
  if (titleEval.score >= 300 || combined.isExactCombined) {
    score += Math.max(0, 12 - providerRank);
  }

  return score;
}

function computeArtistRelevanceScore(
  artist: UnifiedArtist,
  parsed: ParsedQuery,
  providerRank = 99,
  personalization?: SearchPersonalizationContext,
): number {
  const nameEval = scoreFieldMatch(artist.name, parsed);
  if (!nameEval.matchedAnyMeaningful) {
    return -300;
  }
  let score = nameEval.score;
  if (artist.artworkUrl) score += 12;
  if (artist.genres.length > 0) score += 6;
  score += extractArtistPopularityScore(artist);
  score += computePersonalizationBoostForArtist(artist, personalization);
  if (nameEval.score >= 300) {
    score += Math.max(0, 10 - providerRank);
  }
  return score;
}

/**
 * Selects the strongest overall Top Result across Song, Artist, and Album.
 * Searching an exact artist name (e.g. "Imagine Dragons") promotes the Artist
 * card; searching a song or "Title Artist" promotes the matching Song card;
 * searching an exact album title can promote the Album card when stronger.
 */
export function computeTopSearchResult(params: {
  query: string;
  tracks: readonly UnifiedTrack[];
  albums: readonly UnifiedAlbum[];
  artists: readonly UnifiedArtist[];
  personalization?: SearchPersonalizationContext;
}): TopSearchResult | null {
  const parsed = parseQueryForRelevance(params.query);
  if (!parsed.normalized) return null;

  let bestTrack: { item: UnifiedTrack; score: number; intentScore: number } | null = null;
  if (params.tracks.length > 0) {
    const t = params.tracks[0];
    const score = computeTrackRelevanceScore(t, parsed, 0, params.personalization);
    if (score > 0) {
      const titleNorm = normalizeSearchText(t.title);
      const titleBase = stripTitleSuffixes(t.title);
      const artistNorm = normalizeSearchText(t.artist);
      const combined = evaluateCombinedTitleArtistMatch(titleNorm, titleBase, artistNorm, parsed);
      const exactTitle = titleNorm === parsed.normalized || titleBase === parsed.normalized;
      let intentScore = score;
      if (combined.isExactCombined) intentScore += 180;
      else if (exactTitle) intentScore += 120;
      bestTrack = { item: t, score, intentScore };
    }
  }

  let bestArtist: { item: UnifiedArtist; score: number; intentScore: number } | null = null;
  if (params.artists.length > 0) {
    const a = params.artists[0];
    const score = computeArtistRelevanceScore(a, parsed, 0, params.personalization);
    if (score > 0) {
      const exactArtistName = normalizeSearchText(a.name) === parsed.normalized;
      // When the user searches an exact artist name (and didn't ask for a specific song title),
      // prefer the Artist hero card over an arbitrary track by that artist.
      const bestTrackExactTitle =
        bestTrack &&
        (normalizeSearchText(bestTrack.item.title) === parsed.normalized ||
          stripTitleSuffixes(bestTrack.item.title) === parsed.normalized);
      let intentScore = score;
      if (exactArtistName && !bestTrackExactTitle) {
        intentScore += 280;
      } else if (exactArtistName) {
        intentScore += 80;
      }
      bestArtist = { item: a, score, intentScore };
    }
  }

  let bestAlbum: { item: UnifiedAlbum; score: number; intentScore: number } | null = null;
  if (params.albums.length > 0) {
    const al = params.albums[0];
    const score = computeAlbumRelevanceScore(al, parsed, 0, params.personalization);
    if (score > 0) {
      const albumTitleNorm = normalizeSearchText(al.title);
      const exactAlbumTitle =
        albumTitleNorm === parsed.normalized || stripTitleSuffixes(al.title) === parsed.normalized;
      const trackCountBoost = al.trackCount && al.trackCount >= 4 ? 40 : 0;
      let intentScore = score + trackCountBoost;
      if (exactAlbumTitle && !bestTrack) intentScore += 160;
      bestAlbum = { item: al, score, intentScore };
    }
  }

  const candidates: TopSearchResult[] = [];
  if (bestTrack) candidates.push({ kind: 'track', item: bestTrack.item, score: bestTrack.intentScore });
  if (bestArtist) candidates.push({ kind: 'artist', item: bestArtist.item, score: bestArtist.intentScore });
  if (bestAlbum) candidates.push({ kind: 'album', item: bestAlbum.item, score: bestAlbum.intentScore });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

export function sortTracks(
  items: readonly UnifiedTrack[],
  sort: UnifiedSearchSort,
  query: string,
  providerRanks?: ReadonlyMap<string, number>,
  personalization?: SearchPersonalizationContext,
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
        personalization,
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
  personalization?: SearchPersonalizationContext,
): readonly UnifiedAlbum[] {
  if (sort === 'relevance') {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeAlbumRelevanceScore(
        item,
        parsed,
        providerRanks?.get(item.id) ?? 99,
        personalization,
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
  personalization?: SearchPersonalizationContext,
): readonly UnifiedArtist[] {
  if (sort === 'relevance') {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeArtistRelevanceScore(
        item,
        parsed,
        providerRanks?.get(item.id) ?? 99,
        personalization,
      ),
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
    const providerQuery = normalizeQueryForSearch(query) || query;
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
      query: providerQuery,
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
            query: providerQuery,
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
                query: providerQuery,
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
      const minThreshold = parsedQuery.meaningfulTokens.length >= 2 ? 180 : 1;
      const hasPlayableNonYouTubeTrack = allTracks.some(
        (t) =>
          t.providerId !== 'youtube' &&
          t.availability === 'available' &&
          (t.playbackType === 'direct-audio' || t.playbackType === 'official-embed') &&
          (!parsedQuery.shouldFilterUnrelated ||
            computeTrackRelevanceScore(t, parsedQuery) >= minThreshold),
      );
      const hasNonTrackResults =
        !types.includes('track') && (allAlbums.length > 0 || allArtists.length > 0);

      if (!hasPlayableNonYouTubeTrack && !hasNonTrackResults) {
        const ytExecutions = await Promise.all(
          deferredYouTubeProviders.map((provider) =>
            this.executeProviderSearch(provider, {
              query: providerQuery,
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
