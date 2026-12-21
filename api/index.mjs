// src/server/createApp.ts
import cookieParser from "cookie-parser";
import express from "express";

// src/services/lyrics/LyricsService.ts
var LRC_LINE_REGEX = /^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/;
function parseSyncedLrc(rawLrc) {
  if (!rawLrc || typeof rawLrc !== "string") return [];
  const parsed = [];
  const lines = rawLrc.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const timestamps = [];
    let remainder = trimmed;
    let match = LRC_LINE_REGEX.exec(remainder);
    while (match) {
      const minutes = Number.parseInt(match[1], 10);
      const seconds = Number.parseInt(match[2], 10);
      const fracRaw = match[3] ?? "0";
      const frac = Number.parseInt(fracRaw.padEnd(3, "0").slice(0, 3), 10) / 1e3;
      if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
        timestamps.push(minutes * 60 + seconds + frac);
      }
      remainder = match[4] ?? "";
      match = LRC_LINE_REGEX.exec(remainder);
    }
    const cleanText2 = remainder.trim();
    if (timestamps.length > 0) {
      for (const timeSec of timestamps) {
        parsed.push({ timeSec, text: cleanText2 || "\u266A" });
      }
    }
  }
  return parsed.sort((a, b) => a.timeSec - b.timeSec);
}
function buildUnavailableResult(title, artist, message, status = "unavailable") {
  return {
    status,
    trackTitle: title,
    artistName: artist,
    syncedLines: [],
    plainLyrics: null,
    sourceName: "LRCLIB",
    sourceUrl: "https://lrclib.net",
    attributionNotice: "Lyrics sourced via the open LRCLIB API (no web scraping).",
    message
  };
}
function normalizeLrclibRecord(record, fallbackTitle, fallbackArtist) {
  const title = record.trackName || fallbackTitle;
  const artist = record.artistName || fallbackArtist;
  if (record.instrumental) {
    return {
      status: "instrumental",
      trackTitle: title,
      artistName: artist,
      syncedLines: [],
      plainLyrics: null,
      sourceName: "LRCLIB",
      sourceUrl: "https://lrclib.net",
      attributionNotice: "Metadata sourced via LRCLIB.",
      message: "This track is marked as instrumental."
    };
  }
  const syncedLines = parseSyncedLrc(record.syncedLyrics);
  const plainLyrics = typeof record.plainLyrics === "string" && record.plainLyrics.trim() ? record.plainLyrics.trim() : null;
  if (syncedLines.length === 0 && !plainLyrics) {
    return buildUnavailableResult(
      title,
      artist,
      "Authorized lyrics are not available for this recording."
    );
  }
  return {
    status: "found",
    trackTitle: title,
    artistName: artist,
    syncedLines,
    plainLyrics,
    sourceName: "LRCLIB",
    sourceUrl: "https://lrclib.net",
    attributionNotice: "Lyrics provided via the open LRCLIB API. All rights belong to their respective owners."
  };
}
async function fetchAuthorizedLyricsFromLrclib(params, fetchImpl = fetch) {
  const title = params.title.trim();
  const artist = params.artist.trim();
  const album = params.album?.trim() ?? "";
  if (!title || !artist) {
    return buildUnavailableResult(
      title,
      artist,
      "Track title and artist are required to look up authorized lyrics."
    );
  }
  const headers = {
    Accept: "application/json",
    "User-Agent": "UnifiedMusic/1.1 (https://github.com/unified-music)"
  };
  try {
    const getUrl = new URL("https://lrclib.net/api/get");
    getUrl.searchParams.set("track_name", title);
    getUrl.searchParams.set("artist_name", artist);
    if (album) getUrl.searchParams.set("album_name", album);
    if (params.durationSec && params.durationSec > 0) {
      getUrl.searchParams.set("duration", String(Math.round(params.durationSec)));
    }
    const exactRes = await fetchImpl(getUrl.toString(), {
      headers,
      signal: AbortSignal.timeout(6e3)
    });
    if (exactRes.ok) {
      const record = await exactRes.json();
      return normalizeLrclibRecord(record, title, artist);
    }
    if (exactRes.status === 404) {
      const searchUrl = new URL("https://lrclib.net/api/search");
      searchUrl.searchParams.set("track_name", title);
      searchUrl.searchParams.set("artist_name", artist);
      const searchRes = await fetchImpl(searchUrl.toString(), {
        headers,
        signal: AbortSignal.timeout(6e3)
      });
      if (searchRes.ok) {
        const list = await searchRes.json();
        if (Array.isArray(list) && list.length > 0) {
          const best = list.find((item) => Boolean(item.syncedLyrics)) ?? list.find((item) => Boolean(item.plainLyrics)) ?? list[0];
          if (best) {
            return normalizeLrclibRecord(best, title, artist);
          }
        }
      }
      return buildUnavailableResult(
        title,
        artist,
        "No authorized lyrics were found for this track on LRCLIB."
      );
    }
    return buildUnavailableResult(
      title,
      artist,
      `Lyrics service returned HTTP ${exactRes.status}. Please try again later.`,
      "error"
    );
  } catch {
    return buildUnavailableResult(
      title,
      artist,
      "Unable to reach the LRCLIB lyrics service right now.",
      "error"
    );
  }
}

// src/services/monitoring/logger.ts
var SENSITIVE_KEY_PATTERN = /(pass(word|phrase)?|secret|token|authorization|cookie|api[-_]?key|client[-_]?secret|service[-_]?role|private[-_]?key|jwt|session|email|credential|bearer)/i;
var SENSITIVE_VALUE_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsb_secret_[A-Za-z0-9_-]{8,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bsk-[A-Za-z0-9]{16,}/g,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
];
var MAX_STRING_LEN = 300;
var MAX_DEPTH = 4;
var MAX_LATENCY_SAMPLES = 200;
function redactSensitiveString(input) {
  let clean = input.replace(/[\r\n\t]+/g, " ").trim();
  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    clean = clean.replace(pattern, "[REDACTED]");
  }
  if (clean.length > MAX_STRING_LEN) {
    clean = `${clean.slice(0, MAX_STRING_LEN)}\u2026`;
  }
  return clean;
}
function sanitizeLogPayload(value, depth = 0) {
  if (value === null || value === void 0) return value;
  if (typeof value === "string") return redactSensitiveString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveString(value.message)
    };
  }
  if (depth >= MAX_DEPTH) {
    return "[TRUNCATED]";
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogPayload(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = sanitizeLogPayload(val, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}
var StructuredLogger = class {
  constructor(options) {
    this.startedAt = (/* @__PURE__ */ new Date()).toISOString();
    this.latencies = [];
    this.totalRequests = 0;
    this.searchRequests = 0;
    this.rateLimitedRequests = 0;
    this.errorCount = 0;
    this.providerFailureCount = 0;
    if (options?.sink) {
      this.sink = options.sink;
    } else if (options?.silent) {
      this.sink = () => {
      };
    } else {
      this.sink = (entry) => {
        const line = JSON.stringify(entry);
        if (entry.level === "error") {
          console.error(line);
        } else if (entry.level === "warn") {
          console.warn(line);
        } else {
          console.log(line);
        }
      };
    }
  }
  log(level, category, message, data) {
    if (level === "error") {
      this.errorCount += 1;
    }
    if (category === "provider_failure") {
      this.providerFailureCount += 1;
    }
    if (category === "rate_limit") {
      this.rateLimitedRequests += 1;
    }
    const entry = {
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      level,
      category,
      message: redactSensitiveString(message),
      ...data ? { data: sanitizeLogPayload(data) } : {}
    };
    this.sink(entry);
    return entry;
  }
  info(category, message, data) {
    return this.log("info", category, message, data);
  }
  warn(category, message, data) {
    return this.log("warn", category, message, data);
  }
  error(category, message, data) {
    return this.log("error", category, message, data);
  }
  recordHttpMetric(params) {
    this.totalRequests += 1;
    if (params.isSearch) {
      this.searchRequests += 1;
    }
    const cleanDuration = Math.max(0, Math.round(params.durationMs));
    this.latencies.push(cleanDuration);
    if (this.latencies.length > MAX_LATENCY_SAMPLES) {
      this.latencies.shift();
    }
    if (params.status >= 500) {
      this.error("http_request", "API request failed", {
        route: params.route,
        status: params.status,
        durationMs: cleanDuration
      });
    } else if (params.status === 429) {
      this.warn("rate_limit", "API request rate-limited", {
        route: params.route,
        status: params.status,
        durationMs: cleanDuration
      });
    }
  }
  getMetrics() {
    if (this.latencies.length === 0) {
      return {
        startedAt: this.startedAt,
        totalRequests: this.totalRequests,
        searchRequests: this.searchRequests,
        rateLimitedRequests: this.rateLimitedRequests,
        errorCount: this.errorCount,
        providerFailureCount: this.providerFailureCount,
        avgLatencyMs: null,
        p95LatencyMs: null
      };
    }
    const sum = this.latencies.reduce((acc, n) => acc + n, 0);
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const p95Idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(sorted.length * 0.95) - 1)
    );
    return {
      startedAt: this.startedAt,
      totalRequests: this.totalRequests,
      searchRequests: this.searchRequests,
      rateLimitedRequests: this.rateLimitedRequests,
      errorCount: this.errorCount,
      providerFailureCount: this.providerFailureCount,
      avgLatencyMs: Math.round(sum / this.latencies.length),
      p95LatencyMs: sorted[p95Idx]
    };
  }
};
var serverLogger = new StructuredLogger();

// src/services/monitoring/rateLimiter.ts
var InMemoryRateLimiter = class {
  constructor(config) {
    this.buckets = /* @__PURE__ */ new Map();
    this.windowMs = Math.max(1e3, config.windowMs);
    this.maxRequests = Math.max(1, config.maxRequests);
    this.maxTrackedKeys = Math.max(100, config.maxTrackedKeys ?? 5e3);
  }
  check(key, nowMs = Date.now()) {
    const cleanKey = key.trim().slice(0, 128) || "unknown";
    const existing = this.buckets.get(cleanKey);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.evictIfNeeded(nowMs);
      const resetAtMs = nowMs + this.windowMs;
      this.buckets.set(cleanKey, { count: 1, resetAtMs });
      return {
        allowed: true,
        limit: this.maxRequests,
        remaining: Math.max(0, this.maxRequests - 1),
        resetAtMs,
        retryAfterSec: 0
      };
    }
    if (existing.count >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1e3));
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs: existing.resetAtMs,
        retryAfterSec
      };
    }
    existing.count += 1;
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - existing.count),
      resetAtMs: existing.resetAtMs,
      retryAfterSec: 0
    };
  }
  getTrackedKeyCount() {
    return this.buckets.size;
  }
  clear() {
    this.buckets.clear();
  }
  evictIfNeeded(nowMs) {
    if (this.buckets.size < this.maxTrackedKeys) return;
    for (const [k, entry] of this.buckets.entries()) {
      if (nowMs >= entry.resetAtMs) {
        this.buckets.delete(k);
      }
    }
    while (this.buckets.size >= this.maxTrackedKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === void 0) break;
      this.buckets.delete(oldestKey);
    }
  }
};

// src/services/music/core/errors.ts
var MusicEngineError = class extends Error {
  constructor(options) {
    super(options.message);
    this.name = "MusicEngineError";
    this.code = options.code;
    this.providerId = options.providerId;
    this.retryable = options.retryable ?? false;
    this.httpStatus = options.httpStatus;
    this.retryAfterSec = options.retryAfterSec;
  }
};
function parseRetryAfterSeconds(headerValue) {
  if (!headerValue) return void 0;
  const trimmed = headerValue.trim();
  if (!trimmed) return void 0;
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 3600) : void 0;
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const diffSec = Math.ceil((parsedDate - Date.now()) / 1e3);
    return diffSec > 0 ? Math.min(diffSec, 3600) : void 0;
  }
  return void 0;
}
function classifyHttpStatus(status, providerId, displayName, retryAfterHeader) {
  if (status === 401 || status === 403) {
    return new MusicEngineError({
      code: "INVALID_CREDENTIALS",
      message: `${displayName} rejected the configured API credentials or access policy.`,
      providerId,
      retryable: false,
      httpStatus: status
    });
  }
  if (status === 429) {
    const retryAfterSec = parseRetryAfterSeconds(retryAfterHeader);
    const waitHint = retryAfterSec ? ` Try again in ~${retryAfterSec}s.` : " Please retry in a moment.";
    return new MusicEngineError({
      code: "RATE_LIMITED",
      message: `${displayName} rate limit reached.${waitHint}`,
      providerId,
      retryable: true,
      httpStatus: status,
      retryAfterSec
    });
  }
  if (status === 503 || status === 502 || status === 504) {
    return new MusicEngineError({
      code: "PROVIDER_MAINTENANCE",
      message: `${displayName} is temporarily unavailable or under maintenance.`,
      providerId,
      retryable: true,
      httpStatus: status
    });
  }
  if (status >= 500) {
    return new MusicEngineError({
      code: "PROVIDER_MAINTENANCE",
      message: `${displayName} encountered a temporary upstream service error.`,
      providerId,
      retryable: true,
      httpStatus: status
    });
  }
  return new MusicEngineError({
    code: "NETWORK_ERROR",
    message: `${displayName} returned an unexpected response (${status}).`,
    providerId,
    retryable: false,
    httpStatus: status
  });
}
function toSafeMusicError(error, providerId, displayName) {
  if (error instanceof MusicEngineError) {
    return error;
  }
  if (error instanceof Error) {
    if (error.name === "AbortError") {
      const lowerMsg = error.message.toLowerCase();
      const isTimeout = lowerMsg.includes("timeout") || lowerMsg.includes("timed out");
      return new MusicEngineError({
        code: isTimeout ? "TIMEOUT" : "CANCELLED",
        message: isTimeout ? `${displayName} took too long to respond.` : `${displayName} search was cancelled.`,
        providerId,
        retryable: isTimeout
      });
    }
    if (error.name === "SyntaxError") {
      return new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: `${displayName} returned an unreadable response payload.`,
        providerId,
        retryable: false
      });
    }
    return new MusicEngineError({
      code: "NETWORK_ERROR",
      message: `Unable to reach ${displayName}. Check network connectivity or retry later.`,
      providerId,
      retryable: true
    });
  }
  return new MusicEngineError({
    code: "UNKNOWN_ERROR",
    message: `${displayName} failed to complete the request.`,
    providerId,
    retryable: true
  });
}

// src/services/monitoring/serverSecurity.ts
var MAX_QUERY_LENGTH = 120;
var MAX_ENTITY_ID_LENGTH = 160;
var UNSAFE_ENTITY_ID_PATTERN = /[\u0000-\u001F\u007F\\]|(^|\/)\.\.(\/|$)/;
function normalizeOriginCandidate(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "*") return null;
  const candidate = trimmed.startsWith("http://") || trimmed.startsWith("https://") ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.origin;
    }
  } catch {
  }
  return null;
}
function parseAllowedOrigins(rawOrigins, appUrl, extraHosts) {
  const allowed = /* @__PURE__ */ new Set();
  const candidates = [
    ...rawOrigins ? rawOrigins.split(",") : [],
    ...appUrl ? [appUrl] : []
  ];
  for (const item of candidates) {
    const trimmed = item.trim();
    if (!trimmed || trimmed === "*") continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        allowed.add(parsed.origin);
      }
    } catch {
    }
  }
  for (const host of extraHosts ?? []) {
    const normalized = normalizeOriginCandidate(host);
    if (normalized) {
      allowed.add(normalized);
    }
  }
  return allowed;
}
function normalizeHostForComparison(host) {
  const first = host.split(",")[0]?.trim().toLowerCase() ?? "";
  return first.replace(/:(?:80|443)$/, "");
}
function isOriginAllowed(params) {
  const { originHeader, hostHeader, allowedOrigins } = params;
  if (!originHeader) return true;
  let parsedOrigin;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== "https:" && parsedOrigin.protocol !== "http:") {
    return false;
  }
  if (hostHeader) {
    const normalizedOriginHost = normalizeHostForComparison(parsedOrigin.host);
    const normalizedRequestHost = normalizeHostForComparison(hostHeader);
    if (normalizedOriginHost && normalizedOriginHost === normalizedRequestHost) {
      return true;
    }
  }
  return allowedOrigins.has(parsedOrigin.origin);
}
function validateSafeEntityParams(providerRaw, entityIdRaw, allowedProviders) {
  const providerId = providerRaw.trim().toLowerCase();
  if (!allowedProviders.has(providerId)) {
    throw new MusicEngineError({
      code: "INVALID_QUERY",
      message: "Requested music provider is not recognized."
    });
  }
  const entityId = entityIdRaw.trim();
  if (!entityId || entityId.length > MAX_ENTITY_ID_LENGTH || UNSAFE_ENTITY_ID_PATTERN.test(entityId)) {
    throw new MusicEngineError({
      code: "INVALID_QUERY",
      message: "Requested entity identifier is invalid."
    });
  }
  return { providerId, entityId };
}

// src/services/music/core/CanonicalTrackIdentity.ts
var DURATION_TOLERANCE_SEC = 5;
var ISRC_PATTERN = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
var NOISE_BRACKET_PATTERNS = [
  /\((?:official\s+)?(?:music\s+)?(?:audio|video|lyric\s+video|lyrics|visualizer|hd|hq|4k|explicit|clean|single\s+version|album\s+version)\)/gi,
  /\[(?:official\s+)?(?:music\s+)?(?:audio|video|lyric\s+video|lyrics|visualizer|hd|hq|4k|explicit|clean)\]/gi,
  /\((?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?\)/gi,
  /\[(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?\]/gi,
  /\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?$/gi
];
var FEAT_BRACKET_PATTERN = /\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+[^\)\]]+[\)\]]/gi;
var FEAT_INLINE_PATTERN = /\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i;
var GENERIC_ALBUM_LABELS = /* @__PURE__ */ new Set([
  "",
  "single",
  "unknown album",
  "unknown",
  "discovery",
  "archive",
  "internet archive release",
  "jamendo release",
  "youtube release",
  "audius release",
  "openverse release",
  "wikimedia release",
  "local mock release",
  "catalog release"
]);
var VARIANT_RULES = [
  { tag: "live", regex: /\b(?:live(?:\s+at|\s+from|\s+in|\s+version|\s+session|\s+recording)?|in\s+concert|concert\s+version)\b/i },
  { tag: "acoustic", regex: /\b(?:acoustic|unplugged)\b/i },
  { tag: "remix", regex: /\b(?:remix|rework|bootleg|club\s+mix|vip\s+mix|mashup)\b/i },
  { tag: "cover", regex: /\b(?:cover|tribute|originally\s+performed\s+by)\b/i },
  { tag: "instrumental", regex: /\b(?:instrumental|karaoke)\b/i },
  { tag: "demo", regex: /\b(?:demo(?:\s+version|\s+take)?|rough\s+mix|early\s+version)\b/i },
  { tag: "radio-edit", regex: /\b(?:radio\s+edit)\b/i },
  { tag: "extended", regex: /\b(?:extended(?:\s+mix|\s+version)?)\b/i },
  { tag: "dub", regex: /\b(?:dub\s+mix|dub\s+version)\b/i },
  { tag: "orchestral", regex: /\b(?:orchestral|symphonic|piano\s+version|string\s+version)\b/i },
  { tag: "a-cappella", regex: /\b(?:a\s*cappella|acapella)\b/i },
  { tag: "sped-up", regex: /\b(?:sped\s+up|nightcore)\b/i },
  { tag: "slowed", regex: /\b(?:slowed(?:\s+and\s+reverb|\s*\+\s*reverb)?)\b/i },
  { tag: "lo-fi", regex: /\b(?:lo[\s-]?fi\s+(?:version|mix|remix))\b/i },
  { tag: "alternate-take", regex: /\b(?:alternate\s+take|alt\s+take|session\s+take|take\s+\d+)\b/i }
];
function deterministicHash64(input) {
  let h1 = 2166136261;
  let h2 = 2166136261 ^ 2654435769;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 16777619);
    h2 ^= ch + (i + 1 & 255);
    h2 = Math.imul(h2, 16777619);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}
function stripDiacritics(value) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}
function extractNormalizedIsrc(source) {
  let raw = source;
  if (source && typeof source === "object") {
    raw = source.isrc ?? source.ISRC ?? (typeof source.externalIds === "object" && source.externalIds !== null ? source.externalIds.isrc : void 0);
  }
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return ISRC_PATTERN.test(cleaned) ? cleaned : null;
}
function cleanDisplayTitle(rawTitle) {
  let cleaned = rawTitle.trim();
  for (const pattern of NOISE_BRACKET_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }
  return cleaned.replace(/\s{2,}/g, " ").replace(/\s+-\s*$/, "").trim() || rawTitle.trim();
}
function extractRecordingVariantSignature(input) {
  const tags = /* @__PURE__ */ new Set();
  const titleText = stripDiacritics(input.title).toLowerCase();
  const albumText = input.album ? stripDiacritics(input.album).toLowerCase() : "";
  const metaVersion = input.metadata && typeof input.metadata.recordingVersion === "string" ? stripDiacritics(input.metadata.recordingVersion).toLowerCase() : input.metadata && typeof input.metadata.version === "string" ? stripDiacritics(input.metadata.version).toLowerCase() : "";
  const combinedTitle = `${titleText} ${metaVersion}`.trim();
  for (const rule of VARIANT_RULES) {
    if (rule.regex.test(combinedTitle)) {
      tags.add(rule.tag);
    }
  }
  if (albumText) {
    if (/\b(?:live\s+at|live\s+in|live\s+from|in\s+concert|unplugged)\b/i.test(albumText)) {
      tags.add("live");
    }
    if (/\b(?:acoustic\s+sessions?|unplugged)\b/i.test(albumText)) {
      tags.add("acoustic");
    }
    if (/\b(?:remixes|remix\s+album)\b/i.test(albumText)) {
      tags.add("remix");
    }
  }
  if (tags.has("remix")) {
    const remixQualifier = /[\(\[-]\s*([a-z0-9\s.&'-]{2,40}?)\s+(?:remix|rework|bootleg|mix)\b/i.exec(
      combinedTitle
    );
    if (remixQualifier?.[1]) {
      const remixer = remixQualifier[1].replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
      if (remixer && remixer !== "official" && remixer !== "club" && remixer !== "extended") {
        tags.add(`remixer:${remixer}`);
      }
    }
  }
  return Array.from(tags).sort().join("+");
}
function normalizeTitleForIdentity(rawTitle) {
  if (!rawTitle) return "";
  let text = stripDiacritics(rawTitle).toLowerCase();
  for (const pattern of NOISE_BRACKET_PATTERNS) {
    text = text.replace(pattern, " ");
  }
  text = text.replace(FEAT_BRACKET_PATTERN, " ");
  text = text.replace(FEAT_INLINE_PATTERN, " ");
  return text.replace(/&/g, " and ").replace(/['’`]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function normalizeArtistForIdentity(rawArtist) {
  if (!rawArtist) {
    return { full: "", primary: "", tokens: [] };
  }
  let text = stripDiacritics(rawArtist).toLowerCase().replace(/\s*-\s*topic$/i, "").replace(/\bvevo$/i, "").replace(/\bofficial\b/gi, "").trim();
  const splitParts = text.split(/\s*(?:,|&|\band\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|\/|;)\s*/i).map(
    (part) => part.replace(/['’`]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim()
  ).filter((p) => p.length > 0 && p !== "various artists");
  const full = text.replace(/['’`]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const primary = splitParts[0] ?? full;
  return {
    full,
    primary,
    tokens: Array.from(new Set(splitParts))
  };
}
function normalizeAlbumForIdentity(rawAlbum) {
  if (!rawAlbum) return "";
  let text = stripDiacritics(rawAlbum).toLowerCase().replace(/\((?:deluxe|expanded|special|collector'?s|anniversary|remastered|bonus\s+track)(?:\s+edition|\s+version)?\)/gi, "").replace(/\[(?:deluxe|expanded|remastered)(?:\s+edition|\s+version)?\]/gi, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (GENERIC_ALBUM_LABELS.has(text)) {
    return "";
  }
  return text;
}
function computeCanonicalTrackId(input) {
  const isrc = extractNormalizedIsrc(input.isrc ?? input.metadata);
  if (isrc) {
    return `canon:trk:${deterministicHash64(`isrc:${isrc}`)}`;
  }
  const artist = normalizeArtistForIdentity(input.artist);
  const titleCore = normalizeTitleForIdentity(input.title);
  const variant = extractRecordingVariantSignature({
    title: input.title,
    album: input.album,
    metadata: input.metadata
  });
  if (!titleCore || !artist.primary || artist.primary === "unknown artist") {
    const fallbackSeed = input.id ? `id:${input.id}` : `raw:${input.artist}:${input.title}`;
    return `canon:trk:${deterministicHash64(fallbackSeed)}`;
  }
  return `canon:trk:${deterministicHash64(`meta:${artist.primary}|${titleCore}|${variant}`)}`;
}
function extractDurationSec(item) {
  if (typeof item.duration === "number" && Number.isFinite(item.duration) && item.duration > 0) {
    return Math.round(item.duration);
  }
  if (typeof item.durationSec === "number" && Number.isFinite(item.durationSec) && item.durationSec > 0) {
    return Math.round(item.durationSec);
  }
  return null;
}
function areTrackRecordsSameRecording(a, b, options) {
  if (a.providerId && b.providerId && a.providerId === b.providerId && a.providerTrackId && b.providerTrackId && a.providerTrackId === b.providerTrackId) {
    return true;
  }
  if (a.id && b.id && a.id === b.id) {
    return true;
  }
  const isrcA = extractNormalizedIsrc(a.isrc ?? a.metadata);
  const isrcB = extractNormalizedIsrc(b.isrc ?? b.metadata);
  if (isrcA && isrcB) {
    return isrcA === isrcB;
  }
  if (!options?.allowSameProvider && a.providerId && b.providerId && a.providerId === b.providerId) {
    return false;
  }
  const variantA = extractRecordingVariantSignature({
    title: a.title,
    album: a.album,
    metadata: a.metadata
  });
  const variantB = extractRecordingVariantSignature({
    title: b.title,
    album: b.album,
    metadata: b.metadata
  });
  if (variantA !== variantB) {
    return false;
  }
  const titleA = normalizeTitleForIdentity(a.title);
  const titleB = normalizeTitleForIdentity(b.title);
  if (!titleA || titleA !== titleB) {
    return false;
  }
  const artistA = normalizeArtistForIdentity(a.artist);
  const artistB = normalizeArtistForIdentity(b.artist);
  if (!artistA.primary || !artistB.primary || artistA.primary === "unknown artist" || artistB.primary === "unknown artist") {
    return false;
  }
  const artistsMatch = artistA.full === artistB.full || artistA.primary === artistB.primary;
  if (!artistsMatch) {
    return false;
  }
  const albumA = normalizeAlbumForIdentity(a.album);
  const albumB = normalizeAlbumForIdentity(b.album);
  if (albumA && albumB && albumA !== albumB) {
    return false;
  }
  const durA = extractDurationSec(a);
  const durB = extractDurationSec(b);
  if (durA !== null && durB !== null) {
    if (Math.abs(durA - durB) > DURATION_TOLERANCE_SEC) {
      return false;
    }
  }
  return true;
}
function isPreviewPlaybackSource(source) {
  if (source.isPreviewStream === true) return true;
  if (source.metadata?.isPreviewStream === true) return true;
  if (source.rights?.licenseName && /\b30s\b|\b30-second\b|\bpreview\b/i.test(source.rights.licenseName)) {
    return true;
  }
  return false;
}
function isYouTubePlaybackSource(source) {
  return (source.providerId ?? "").toLowerCase() === "youtube";
}
function scorePlaybackSourcePriority(source) {
  let score = 0;
  const isPreview = isPreviewPlaybackSource(source);
  const isYouTube = isYouTubePlaybackSource(source);
  if (source.availability === "available") {
    score += 50;
  } else if (source.availability === "mock") {
    score += 10;
  } else {
    score -= 40;
  }
  switch (source.playbackType) {
    case "direct-audio":
      score += isPreview ? 45 : 140;
      break;
    case "official-embed":
      score += isYouTube ? 90 : 115;
      break;
    case "external-link":
      score += 30;
      break;
    case "mock-demo":
      score += 15;
      break;
    case "unsupported":
      score -= 30;
      break;
  }
  if (source.artworkUrl) score += 6;
  if (source.duration && source.duration > 0) score += 4;
  if (normalizeAlbumForIdentity(source.album)) score += 3;
  return score;
}
function validateTrackIdentityMatch(target, candidate, options) {
  const isrcA = extractNormalizedIsrc(target.isrc ?? target.metadata);
  const isrcB = extractNormalizedIsrc(candidate.isrc ?? candidate.metadata);
  if (isrcA && isrcB) {
    return isrcA === isrcB ? { matches: true, reason: "Matched exact ISRC." } : { matches: false, reason: "ISRC mismatch." };
  }
  const targetTitle = normalizeTitleForIdentity(target.title);
  const candTitle = normalizeTitleForIdentity(candidate.title);
  if (!targetTitle || !candTitle) {
    return { matches: false, reason: "Missing normalized track title." };
  }
  const titlesEquivalent = targetTitle === candTitle || candTitle.length >= 4 && targetTitle.length >= 4 && (candTitle.includes(targetTitle) || targetTitle.includes(candTitle));
  if (!titlesEquivalent) {
    return { matches: false, reason: "Track title does not match target song." };
  }
  const targetVariant = extractRecordingVariantSignature({
    title: target.title,
    album: target.album,
    metadata: target.metadata
  });
  const candVariant = extractRecordingVariantSignature({
    title: candidate.title,
    album: candidate.album,
    metadata: candidate.metadata
  });
  if (targetVariant !== candVariant) {
    return { matches: false, reason: `Recording variant mismatch (${targetVariant} vs ${candVariant}).` };
  }
  const targetArtist = normalizeArtistForIdentity(target.artist);
  const candArtist = normalizeArtistForIdentity(candidate.artist);
  const hasUnknownArtist = !targetArtist.primary || !candArtist.primary || targetArtist.primary === "unknown artist" || candArtist.primary === "unknown artist";
  if (hasUnknownArtist) {
    return { matches: false, reason: "Artist identity cannot be verified." };
  }
  const artistsMatch = targetArtist.full === candArtist.full || targetArtist.primary === candArtist.primary || candArtist.tokens.some((t) => t.length > 1 && targetArtist.tokens.includes(t));
  if (!artistsMatch) {
    return { matches: false, reason: "Artist does not match target track." };
  }
  const durA = extractDurationSec(target);
  const durB = extractDurationSec(candidate);
  const maxDiff = options?.maxDurationDiffSec ?? 15;
  if (durA !== null && durB !== null) {
    if (Math.abs(durA - durB) > maxDiff) {
      return {
        matches: false,
        reason: `Duration differs by ${Math.abs(durA - durB)}s (tolerance ${maxDiff}s).`
      };
    }
  }
  return { matches: true, reason: "Title, artist, variant, and duration verified." };
}
function pickBestTitle(a, b) {
  const cleanA = cleanDisplayTitle(a);
  const cleanB = cleanDisplayTitle(b);
  const isMixedCase = (s) => /[A-Z]/.test(s) && /[a-z]/.test(s);
  const score = (raw, cleaned) => (raw === cleaned ? 4 : 0) + (isMixedCase(cleaned) ? 3 : 0);
  return score(b, cleanB) > score(a, cleanA) ? cleanB : cleanA;
}
function pickBestAlbum(a, b) {
  const normA = normalizeAlbumForIdentity(a);
  const normB = normalizeAlbumForIdentity(b);
  if (normA && !normB) return a;
  if (normB && !normA) return b;
  if (a && !b) return a;
  if (b && !a) return b;
  return a && b && b.length > a.length && !GENERIC_ALBUM_LABELS.has(b.toLowerCase()) ? b : a;
}
function extractStreamUrlFromMetadata(metadata) {
  if (!metadata) return null;
  if (typeof metadata.audioStreamUrl === "string" && metadata.audioStreamUrl) {
    return metadata.audioStreamUrl;
  }
  if (typeof metadata.directAudioUrl === "string" && metadata.directAudioUrl) {
    return metadata.directAudioUrl;
  }
  return null;
}
function extractEmbedUrlFromMetadata(metadata) {
  if (!metadata) return null;
  if (typeof metadata.embedUrl === "string" && metadata.embedUrl) {
    return metadata.embedUrl;
  }
  if (typeof metadata.widgetEmbedUrl === "string" && metadata.widgetEmbedUrl) {
    return metadata.widgetEmbedUrl;
  }
  return null;
}
function unifiedTrackToAlternateSource(track) {
  const isPreviewStream = isPreviewPlaybackSource(track);
  return {
    id: track.id,
    providerId: track.providerId,
    providerTrackId: track.providerTrackId,
    sourceUrl: track.sourceUrl,
    streamUrl: extractStreamUrlFromMetadata(track.metadata),
    embedUrl: extractEmbedUrlFromMetadata(track.metadata),
    playbackType: track.playbackType,
    availability: track.availability,
    ...isPreviewStream ? { isPreviewStream: true } : {},
    ...track.rights ? { rights: track.rights } : {}
  };
}
function mergeMatchingUnifiedTracks(existing, candidate) {
  if (existing.providerId === candidate.providerId && existing.providerTrackId === candidate.providerTrackId) {
    return existing;
  }
  const existingScore = scorePlaybackSourcePriority(existing);
  const candidateScore = scorePlaybackSourcePriority(candidate);
  const primary = candidateScore > existingScore ? candidate : existing;
  const secondary = candidateScore > existingScore ? existing : candidate;
  const isrc = extractNormalizedIsrc(primary.isrc ?? primary.metadata) ?? extractNormalizedIsrc(secondary.isrc ?? secondary.metadata);
  const canonicalId = primary.canonicalId ?? secondary.canonicalId ?? computeCanonicalTrackId({
    id: primary.id,
    title: primary.title,
    artist: primary.artist,
    album: pickBestAlbum(primary.album, secondary.album),
    isrc,
    metadata: primary.metadata
  });
  const alternateMap = /* @__PURE__ */ new Map();
  const addAlt = (alt) => {
    if (alt.id === primary.id) return;
    if (!alternateMap.has(alt.id)) {
      alternateMap.set(alt.id, alt);
    }
  };
  for (const alt of primary.alternateSources ?? []) addAlt(alt);
  addAlt(unifiedTrackToAlternateSource(secondary));
  for (const alt of secondary.alternateSources ?? []) addAlt(alt);
  const orderedAlternates = Array.from(alternateMap.values()).sort(
    (a, b) => scorePlaybackSourcePriority(b) - scorePlaybackSourcePriority(a)
  );
  const mergedMetadata = {
    ...secondary.metadata,
    ...primary.metadata
  };
  const numericMaxFields = ["playCount", "plays", "favoriteCount", "viewCount", "popularity"];
  for (const field of numericMaxFields) {
    const pVal = typeof primary.metadata?.[field] === "number" ? primary.metadata[field] : null;
    const sVal = typeof secondary.metadata?.[field] === "number" ? secondary.metadata[field] : null;
    if (pVal !== null && sVal !== null) {
      mergedMetadata[field] = Math.max(pVal, sVal);
    } else if (pVal === null && sVal !== null) {
      mergedMetadata[field] = sVal;
    }
  }
  if (primary.metadata?.isVerified === true || secondary.metadata?.isVerified === true) {
    mergedMetadata.isVerified = true;
  }
  return {
    ...primary,
    canonicalId,
    isrc: isrc ?? void 0,
    title: pickBestTitle(primary.title, secondary.title),
    album: pickBestAlbum(primary.album, secondary.album),
    artworkUrl: primary.artworkUrl ?? secondary.artworkUrl,
    duration: primary.duration ?? secondary.duration,
    releaseDate: primary.releaseDate ?? secondary.releaseDate,
    genre: primary.genre ?? secondary.genre,
    explicit: primary.explicit || secondary.explicit,
    rights: primary.rights ?? secondary.rights,
    metadata: mergedMetadata,
    alternateSources: orderedAlternates
  };
}

// src/services/music/core/MusicDeduplicator.ts
function ensureCanonicalTrack(track) {
  const isrc = extractNormalizedIsrc(track.isrc ?? track.metadata);
  const canonicalId = track.canonicalId ?? computeCanonicalTrackId({
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration: track.duration,
    isrc,
    metadata: track.metadata
  });
  if (track.canonicalId === canonicalId && (track.isrc ?? null) === isrc) {
    return track;
  }
  return {
    ...track,
    canonicalId,
    ...isrc ? { isrc } : {}
  };
}
function deduplicateTracks(tracks) {
  const merged = [];
  let removedCount = 0;
  for (const rawCandidate of tracks) {
    const candidate = ensureCanonicalTrack(rawCandidate);
    const existingIndex = merged.findIndex(
      (existing) => areTrackRecordsSameRecording(existing, candidate)
    );
    if (existingIndex === -1) {
      merged.push(candidate);
      continue;
    }
    removedCount += 1;
    merged[existingIndex] = mergeMatchingUnifiedTracks(merged[existingIndex], candidate);
  }
  return { items: merged, removedCount };
}
function deduplicateAlbums(albums) {
  const merged = [];
  let removedCount = 0;
  for (const candidate of albums) {
    const titleC = normalizeAlbumForIdentity(candidate.title);
    const artistC = normalizeArtistForIdentity(candidate.artist).primary;
    const existingIndex = merged.findIndex((item) => {
      if (item.providerId === candidate.providerId) {
        return item.providerAlbumId === candidate.providerAlbumId;
      }
      const titleI = normalizeAlbumForIdentity(item.title);
      const artistI = normalizeArtistForIdentity(item.artist).primary;
      return Boolean(titleC) && Boolean(artistC) && artistC !== "unknown artist" && titleI === titleC && artistI === artistC;
    });
    if (existingIndex === -1) {
      merged.push(candidate);
    } else {
      removedCount += 1;
      const existing = merged[existingIndex];
      const mergedTracks = existing.tracks.length > 0 || candidate.tracks.length > 0 ? deduplicateTracks([...existing.tracks, ...candidate.tracks]).items : existing.tracks;
      merged[existingIndex] = {
        ...existing,
        artworkUrl: existing.artworkUrl ?? candidate.artworkUrl,
        releaseDate: existing.releaseDate ?? candidate.releaseDate,
        trackCount: existing.trackCount ?? candidate.trackCount,
        rights: existing.rights ?? candidate.rights,
        tracks: mergedTracks
      };
    }
  }
  return { items: merged, removedCount };
}
function deduplicateArtists(artists) {
  const merged = [];
  let removedCount = 0;
  for (const candidate of artists) {
    const nameC = normalizeArtistForIdentity(candidate.name).primary;
    const existingIndex = merged.findIndex((item) => {
      if (item.providerId === candidate.providerId) {
        return item.providerArtistId === candidate.providerArtistId;
      }
      const nameI = normalizeArtistForIdentity(item.name).primary;
      return Boolean(nameC) && nameC !== "unknown artist" && nameI === nameC;
    });
    if (existingIndex === -1) {
      merged.push(candidate);
    } else {
      removedCount += 1;
      const existing = merged[existingIndex];
      const combinedGenres = Array.from(
        /* @__PURE__ */ new Set([...existing.genres, ...candidate.genres])
      );
      const combinedAlbums = existing.albums.length > 0 || candidate.albums.length > 0 ? deduplicateAlbums([...existing.albums, ...candidate.albums]).items : existing.albums;
      merged[existingIndex] = {
        ...existing,
        artworkUrl: existing.artworkUrl ?? candidate.artworkUrl,
        biography: existing.biography ?? candidate.biography,
        genres: combinedGenres,
        albums: combinedAlbums
      };
    }
  }
  return { items: merged, removedCount };
}

// src/services/music/core/MusicNormalizer.ts
function buildUnifiedId(providerId, entityType, providerEntityId) {
  const cleanId = String(providerEntityId).trim();
  return `${providerId}:${entityType}:${cleanId}`;
}
function sanitizeExternalUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith("/src/assets/")) {
    if (trimmed.includes("..") || trimmed.includes("//") || trimmed.includes("\\")) {
      return null;
    }
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}
function parseIsoDuration(raw) {
  if (typeof raw !== "string") return null;
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total > 0 ? total : null;
}
function parseFlexibleDuration(raw) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const parsed = Math.round(Number(trimmed));
    return parsed > 0 ? parsed : null;
  }
  const parts = trimmed.split(":").map((p) => Number(p));
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) {
    return null;
  }
  if (parts.length === 2) {
    const total = parts[0] * 60 + parts[1];
    return total > 0 ? Math.round(total) : null;
  }
  if (parts.length === 3) {
    const total = parts[0] * 3600 + parts[1] * 60 + parts[2];
    return total > 0 ? Math.round(total) : null;
  }
  return null;
}
function cleanText(value, fallback = "") {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === "string") {
    const trimmed = value[0].trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }
  return fallback;
}
function normalizeTrack(input) {
  const providerTrackId = String(input.providerTrackId).trim();
  const normalizedDuration = typeof input.duration === "number" && Number.isFinite(input.duration) && input.duration > 0 ? Math.round(input.duration) : null;
  const id = buildUnifiedId(input.providerId, "track", providerTrackId);
  const title = cleanText(input.title, "Untitled Track");
  const artist = cleanText(input.artist, "Unknown Artist");
  const album = input.album ? cleanText(input.album) || null : null;
  const metadata = input.metadata ?? {};
  const isrc = extractNormalizedIsrc(input.isrc ?? metadata);
  const canonicalId = computeCanonicalTrackId({
    id,
    title,
    artist,
    album,
    duration: normalizedDuration,
    isrc,
    metadata
  });
  return {
    id,
    canonicalId,
    ...isrc ? { isrc } : {},
    providerId: input.providerId,
    providerTrackId,
    title,
    artist,
    artistId: input.artistId ? buildUnifiedId(input.providerId, "artist", input.artistId) : null,
    album,
    albumId: input.albumId ? buildUnifiedId(input.providerId, "album", input.albumId) : null,
    artworkUrl: sanitizeExternalUrl(input.artworkUrl),
    duration: normalizedDuration,
    releaseDate: input.releaseDate ? cleanText(input.releaseDate) || null : null,
    genre: input.genre ? cleanText(input.genre) || null : null,
    sourceUrl: sanitizeExternalUrl(input.sourceUrl),
    playbackType: input.playbackType,
    availability: input.availability,
    explicit: Boolean(input.explicit),
    ...input.rights ? { rights: input.rights } : {},
    metadata
  };
}
function normalizeAlbum(input) {
  const providerAlbumId = String(input.providerAlbumId).trim();
  return {
    id: buildUnifiedId(input.providerId, "album", providerAlbumId),
    providerId: input.providerId,
    providerAlbumId,
    title: cleanText(input.title, "Untitled Album"),
    artist: cleanText(input.artist, "Unknown Artist"),
    artistId: input.artistId ? buildUnifiedId(input.providerId, "artist", input.artistId) : null,
    artworkUrl: sanitizeExternalUrl(input.artworkUrl),
    releaseDate: input.releaseDate ? cleanText(input.releaseDate) || null : null,
    trackCount: typeof input.trackCount === "number" && Number.isFinite(input.trackCount) && input.trackCount >= 0 ? Math.round(input.trackCount) : input.tracks ? input.tracks.length : null,
    tracks: input.tracks ?? [],
    sourceUrl: sanitizeExternalUrl(input.sourceUrl),
    ...input.rights ? { rights: input.rights } : {},
    metadata: input.metadata ?? {}
  };
}
function normalizeArtist(input) {
  const providerArtistId = String(input.providerArtistId).trim();
  return {
    id: buildUnifiedId(input.providerId, "artist", providerArtistId),
    providerId: input.providerId,
    providerArtistId,
    name: cleanText(input.name, "Unknown Artist"),
    artworkUrl: sanitizeExternalUrl(input.artworkUrl),
    biography: input.biography ? cleanText(input.biography) || null : null,
    genres: (input.genres ?? []).map((g) => cleanText(g)).filter(Boolean),
    albums: input.albums ?? [],
    sourceUrl: sanitizeExternalUrl(input.sourceUrl),
    metadata: input.metadata ?? {}
  };
}

// src/services/music/core/RightsMetadata.ts
function stripHtmlToPlainText(input) {
  if (typeof input !== "string") return "";
  return input.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}
function parseCreativeCommonsOrPdRights(input) {
  const safeUrl = sanitizeExternalUrl(input.licenseUrl);
  const combined = `${input.licenseCode ?? ""} ${input.licenseUrl ?? ""}`.toLowerCase();
  if (!combined.trim()) {
    return null;
  }
  const creator = (input.creator ?? "").trim();
  const title = (input.title ?? "").trim();
  const defaultAttribution = input.attributionText?.trim() || (title && creator ? `"${title}" by ${creator}` : creator || null);
  if (combined.includes("publicdomain/zero") || combined.includes("/zero/") || /\bcc0\b/.test(combined)) {
    return {
      category: "public-domain",
      verificationStatus: input.verificationStatus ?? "verified",
      licenseId: "CC0-1.0",
      licenseName: "CC0 1.0 Universal (Public Domain Dedication)",
      licenseUrl: safeUrl ?? "https://creativecommons.org/publicdomain/zero/1.0/",
      attributionRequired: false,
      attributionText: defaultAttribution,
      commercialUse: true,
      derivativesAllowed: true,
      shareAlikeRequired: false,
      playbackPermission: input.playbackPermission,
      redistributionPermission: "allowed",
      notice: input.sourceNotice ?? null
    };
  }
  if (combined.includes("publicdomain/mark") || combined.includes("public domain") || /\bpdm\b/.test(combined) || /\bpd\b/.test(combined)) {
    return {
      category: "public-domain",
      verificationStatus: input.verificationStatus ?? "unverified",
      licenseId: "PDM-1.0",
      licenseName: "Public Domain",
      licenseUrl: safeUrl ?? "https://creativecommons.org/publicdomain/mark/1.0/",
      attributionRequired: false,
      attributionText: defaultAttribution,
      commercialUse: true,
      derivativesAllowed: true,
      shareAlikeRequired: false,
      playbackPermission: input.playbackPermission,
      redistributionPermission: "allowed",
      notice: input.sourceNotice ?? null
    };
  }
  const ccMatch = /(?:licenses\/|cc[-_\s])(by(?:-(?:nc|nd|sa))*)(?:\/|[-_\s])?(\d\.\d)?/i.exec(
    combined
  ) ?? /^(by(?:-(?:nc|nd|sa))*)$/i.exec((input.licenseCode ?? "").trim().toLowerCase());
  if (ccMatch) {
    const clauses = ccMatch[1].toLowerCase();
    const version = (ccMatch[2] || input.licenseVersion || "4.0").trim();
    const isNonCommercial = clauses.includes("nc");
    const isNoDerivatives = clauses.includes("nd");
    const isShareAlike = clauses.includes("sa");
    const upperClauses = clauses.toUpperCase();
    const licenseId = `CC-${upperClauses}-${version}`;
    const licenseUrl = safeUrl ?? `https://creativecommons.org/licenses/${clauses}/${encodeURIComponent(version)}/`;
    return {
      category: "creative-commons",
      verificationStatus: input.verificationStatus ?? "verified",
      licenseId,
      licenseName: `Creative Commons ${upperClauses} ${version}`,
      licenseUrl,
      attributionRequired: true,
      attributionText: defaultAttribution ? `${defaultAttribution} (${licenseId})` : `Licensed under ${licenseId}`,
      commercialUse: !isNonCommercial,
      derivativesAllowed: !isNoDerivatives,
      shareAlikeRequired: isShareAlike,
      playbackPermission: input.playbackPermission,
      redistributionPermission: isNonCommercial ? "non-commercial-only" : "allowed-with-attribution",
      notice: input.sourceNotice ?? null
    };
  }
  return null;
}
function buildProviderRestrictedRights(input) {
  return {
    category: "provider-restricted",
    verificationStatus: "verified",
    licenseId: null,
    licenseName: input.licenseName ?? `${input.providerName} Standard Terms (Streaming Only)`,
    licenseUrl: sanitizeExternalUrl(input.licenseUrl),
    attributionRequired: true,
    attributionText: input.attributionText ?? null,
    commercialUse: false,
    derivativesAllowed: false,
    shareAlikeRequired: null,
    playbackPermission: input.playbackPermission,
    redistributionPermission: "prohibited",
    notice: input.notice ?? `Authorized for playback only through ${input.providerName}'s official API/player. Audio extraction and redistribution are prohibited.`
  };
}
function buildUnknownRights(input) {
  return {
    category: "unknown",
    verificationStatus: "unknown",
    licenseId: null,
    licenseName: "Unverified / Unknown License",
    licenseUrl: sanitizeExternalUrl(input.licenseUrl),
    attributionRequired: true,
    attributionText: input.attributionText ?? null,
    commercialUse: null,
    derivativesAllowed: null,
    shareAlikeRequired: null,
    playbackPermission: input.playbackPermission,
    redistributionPermission: "unknown",
    notice: input.notice ?? "Licensing terms could not be automatically verified from provider metadata. Verify rights at the source page before reuse."
  };
}

// src/services/playback/MediaUrlValidator.ts
var PRIVATE_OR_LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localdomain$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^0\./
];
var YOUTUBE_VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{6,20}$/;
function decodeMappedIpv4FromHexGroups(highHex, lowHex) {
  const hi = Number.parseInt(highHex, 16);
  const lo = Number.parseInt(lowHex, 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return `${hi >> 8 & 255}.${hi & 255}.${lo >> 8 & 255}.${lo & 255}`;
}
function isPrivateHost(hostname) {
  const normalized = hostname.trim().replace(/^\[/, "").replace(/\]$/, "").replace(/\.+$/, "").toLowerCase();
  if (!normalized) return true;
  if (PRIVATE_OR_LOCAL_HOST_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }
  if (normalized === "::" || normalized === "::1" || /^(?:0{1,4}:){7}0{1,4}$/.test(normalized) || /^(?:0{1,4}:){7}0{0,3}1$/.test(normalized) || /^f[cd][0-9a-f]{2}:/i.test(normalized) || /^fe[89ab][0-9a-f]:/i.test(normalized)) {
    return true;
  }
  const mappedDotted = /^(?:::ffff:|(?:0{1,4}:){5}ffff:)(\d+\.\d+\.\d+\.\d+)$/i.exec(
    normalized
  );
  if (mappedDotted?.[1]) {
    return isPrivateHost(mappedDotted[1]);
  }
  const mappedHex = /^(?:::ffff:|(?:0{1,4}:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(
    normalized
  );
  if (mappedHex?.[1] && mappedHex?.[2]) {
    const ipv4 = decodeMappedIpv4FromHexGroups(mappedHex[1], mappedHex[2]);
    return ipv4 ? isPrivateHost(ipv4) : true;
  }
  return false;
}
function parseSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (isPrivateHost(parsed.hostname)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function isAllowedHostSuffix(hostname, suffixes) {
  const lower = hostname.toLowerCase();
  return suffixes.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}
var DIRECT_AUDIO_HOST_ALLOWLIST = {
  "internet-archive": ["archive.org"],
  jamendo: ["jamendo.com"],
  audius: ["audius.co"],
  wikimedia: ["upload.wikimedia.org", "wikimedia.org"],
  ccmixter: ["ccmixter.org", "dig.ccmixter.org"],
  jiosaavn: ["saavncdn.com", "jiosaavn.com", "saavn.com"],
  openverse: [
    "jamendo.com",
    "upload.wikimedia.org",
    "wikimedia.org",
    "freesound.org",
    "cdn.freesound.org",
    "archive.org",
    "openverse.org",
    "ccmixter.org"
  ]
};
function validateAuthorizedDirectAudioUrl(rawUrl, provider) {
  const parsed = parseSafeHttpUrl(rawUrl);
  if (!parsed) return null;
  const allowedSuffixes = DIRECT_AUDIO_HOST_ALLOWLIST[provider];
  if (!allowedSuffixes || !isAllowedHostSuffix(parsed.hostname, allowedSuffixes)) {
    return null;
  }
  if (parsed.protocol === "http:") {
    parsed.protocol = "https:";
  }
  return parsed.toString();
}
function validateSafePublicHttpsAudioUrl(rawUrl) {
  const parsed = parseSafeHttpUrl(rawUrl);
  if (!parsed || parsed.protocol !== "https:") return null;
  return parsed.toString();
}
function extractValidYouTubeVideoId(rawVideoId, sourceUrl, embedUrl) {
  if (rawVideoId) {
    const clean = rawVideoId.replace(/^youtube:track:/, "").trim();
    if (YOUTUBE_VIDEO_ID_PATTERN.test(clean)) {
      return clean;
    }
  }
  const candidateUrls = [sourceUrl, embedUrl].filter(Boolean);
  for (const raw of candidateUrls) {
    const parsed = parseSafeHttpUrl(raw);
    if (!parsed) continue;
    if (!isAllowedHostSuffix(parsed.hostname, [
      "youtube.com",
      "youtube-nocookie.com",
      "youtu.be"
    ])) {
      continue;
    }
    const vParam = parsed.searchParams.get("v");
    if (vParam && YOUTUBE_VIDEO_ID_PATTERN.test(vParam)) {
      return vParam;
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (parsed.hostname.endsWith("youtu.be") && segments[0]) {
      if (YOUTUBE_VIDEO_ID_PATTERN.test(segments[0])) return segments[0];
    }
    if (segments[0] === "embed" && segments[1]) {
      if (YOUTUBE_VIDEO_ID_PATTERN.test(segments[1])) return segments[1];
    }
  }
  return null;
}
function buildOfficialYouTubeEmbedUrl(videoId) {
  if (!YOUTUBE_VIDEO_ID_PATTERN.test(videoId)) return null;
  return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0&modestbranding=1`;
}
function buildOfficialArchiveEmbedUrl(identifierOrUrl) {
  const parsed = parseSafeHttpUrl(identifierOrUrl);
  if (parsed) {
    if (!isAllowedHostSuffix(parsed.hostname, ["archive.org"])) return null;
    parsed.protocol = "https:";
    return parsed.toString();
  }
  const cleanId = identifierOrUrl.replace(/^archive:track:/, "").trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(cleanId)) return null;
  return `https://archive.org/embed/${encodeURIComponent(cleanId)}`;
}
var SPOTIFY_BASE62_ID_PATTERN = /^[a-zA-Z0-9]{15,30}$/;
function isValidSpotifyBase62Id(rawId) {
  return typeof rawId === "string" && SPOTIFY_BASE62_ID_PATTERN.test(rawId.trim());
}
function extractValidSpotifyTrackId(rawId, sourceUrl, embedUrl) {
  if (rawId) {
    const clean = rawId.replace(/^spotify:track:/, "").trim();
    if (SPOTIFY_BASE62_ID_PATTERN.test(clean)) {
      return clean;
    }
  }
  for (const raw of [sourceUrl, embedUrl]) {
    const parsed = parseSafeHttpUrl(raw);
    if (!parsed) continue;
    if (!isAllowedHostSuffix(parsed.hostname, ["open.spotify.com"])) continue;
    const segments = parsed.pathname.split("/").filter(Boolean);
    const trackIdx = segments.indexOf("track");
    const candidate = trackIdx !== -1 ? segments[trackIdx + 1] : void 0;
    if (candidate && SPOTIFY_BASE62_ID_PATTERN.test(candidate)) {
      return candidate;
    }
  }
  return null;
}
function buildOfficialSpotifyEmbedUrl(trackIdOrUrl) {
  const trackId = extractValidSpotifyTrackId(trackIdOrUrl, trackIdOrUrl, trackIdOrUrl);
  if (!trackId) return null;
  return `https://open.spotify.com/embed/track/${encodeURIComponent(trackId)}?utm_source=generator`;
}
function validateSafeExternalPlaybackUrl(rawUrl) {
  const parsed = parseSafeHttpUrl(rawUrl);
  return parsed ? parsed.toString() : null;
}
var UNSAFE_CSS_URL_CHARS = /["'()\\\r\n\u0000-\u001f\u007f<>]/;
function sanitizeSafeImageUrl(rawUrl, options) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith("/src/assets/") || trimmed.startsWith("/assets/")) {
    if (trimmed.includes("..") || trimmed.includes("//") || trimmed.includes("\\") || UNSAFE_CSS_URL_CHARS.test(trimmed)) {
      return null;
    }
    return trimmed;
  }
  if (options?.allowBlob && trimmed.startsWith("blob:")) {
    try {
      const parsed2 = new URL(trimmed);
      if (parsed2.protocol === "blob:" && !UNSAFE_CSS_URL_CHARS.test(trimmed)) {
        return trimmed;
      }
    } catch {
      return null;
    }
    return null;
  }
  const parsed = parseSafeHttpUrl(trimmed);
  return parsed ? parsed.toString() : null;
}

// src/services/music/providers/youtube/YouTubePublicDiscovery.ts
var YOUTUBE_RESULTS_URL = "https://www.youtube.com/results";
var YOUTUBE_OEMBED_URL = "https://www.youtube.com/oembed";
var VIDEO_NOISE_PATTERNS = /\s*[\(\[]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyric\s+video|lyrics|visualizer|performance\s+video|hd|hq|4k|full\s+song|full\s+audio)\s*[\)\]]/gi;
var DESKTOP_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
function readYtText(field) {
  if (!field) return "";
  if (typeof field.simpleText === "string" && field.simpleText.trim()) {
    return field.simpleText.trim();
  }
  if (Array.isArray(field.runs)) {
    return field.runs.map((r) => typeof r.text === "string" ? r.text : "").join("").trim();
  }
  return "";
}
function collectVideoRenderers(node, out, depth = 0) {
  if (!node || typeof node !== "object" || depth > 14 || out.length >= 40) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectVideoRenderers(item, out, depth + 1);
      if (out.length >= 40) break;
    }
    return;
  }
  const record = node;
  if (record.videoRenderer && typeof record.videoRenderer === "object") {
    out.push(record.videoRenderer);
    return;
  }
  for (const val of Object.values(record)) {
    if (val && typeof val === "object") {
      collectVideoRenderers(val, out, depth + 1);
      if (out.length >= 40) break;
    }
  }
}
function splitArtistAndTitle(rawTitle, channelName) {
  const cleanChannel = channelName.replace(/\s*-\s*Topic$/i, "").replace(/\bVEVO$/i, "").trim();
  let title = rawTitle.replace(VIDEO_NOISE_PATTERNS, "").trim();
  let artist = cleanChannel || "YouTube Creator";
  const dashMatch = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const right = dashMatch[2].trim();
    if (left.length >= 2 && left.length <= 64 && right.length >= 2) {
      artist = left;
      title = right;
    }
  }
  return {
    title: cleanDisplayTitle(title) || cleanText(rawTitle, "Untitled Track"),
    artist: cleanText(artist, "YouTube Creator")
  };
}
function extractYouTubePublicCandidatesFromHtml(html, limit = 12) {
  const patterns = [
    /var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/,
    /window\["ytInitialData"\]\s*=\s*(\{[\s\S]*?\});/
  ];
  let parsedData = null;
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) {
      try {
        parsedData = JSON.parse(match[1]);
        break;
      } catch {
      }
    }
  }
  if (!parsedData) return [];
  const renderers = [];
  collectVideoRenderers(parsedData, renderers);
  const candidates = [];
  const seenIds = /* @__PURE__ */ new Set();
  for (const renderer of renderers) {
    const videoId = extractValidYouTubeVideoId(renderer.videoId);
    if (!videoId || seenIds.has(videoId)) continue;
    const lengthStr = renderer.lengthText?.simpleText?.trim();
    const durationSec = lengthStr ? parseFlexibleDuration(lengthStr) : null;
    if (durationSec !== null && durationSec < 45) continue;
    const rawTitle = readYtText(renderer.title);
    if (!rawTitle) continue;
    const channelName = readYtText(renderer.ownerText) || readYtText(renderer.longBylineText);
    const parsedMeta = splitArtistAndTitle(rawTitle, channelName);
    const embedUrl = buildOfficialYouTubeEmbedUrl(videoId);
    if (!embedUrl) continue;
    const thumbs = renderer.thumbnail?.thumbnails ?? [];
    const bestThumb = thumbs[thumbs.length - 1]?.url ?? thumbs[0]?.url ?? null;
    const isOfficialOrTopic = /-\s*Topic$/i.test(channelName) || /\bVEVO\b/i.test(channelName) || /\bofficial\s+(?:audio|lyric\s+video|music\s+video)\b/i.test(rawTitle) || normalizeArtistForIdentity(channelName).primary === normalizeArtistForIdentity(parsedMeta.artist).primary;
    seenIds.add(videoId);
    candidates.push({
      videoId,
      rawTitle,
      title: parsedMeta.title,
      artist: parsedMeta.artist,
      channelName,
      durationSec,
      artworkUrl: bestThumb?.startsWith("https://") ? bestThumb : `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`,
      sourceUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      embedUrl,
      isOfficialOrTopic
    });
    if (candidates.length >= limit) break;
  }
  return candidates;
}
function mapPublicVideoToUnifiedTrack(candidate) {
  const rights = buildProviderRestrictedRights({
    providerName: "YouTube",
    playbackPermission: "official-embed-only",
    licenseName: "Official YouTube IFrame Embed (Full-Length)",
    licenseUrl: "https://www.youtube.com/t/terms",
    attributionText: `${candidate.title} \u2014 ${candidate.artist}`,
    notice: "Full-length playback delivered via the official YouTube embedded player."
  });
  return normalizeTrack({
    providerId: "youtube",
    providerTrackId: candidate.videoId,
    title: candidate.title,
    artist: candidate.artist,
    artistId: null,
    album: null,
    albumId: null,
    artworkUrl: candidate.artworkUrl,
    duration: candidate.durationSec,
    releaseDate: null,
    genre: null,
    sourceUrl: candidate.sourceUrl,
    playbackType: "official-embed",
    availability: "available",
    explicit: false,
    rights,
    metadata: {
      videoId: candidate.videoId,
      embedUrl: candidate.embedUrl,
      channelTitle: candidate.channelName || candidate.artist,
      rawVideoTitle: candidate.rawTitle,
      isFullLength: true
    }
  });
}
async function searchYouTubePublicVideos(params) {
  const cleanQuery = params.query.trim();
  if (!cleanQuery) return [];
  const fetchFn = params.fetchFn ?? fetch;
  const url = new URL(YOUTUBE_RESULTS_URL);
  url.searchParams.set("search_query", cleanQuery);
  url.searchParams.set("sp", "EgIQAQ==");
  const response = await fetchFn(url.toString(), {
    method: "GET",
    headers: {
      "User-Agent": DESKTOP_USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.9"
    },
    signal: params.signal
  });
  if (!response.ok) {
    return [];
  }
  const html = await response.text();
  return extractYouTubePublicCandidatesFromHtml(html, params.limit ?? 12);
}
async function checkYouTubeVideoEmbeddable(videoId, fetchFn = fetch, signal) {
  try {
    const res = await fetchFn(
      `${YOUTUBE_OEMBED_URL}?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${videoId}`
      )}&format=json`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        signal
      }
    );
    return res.ok;
  } catch {
    return true;
  }
}
function scoreCandidateForTrackMatch(candidate, target) {
  const targetTitle = normalizeTitleForIdentity(target.title);
  const targetArtist = normalizeArtistForIdentity(target.artist);
  const candTitle = normalizeTitleForIdentity(candidate.title);
  const candRawTitle = normalizeTitleForIdentity(candidate.rawTitle);
  const candArtist = normalizeArtistForIdentity(candidate.artist);
  const candChannel = normalizeArtistForIdentity(candidate.channelName);
  if (!candTitle || !targetTitle) return -100;
  let score = 0;
  if (candTitle === targetTitle) {
    score += 200;
  } else if (candTitle.includes(targetTitle) || candRawTitle.includes(targetTitle)) {
    score += 120;
  } else {
    const targetWords = targetTitle.split(" ").filter((w) => w.length > 1);
    const hits = targetWords.filter((w) => candRawTitle.includes(w)).length;
    if (targetWords.length > 0 && hits === targetWords.length) {
      score += 90;
    } else if (hits > 0) {
      score += hits * 20;
    } else {
      return -100;
    }
  }
  if (targetArtist.primary) {
    const artistMatched = candArtist.primary === targetArtist.primary || candChannel.primary === targetArtist.primary || candRawTitle.includes(targetArtist.primary) || candArtist.full.includes(targetArtist.primary);
    if (artistMatched) {
      score += 120;
    } else {
      score -= 80;
    }
  }
  const targetVariant = extractRecordingVariantSignature({ title: target.title });
  const candVariant = extractRecordingVariantSignature({ title: candidate.rawTitle });
  if (targetVariant !== candVariant) {
    score -= 90;
  }
  if (/\b(?:official\s+audio|official\s+lyric|lyric\s+video|audio)\b/i.test(candidate.rawTitle)) {
    score += 45;
  }
  if (/-\s*Topic$/i.test(candidate.channelName)) {
    score += 40;
  }
  if (candidate.isOfficialOrTopic) {
    score += 25;
  }
  if (/\b(?:reaction|tutorial|piano\s+lesson|8d\s+audio|slowed|reverb|nightcore|karaoke)\b/i.test(candidate.rawTitle)) {
    score -= 140;
  }
  if (target.durationSec && target.durationSec > 35 && candidate.durationSec) {
    const diff = Math.abs(candidate.durationSec - target.durationSec);
    if (diff <= 8) score += 50;
    else if (diff <= 20) score += 25;
    else if (diff > 60) score -= 80;
  }
  if (candidate.durationSec && candidate.durationSec > 900) {
    score -= 120;
  }
  return score;
}
async function findBestYouTubeEmbedForTrack(params) {
  const cleanTitle = cleanDisplayTitle(params.title);
  const cleanArtist = normalizeArtistForIdentity(params.artist).primary || params.artist.trim();
  if (!cleanTitle || !cleanArtist) return null;
  const query = `${cleanArtist} ${cleanTitle} audio`;
  let candidates = await searchYouTubePublicVideos({
    query,
    limit: 8,
    fetchFn: params.fetchFn,
    signal: params.signal
  });
  if (candidates.length === 0) {
    candidates = await searchYouTubePublicVideos({
      query: `${cleanArtist} ${cleanTitle}`,
      limit: 8,
      fetchFn: params.fetchFn,
      signal: params.signal
    });
  }
  if (candidates.length === 0) return null;
  const ranked = candidates.map((candidate) => ({
    candidate,
    score: scoreCandidateForTrackMatch(candidate, {
      title: cleanTitle,
      artist: params.artist,
      durationSec: params.durationSec
    })
  })).filter((entry) => entry.score >= 150).sort((a, b) => b.score - a.score);
  for (const entry of ranked.slice(0, 3)) {
    const embeddable = await checkYouTubeVideoEmbeddable(
      entry.candidate.videoId,
      params.fetchFn,
      params.signal
    );
    if (embeddable) {
      return mapPublicVideoToUnifiedTrack(entry.candidate);
    }
  }
  return ranked[0] ? mapPublicVideoToUnifiedTrack(ranked[0].candidate) : null;
}

// src/services/music/charts/LatestSongsReferenceService.ts
var SPOTIFY_PUBLIC_CHARTS_URL = "https://charts-spotify-com-service.spotify.com/public/v0/charts";
var YOUTUBE_MUSIC_FEEDS = [
  {
    id: "RDCLAK5uy_kmPRjHDECIcuVwnKsx2Ng7fyNgFKWNJFs",
    label: "RELEASED (New Releases)",
    bucket: "latest"
  },
  {
    id: "PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i",
    label: "Top Songs Global",
    bucket: "charts"
  },
  {
    id: "PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI",
    label: "Top Songs US",
    bucket: "charts"
  }
];
var VIDEO_NOISE_SUFFIXES = /\s*[\(\[]\s*(?:official\s+)?(?:music\s+)?(?:video|audio|lyric\s+video|lyrics|visualizer|performance\s+video|hd|hq|4k)\s*[\)\]]/gi;
function decodeXmlEntities(raw) {
  return stripHtmlToPlainText(
    raw.replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  );
}
function cleanYouTubeEntryMeta(rawTitle, rawAuthor) {
  let title = decodeXmlEntities(rawTitle).replace(VIDEO_NOISE_SUFFIXES, "").trim();
  const cleanAuthor = decodeXmlEntities(rawAuthor).replace(/\s*-\s*Topic$/i, "").replace(/\bVEVO$/i, "").trim();
  let artist = cleanAuthor || "Featured Artist";
  const dashSplit = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  if (dashSplit) {
    const left = dashSplit[1].trim();
    const right = dashSplit[2].trim();
    const leftProfile = normalizeArtistForIdentity(left);
    const authorProfile = normalizeArtistForIdentity(cleanAuthor);
    const leftLooksLikeArtist = !cleanAuthor || leftProfile.primary === authorProfile.primary || /vevo|records|music|official/i.test(cleanAuthor);
    if (leftLooksLikeArtist && left.length <= 60 && right.length >= 2) {
      artist = left;
      title = right;
    }
  }
  return {
    title: cleanDisplayTitle(title) || "Untitled Release",
    artist: artist || "Featured Artist"
  };
}
function parseYouTubeMusicAtomFeed(xml, bucket, feedLabel) {
  const tracks = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let match;
  let rank = 0;
  while ((match = entryRegex.exec(xml)) !== null) {
    rank += 1;
    const block = match[1];
    const videoIdMatch = /<yt:videoId>([^<]+)<\/yt:videoId>/i.exec(block);
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const authorMatch = /<author>\s*<name>([\s\S]*?)<\/name>/i.exec(block);
    const publishedMatch = /<published>([^<]+)<\/published>/i.exec(block);
    const thumbMatch = /<media:thumbnail[^>]+url="([^"]+)"/i.exec(block);
    const validVideoId = extractValidYouTubeVideoId(videoIdMatch?.[1]?.trim());
    if (!validVideoId) continue;
    const embedUrl = buildOfficialYouTubeEmbedUrl(validVideoId);
    const sourceUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(validVideoId)}`;
    const parsedMeta = cleanYouTubeEntryMeta(
      titleMatch?.[1] ?? "Untitled Track",
      authorMatch?.[1] ?? "Featured Artist"
    );
    const releaseDate = publishedMatch?.[1]?.trim().slice(0, 10) || null;
    const artworkUrl = sanitizeExternalUrl(thumbMatch?.[1]);
    const rights = buildProviderRestrictedRights({
      providerName: "YouTube Music",
      playbackPermission: "official-embed-only",
      licenseName: "Official YouTube Music Stream (Embedded Player)",
      licenseUrl: "https://www.youtube.com/t/terms",
      attributionText: `${parsedMeta.title} \u2014 ${parsedMeta.artist}`,
      notice: "Referenced from public YouTube Music charts; plays via official embedded player."
    });
    tracks.push(
      normalizeTrack({
        providerId: "youtube",
        providerTrackId: validVideoId,
        title: parsedMeta.title,
        artist: parsedMeta.artist,
        artworkUrl,
        releaseDate,
        genre: bucket === "latest" ? "New Release" : "Trending",
        sourceUrl,
        playbackType: embedUrl ? "official-embed" : "external-link",
        availability: "available",
        explicit: false,
        rights,
        metadata: {
          videoId: validVideoId,
          embedUrl,
          chartBucket: bucket,
          chartFeedLabel: feedLabel,
          chartRank: rank,
          chartRefs: ["youtube-music"]
        }
      })
    );
  }
  return tracks;
}
function parseSpotifyPublicCharts(payload) {
  const tracks = [];
  const albums = [];
  const artists = [];
  let chartDate = null;
  for (const view of payload.chartEntryViewResponses ?? []) {
    const alias = view.displayChart?.chartMetadata?.alias ?? "";
    if (!chartDate && view.displayChart?.date) {
      chartDate = view.displayChart.date;
    }
    for (const entry of view.entries ?? []) {
      const rank = entry.chartEntryData?.currentRank ?? null;
      if (entry.trackMetadata?.trackName && (alias.includes("REGIONAL") || !alias)) {
        const uri = entry.trackMetadata.trackUri ?? "";
        const spotifyId = uri.split(":").pop() || `sp-${tracks.length + 1}`;
        const artistNames = (entry.trackMetadata.artists ?? []).map((a) => cleanText(a.name)).filter(Boolean);
        const artist = artistNames.join(", ") || "Chart Artist";
        const firstArtistId = entry.trackMetadata.artists?.[0]?.spotifyUri?.split(":").pop() ?? null;
        const sourceUrl = spotifyId.startsWith("sp-") ? null : `https://open.spotify.com/track/${encodeURIComponent(spotifyId)}`;
        tracks.push(
          normalizeTrack({
            providerId: "mock",
            providerTrackId: `spotify-chart-${spotifyId}`,
            title: cleanText(entry.trackMetadata.trackName, "Chart Track"),
            artist,
            artistId: firstArtistId,
            album: null,
            artworkUrl: sanitizeExternalUrl(entry.trackMetadata.displayImageUri),
            releaseDate: entry.trackMetadata.releaseDate ?? chartDate,
            genre: "Global Chart",
            sourceUrl,
            playbackType: sourceUrl ? "external-link" : "unsupported",
            availability: "available",
            explicit: Boolean(entry.trackMetadata.isExplicit),
            metadata: {
              spotifyUri: uri || null,
              spotifyTrackId: spotifyId,
              chartRank: rank,
              previousRank: entry.chartEntryData?.previousRank ?? null,
              chartEntryStatus: entry.chartEntryData?.entryStatus ?? null,
              chartRefs: ["spotify"],
              isChartReference: true
            }
          })
        );
      } else if (entry.albumMetadata?.albumName && alias.includes("ALBUM")) {
        const uri = entry.albumMetadata.albumUri ?? "";
        const albumId = uri.split(":").pop() || `sp-alb-${albums.length + 1}`;
        const artist = (entry.albumMetadata.artists ?? []).map((a) => cleanText(a.name)).filter(Boolean).join(", ") || "Chart Artist";
        const sourceUrl = albumId.startsWith("sp-alb-") ? null : `https://open.spotify.com/album/${encodeURIComponent(albumId)}`;
        albums.push(
          normalizeAlbum({
            providerId: "mock",
            providerAlbumId: `spotify-chart-${albumId}`,
            title: cleanText(entry.albumMetadata.albumName, "Chart Album"),
            artist,
            artworkUrl: sanitizeExternalUrl(entry.albumMetadata.displayImageUri),
            releaseDate: entry.albumMetadata.releaseDate ?? chartDate,
            sourceUrl,
            metadata: {
              chartRank: rank,
              chartRefs: ["spotify"]
            }
          })
        );
      } else if (entry.artistMetadata?.artistName && alias.includes("ARTIST")) {
        const uri = entry.artistMetadata.artistUri ?? "";
        const artistId = uri.split(":").pop() || `sp-art-${artists.length + 1}`;
        const sourceUrl = artistId.startsWith("sp-art-") ? null : `https://open.spotify.com/artist/${encodeURIComponent(artistId)}`;
        artists.push(
          normalizeArtist({
            providerId: "mock",
            providerArtistId: `spotify-chart-${artistId}`,
            name: cleanText(entry.artistMetadata.artistName, "Chart Artist"),
            artworkUrl: sanitizeExternalUrl(entry.artistMetadata.displayImageUri),
            genres: ["Global Chart"],
            sourceUrl,
            metadata: {
              chartRank: rank,
              chartRefs: ["spotify"]
            }
          })
        );
      }
    }
  }
  return { tracks, albums, artists, chartDate };
}
function mergeChartMetadata(target, reference) {
  const existingRefs = Array.isArray(target.metadata.chartRefs) ? target.metadata.chartRefs : [];
  const incomingRefs = Array.isArray(reference.metadata.chartRefs) ? reference.metadata.chartRefs : [];
  const mergedRefs = Array.from(/* @__PURE__ */ new Set([...existingRefs, ...incomingRefs]));
  const rankA = typeof target.metadata.chartRank === "number" ? target.metadata.chartRank : 999;
  const rankB = typeof reference.metadata.chartRank === "number" ? reference.metadata.chartRank : 999;
  return {
    ...target,
    artworkUrl: target.artworkUrl ?? reference.artworkUrl,
    releaseDate: target.releaseDate ?? reference.releaseDate,
    metadata: {
      ...target.metadata,
      chartRefs: mergedRefs,
      chartRank: Math.min(rankA, rankB)
    }
  };
}
var LatestSongsReferenceService = class {
  constructor(options = {}) {
    this.cachedResponse = null;
    this.inflight = null;
    this.fetchFn = options.fetchFn ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? 15 * 6e4;
    this.resolveNonYouTubeTrack = options.resolveNonYouTubeTrack;
  }
  clearCache() {
    this.cachedResponse = null;
  }
  async getLatestSongs(options) {
    if (!options?.bypassCache && this.cachedResponse && this.cachedResponse.expiresAt > Date.now()) {
      return {
        ...this.cachedResponse.data,
        fromCache: true
      };
    }
    if (!this.inflight || options?.bypassCache) {
      this.inflight = this.fetchAndAssemble(options?.signal).finally(() => {
        this.inflight = null;
      });
    }
    const result = await this.inflight;
    if (result.latestReleases.length > 0 || result.globalCharts.length > 0) {
      this.cachedResponse = {
        expiresAt: Date.now() + this.cacheTtlMs,
        data: result
      };
    }
    return result;
  }
  async fetchWithTimeout(url, accept, timeoutMs, externalSignal) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
    return this.fetchFn(url, {
      method: "GET",
      headers: {
        Accept: accept,
        "User-Agent": "UnifiedMusic/1.1 (Latest Music Discovery)"
      },
      signal
    });
  }
  async fetchAndAssemble(signal) {
    const referenceSources = [];
    const isServerless = typeof process !== "undefined" && Boolean(process.env?.VERCEL || process.env?.AWS_LAMBDA_FUNCTION_NAME);
    const chartTimeoutMs = isServerless ? 4500 : 6500;
    const spotifyPromise = (async () => {
      const res = await this.fetchWithTimeout(
        SPOTIFY_PUBLIC_CHARTS_URL,
        "application/json",
        chartTimeoutMs,
        signal
      );
      if (!res.ok) throw new Error(`Spotify HTTP ${res.status}`);
      const json = await res.json();
      return parseSpotifyPublicCharts(json);
    })();
    const ytPromises = YOUTUBE_MUSIC_FEEDS.map(async (feed) => {
      const url = `https://www.youtube.com/feeds/videos.xml?playlist_id=${feed.id}`;
      const res = await this.fetchWithTimeout(
        url,
        "application/atom+xml,text/xml",
        chartTimeoutMs,
        signal
      );
      if (!res.ok) throw new Error(`YouTube RSS HTTP ${res.status}`);
      const xml = await res.text();
      return {
        bucket: feed.bucket,
        tracks: parseYouTubeMusicAtomFeed(xml, feed.bucket, feed.label)
      };
    });
    const [spotifySettled, ...ytSettled] = await Promise.allSettled([
      spotifyPromise,
      ...ytPromises
    ]);
    const spotifyData = spotifySettled.status === "fulfilled" ? spotifySettled.value : { tracks: [], albums: [], artists: [], chartDate: null };
    referenceSources.push({
      id: "spotify",
      name: "Spotify Charts",
      status: spotifySettled.status === "fulfilled" && spotifyData.tracks.length > 0 ? "ok" : "error",
      trackCount: spotifyData.tracks.length,
      chartDate: spotifyData.chartDate
    });
    const ytLatestTracks = [];
    const ytChartTracks = [];
    for (const outcome of ytSettled) {
      if (outcome.status !== "fulfilled") continue;
      if (outcome.value.bucket === "latest") {
        ytLatestTracks.push(...outcome.value.tracks);
      } else {
        ytChartTracks.push(...outcome.value.tracks);
      }
    }
    const totalYtTracks = ytLatestTracks.length + ytChartTracks.length;
    referenceSources.push({
      id: "youtube-music",
      name: "YouTube Music",
      status: totalYtTracks > 0 ? "ok" : "error",
      trackCount: totalYtTracks,
      chartDate: ytLatestTracks[0]?.releaseDate ?? ytChartTracks[0]?.releaseDate ?? null
    });
    const spotifyNewEntries = spotifyData.tracks.filter(
      (t) => t.metadata.chartEntryStatus === "NEW_ENTRY" || t.releaseDate && t.releaseDate >= "2026-01-01"
    );
    const rawLatest = [...ytLatestTracks, ...spotifyNewEntries.slice(0, 10)];
    const rawGlobalCharts = [
      ...spotifyData.tracks.slice(0, 30),
      ...ytChartTracks
    ];
    const dedupedLatest = deduplicateTracks(rawLatest).items.slice(0, 20);
    const dedupedCharts = deduplicateTracks(rawGlobalCharts).items.slice(0, 25);
    const enrichedLatest = await this.enrichWithFullPlayback(dedupedLatest, 12, signal);
    const enrichedCharts = await this.enrichWithFullPlayback(dedupedCharts, 18, signal);
    return {
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      fromCache: false,
      latestReleases: enrichedLatest,
      globalCharts: enrichedCharts,
      trendingAlbums: spotifyData.albums.slice(0, 12),
      trendingArtists: spotifyData.artists.slice(0, 12),
      referenceSources
    };
  }
  async enrichWithFullPlayback(tracks, maxLookups, signal) {
    const needsLookupIndices = [];
    for (let i = 0; i < tracks.length && needsLookupIndices.length < maxLookups; i += 1) {
      const t = tracks[i];
      const isNonYouTubeFull = !isYouTubePlaybackSource(t) && !isPreviewPlaybackSource(t) && (t.playbackType === "direct-audio" || t.playbackType === "official-embed");
      if (!isNonYouTubeFull) {
        needsLookupIndices.push(i);
      }
    }
    if (needsLookupIndices.length === 0) {
      return [...tracks];
    }
    const updated = [...tracks];
    await Promise.allSettled(
      needsLookupIndices.map(async (idx) => {
        const track = tracks[idx];
        const hasExistingYouTubeEmbed = track.providerId === "youtube" && track.playbackType === "official-embed";
        if (this.resolveNonYouTubeTrack) {
          const nonYtMatch = await this.resolveNonYouTubeTrack(track, signal).catch(
            () => null
          );
          if (nonYtMatch && !isYouTubePlaybackSource(nonYtMatch) && !isPreviewPlaybackSource(nonYtMatch)) {
            const alts = [...track.alternateSources ?? []];
            if (hasExistingYouTubeEmbed || track.sourceUrl) {
              alts.push(unifiedTrackToAlternateSource(track));
            }
            updated[idx] = mergeMatchingUnifiedTracksSafe(nonYtMatch, track, alts);
            return;
          }
        }
        if (hasExistingYouTubeEmbed) {
          return;
        }
        const ytFallbackTrack = await findBestYouTubeEmbedForTrack({
          title: track.title,
          artist: track.artist,
          durationSec: track.duration,
          fetchFn: this.fetchFn,
          signal
        }).catch(() => null);
        if (ytFallbackTrack) {
          const alts = [...track.alternateSources ?? []];
          if (track.sourceUrl) {
            alts.push(unifiedTrackToAlternateSource(track));
          }
          const ytWithMeta = {
            ...ytFallbackTrack,
            album: track.album ?? ytFallbackTrack.album,
            artworkUrl: track.artworkUrl ?? ytFallbackTrack.artworkUrl,
            duration: ytFallbackTrack.duration ?? track.duration,
            releaseDate: track.releaseDate ?? ytFallbackTrack.releaseDate,
            genre: track.genre ?? ytFallbackTrack.genre
          };
          updated[idx] = mergeMatchingUnifiedTracksSafe(ytWithMeta, track, alts);
        }
      })
    );
    return updated;
  }
};
function mergeMatchingUnifiedTracksSafe(primaryPlayable, chartSource, alternates) {
  const withCharts = mergeChartMetadata(primaryPlayable, chartSource);
  const canonicalId = computeCanonicalTrackId({
    id: withCharts.id,
    title: withCharts.title,
    artist: withCharts.artist,
    album: withCharts.album,
    duration: withCharts.duration
  });
  const uniqueAlts = /* @__PURE__ */ new Map();
  for (const alt of alternates) {
    if (alt.id !== withCharts.id && !uniqueAlts.has(alt.id)) {
      uniqueAlts.set(alt.id, alt);
    }
  }
  return {
    ...withCharts,
    canonicalId,
    alternateSources: Array.from(uniqueAlts.values())
  };
}

// src/services/music/core/ProviderConfig.ts
var UNAVAILABLE_RESEARCHED_PROVIDERS = [
  {
    id: "yt-dlp",
    displayName: "yt-dlp (Media Extraction)",
    status: "not-implemented",
    reason: "yt-dlp audio ripping/extraction is intentionally excluded. It cannot execute in serverless Node deployments, violates YouTube Terms of Service, and Melody X enforces non-extraction playback via official YouTube IFrame Embed, Spotify Web Playback SDK, and authorized direct-audio APIs (JioSaavn, Audius, Jamendo, Internet Archive).",
    officialDocsUrl: "https://developers.google.com/youtube/terms/api-services-terms-of-service",
    licensingNote: "Unauthorized stream extraction prohibited; official embedded players used instead."
  },
  {
    id: "bandcamp",
    displayName: "Bandcamp",
    status: "not-implemented",
    reason: "Bandcamp APIs are limited to registered labels/merch/sales partners and do not provide an open public search or streaming API. Scraping is prohibited.",
    officialDocsUrl: "https://bandcamp.com/developer",
    licensingNote: "Artist-controlled commercial & promotional streams; no public redistribution API."
  },
  {
    id: "fma",
    displayName: "Free Music Archive (FMA)",
    status: "not-implemented",
    reason: "The legacy Free Music Archive public REST API was discontinued/made unreliable after its ownership transition. Creative Commons works archived from FMA remain legally discoverable via Internet Archive and Openverse.",
    officialDocsUrl: "https://freemusicarchive.org/",
    licensingNote: "Per-track Creative Commons licenses (accessible legitimately via Openverse / Internet Archive mirrors)."
  },
  {
    id: "musopen",
    displayName: "Musopen",
    status: "not-implemented",
    reason: "Musopen does not publish an official public REST discovery or streaming API. Public domain classical recordings are legally discoverable via Wikimedia Commons and Internet Archive.",
    officialDocsUrl: "https://musopen.org/",
    licensingNote: "Public Domain & Creative Commons classical recordings (website-only catalog)."
  }
];
function readEnv(key) {
  if (typeof process === "undefined" || !process.env) {
    return void 0;
  }
  const value = process.env[key]?.trim();
  return value && value.length > 0 ? value : void 0;
}
function resolveDefaultTimeoutMs() {
  const rawOverride = readEnv("PROVIDER_TIMEOUT_MS");
  if (rawOverride) {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isFinite(parsed)) {
      return Math.min(Math.max(parsed, 1500), 15e3);
    }
  }
  const isServerless = Boolean(readEnv("VERCEL") || readEnv("AWS_LAMBDA_FUNCTION_NAME"));
  return isServerless ? 5500 : 7500;
}
function loadServerProviderSettings() {
  const jamendoClientId = readEnv("JAMENDO_CLIENT_ID");
  const youtubeApiKey = readEnv("YOUTUBE_DATA_API_KEY");
  const openverseClientId = readEnv("OPENVERSE_CLIENT_ID");
  const openverseClientSecret = readEnv("OPENVERSE_CLIENT_SECRET");
  const spotifyClientId = readEnv("SPOTIFY_CLIENT_ID");
  const spotifyClientSecret = readEnv("SPOTIFY_CLIENT_SECRET");
  const jiosaavnApiBaseUrl = readEnv("JIOSAAVN_API_BASE_URL");
  const audiusAppName = readEnv("AUDIUS_APP_NAME") ?? "UnifiedMusic";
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
      mock: true
    },
    defaultTimeoutMs: resolveDefaultTimeoutMs(),
    defaultLimit: 12,
    cacheTtlMs: 6e4,
    credentials: {
      jamendoClientId,
      youtubeApiKey,
      openverseClientId,
      openverseClientSecret,
      spotifyClientId,
      spotifyClientSecret,
      jiosaavnApiBaseUrl,
      audiusAppName
    }
  };
}

// src/services/music/core/ProviderHealthMonitor.ts
var MAX_SANPLE_WINDOW = 50;
var TIMEOUT_COOLDOWN_THRESHOLD = 2;
var BASE_TIMEOUT_COOLDOWN_MS = 6e4;
var MAX_TIMEOUT_COOLDOWN_MS = 5 * 6e4;
var ProviderHealthMonitor = class {
  constructor() {
    this.records = /* @__PURE__ */ new Map();
  }
  getOrCreate(providerId) {
    let record = this.records.get(providerId);
    if (!record) {
      record = {
        lastSuccessAt: null,
        lastFailureAt: null,
        lastLatencyMs: null,
        totalLatencyMs: 0,
        requestCount: 0,
        successCount: 0,
        failureCount: 0,
        consecutiveFailures: 0,
        rateLimitedUntil: null,
        unavailableUntil: null,
        lastErrorCode: null,
        lastErrorMessage: null
      };
      this.records.set(providerId, record);
    }
    return record;
  }
  recordSuccess(providerId, latencyMs) {
    const rec = this.getOrCreate(providerId);
    const safeLatency = Math.max(0, Math.round(latencyMs));
    rec.lastSuccessAt = (/* @__PURE__ */ new Date()).toISOString();
    rec.lastLatencyMs = safeLatency;
    if (rec.requestCount >= MAX_SANPLE_WINDOW) {
      rec.totalLatencyMs = Math.round(
        rec.totalLatencyMs / rec.requestCount * (MAX_SANPLE_WINDOW - 1) + safeLatency
      );
      rec.requestCount = MAX_SANPLE_WINDOW;
    } else {
      rec.totalLatencyMs += safeLatency;
      rec.requestCount += 1;
    }
    rec.successCount += 1;
    rec.consecutiveFailures = 0;
    rec.rateLimitedUntil = null;
    rec.unavailableUntil = null;
    rec.lastErrorCode = null;
    rec.lastErrorMessage = null;
  }
  recordFailure(providerId, options) {
    const rec = this.getOrCreate(providerId);
    const safeLatency = Math.max(0, Math.round(options.latencyMs));
    rec.lastFailureAt = (/* @__PURE__ */ new Date()).toISOString();
    rec.lastLatencyMs = safeLatency;
    rec.failureCount += 1;
    rec.consecutiveFailures += 1;
    rec.lastErrorCode = options.errorCode;
    rec.lastErrorMessage = redactSensitiveString(options.errorMessage).slice(0, 240);
    if (options.errorCode === "RATE_LIMITED") {
      const waitSec = Math.min(Math.max(options.retryAfterSec ?? 60, 5), 3600);
      rec.rateLimitedUntil = new Date(Date.now() + waitSec * 1e3).toISOString();
    } else if ((options.errorCode === "TIMEOUT" || options.errorCode === "NETWORK_ERROR") && rec.consecutiveFailures >= TIMEOUT_COOLDOWN_THRESHOLD) {
      const exponent = Math.min(rec.consecutiveFailures - TIMEOUT_COOLDOWN_THRESHOLD, 3);
      const cooldownMs = Math.min(
        BASE_TIMEOUT_COOLDOWN_MS * 2 ** exponent,
        MAX_TIMEOUT_COOLDOWN_MS
      );
      rec.unavailableUntil = new Date(Date.now() + cooldownMs).toISOString();
    }
  }
  isRateLimited(providerId) {
    const rec = this.records.get(providerId);
    if (!rec?.rateLimitedUntil) return false;
    return Date.parse(rec.rateLimitedUntil) > Date.now();
  }
  isTemporarilyUnavailable(providerId) {
    const rec = this.records.get(providerId);
    if (!rec?.unavailableUntil) return false;
    return Date.parse(rec.unavailableUntil) > Date.now();
  }
  getSnapshot(providerId, options) {
    const rec = this.records.get(providerId);
    if (!options.configured) {
      return {
        providerId,
        availabilityStatus: "unconfigured",
        lastSuccessAt: rec?.lastSuccessAt ?? null,
        lastFailureAt: rec?.lastFailureAt ?? null,
        lastLatencyMs: rec?.lastLatencyMs ?? null,
        avgLatencyMs: rec && rec.requestCount > 0 ? Math.round(rec.totalLatencyMs / rec.requestCount) : null,
        rateLimitedUntil: rec?.rateLimitedUntil ?? null,
        consecutiveFailures: rec?.consecutiveFailures ?? 0,
        lastErrorCode: rec?.lastErrorCode ?? null,
        lastErrorMessage: rec?.lastErrorMessage ?? null
      };
    }
    if (!rec) {
      return {
        providerId,
        availabilityStatus: "unknown",
        lastSuccessAt: null,
        lastFailureAt: null,
        lastLatencyMs: null,
        avgLatencyMs: null,
        rateLimitedUntil: null,
        consecutiveFailures: 0,
        lastErrorCode: null,
        lastErrorMessage: null
      };
    }
    let availabilityStatus = "unknown";
    const rateLimited = Boolean(rec.rateLimitedUntil) && Date.parse(rec.rateLimitedUntil) > Date.now();
    if (rateLimited) {
      availabilityStatus = "rate-limited";
    } else if (rec.consecutiveFailures >= 3) {
      availabilityStatus = "unavailable";
    } else if (rec.consecutiveFailures > 0) {
      availabilityStatus = "degraded";
    } else if (rec.lastSuccessAt) {
      availabilityStatus = "healthy";
    }
    return {
      providerId,
      availabilityStatus,
      lastSuccessAt: rec.lastSuccessAt,
      lastFailureAt: rec.lastFailureAt,
      lastLatencyMs: rec.lastLatencyMs,
      avgLatencyMs: rec.requestCount > 0 ? Math.round(rec.totalLatencyMs / rec.requestCount) : null,
      rateLimitedUntil: rateLimited ? rec.rateLimitedUntil : null,
      consecutiveFailures: rec.consecutiveFailures,
      lastErrorCode: rec.lastErrorCode,
      lastErrorMessage: rec.lastErrorMessage
    };
  }
  reset(providerId) {
    if (providerId) {
      this.records.delete(providerId);
    } else {
      this.records.clear();
    }
  }
};

// src/services/music/core/SearchCache.ts
var SearchCache = class {
  constructor(options = {}) {
    this.store = /* @__PURE__ */ new Map();
    this.ttlMs = Math.max(1e3, options.ttlMs ?? 6e4);
    this.maxEntries = Math.max(10, options.maxEntries ?? 100);
  }
  static buildKey(parts) {
    const normalizedQuery = parts.query.toLowerCase().replace(/[\u2018\u2019\u201C\u201D"']/g, "").replace(/[\u2013\u2014]+/g, " ").replace(/\s+/g, " ").trim();
    return JSON.stringify({
      q: normalizedQuery,
      t: [...parts.types].sort(),
      p: [...parts.providers].sort(),
      pg: parts.page,
      l: parts.limit,
      s: parts.sort,
      m: parts.includeMockFallback
    });
  }
  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }
  set(key, value) {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== void 0) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      expiresAtMs: Date.now() + this.ttlMs,
      value
    });
  }
  clear() {
    this.store.clear();
  }
  size() {
    return this.store.size;
  }
};

// src/services/music/core/MusicEngine.ts
var DEFAULT_TYPES = ["track", "album", "artist"];
var DEFAULT_LIMIT = 12;
var MAX_LIMIT = 30;
var DEFAULT_TIMEOUT_MS = 7500;
function createTimeoutController(timeoutMs, parentSignal) {
  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(new DOMException("Cancelled by caller", "AbortError"));
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException("Provider request timeout", "AbortError"));
  }, timeoutMs);
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onParentAbort);
    }
  };
}
function parseReleaseTimestamp(dateStr) {
  if (!dateStr) return 0;
  const trimmed = dateStr.trim();
  if (/^\d{4}$/.test(trimmed)) {
    return Date.UTC(Number(trimmed), 0, 1);
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}
var RELEVANCE_STOPWORDS = /* @__PURE__ */ new Set([
  "a",
  "an",
  "and",
  "at",
  "by",
  "for",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with"
]);
var DERIVATIVE_TERMS = [
  "remix",
  "cover",
  "karaoke",
  "workout",
  "lullaby",
  "tribute",
  "mashup",
  "ringtone",
  "sped up",
  "slowed",
  "nightcore",
  "chipmunk",
  "8-bit",
  "8 bit",
  "8d audio",
  "bass boosted",
  "dj",
  "instrumental",
  "parody"
];
var LYRIC_UPLOAD_TERMS = [
  "lyric video",
  "lyrics video",
  "with lyrics"
];
var COVER_SPAM_TERMS = [
  "kidz bop",
  "lullaby",
  "lullapop",
  "rockabye baby",
  "punk goes pop",
  "piano tribute",
  "made famous by",
  "glee cast",
  "vitamin string",
  "music box",
  "karaoke",
  "tribute",
  "workout",
  "cover version",
  "cover by",
  "drum cover",
  "vocal cover",
  "guitar cover",
  "piano cover",
  "acoustic cover",
  "guitar lesson",
  "piano lesson",
  "tutorial",
  "reaction",
  "music video reaction",
  "backing track",
  "ringtone",
  "8d audio",
  "bass boosted",
  "nightcore",
  "chipmunk",
  "parody"
];
function normalizeSearchText(value) {
  if (!value) return "";
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
function normalizeQueryForSearch(value) {
  if (!value) return "";
  return value.trim().replace(/[\u201C\u201D"]/g, "").replace(/^[\s'\u2018\u2019]+|[\s'\u2018\u2019]+$/g, "").replace(/[\u2018\u2019]/g, "'").replace(/[\u2013\u2014]+/g, " ").replace(/\s*&\s*/g, " and ").replace(/\b(?:ft|feat|featuring)\.?\s+/gi, "feat ").replace(/\s+/g, " ").trim();
}
function compactSearchText(normalized) {
  return normalized.replace(/\s+/g, "");
}
function stripTitleSuffixes(value) {
  if (!value) return "";
  return normalizeSearchText(
    value.replace(/\s*\([^)]*\)/g, " ").replace(/\s*\[[^\]]*\]/g, " ").replace(/\s*-\s*(?:single|ep|deluxe(?:\s+edition)?|remaster(?:ed)?(?:\s+\d{4})?)$/i, " ")
  );
}
function extractTrackPopularityScore(track) {
  const meta = track.metadata;
  if (!meta) return 0;
  let score = 0;
  const playCount = typeof meta.playCount === "number" && Number.isFinite(meta.playCount) ? meta.playCount : typeof meta.plays === "number" && Number.isFinite(meta.plays) ? meta.plays : null;
  if (playCount !== null && playCount > 0) {
    score = Math.max(score, Math.min(42, Math.round(Math.log10(playCount + 1) * 5)));
  }
  if (typeof meta.viewCount === "number" && Number.isFinite(meta.viewCount) && meta.viewCount > 0) {
    score = Math.max(score, Math.min(38, Math.round(Math.log10(meta.viewCount + 1) * 4.5)));
  }
  if (typeof meta.popularity === "number" && Number.isFinite(meta.popularity) && meta.popularity > 0) {
    score = Math.max(score, Math.min(40, Math.round(meta.popularity / 100 * 40)));
  }
  if (typeof meta.favoriteCount === "number" && Number.isFinite(meta.favoriteCount) && meta.favoriteCount > 0) {
    score = Math.max(score, Math.min(30, Math.round(Math.log10(meta.favoriteCount + 1) * 4.5)));
  }
  if (meta.isVerified === true) {
    score += 6;
  }
  return Math.min(48, score);
}
function extractArtistPopularityScore(artist) {
  const meta = artist.metadata;
  if (!meta) return 0;
  let score = 0;
  if (typeof meta.followerCount === "number" && Number.isFinite(meta.followerCount) && meta.followerCount > 0) {
    score = Math.max(score, Math.min(34, Math.round(Math.log10(meta.followerCount + 1) * 4.8)));
  }
  if (typeof meta.playCount === "number" && Number.isFinite(meta.playCount) && meta.playCount > 0) {
    score = Math.max(score, Math.min(32, Math.round(Math.log10(meta.playCount + 1) * 4)));
  }
  if (typeof meta.popularity === "number" && Number.isFinite(meta.popularity) && meta.popularity > 0) {
    score = Math.max(score, Math.min(34, Math.round(meta.popularity / 100 * 34)));
  }
  if (meta.isVerified === true) {
    score += 6;
  }
  return Math.min(40, score);
}
function toNormalizedSet(input) {
  const out = /* @__PURE__ */ new Set();
  if (!input) return out;
  for (const item of input) {
    if (typeof item === "string" && item.trim()) {
      out.add(item.trim().toLowerCase());
    }
  }
  return out;
}
function computePersonalizationBoostForTrack(track, parsed, personalization) {
  if (!personalization) return 0;
  let boost = 0;
  const favoriteIds = toNormalizedSet(personalization.favoriteTrackIds);
  const recentIds = toNormalizedSet(personalization.recentTrackIds);
  const trackIdLower = track.id.toLowerCase();
  const canonicalLower = track.canonicalId?.toLowerCase();
  if (favoriteIds.has(trackIdLower) || canonicalLower && favoriteIds.has(canonicalLower)) {
    boost += 14;
  } else if (recentIds.has(trackIdLower) || canonicalLower && recentIds.has(canonicalLower)) {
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
      (s) => normalizeSearchText(s) === parsed.normalized
    );
    if (exactRecent && (normalizeSearchText(track.title) === parsed.normalized || artistNorm === parsed.normalized)) {
      boost += 4;
    }
  }
  return Math.min(32, boost);
}
function computePersonalizationBoostForArtist(artist, personalization) {
  if (!personalization) return 0;
  let boost = 0;
  const nameNorm = normalizeSearchText(artist.name);
  if (nameNorm && personalization.topArtistNames && personalization.topArtistNames.length > 0) {
    if (personalization.topArtistNames.some((name) => {
      const n = normalizeSearchText(name);
      return n.length >= 2 && (nameNorm === n || nameNorm.includes(n));
    })) {
      boost += 18;
    }
  }
  if (artist.genres.length > 0 && personalization.preferredGenres?.length) {
    const lowerPreferred = new Set(
      personalization.preferredGenres.map((g) => normalizeSearchText(g)).filter(Boolean)
    );
    if (artist.genres.some((g) => lowerPreferred.has(normalizeSearchText(g)))) {
      boost += 6;
    }
  }
  return Math.min(24, boost);
}
function computePersonalizationBoostForAlbum(album, personalization) {
  if (!personalization) return 0;
  let boost = 0;
  const artistNorm = normalizeSearchText(album.artist);
  if (artistNorm && personalization.topArtistNames?.length) {
    if (personalization.topArtistNames.some((name) => {
      const n = normalizeSearchText(name);
      return n.length >= 2 && (artistNorm === n || artistNorm.includes(n));
    })) {
      boost += 14;
    }
  }
  return Math.min(20, boost);
}
function isWithinEditDistance(a, b, maxDistance) {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDistance) return false;
  if (a === b) return true;
  const dp = Array.from(
    { length: lenA + 1 },
    () => new Array(lenB + 1).fill(0)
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
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cell = Math.min(cell, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = cell;
      if (cell < rowMin) rowMin = cell;
    }
    if (rowMin > maxDistance) return false;
  }
  return dp[lenA][lenB] <= maxDistance;
}
function getMaxFuzzyDistance(token) {
  if (token.length >= 7) return 2;
  if (token.length >= 4) return 1;
  return 0;
}
var CONNECTOR_TOKENS = /* @__PURE__ */ new Set(["by", "ft", "feat", "featuring"]);
function parseQueryForRelevance(query) {
  const cleaned = normalizeQueryForSearch(query);
  const normalized = normalizeSearchText(cleaned);
  const compact = compactSearchText(normalized);
  const tokens = normalized ? normalized.split(" ").filter(Boolean) : [];
  const noConnectorTokens = tokens.filter((t) => !CONNECTOR_TOKENS.has(t));
  const normalizedNoConnectors = (noConnectorTokens.length > 0 ? noConnectorTokens : tokens).join(" ");
  const byMatch = cleaned.match(/^(.+?)\s+\bby\b\s+(.+)$/i);
  const bySplit = byMatch && byMatch[1].trim() && byMatch[2].trim() ? {
    left: normalizeSearchText(byMatch[1]),
    right: normalizeSearchText(byMatch[2])
  } : null;
  const filtered = tokens.filter(
    (t) => t.length > 1 && !RELEVANCE_STOPWORDS.has(t) && !CONNECTOR_TOKENS.has(t)
  );
  const meaningfulTokens = filtered.length > 0 ? filtered : tokens;
  return {
    normalized,
    normalizedNoConnectors,
    compact,
    tokens,
    meaningfulTokens,
    bySplit,
    shouldFilterUnrelated: meaningfulTokens.some((t) => t.length >= 2)
  };
}
function evaluateTokenMatches(text, tokens) {
  if (!text || tokens.length === 0) {
    return { exactHits: 0, prefixHits: 0, fuzzyHits: 0, totalHits: 0, weightedHits: 0 };
  }
  const wordList = text.split(" ").filter(Boolean);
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
    if (maxDist > 0 && wordList.some((word) => isWithinEditDistance(token, word, maxDist))) {
      fuzzyHits += 1;
    }
  }
  return {
    exactHits,
    prefixHits,
    fuzzyHits,
    totalHits: exactHits + prefixHits + fuzzyHits,
    weightedHits: exactHits * 1 + prefixHits * 0.8 + fuzzyHits * 0.62
  };
}
function scoreFieldMatch(rawPrimary, parsed) {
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
  } else if (full.startsWith(`${parsed.normalized} `) || base && base.startsWith(`${parsed.normalized} `)) {
    score += 300;
  } else if (full.includes(parsed.normalized)) {
    score += 240;
  } else if (parsed.compact.length >= 4 && (fullCompact === parsed.compact || baseCompact === parsed.compact)) {
    score += 320;
  } else if (parsed.compact.length >= 4 && fullCompact.includes(parsed.compact)) {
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
  const matchedAllMeaningful = parsed.meaningfulTokens.length > 0 && meaningfulMatch.totalHits === parsed.meaningfulTokens.length;
  if (matchedAllMeaningful) {
    score += meaningfulMatch.exactHits === parsed.meaningfulTokens.length ? 110 : 75;
  }
  score += Math.round(meaningfulMatch.weightedHits * 22);
  return {
    score,
    matchedAnyMeaningful: meaningfulMatch.totalHits > 0 || parsed.compact.length >= 4 && fullCompact.includes(parsed.compact),
    matchedAllMeaningful
  };
}
function evaluateCombinedTitleArtistMatch(titleNorm, titleBase, artistNorm, parsed) {
  if (!titleNorm || !artistNorm || parsed.meaningfulTokens.length < 2) {
    return { bonus: 0, isExactCombined: false, matchedArtistAndTitle: false };
  }
  if (parsed.bySplit) {
    const { left, right } = parsed.bySplit;
    const exactTitleArtist = titleNorm === left && artistNorm === right;
    const baseTitleExactArtist = titleBase === left && artistNorm === right;
    const titleMatchesAndArtistIncludes = (titleNorm === left || titleBase === left) && artistNorm.includes(right);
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
  const artistSegments = artistNorm.split(/\s+(?:and|feat|ft|with)\s+/i).map((s) => s.trim()).filter(Boolean);
  const artistExactCandidates = /* @__PURE__ */ new Set([artistNorm, ...artistSegments]);
  for (const candArtist of artistExactCandidates) {
    if (qNoConn === `${titleNorm} ${candArtist}` || qNoConn === `${candArtist} ${titleNorm}` || parsed.normalized === `${titleNorm} ${candArtist}` || parsed.normalized === `${candArtist} ${titleNorm}`) {
      return { bonus: 640, isExactCombined: true, matchedArtistAndTitle: true };
    }
    if (titleBase && (qNoConn === `${titleBase} ${candArtist}` || qNoConn === `${candArtist} ${titleBase}` || parsed.normalized === `${titleBase} ${candArtist}` || parsed.normalized === `${candArtist} ${titleBase}`)) {
      return { bonus: 590, isExactCombined: true, matchedArtistAndTitle: true };
    }
  }
  const titleStartsMatch = qNoConn.startsWith(`${titleBase || titleNorm} `) && (titleBase || titleNorm).length >= 2;
  const titleEndsMatch = qNoConn.endsWith(` ${titleBase || titleNorm}`) && (titleBase || titleNorm).length >= 2;
  if (titleStartsMatch || titleEndsMatch) {
    const activeTitle = titleBase || titleNorm;
    const remainder = titleStartsMatch ? qNoConn.slice(activeTitle.length).trim() : qNoConn.slice(0, qNoConn.length - activeTitle.length).trim();
    if (remainder.length >= 2) {
      if (artistExactCandidates.has(remainder)) {
        return { bonus: 580, isExactCombined: true, matchedArtistAndTitle: true };
      }
      if (artistNorm.includes(remainder)) {
        return { bonus: 420, isExactCombined: false, matchedArtistAndTitle: true };
      }
      const remTokens = remainder.split(" ").filter((t) => t.length > 1 && !RELEVANCE_STOPWORDS.has(t));
      const remMatch = evaluateTokenMatches(artistNorm, remTokens);
      if (remTokens.length > 0 && remMatch.totalHits === remTokens.length) {
        return {
          bonus: remMatch.exactHits === remTokens.length ? 360 : 250,
          isExactCombined: false,
          matchedArtistAndTitle: true
        };
      }
    }
  }
  const titleTokens = evaluateTokenMatches(titleNorm, parsed.meaningfulTokens);
  const artistTokens = evaluateTokenMatches(artistNorm, parsed.meaningfulTokens);
  if (titleTokens.totalHits > 0 && artistTokens.totalHits > 0) {
    const combinedEval = evaluateTokenMatches(
      `${titleNorm} ${artistNorm}`.trim(),
      parsed.meaningfulTokens
    );
    if (combinedEval.totalHits === parsed.meaningfulTokens.length) {
      return {
        bonus: combinedEval.exactHits === parsed.meaningfulTokens.length ? 310 : 200,
        isExactCombined: false,
        matchedArtistAndTitle: true
      };
    }
    if (combinedEval.totalHits > 1) {
      return {
        bonus: Math.round(combinedEval.weightedHits * 24),
        isExactCombined: false,
        matchedArtistAndTitle: true
      };
    }
  }
  return { bonus: 0, isExactCombined: false, matchedArtistAndTitle: false };
}
function computeTrackRelevanceScore(track, parsed, providerRank = 99, personalization) {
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
  const combinedResult = evaluateCombinedTitleArtistMatch(titleNorm, titleBase, artistNorm, parsed);
  score += combinedResult.bonus;
  const matchedAnyMeaningful = titleEval.matchedAnyMeaningful || artistMatch.totalHits > 0 || albumMatch.totalHits > 0 || genreMatch.totalHits > 0 || combinedResult.matchedArtistAndTitle || parsed.compact.length >= 4 && artistCompact.includes(parsed.compact);
  if (!matchedAnyMeaningful) {
    return -300;
  }
  const looksLikePronunciation = /^(?:en|fr|de|es|it|nl|ru|pt|zh|ja|ko|ll-q\d+)[-_]/i.test(track.title.trim()) || track.duration !== null && track.duration > 0 && track.duration <= 8;
  if (looksLikePronunciation) {
    score -= 220;
  }
  const isPreviewClip = track.metadata?.isPreviewStream === true;
  if (track.playbackType === "direct-audio") {
    score += isPreviewClip ? -40 : 52;
  } else if (track.playbackType === "official-embed") {
    score += track.providerId === "youtube" ? 14 : 34;
  }
  if (track.artworkUrl) {
    score += 14;
  }
  if (track.duration !== null && track.duration >= 30) {
    score += 16;
  }
  if (track.album && track.album !== track.title && track.album !== "Wikimedia Commons Audio") {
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
    (term) => combinedTitleAlbumArtist.includes(term) && !parsed.normalized.includes(term)
  );
  if (isCoverSpam) {
    score -= 160;
  }
  const combinedTitleAlbum = `${titleNorm} ${albumNorm}`;
  const isDerivative = DERIVATIVE_TERMS.some(
    (term) => combinedTitleAlbum.includes(term) && !parsed.normalized.includes(term)
  );
  const isLyricUpload = !parsed.normalized.includes("lyric") && LYRIC_UPLOAD_TERMS.some((term) => combinedTitleAlbum.includes(term));
  const rawAlbumLower = (track.album ?? "").trim().toLowerCase();
  const isSingleCoverAlbum = rawAlbumLower.endsWith("- single") || rawAlbumLower.endsWith("(single)");
  const isExactSongIntent = titleEval.score >= 380 || combinedResult.isExactCombined;
  if (!isDerivative && !isCoverSpam && isExactSongIntent) {
    score += 30;
    if (track.album && !isSingleCoverAlbum && track.album !== "Wikimedia Commons Audio") {
      score += 22;
    } else if (isSingleCoverAlbum && !parsed.normalized.includes("single")) {
      score -= 12;
    }
  } else if (isDerivative) {
    score -= 36;
  }
  if (isLyricUpload) {
    score -= 28;
  }
  score += extractTrackPopularityScore(track);
  score += computePersonalizationBoostForTrack(track, parsed, personalization);
  if (titleEval.score >= 300 || combinedResult.isExactCombined) {
    score += Math.max(0, 15 - providerRank);
  }
  return score;
}
function computeAlbumRelevanceScore(album, parsed, providerRank = 99, personalization) {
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
  if (!titleEval.matchedAnyMeaningful && artistMatch.totalHits === 0 && !combined.matchedArtistAndTitle && !(parsed.compact.length >= 4 && artistCompact.includes(parsed.compact))) {
    return -300;
  }
  if (album.artworkUrl) score += 14;
  if (album.releaseDate) score += 8;
  if (album.trackCount && album.trackCount > 1) score += 10;
  const combinedAlbumArtist = `${titleNorm} ${artistNorm}`;
  const isCoverSpam = COVER_SPAM_TERMS.some(
    (term) => combinedAlbumArtist.includes(term) && !parsed.normalized.includes(term)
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
function computeArtistRelevanceScore(artist, parsed, providerRank = 99, personalization) {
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
function sortTracks(items, sort, query, providerRanks, personalization) {
  if (sort === "relevance") {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeTrackRelevanceScore(
        item,
        parsed,
        providerRanks?.get(item.canonicalId ?? item.id) ?? 99,
        personalization
      )
    }));
    const filtered = parsed.shouldFilterUnrelated ? scored.filter((entry) => entry.score > 0) : scored;
    return filtered.sort((a, b) => b.score - a.score || a.idx - b.idx).map((entry) => entry.item);
  }
  const copy = [...items];
  if (sort === "title") {
    return copy.sort((a, b) => a.title.localeCompare(b.title));
  }
  if (sort === "duration-asc") {
    return copy.sort(
      (a, b) => (a.duration ?? Number.MAX_SAFE_INTEGER) - (b.duration ?? Number.MAX_SAFE_INTEGER)
    );
  }
  if (sort === "duration-desc") {
    return copy.sort((a, b) => (b.duration ?? -1) - (a.duration ?? -1));
  }
  if (sort === "newest") {
    return copy.sort(
      (a, b) => parseReleaseTimestamp(b.releaseDate) - parseReleaseTimestamp(a.releaseDate)
    );
  }
  return items;
}
function sortAlbums(items, sort, query, providerRanks, personalization) {
  if (sort === "relevance") {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeAlbumRelevanceScore(
        item,
        parsed,
        providerRanks?.get(item.id) ?? 99,
        personalization
      )
    }));
    const filtered = parsed.shouldFilterUnrelated ? scored.filter((entry) => entry.score > 0) : scored;
    return filtered.sort((a, b) => b.score - a.score || a.idx - b.idx).map((entry) => entry.item);
  }
  const copy = [...items];
  if (sort === "title") {
    return copy.sort((a, b) => a.title.localeCompare(b.title));
  }
  if (sort === "newest") {
    return copy.sort(
      (a, b) => parseReleaseTimestamp(b.releaseDate) - parseReleaseTimestamp(a.releaseDate)
    );
  }
  return items;
}
function sortArtists(items, sort, query, providerRanks, personalization) {
  if (sort === "relevance") {
    const parsed = parseQueryForRelevance(query);
    if (!parsed.normalized) return items;
    const scored = items.map((item, idx) => ({
      item,
      idx,
      score: computeArtistRelevanceScore(
        item,
        parsed,
        providerRanks?.get(item.id) ?? 99,
        personalization
      )
    }));
    const filtered = parsed.shouldFilterUnrelated ? scored.filter((entry) => entry.score > 0) : scored;
    return filtered.sort((a, b) => b.score - a.score || a.idx - b.idx).map((entry) => entry.item);
  }
  if (sort === "title") {
    return [...items].sort((a, b) => a.name.localeCompare(b.name));
  }
  return items;
}
var MusicEngine = class {
  constructor(registry, options) {
    this.registry = registry;
    this.defaultTimeoutMs = options?.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.healthMonitor = options?.healthMonitor ?? new ProviderHealthMonitor();
    this.searchCache = options?.enableCache === false ? null : new SearchCache({
      ttlMs: options?.cacheTtlMs ?? 6e4,
      maxEntries: options?.cacheMaxEntries ?? 100
    });
  }
  getProviders() {
    return this.registry.getProviderInfos().map((info) => {
      const health = this.healthMonitor.getSnapshot(info.id, {
        configured: info.configured,
        enabled: info.enabled
      });
      const lifecycleStatus = health.availabilityStatus === "unavailable" || health.availabilityStatus === "rate-limited" ? "temporarily-unavailable" : info.lifecycleStatus;
      return {
        ...info,
        lifecycleStatus,
        health
      };
    });
  }
  getProviderHealth() {
    return this.registry.getProviderInfos().map(
      (info) => this.healthMonitor.getSnapshot(info.id, {
        configured: info.configured,
        enabled: info.enabled
      })
    );
  }
  clearSearchCache() {
    this.searchCache?.clear();
  }
  /**
   * Records a measured live latency from stream resolution or detail lookups
   * so ProviderHealthMonitor reflects real end-to-end performance.
   */
  recordProviderSuccess(providerId, latencyMs) {
    this.healthMonitor.recordSuccess(providerId, latencyMs);
  }
  recordProviderFailure(providerId, options) {
    this.healthMonitor.recordFailure(providerId, options);
  }
  async search(request) {
    const startedAt = Date.now();
    const query = request.query.trim();
    const providerQuery = normalizeQueryForSearch(query) || query;
    const types = request.types && request.types.length > 0 ? request.types : DEFAULT_TYPES;
    const limit = Math.min(Math.max(1, Math.floor(request.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
    const page = Math.max(1, Math.floor(request.page ?? 1));
    const sort = request.sort ?? "relevance";
    const timeoutMs = Math.min(
      15e3,
      Math.max(500, request.timeoutMs ?? this.defaultTimeoutMs)
    );
    if (!query) {
      return {
        query: "",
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
        providerStatuses: []
      };
    }
    const explicitProviders = request.providers && request.providers.length > 0;
    let targetProviders;
    if (explicitProviders && request.providers) {
      targetProviders = request.providers.map((id) => this.registry.get(id)).filter((p) => p !== void 0 && this.registry.isEnabled(p.id));
    } else {
      targetProviders = this.registry.getEnabledProviders({
        includeMock: Boolean(request.includeMockFallback)
      });
    }
    const cacheKey = SearchCache.buildKey({
      query: providerQuery,
      types,
      providers: targetProviders.map((p) => p.id),
      page,
      limit,
      sort,
      includeMockFallback: Boolean(request.includeMockFallback)
    });
    if (this.searchCache && !request.bypassCache) {
      const cached = this.searchCache.get(cacheKey);
      if (cached) {
        return {
          ...cached,
          fromCache: true,
          durationMs: Date.now() - startedAt
        };
      }
    }
    const nonYouTubeProviders = explicitProviders ? targetProviders : targetProviders.filter((p) => p.id !== "youtube" && p.id !== "mock");
    const deferredYouTubeProviders = explicitProviders ? [] : targetProviders.filter((p) => p.id === "youtube");
    let settledEarly = false;
    const executions = request.fastSettle && nonYouTubeProviders.length > 1 ? await this.executeProvidersWithFastSettle(nonYouTubeProviders, {
      query: providerQuery,
      types,
      limit,
      page,
      timeoutMs,
      parentSignal: request.signal,
      onEarlySettle: () => {
        settledEarly = true;
      }
    }) : await Promise.all(
      nonYouTubeProviders.map(
        (provider) => this.executeProviderSearch(provider, {
          query: providerQuery,
          types,
          limit,
          page,
          timeoutMs,
          parentSignal: request.signal
        })
      )
    );
    const allTracks = [];
    const allAlbums = [];
    const allArtists = [];
    const providerStatuses = [];
    const trackProviderRanks = /* @__PURE__ */ new Map();
    const albumProviderRanks = /* @__PURE__ */ new Map();
    const artistProviderRanks = /* @__PURE__ */ new Map();
    const collectExecution = (exec) => {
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
    if (deferredYouTubeProviders.length > 0 && !request.signal?.aborted) {
      const parsedQuery = parseQueryForRelevance(query);
      const minThreshold = parsedQuery.meaningfulTokens.length >= 2 ? 180 : 1;
      const hasPlayableNonYouTubeTrack = allTracks.some(
        (t) => t.providerId !== "youtube" && t.availability === "available" && (t.playbackType === "direct-audio" || t.playbackType === "official-embed") && (!parsedQuery.shouldFilterUnrelated || computeTrackRelevanceScore(t, parsedQuery) >= minThreshold)
      );
      const hasNonTrackResults = !types.includes("track") && (allAlbums.length > 0 || allArtists.length > 0);
      if (!hasPlayableNonYouTubeTrack && !hasNonTrackResults) {
        const ytExecutions = await Promise.all(
          deferredYouTubeProviders.map(
            (provider) => this.executeProviderSearch(provider, {
              query: providerQuery,
              types,
              limit,
              page,
              timeoutMs,
              parentSignal: request.signal
            })
          )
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
              status: "unconfigured",
              durationMs: 0,
              resultCount: 0,
              hasMore: false,
              isMock: info.isMock,
              errorCode: "PROVIDER_NOT_CONFIGURED",
              errorMessage: `${info.displayName} requires API credentials (${info.requiredEnvVars.join(", ")}) to search live results.`
            });
          }
        }
      }
    }
    let usedMockFallback = false;
    const hasAnyRealResults = allTracks.length > 0 || allAlbums.length > 0 || allArtists.length > 0;
    if (request.includeMockFallback && !explicitProviders && !hasAnyRealResults && !providerStatuses.some((s) => s.providerId === "mock")) {
      const mockProvider = this.registry.get("mock");
      if (mockProvider && this.registry.isEnabled("mock")) {
        const mockExec = await this.executeProviderSearch(mockProvider, {
          query,
          types,
          limit,
          page,
          timeoutMs,
          parentSignal: request.signal
        });
        providerStatuses.push(mockExec.status);
        allTracks.push(...mockExec.tracks);
        allAlbums.push(...mockExec.albums);
        allArtists.push(...mockExec.artists);
        usedMockFallback = mockExec.status.resultCount > 0;
      }
    } else if (providerStatuses.some((s) => s.providerId === "mock" && s.resultCount > 0)) {
      usedMockFallback = true;
    }
    const dedupTracks = deduplicateTracks(allTracks);
    const dedupAlbums = deduplicateAlbums(allAlbums);
    const dedupArtists = deduplicateArtists(allArtists);
    const sortedTracks = sortTracks(dedupTracks.items, sort, query, trackProviderRanks);
    const sortedAlbums = sortAlbums(dedupAlbums.items, sort, query, albumProviderRanks);
    const sortedArtists = sortArtists(dedupArtists.items, sort, query, artistProviderRanks);
    const hadError = providerStatuses.some(
      (s) => s.status === "error" || s.status === "timeout"
    );
    const hadSuccess = providerStatuses.some(
      (s) => s.status === "success" || s.status === "partial"
    );
    const response = {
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
      providerStatuses
    };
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
  executeProvidersWithFastSettle(providers, params) {
    const graceWindowMs = Math.min(params.timeoutMs, 1200);
    return new Promise((resolve) => {
      const results = new Array(providers.length).fill(null);
      let completedCount = 0;
      let resolved = false;
      let graceTimer = null;
      const startedAt = Date.now();
      const finish = (early) => {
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
        const output = results.map((entry, idx) => {
          if (entry) return entry;
          const info = providers[idx].getProviderInfo();
          return {
            tracks: [],
            albums: [],
            artists: [],
            status: {
              providerId: info.id,
              displayName: info.displayName,
              status: "timeout",
              durationMs: elapsed,
              resultCount: 0,
              hasMore: false,
              isMock: info.isMock,
              errorCode: "TIMEOUT",
              errorMessage: `${info.displayName} responded too slowly; returned available results first.`
            }
          };
        });
        resolve(output);
      };
      const hasPlayableTrack = (exec) => exec.tracks.some(
        (t) => t.availability === "available" && (t.playbackType === "direct-audio" || t.playbackType === "official-embed")
      );
      providers.forEach((provider, idx) => {
        void this.executeProviderSearch(provider, {
          query: params.query,
          types: params.types,
          limit: params.limit,
          page: params.page,
          timeoutMs: params.timeoutMs,
          parentSignal: params.parentSignal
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
  async getTrack(providerId, providerTrackId, signal) {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: "UNKNOWN_ERROR",
        message: `Provider "${providerId}" is not registered.`,
        providerId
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
        retryAfterSec: safeErr.retryAfterSec
      });
      throw safeErr;
    }
  }
  async getAlbum(providerId, providerAlbumId, signal) {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: "UNKNOWN_ERROR",
        message: `Provider "${providerId}" is not registered.`,
        providerId
      });
    }
    return provider.getAlbum(providerAlbumId, signal);
  }
  async getArtist(providerId, providerArtistId, signal) {
    const provider = this.registry.get(providerId);
    if (!provider) {
      throw new MusicEngineError({
        code: "UNKNOWN_ERROR",
        message: `Provider "${providerId}" is not registered.`,
        providerId
      });
    }
    return provider.getArtist(providerArtistId, signal);
  }
  async executeProviderSearch(provider, params) {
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
          status: "unconfigured",
          durationMs: Date.now() - start,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: "PROVIDER_NOT_CONFIGURED",
          errorMessage: `${info.displayName} requires API credentials (${info.requiredEnvVars.join(", ")}) to search live results.`
        }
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
          status: "rate-limited",
          durationMs: Date.now() - start,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: "RATE_LIMITED",
          errorMessage: `${info.displayName} is temporarily cooling down after a rate limit response.`
        }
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
          status: "timeout",
          durationMs: 0,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: "TIMEOUT",
          errorMessage: `${info.displayName} is temporarily paused after repeated timeouts.`
        }
      };
    }
    const { controller, cleanup } = createTimeoutController(
      params.timeoutMs,
      params.parentSignal
    );
    try {
      const searchParams = {
        query: params.query,
        limit: params.limit,
        page: params.page,
        signal: controller.signal
      };
      const wantTracks = params.types.includes("track");
      const wantAlbums = params.types.includes("album");
      const wantArtists = params.types.includes("artist");
      const [tracksOutcome, albumsOutcome, artistsOutcome] = await Promise.allSettled([
        wantTracks ? provider.searchTracks(searchParams) : Promise.resolve({
          supported: true,
          items: []
        }),
        wantAlbums ? provider.searchAlbums(searchParams) : Promise.resolve({
          supported: true,
          items: []
        }),
        wantArtists ? provider.searchArtists(searchParams) : Promise.resolve({
          supported: true,
          items: []
        })
      ]);
      const tracks = [];
      const albums = [];
      const artists = [];
      const errors = [];
      let supportedCalls = 0;
      let unsupportedCalls = 0;
      let hasMore = false;
      const processOutcome = (wanted, outcome, target) => {
        if (!wanted) return;
        if (outcome.status === "rejected") {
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
        const status = primaryError.code === "TIMEOUT" ? "timeout" : primaryError.code === "CANCELLED" ? "cancelled" : primaryError.code === "RATE_LIMITED" ? "rate-limited" : "error";
        if (primaryError.code !== "CANCELLED") {
          this.healthMonitor.recordFailure(info.id, {
            latencyMs: durationMs,
            errorCode: primaryError.code,
            errorMessage: primaryError.message,
            retryAfterSec: primaryError.retryAfterSec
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
            errorMessage: primaryError.message
          }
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
            status: "unsupported",
            durationMs,
            resultCount: 0,
            hasMore: false,
            isMock: info.isMock,
            errorCode: "UNSUPPORTED_OPERATION",
            errorMessage: `${info.displayName} does not support the selected search type(s).`
          }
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
          status: errors.length > 0 ? "partial" : "success",
          durationMs,
          resultCount: totalFound,
          hasMore,
          isMock: info.isMock,
          errorCode: errors[0]?.code,
          errorMessage: errors[0]?.message
        }
      };
    } catch (error) {
      const safeErr = toSafeMusicError(error, info.id, info.displayName);
      const durationMs = Date.now() - start;
      if (safeErr.code !== "CANCELLED") {
        this.healthMonitor.recordFailure(info.id, {
          latencyMs: durationMs,
          errorCode: safeErr.code,
          errorMessage: safeErr.message,
          retryAfterSec: safeErr.retryAfterSec
        });
      }
      return {
        tracks: [],
        albums: [],
        artists: [],
        status: {
          providerId: info.id,
          displayName: info.displayName,
          status: safeErr.code === "TIMEOUT" ? "timeout" : safeErr.code === "CANCELLED" ? "cancelled" : safeErr.code === "RATE_LIMITED" ? "rate-limited" : "error",
          durationMs,
          resultCount: 0,
          hasMore: false,
          isMock: info.isMock,
          errorCode: safeErr.code,
          errorMessage: safeErr.message
        }
      };
    } finally {
      cleanup();
    }
  }
};

// src/services/music/core/MusicRegistry.ts
var MusicRegistry = class {
  constructor() {
    this.providers = /* @__PURE__ */ new Map();
    this.disabledIds = /* @__PURE__ */ new Set();
  }
  register(provider, enabled = true) {
    this.providers.set(provider.id, provider);
    if (!enabled) {
      this.disabledIds.add(provider.id);
    } else {
      this.disabledIds.delete(provider.id);
    }
  }
  unregister(providerId) {
    this.disabledIds.delete(providerId);
    return this.providers.delete(providerId);
  }
  get(providerId) {
    return this.providers.get(providerId);
  }
  enable(providerId) {
    this.setEnabled(providerId, true);
  }
  disable(providerId) {
    this.setEnabled(providerId, false);
  }
  setEnabled(providerId, enabled) {
    if (enabled) {
      this.disabledIds.delete(providerId);
    } else {
      this.disabledIds.add(providerId);
    }
  }
  isEnabled(providerId) {
    const provider = this.providers.get(providerId);
    if (!provider) return false;
    return !this.disabledIds.has(providerId) && provider.getProviderInfo().enabled;
  }
  getAllProviders() {
    return Array.from(this.providers.values());
  }
  getEnabledProviders(options) {
    const includeMock = options?.includeMock ?? false;
    return this.getAllProviders().filter((provider) => {
      const info = provider.getProviderInfo();
      if (!includeMock && info.isMock) return false;
      return !this.disabledIds.has(provider.id) && info.enabled;
    });
  }
  getProviderInfos() {
    return this.getAllProviders().map((provider) => {
      const info = provider.getProviderInfo();
      return {
        ...info,
        enabled: !this.disabledIds.has(provider.id) && info.enabled
      };
    });
  }
};

// src/services/music/providers/audius/AudiusProvider.ts
var AUDIUS_API_BASE = "https://api.audius.co/v1";
var AUDIUS_WEB_BASE = "https://audius.co";
function pickAudiusArtwork(artwork) {
  return artwork?.["480x480"] ?? artwork?.["1000x1000"] ?? artwork?.["150x150"] ?? null;
}
function buildAudiusPermalink(permalink) {
  if (!permalink) return null;
  const trimmed = permalink.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return trimmed;
  }
  const normalizedPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${AUDIUS_WEB_BASE}${normalizedPath}`;
}
var AudiusProvider = class {
  constructor(options = {}) {
    this.id = "audius";
    this.appName = options.appName?.trim() || "UnifiedMusic";
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: true,
      getTrack: true,
      getAlbum: true,
      getArtist: true,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    return {
      id: this.id,
      displayName: "Audius",
      description: "Open independent artist streaming catalog via the official Audius REST API v1 (no API key required).",
      officialDocsUrl: "https://docs.audius.org/developers/api/",
      integrationStatus: "configured-and-tested",
      lifecycleStatus: "configured",
      licensingSummary: "Artist-published streams authorized via the official Audius API; gated/paid tracks are respected and never bypassed.",
      attributionPolicy: "Displays artist name, track title, and canonical Audius permalink; redistribution depends on artist license.",
      rateLimitSummary: "Public REST endpoints identified by app_name; subject to standard fair-use throttling.",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ["AUDIUS_APP_NAME"],
      limitations: [
        "Stream-gated tracks (collectible/USDC/follow-gated) are marked requires-auth and never bypassed.",
        "Direct stream playback redirects through Audius discovery nodes using the official /v1/tracks/{id}/stream endpoint.",
        "Artist-uploaded tracks default to free-to-listen streaming terms unless an explicit Creative Commons license is declared."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      "/tracks/search",
      {
        query: params.query,
        limit: String(params.limit),
        offset: String(offset)
      },
      params.signal
    );
    const items = (Array.isArray(data) ? data : []).filter((raw) => Boolean(raw?.id)).map((raw) => this.mapTrack(raw));
    return {
      supported: true,
      items,
      hasMore: items.length === params.limit
    };
  }
  async searchAlbums(params) {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      "/playlists/search",
      {
        query: params.query,
        type: "album",
        limit: String(params.limit),
        offset: String(offset)
      },
      params.signal
    );
    const items = (Array.isArray(data) ? data : []).filter((raw) => Boolean(raw?.id)).map((raw) => this.mapAlbum(raw, []));
    return {
      supported: true,
      items,
      hasMore: items.length === params.limit
    };
  }
  async searchArtists(params) {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      "/users/search",
      {
        query: params.query,
        limit: String(params.limit),
        offset: String(offset)
      },
      params.signal
    );
    const items = (Array.isArray(data) ? data : []).filter((raw) => Boolean(raw?.id)).map((raw) => this.mapArtist(raw));
    return {
      supported: true,
      items,
      hasMore: items.length === params.limit
    };
  }
  async getTrack(providerTrackId, signal) {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };
    const data = await this.request(
      `/tracks/${encodeURIComponent(cleanId)}`,
      {},
      signal
    );
    if (!data?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapTrack(data) };
  }
  async getAlbum(providerAlbumId, signal) {
    const cleanId = providerAlbumId.trim();
    if (!cleanId) return { supported: true, item: null };
    const [playlistData, tracksData] = await Promise.all([
      this.request(
        `/playlists/${encodeURIComponent(cleanId)}`,
        {},
        signal
      ),
      this.request(
        `/playlists/${encodeURIComponent(cleanId)}/tracks`,
        {},
        signal
      ).catch(() => [])
    ]);
    const playlist = Array.isArray(playlistData) ? playlistData[0] : playlistData;
    if (!playlist?.id) {
      return { supported: true, item: null };
    }
    const mappedTracks = (Array.isArray(tracksData) ? tracksData : []).filter((t) => Boolean(t?.id)).map((t) => this.mapTrack(t));
    return {
      supported: true,
      item: this.mapAlbum(playlist, mappedTracks)
    };
  }
  async getArtist(providerArtistId, signal) {
    const cleanId = providerArtistId.trim();
    if (!cleanId) return { supported: true, item: null };
    const data = await this.request(
      `/users/${encodeURIComponent(cleanId)}`,
      {},
      signal
    );
    if (!data?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapArtist(data) };
  }
  async request(path, queryParams, signal) {
    const url = new URL(`${AUDIUS_API_BASE}${path}`);
    url.searchParams.set("app_name", this.appName);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "UnifiedMusic/0.6.0 (Open Audio Discovery)"
      },
      signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "Audius",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!payload || typeof payload !== "object" || !("data" in payload)) {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Audius returned an unexpected response payload.",
        providerId: this.id
      });
    }
    return payload.data;
  }
  buildTrackRights(raw, artistName, title, isStreamable, isGated) {
    const playbackPermission = isGated ? "requires-auth" : isStreamable ? "direct-stream-allowed" : "external-link-only";
    const parsedCc = parseCreativeCommonsOrPdRights({
      licenseCode: raw.license,
      creator: artistName,
      title,
      playbackPermission,
      verificationStatus: "unverified",
      sourceNotice: "License declared by artist on Audius. Verify reuse permissions on the Audius track page."
    });
    if (parsedCc) {
      return parsedCc;
    }
    return buildProviderRestrictedRights({
      providerName: "Audius",
      playbackPermission,
      licenseName: isGated ? "Audius Gated Release (Artist Access Required)" : "Audius Free-to-Listen Artist Stream",
      licenseUrl: "https://audius.co/legal/terms-of-use",
      attributionText: `"${title}" by ${artistName} on Audius`,
      notice: isGated ? "This track has artist stream gating enabled on Audius and cannot be streamed anonymously." : "Authorized for direct streaming via the official Audius REST API. Redistribution is not granted unless the artist specifies an open license."
    });
  }
  mapTrack(raw) {
    const isGated = Boolean(raw.is_stream_gated || raw.stream_conditions);
    const isStreamable = !isGated && raw.is_streamable !== false;
    const title = cleanText(raw.title, "Untitled Audius Track");
    const artist = cleanText(raw.user?.name ?? raw.user?.handle, "Audius Artist");
    const sourceUrl = buildAudiusPermalink(raw.permalink);
    const directAudioUrl = isStreamable ? `${AUDIUS_API_BASE}/tracks/${encodeURIComponent(raw.id)}/stream?app_name=${encodeURIComponent(this.appName)}` : null;
    const playbackType = directAudioUrl ? "direct-audio" : sourceUrl ? "external-link" : "unsupported";
    const availability = isGated ? "requires-auth" : isStreamable ? "available" : "unavailable";
    const rights = this.buildTrackRights(raw, artist, title, isStreamable, isGated);
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: String(raw.id),
      title,
      artist,
      artistId: raw.user?.id ? String(raw.user.id) : null,
      album: null,
      albumId: null,
      artworkUrl: pickAudiusArtwork(raw.artwork ?? raw.user?.profile_picture),
      duration: parseFlexibleDuration(raw.duration),
      releaseDate: raw.release_date ? raw.release_date.slice(0, 10) : null,
      genre: raw.genre ? cleanText(raw.genre) : null,
      sourceUrl,
      playbackType,
      availability,
      explicit: false,
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        isStreamGated: isGated,
        isDownloadable: Boolean(raw.is_downloadable),
        playCount: raw.play_count ?? 0,
        mood: raw.mood ?? null,
        artistHandle: raw.user?.handle ?? null
      }
    });
  }
  mapAlbum(raw, tracks) {
    const title = cleanText(raw.playlist_name, "Untitled Audius Album");
    const artist = cleanText(raw.user?.name ?? raw.user?.handle, "Audius Artist");
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: String(raw.id),
      title,
      artist,
      artistId: raw.user?.id ? String(raw.user.id) : null,
      artworkUrl: pickAudiusArtwork(raw.artwork ?? raw.user?.profile_picture),
      releaseDate: raw.release_date ? raw.release_date.slice(0, 10) : null,
      trackCount: raw.track_count ?? (tracks.length > 0 ? tracks.length : null),
      tracks,
      sourceUrl: buildAudiusPermalink(raw.permalink),
      metadata: {
        isAlbum: Boolean(raw.is_album),
        description: raw.description ?? null
      }
    });
  }
  mapArtist(raw) {
    const handle = raw.handle?.trim();
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: String(raw.id),
      name: cleanText(raw.name ?? raw.handle, "Audius Artist"),
      artworkUrl: pickAudiusArtwork(raw.profile_picture),
      biography: raw.bio ? cleanText(raw.bio) : null,
      genres: [],
      albums: [],
      sourceUrl: handle ? `${AUDIUS_WEB_BASE}/${encodeURIComponent(handle)}` : null,
      metadata: {
        handle: handle ?? null,
        isVerified: Boolean(raw.is_verified),
        followerCount: raw.follower_count ?? 0,
        trackCount: raw.track_count ?? 0,
        location: raw.location ?? null
      }
    });
  }
};

// src/services/music/core/MusicProvider.ts
function unsupportedListResult(reason) {
  return { supported: false, reason };
}
function unsupportedSingleResult(reason) {
  return { supported: false, reason };
}

// src/services/music/providers/ccmixter/CcMixterProvider.ts
var CCMIXTER_API_URL = "https://ccmixter.org/api/query";
var TECHNICAL_TAGS = /* @__PURE__ */ new Set([
  "mp3",
  "flac",
  "ogg",
  "wav",
  "aiff",
  "stereo",
  "mono",
  "44k",
  "48k",
  "96k",
  "128k",
  "vbr",
  "cbr",
  "audio",
  "media",
  "ccplus",
  "editorial_pick",
  "non_commercial",
  "wrapping_year",
  "remix",
  "sample",
  "stem",
  "pells",
  "acappella"
]);
function pickBestAudioFile(files) {
  if (!Array.isArray(files) || files.length === 0) return null;
  const audioCandidates = files.filter((file) => {
    const mime = (file.file_format_info?.mime_type ?? "").toLowerCase();
    const url = (file.download_url ?? "").toLowerCase();
    return mime.startsWith("audio/") || /\.(mp3|ogg|flac|wav|m4a)(?:$|\?)/i.test(url);
  });
  const pool = audioCandidates.length > 0 ? audioCandidates : files;
  const sorted = [...pool].sort((a, b) => {
    const score = (f) => {
      const url = (f.download_url ?? "").toLowerCase();
      if (url.endsWith(".mp3")) return 3;
      if (url.endsWith(".m4a") || url.endsWith(".ogg")) return 2;
      return 1;
    };
    return score(b) - score(a);
  });
  for (const file of sorted) {
    const validated = validateAuthorizedDirectAudioUrl(file.download_url, "ccmixter");
    if (validated) {
      return {
        url: validated,
        durationSec: parseFlexibleDuration(file.file_format_info?.ps),
        mimeType: file.file_format_info?.mime_type ?? null
      };
    }
  }
  return null;
}
function extractGenreFromTagList(rawTags) {
  const candidates = rawTags.map((t) => t.trim()).filter(
    (t) => t.length > 1 && !TECHNICAL_TAGS.has(t.toLowerCase()) && !/^bpm_/i.test(t)
  );
  if (candidates.length === 0) return null;
  const tag = candidates[0].replace(/_/g, " ");
  return tag.charAt(0).toUpperCase() + tag.slice(1);
}
function parseCcMixterRssXml(xml) {
  const uploads = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const title = /<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? "";
    const link = /<link>([\s\S]*?)<\/link>/i.exec(block)?.[1]?.trim() ?? "";
    const guid = /<guid>([\s\S]*?)<\/guid>/i.exec(block)?.[1]?.trim() ?? link;
    const creator = /<dc:creator>([\s\S]*?)<\/dc:creator>/i.exec(block)?.[1] ?? "";
    const pubDate = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1]?.trim() ?? "";
    const licenseUrl = /<cc:license>([\s\S]*?)<\/cc:license>/i.exec(block)?.[1]?.trim() ?? "";
    const enclosureTag = /<enclosure\b([^>]+)>/i.exec(block)?.[1] ?? "";
    const enclosureUrl = /\burl="([^"]+)"/i.exec(enclosureTag)?.[1]?.trim() ?? "";
    const enclosureType = /\btype="([^"]+)"/i.exec(enclosureTag)?.[1]?.trim() ?? "audio/mpeg";
    const thumbUrl = /<media:thumbnail[^>]+url="([^"]+)"/i.exec(block)?.[1]?.trim() ?? void 0;
    const categories = [];
    const catRegex = /<category>([\s\S]*?)<\/category>/gi;
    let catMatch;
    while ((catMatch = catRegex.exec(block)) !== null) {
      const cat = stripHtmlToPlainText(catMatch[1]);
      if (cat) categories.push(cat);
    }
    const idMatch = /\/(\d+)(?:$|\?)/.exec(guid || link);
    const uploadId = idMatch?.[1] ?? guid;
    if (!uploadId) continue;
    uploads.push({
      upload_id: uploadId,
      upload_name: title,
      user_name: creator,
      user_real_name: creator,
      upload_tags: categories.join(","),
      file_page_url: link || guid,
      license_url: licenseUrl || void 0,
      upload_date_format: pubDate || void 0,
      thumbnail_url: thumbUrl,
      files: enclosureUrl ? [
        {
          download_url: enclosureUrl,
          file_format_info: {
            mime_type: enclosureType
          }
        }
      ] : []
    });
  }
  return uploads;
}
var CcMixterProvider = class {
  constructor(options = {}) {
    this.id = "ccmixter";
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: true,
      getAlbum: false,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    return {
      id: this.id,
      displayName: "ccMixter",
      description: "Community Creative Commons music, remixes, and stems catalog powered by the official ccMixter ccHost API (no API key required).",
      officialDocsUrl: "https://ccmixter.org/view/media/api",
      integrationStatus: "configured-and-tested",
      lifecycleStatus: "configured",
      licensingSummary: "Tracks carry explicit Creative Commons licenses (CC BY, CC BY-NC, CC0) supplied directly by uploaders via ccHost metadata.",
      attributionPolicy: "Preserves creator credit, upload permalink, and Creative Commons license URL from ccMixter metadata.",
      rateLimitSummary: "Public read-only ccHost feed API; fair-use request throttling applies.",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: [],
      limitations: [
        "Catalog focuses on independent Creative Commons tracks, remixes, a cappellas, and instrumentals.",
        "Does not expose separate album or standalone artist discography endpoints."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      {
        f: "rss",
        searchp: params.query,
        limit: String(params.limit),
        offset: String(offset)
      },
      params.signal
    );
    const stopWords = /* @__PURE__ */ new Set(["a", "an", "and", "at", "by", "for", "in", "is", "of", "on", "or", "the", "to", "with"]);
    const rawTokens = params.query.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
    const queryTokens = rawTokens.filter((t) => t.length > 1 && !stopWords.has(t));
    const effectiveTokens = queryTokens.length > 0 ? queryTokens : rawTokens;
    const mapped = data.filter((raw) => Boolean(raw?.upload_id)).map((raw) => this.mapUploadToTrack(raw));
    const items = effectiveTokens.length > 0 ? mapped.filter((track) => {
      const haystack = `${track.title} ${track.artist} ${track.genre ?? ""} ${String(track.metadata.tags ?? "")}`.toLowerCase();
      return effectiveTokens.some((token) => haystack.includes(token));
    }) : mapped;
    return {
      supported: true,
      items,
      hasMore: mapped.length === params.limit && items.length > 0
    };
  }
  async searchAlbums() {
    return unsupportedListResult(
      "ccMixter indexes individual Creative Commons uploads and remixes rather than formal album records."
    );
  }
  async searchArtists() {
    return unsupportedListResult(
      "ccMixter does not expose a standalone artist directory search endpoint."
    );
  }
  async getTrack(providerTrackId, signal) {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };
    const data = await this.request(
      {
        f: "rss",
        ids: cleanId,
        limit: "1"
      },
      signal
    );
    const first = data[0];
    if (!first?.upload_id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapUploadToTrack(first) };
  }
  async getAlbum() {
    return unsupportedSingleResult("ccMixter does not expose an album detail endpoint.");
  }
  async getArtist() {
    return unsupportedSingleResult("ccMixter does not expose an artist detail endpoint.");
  }
  async request(queryParams, signal) {
    const url = new URL(CCMIXTER_API_URL);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/rss+xml, application/xml, application/json",
        "User-Agent": "UnifiedMusic/1.1 (Creative Commons Audio Discovery)"
      },
      signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "ccMixter",
        response.headers.get("Retry-After")
      );
    }
    const rawText = (await response.text()).trim();
    if (rawText.startsWith("[") || rawText.startsWith("{")) {
      const payload = JSON.parse(rawText);
      if (!Array.isArray(payload)) {
        throw new MusicEngineError({
          code: "MALFORMED_RESPONSE",
          message: "ccMixter returned an unexpected response payload.",
          providerId: this.id
        });
      }
      return payload;
    }
    if (rawText.startsWith("<")) {
      return parseCcMixterRssXml(rawText);
    }
    throw new MusicEngineError({
      code: "MALFORMED_RESPONSE",
      message: "ccMixter returned an unreadable response payload.",
      providerId: this.id
    });
  }
  mapUploadToTrack(raw) {
    const uploadId = String(raw.upload_id ?? "");
    const title = cleanText(
      stripHtmlToPlainText(raw.upload_name),
      "Untitled ccMixter Track"
    );
    const artist = cleanText(
      stripHtmlToPlainText(raw.user_real_name || raw.user_name),
      "ccMixter Artist"
    );
    const pickedFile = pickBestAudioFile(raw.files);
    const sourceUrl = raw.file_page_url?.trim() || pickedFile?.url || null;
    const playbackPermission = pickedFile ? "direct-stream-allowed" : sourceUrl ? "external-link-only" : "unavailable";
    const rights = parseCreativeCommonsOrPdRights({
      licenseUrl: raw.license_url,
      licenseCode: raw.license_name,
      creator: artist,
      title,
      playbackPermission,
      verificationStatus: "verified",
      sourceNotice: "Creative Commons license provided by ccMixter ccHost metadata."
    }) ?? buildUnknownRights({
      playbackPermission,
      attributionText: `"${title}" by ${artist} (ccMixter)`,
      licenseUrl: raw.license_url
    });
    let releaseDate = null;
    if (raw.upload_date_format) {
      const parsed = Date.parse(raw.upload_date_format);
      if (Number.isFinite(parsed)) {
        releaseDate = new Date(parsed).toISOString().slice(0, 10);
      }
    }
    const rawTagList = (raw.upload_tags ?? "").split(",");
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: uploadId,
      title,
      artist,
      artistId: raw.user_name ? raw.user_name.trim() : null,
      album: null,
      albumId: null,
      artworkUrl: sanitizeExternalUrl(raw.thumbnail_url),
      duration: pickedFile?.durationSec ?? null,
      releaseDate,
      genre: extractGenreFromTagList(rawTagList),
      sourceUrl,
      playbackType: pickedFile ? "direct-audio" : sourceUrl ? "external-link" : "unsupported",
      availability: pickedFile || sourceUrl ? "available" : "unavailable",
      explicit: false,
      rights,
      metadata: {
        directAudioUrl: pickedFile?.url ?? null,
        audioStreamUrl: pickedFile?.url ?? null,
        mimeType: pickedFile?.mimeType ?? null,
        artistPageUrl: raw.artist_page_url ?? null,
        tags: raw.upload_tags ?? null
      }
    });
  }
};

// src/services/music/providers/internet-archive/InternetArchiveProvider.ts
var ARCHIVE_SEARCH_ENDPOINT = "https://archive.org/advancedsearch.php";
var ARCHIVE_METADATA_BASE = "https://archive.org/metadata";
var ARCHIVE_IMAGE_BASE = "https://archive.org/services/img";
var ARCHIVE_DETAILS_BASE = "https://archive.org/details";
var ARCHIVE_DOWNLOAD_BASE = "https://archive.org/download";
var ALLOWED_AUDIO_FORMATS = /* @__PURE__ */ new Set([
  "vbr mp3",
  "mp3",
  "128kbps mp3",
  "64kbps mp3",
  "ogg vorbis",
  "flac",
  "mpeg-4 audio"
]);
function sanitizeLuceneTerm(input) {
  return input.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, " ").replace(/\s+/g, " ").trim();
}
function hasPermittedOpenLicense(doc) {
  const license = (doc.licenseurl ?? "").toLowerCase();
  if (license.includes("creativecommons.org") || license.includes("publicdomain") || license.includes("/zero/")) {
    return true;
  }
  const collections = Array.isArray(doc.collection) ? doc.collection : doc.collection ? [doc.collection] : [];
  const lowerCollections = collections.map((c) => c.toLowerCase());
  if (lowerCollections.includes("etree") || lowerCollections.includes("netlabels") || lowerCollections.includes("audio_music")) {
    return true;
  }
  return false;
}
function compactCollections(collection) {
  const list = Array.isArray(collection) ? collection : collection ? [collection] : [];
  return list.filter((entry) => !entry.toLowerCase().startsWith("fav-")).slice(0, 6);
}
function isPlayableAudioFile(file) {
  const format = (file.format ?? "").toLowerCase();
  const name = file.name.toLowerCase();
  return ALLOWED_AUDIO_FORMATS.has(format) || name.endsWith(".mp3") || name.endsWith(".ogg");
}
var InternetArchiveProvider = class {
  constructor(options = {}) {
    this.id = "archive";
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: false,
      getTrack: true,
      getAlbum: true,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: true
    };
  }
  getProviderInfo() {
    return {
      id: this.id,
      displayName: "Internet Archive",
      description: "Open-access Creative Commons, Public Domain, and Live Music Archive recordings.",
      officialDocsUrl: "https://archive.org/developers/",
      integrationStatus: "configured-and-tested",
      lifecycleStatus: "configured",
      licensingSummary: "Scoped to Creative Commons, Public Domain, netlabels, and Live Music Archive (etree) items; uploader-declared rights are parsed conservatively and marked unverified/unknown when unclear.",
      attributionPolicy: "Displays contributor/creator, collection provenance, and canonical archive.org details link.",
      rateLimitSummary: "Public metadata & advancedsearch API; no key required; polite User-Agent & caching recommended.",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      limitations: [
        "Search results are scoped strictly to open Creative Commons, Public Domain, and Live Music Archive (etree/netlabels) audio collections.",
        "Does not provide dedicated standalone artist profile endpoints.",
        "Uploader-declared rights metadata should be verified at archive.org before redistribution."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const { docs, numFound } = await this.executeAdvancedSearch(params, "track");
    const items = docs.map((doc) => this.mapDocToTrack(doc));
    const seen = (params.page - 1) * params.limit + docs.length;
    return {
      supported: true,
      items,
      total: numFound,
      hasMore: seen < numFound
    };
  }
  async searchAlbums(params) {
    const { docs, numFound } = await this.executeAdvancedSearch(params, "album");
    const items = docs.map((doc) => this.mapDocToAlbum(doc));
    const seen = (params.page - 1) * params.limit + docs.length;
    return {
      supported: true,
      items,
      total: numFound,
      hasMore: seen < numFound
    };
  }
  async searchArtists() {
    return unsupportedListResult(
      "Internet Archive indexes audio recordings and collections rather than standalone artist profiles."
    );
  }
  async getTrack(providerTrackId, signal) {
    const payload = await this.fetchItemMetadata(providerTrackId, signal);
    if (!payload?.metadata?.identifier) {
      return { supported: true, item: null };
    }
    if (!hasPermittedOpenLicense(payload.metadata)) {
      return { supported: true, item: null };
    }
    const audioFiles = (payload.files ?? []).filter(isPlayableAudioFile);
    const primaryFile = audioFiles.find((f) => f.name.toLowerCase().endsWith(".mp3")) ?? audioFiles[0];
    const identifier = payload.metadata.identifier;
    const directAudioUrl = primaryFile ? `${ARCHIVE_DOWNLOAD_BASE}/${encodeURIComponent(identifier)}/${encodeURIComponent(primaryFile.name)}` : null;
    const title = cleanText(payload.metadata.title, identifier);
    const artist = cleanText(payload.metadata.creator, "Internet Archive Contributor");
    const rights = this.buildRightsMetadata({
      licenseUrl: payload.metadata.licenseurl,
      rightsText: payload.metadata.rights,
      title,
      creator: artist,
      playbackPermission: directAudioUrl ? "direct-stream-allowed" : "official-embed-only"
    });
    const item = normalizeTrack({
      providerId: this.id,
      providerTrackId: identifier,
      title,
      artist,
      album: title,
      albumId: identifier,
      artworkUrl: `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`,
      duration: parseFlexibleDuration(primaryFile?.length),
      releaseDate: payload.metadata.date ?? (payload.metadata.year ? String(payload.metadata.year) : null),
      genre: cleanText(payload.metadata.subject) || null,
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      playbackType: directAudioUrl ? "direct-audio" : "official-embed",
      availability: "available",
      rights,
      metadata: {
        licenseUrl: payload.metadata.licenseurl ?? null,
        rights: payload.metadata.rights ?? null,
        collection: compactCollections(payload.metadata.collection),
        directAudioUrl,
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`,
        audioFileCount: audioFiles.length
      }
    });
    return { supported: true, item };
  }
  async getAlbum(providerAlbumId, signal) {
    const payload = await this.fetchItemMetadata(providerAlbumId, signal);
    if (!payload?.metadata?.identifier) {
      return { supported: true, item: null };
    }
    if (!hasPermittedOpenLicense(payload.metadata)) {
      return { supported: true, item: null };
    }
    const identifier = payload.metadata.identifier;
    const albumTitle = cleanText(payload.metadata.title, identifier);
    const artistName = cleanText(payload.metadata.creator, "Internet Archive Contributor");
    const artworkUrl = `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`;
    const releaseDate = payload.metadata.date ?? (payload.metadata.year ? String(payload.metadata.year) : null);
    const mp3Files = (payload.files ?? []).filter(
      (f) => f.name.toLowerCase().endsWith(".mp3") && !f.name.toLowerCase().includes("_64kb")
    );
    const audioFiles = mp3Files.length > 0 ? mp3Files : (payload.files ?? []).filter(isPlayableAudioFile);
    const tracks = audioFiles.slice(0, 50).map(
      (file, idx) => normalizeTrack({
        providerId: this.id,
        providerTrackId: `${identifier}::${file.name}`,
        title: cleanText(file.title, file.name.replace(/\.[^.]+$/, "")),
        artist: cleanText(file.creator, artistName),
        album: cleanText(file.album, albumTitle),
        albumId: identifier,
        artworkUrl,
        duration: parseFlexibleDuration(file.length),
        releaseDate,
        genre: cleanText(payload.metadata?.subject) || null,
        sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
        playbackType: "direct-audio",
        availability: "available",
        metadata: {
          trackNumber: file.track ?? String(idx + 1),
          directAudioUrl: `${ARCHIVE_DOWNLOAD_BASE}/${encodeURIComponent(identifier)}/${encodeURIComponent(file.name)}`,
          format: file.format ?? null,
          licenseUrl: payload.metadata?.licenseurl ?? null
        }
      })
    );
    const album = normalizeAlbum({
      providerId: this.id,
      providerAlbumId: identifier,
      title: albumTitle,
      artist: artistName,
      artworkUrl,
      releaseDate,
      trackCount: tracks.length,
      tracks,
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      metadata: {
        licenseUrl: payload.metadata.licenseurl ?? null,
        rights: payload.metadata.rights ?? null,
        collection: compactCollections(payload.metadata.collection),
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`
      }
    });
    return { supported: true, item: album };
  }
  async getArtist() {
    return unsupportedSingleResult(
      "Internet Archive does not provide standalone artist profile records."
    );
  }
  async executeAdvancedSearch(params, mode) {
    const cleanQuery = sanitizeLuceneTerm(params.query);
    if (!cleanQuery) {
      return { docs: [], numFound: 0 };
    }
    const rawWords = cleanQuery.split(/\s+/).filter(Boolean);
    const stopWords = /* @__PURE__ */ new Set(["a", "an", "and", "at", "by", "for", "in", "is", "of", "on", "or", "the", "to", "with"]);
    const meaningfulWords = rawWords.filter((w) => w.length > 1 && !stopWords.has(w.toLowerCase()));
    const queryWords = meaningfulWords.length > 0 ? meaningfulWords : rawWords;
    const coreClause = rawWords.length > 1 ? `title:"${cleanQuery}"^4 OR creator:"${cleanQuery}"^3 OR (${queryWords.join(" AND ")})` : cleanQuery;
    const licenseClause = "(licenseurl:*creativecommons* OR licenseurl:*publicdomain* OR collection:etree OR collection:netlabels)";
    const collectionBias = "(collection:netlabels OR collection:etree OR collection:audio_music)";
    const luceneQuery = `(${coreClause}) AND mediatype:audio AND ${collectionBias} AND ${licenseClause}`;
    const url = new URL(ARCHIVE_SEARCH_ENDPOINT);
    url.searchParams.set("q", luceneQuery);
    const fields = [
      "identifier",
      "title",
      "creator",
      "date",
      "year",
      "mediatype",
      "collection",
      "subject",
      "licenseurl",
      "rights",
      "downloads",
      "format"
    ];
    for (const field of fields) {
      url.searchParams.append("fl[]", field);
    }
    if (rawWords.length <= 1) {
      url.searchParams.append("sort[]", "downloads desc");
    }
    url.searchParams.set("rows", String(params.limit));
    url.searchParams.set("page", String(params.page));
    url.searchParams.set("output", "json");
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "UnifiedMusic/0.6.0 (Open Audio Discovery)"
      },
      signal: params.signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "Internet Archive",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!payload?.response || !Array.isArray(payload.response.docs)) {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Internet Archive returned an unexpected search response.",
        providerId: this.id
      });
    }
    const permittedDocs = payload.response.docs.filter(
      (doc) => Boolean(doc.identifier) && hasPermittedOpenLicense(doc)
    );
    return {
      docs: permittedDocs,
      numFound: payload.response.numFound ?? permittedDocs.length
    };
  }
  async fetchItemMetadata(identifier, signal) {
    const cleanId = identifier.trim();
    if (!cleanId || !/^[a-zA-Z0-9._-]+$/.test(cleanId)) {
      return null;
    }
    const url = `${ARCHIVE_METADATA_BASE}/${encodeURIComponent(cleanId)}`;
    const response = await this.fetchFn(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "UnifiedMusic/0.3 (Open Audio Discovery)"
      },
      signal
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw classifyHttpStatus(response.status, this.id, "Internet Archive");
    }
    return await response.json();
  }
  buildRightsMetadata(input) {
    const parsed = parseCreativeCommonsOrPdRights({
      licenseUrl: input.licenseUrl,
      licenseCode: input.rightsText,
      creator: input.creator,
      title: input.title,
      playbackPermission: input.playbackPermission,
      verificationStatus: "unverified",
      sourceNotice: "Uploader-declared license on Internet Archive. Verify rights on the archive.org details page before redistribution."
    });
    if (parsed) return parsed;
    return buildUnknownRights({
      playbackPermission: input.playbackPermission,
      attributionText: `"${input.title}" by ${input.creator} (Internet Archive)`,
      licenseUrl: input.licenseUrl,
      notice: "Live Music Archive / netlabel item without a parsed CC license URL. Free to listen via Internet Archive; verify redistribution terms at source."
    });
  }
  mapDocToTrack(doc) {
    const identifier = doc.identifier;
    const formats = doc.format ?? [];
    const hasMp3 = formats.some((f) => f.toLowerCase().includes("mp3"));
    const title = cleanText(doc.title, identifier);
    const artist = cleanText(doc.creator, "Internet Archive Contributor");
    const rights = this.buildRightsMetadata({
      licenseUrl: doc.licenseurl,
      rightsText: doc.rights,
      title,
      creator: artist,
      playbackPermission: hasMp3 ? "direct-stream-allowed" : "official-embed-only"
    });
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: identifier,
      title,
      artist,
      album: title,
      albumId: identifier,
      artworkUrl: `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`,
      duration: null,
      releaseDate: doc.date ?? (doc.year ? String(doc.year) : null),
      genre: cleanText(doc.subject) || null,
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      playbackType: hasMp3 ? "direct-audio" : "official-embed",
      availability: "available",
      explicit: false,
      rights,
      metadata: {
        licenseUrl: doc.licenseurl ?? null,
        rights: doc.rights ?? null,
        collection: compactCollections(doc.collection),
        downloads: doc.downloads ?? 0,
        formats,
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`
      }
    });
  }
  mapDocToAlbum(doc) {
    const identifier = doc.identifier;
    const title = cleanText(doc.title, identifier);
    const artist = cleanText(doc.creator, "Internet Archive Contributor");
    const rights = this.buildRightsMetadata({
      licenseUrl: doc.licenseurl,
      rightsText: doc.rights,
      title,
      creator: artist,
      playbackPermission: "official-embed-only"
    });
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: identifier,
      title,
      artist,
      artworkUrl: `${ARCHIVE_IMAGE_BASE}/${encodeURIComponent(identifier)}`,
      releaseDate: doc.date ?? (doc.year ? String(doc.year) : null),
      trackCount: null,
      tracks: [],
      sourceUrl: `${ARCHIVE_DETAILS_BASE}/${encodeURIComponent(identifier)}`,
      rights,
      metadata: {
        licenseUrl: doc.licenseurl ?? null,
        rights: doc.rights ?? null,
        collection: compactCollections(doc.collection),
        downloads: doc.downloads ?? 0,
        embedUrl: `https://archive.org/embed/${encodeURIComponent(identifier)}`
      }
    });
  }
};

// src/services/music/providers/jamendo/JamendoProvider.ts
var JAMENDO_API_BASE = "https://api.jamendo.com/v3.0";
var JamendoProvider = class {
  constructor(options = {}) {
    this.id = "jamendo";
    this.clientId = options.clientId?.trim() || void 0;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: true,
      getTrack: true,
      getAlbum: true,
      getArtist: true,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    const configured = Boolean(this.clientId);
    return {
      id: this.id,
      displayName: "Jamendo",
      description: "Creative Commons independent music catalog via Jamendo API v3.0.",
      officialDocsUrl: "https://developer.jamendo.com/v3.0",
      integrationStatus: configured ? "configured-and-tested" : "implemented-not-configured",
      lifecycleStatus: configured ? "configured" : "requires-credentials",
      licensingSummary: "Independent Creative Commons catalog (per-track license_ccurl); commercial usage requires separate Jamendo Licensing.",
      attributionPolicy: "Displays artist credit, Creative Commons license URL, and Jamendo share link.",
      rateLimitSummary: "Requires registered JAMENDO_CLIENT_ID; free tier allows non-commercial API usage.",
      enabled: this.enabled,
      configured,
      requiresCredentials: true,
      requiredEnvVars: ["JAMENDO_CLIENT_ID"],
      limitations: [
        "Requires a registered Jamendo API client_id configured in server environment.",
        "Non-commercial streaming subject to Creative Commons license per track.",
        "Direct audio playback uses authorized Jamendo MP3 stream URLs validated via host allowlist."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      "/tracks/",
      {
        search: params.query,
        limit: String(params.limit),
        offset: String(offset),
        include: "musicinfo+licenses",
        imagesize: "400",
        audioformat: "mp32"
      },
      params.signal
    );
    const items = data.results.map((raw) => this.mapTrack(raw));
    return {
      supported: true,
      items,
      total: data.headers.results_count,
      hasMore: Boolean(data.headers.next) || items.length === params.limit
    };
  }
  async searchAlbums(params) {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      "/albums/",
      {
        namesearch: params.query,
        limit: String(params.limit),
        offset: String(offset),
        imagesize: "400"
      },
      params.signal
    );
    const items = data.results.map((raw) => this.mapAlbum(raw));
    return {
      supported: true,
      items,
      total: data.headers.results_count,
      hasMore: Boolean(data.headers.next) || items.length === params.limit
    };
  }
  async searchArtists(params) {
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      "/artists/",
      {
        namesearch: params.query,
        limit: String(params.limit),
        offset: String(offset)
      },
      params.signal
    );
    const items = data.results.map((raw) => this.mapArtist(raw));
    return {
      supported: true,
      items,
      total: data.headers.results_count,
      hasMore: Boolean(data.headers.next) || items.length === params.limit
    };
  }
  async getTrack(providerTrackId, signal) {
    const data = await this.request(
      "/tracks/",
      {
        id: providerTrackId,
        include: "musicinfo+licenses",
        imagesize: "500"
      },
      signal
    );
    const raw = data.results[0];
    return { supported: true, item: raw ? this.mapTrack(raw) : null };
  }
  async getAlbum(providerAlbumId, signal) {
    const data = await this.request(
      "/albums/tracks/",
      {
        id: providerAlbumId,
        imagesize: "500"
      },
      signal
    );
    const raw = data.results[0];
    return { supported: true, item: raw ? this.mapAlbum(raw) : null };
  }
  async getArtist(providerArtistId, signal) {
    const data = await this.request(
      "/artists/albums/",
      {
        id: providerArtistId
      },
      signal
    );
    const raw = data.results[0];
    return { supported: true, item: raw ? this.mapArtist(raw) : null };
  }
  async request(path, queryParams, signal) {
    if (!this.clientId) {
      throw new MusicEngineError({
        code: "PROVIDER_NOT_CONFIGURED",
        message: "Jamendo requires JAMENDO_CLIENT_ID to be configured on the server.",
        providerId: this.id
      });
    }
    const url = new URL(`${JAMENDO_API_BASE}${path}`);
    url.searchParams.set("client_id", this.clientId);
    url.searchParams.set("format", "json");
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "Jamendo",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!payload || !payload.headers || !Array.isArray(payload.results)) {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Jamendo returned an unexpected payload structure.",
        providerId: this.id
      });
    }
    if (payload.headers.status === "failed") {
      const code = payload.headers.code === 5 ? "INVALID_CREDENTIALS" : "NETWORK_ERROR";
      throw new MusicEngineError({
        code,
        message: code === "INVALID_CREDENTIALS" ? "Jamendo rejected the configured client_id." : "Jamendo API reported an upstream request failure.",
        providerId: this.id
      });
    }
    return payload;
  }
  mapTrack(raw) {
    const primaryGenre = raw.musicinfo?.tags?.genres?.[0] ?? null;
    const playbackPermission = raw.audio ? "direct-stream-allowed" : "external-link-only";
    const rights = parseCreativeCommonsOrPdRights({
      licenseUrl: raw.license_ccurl,
      creator: raw.artist_name,
      title: raw.name,
      playbackPermission,
      verificationStatus: "verified"
    }) ?? buildUnknownRights({
      playbackPermission,
      attributionText: `"${raw.name}" by ${raw.artist_name} (Jamendo)`,
      licenseUrl: raw.license_ccurl
    });
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: raw.id,
      title: raw.name,
      artist: raw.artist_name,
      artistId: raw.artist_id,
      album: raw.album_name ?? null,
      albumId: raw.album_id ?? null,
      artworkUrl: raw.album_image ?? raw.image ?? null,
      duration: parseFlexibleDuration(raw.duration),
      releaseDate: raw.releasedate ?? null,
      genre: primaryGenre,
      sourceUrl: raw.shareurl ?? null,
      playbackType: raw.audio ? "direct-audio" : "external-link",
      availability: raw.audio ? "available" : "unavailable",
      explicit: false,
      rights,
      metadata: {
        audioStreamUrl: raw.audio ?? null,
        downloadAllowed: Boolean(raw.audiodownload_allowed),
        licenseUrl: raw.license_ccurl ?? null,
        genres: raw.musicinfo?.tags?.genres ?? []
      }
    });
  }
  mapAlbum(raw) {
    const tracks = (raw.tracks ?? []).map(
      (t) => normalizeTrack({
        providerId: this.id,
        providerTrackId: t.id,
        title: t.name,
        artist: raw.artist_name,
        artistId: raw.artist_id,
        album: raw.name,
        albumId: raw.id,
        artworkUrl: raw.image ?? null,
        duration: parseFlexibleDuration(t.duration),
        releaseDate: raw.releasedate ?? null,
        sourceUrl: raw.shareurl ?? null,
        playbackType: t.audio ? "direct-audio" : "external-link",
        availability: t.audio ? "available" : "unavailable",
        metadata: {
          audioStreamUrl: t.audio ?? null,
          licenseUrl: t.license_ccurl ?? null,
          position: t.position ?? null
        }
      })
    );
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: raw.id,
      title: raw.name,
      artist: raw.artist_name,
      artistId: raw.artist_id,
      artworkUrl: raw.image ?? null,
      releaseDate: raw.releasedate ?? null,
      trackCount: tracks.length > 0 ? tracks.length : null,
      tracks,
      sourceUrl: raw.shareurl ?? null,
      metadata: {
        zipAllowed: Boolean(raw.zip_allowed)
      }
    });
  }
  mapArtist(raw) {
    const albums = (raw.albums ?? []).map(
      (a) => normalizeAlbum({
        providerId: this.id,
        providerAlbumId: a.id,
        title: a.name,
        artist: raw.name,
        artistId: raw.id,
        artworkUrl: a.image ?? null,
        releaseDate: a.releasedate ?? null,
        sourceUrl: raw.shareurl ?? null
      })
    );
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: raw.id,
      name: raw.name,
      artworkUrl: raw.image ?? null,
      biography: null,
      genres: [],
      albums,
      sourceUrl: raw.shareurl ?? raw.website ?? null,
      metadata: {
        joinDate: raw.joindate ?? null,
        website: raw.website ?? null
      }
    });
  }
};

// src/services/music/providers/jiosaavn/JioSaavnProvider.ts
var DEFAULT_JIOSAAVN_API_BASE = "https://saavn.sumit.co/api";
var QUALITY_RANK = ["320kbps", "160kbps", "96kbps", "48kbps", "12kbps"];
var IMAGE_RANK = ["500x500", "150x150", "50x50"];
function decodeHtmlEntities(input) {
  if (!input) return "";
  return input.replace(/&quot;/g, '"').replace(/&#039;|&#x27;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").trim();
}
function validateBaseUrl(rawUrl) {
  const candidate = rawUrl?.trim() || DEFAULT_JIOSAAVN_API_BASE;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") {
      return { validUrl: null, reason: "JIOSAAVN_API_BASE_URL must use HTTPS." };
    }
    if (parsed.username || parsed.password) {
      return { validUrl: null, reason: "JIOSAAVN_API_BASE_URL must not contain credentials." };
    }
    if (isPrivateHost(parsed.hostname)) {
      return {
        validUrl: null,
        reason: "JIOSAAVN_API_BASE_URL must not point to a private, local, or internal host."
      };
    }
    return { validUrl: parsed.toString().replace(/\/+$/, ""), reason: null };
  } catch {
    return { validUrl: null, reason: "JIOSAAVN_API_BASE_URL is not a valid URL." };
  }
}
function pickBestImage(image) {
  if (!image) return null;
  if (typeof image === "string") {
    return sanitizeSafeImageUrl(image);
  }
  if (!Array.isArray(image) || image.length === 0) return null;
  for (const preferred of IMAGE_RANK) {
    const match = image.find((item) => item?.quality === preferred);
    const candidate = match?.url ?? match?.link;
    const safe = sanitizeSafeImageUrl(candidate);
    if (safe) return safe;
  }
  for (let i = image.length - 1; i >= 0; i -= 1) {
    const safe = sanitizeSafeImageUrl(image[i]?.url ?? image[i]?.link);
    if (safe) return safe;
  }
  return null;
}
function pickBestDownloadUrl(variants) {
  if (!Array.isArray(variants) || variants.length === 0) {
    return { url: null, quality: null };
  }
  for (const quality of QUALITY_RANK) {
    const match = variants.find((item) => item?.quality === quality);
    const validated = validateAuthorizedDirectAudioUrl(match?.url ?? match?.link, "jiosaavn");
    if (validated) {
      return { url: validated, quality };
    }
  }
  for (let i = variants.length - 1; i >= 0; i -= 1) {
    const validated = validateAuthorizedDirectAudioUrl(
      variants[i]?.url ?? variants[i]?.link,
      "jiosaavn"
    );
    if (validated) {
      return { url: validated, quality: variants[i]?.quality ?? null };
    }
  }
  return { url: null, quality: null };
}
function extractPrimaryArtists(raw) {
  const primaryList = raw.artists?.primary?.length ? raw.artists.primary : Array.isArray(raw.primaryArtists) ? raw.primaryArtists : raw.artists?.all;
  if (Array.isArray(primaryList) && primaryList.length > 0) {
    const names = primaryList.map((a) => decodeHtmlEntities(a?.name)).filter(Boolean);
    const firstId = primaryList.find((a) => a?.id)?.id ?? null;
    if (names.length > 0) {
      return {
        name: cleanText(names.join(", "), "JioSaavn Artist"),
        id: firstId ? String(firstId) : null
      };
    }
  }
  if (typeof raw.primaryArtists === "string" && raw.primaryArtists.trim()) {
    return {
      name: cleanText(decodeHtmlEntities(raw.primaryArtists), "JioSaavn Artist"),
      id: raw.primaryArtistsId?.split(",")[0]?.trim() || null
    };
  }
  return { name: "JioSaavn Artist", id: null };
}
var JioSaavnProvider = class {
  constructor(options = {}) {
    this.id = "jiosaavn";
    const validated = validateBaseUrl(options.baseUrl);
    this.baseUrl = validated.validUrl;
    this.configErrorReason = validated.reason;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: true,
      getTrack: true,
      getAlbum: true,
      getArtist: true,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    const configured = Boolean(this.baseUrl);
    return {
      id: this.id,
      displayName: "JioSaavn",
      description: "South Asian & global music catalog via configurable JioSaavn REST API (full-length AAC/MP4 streams up to 320kbps).",
      officialDocsUrl: "https://saavn.sumit.co/",
      integrationStatus: configured ? "configured-and-tested" : "implemented-not-configured",
      lifecycleStatus: configured ? "configured" : "requires-credentials",
      licensingSummary: "Streams are resolved from JioSaavn CDN endpoints when permitted by upstream API metadata; offline download/export is disabled.",
      attributionPolicy: "Displays track title, artist, album, label copyright, and canonical JioSaavn link.",
      rateLimitSummary: "Configurable REST endpoint (`JIOSAAVN_API_BASE_URL`, defaults to https://saavn.sumit.co/api).",
      enabled: this.enabled,
      configured,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ["JIOSAAVN_API_BASE_URL"],
      limitations: [
        this.configErrorReason ?? "Audio streams are served strictly from verified JioSaavn CDN domains (saavncdn.com / jiosaavn.com).",
        "Offline caching/downloading is disabled for JioSaavn catalog streams."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const payload = await this.request(
      "/search/songs",
      {
        query: params.query,
        page: String(params.page),
        limit: String(params.limit)
      },
      params.signal
    );
    const results = Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [];
    const items = results.filter((raw) => Boolean(raw?.id)).map((raw) => this.mapSong(raw));
    const total = !Array.isArray(payload) && typeof payload?.total === "number" ? payload.total : void 0;
    return {
      supported: true,
      items,
      total,
      hasMore: total !== void 0 ? params.page * params.limit < total : items.length === params.limit
    };
  }
  async searchAlbums(params) {
    const payload = await this.request(
      "/search/albums",
      {
        query: params.query,
        page: String(params.page),
        limit: String(params.limit)
      },
      params.signal
    );
    const results = Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [];
    const items = results.filter((raw) => Boolean(raw?.id)).map((raw) => this.mapAlbum(raw));
    const total = !Array.isArray(payload) && typeof payload?.total === "number" ? payload.total : void 0;
    return {
      supported: true,
      items,
      total,
      hasMore: total !== void 0 ? params.page * params.limit < total : items.length === params.limit
    };
  }
  async searchArtists(params) {
    const payload = await this.request(
      "/search/artists",
      {
        query: params.query,
        page: String(params.page),
        limit: String(params.limit)
      },
      params.signal
    );
    const results = Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [];
    const items = results.filter((raw) => Boolean(raw?.id)).map((raw) => this.mapArtist(raw));
    const total = !Array.isArray(payload) && typeof payload?.total === "number" ? payload.total : void 0;
    return {
      supported: true,
      items,
      total,
      hasMore: total !== void 0 ? params.page * params.limit < total : items.length === params.limit
    };
  }
  async getTrack(providerTrackId, signal) {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };
    const data = await this.request(
      `/songs/${encodeURIComponent(cleanId)}`,
      {},
      signal
    );
    const raw = Array.isArray(data) ? data[0] : data;
    if (!raw?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapSong(raw) };
  }
  async getAlbum(providerAlbumId, signal) {
    const cleanId = providerAlbumId.trim();
    if (!cleanId) return { supported: true, item: null };
    const data = await this.request(
      "/albums",
      { id: cleanId },
      signal
    );
    const raw = Array.isArray(data) ? data[0] : data;
    if (!raw?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapAlbum(raw) };
  }
  async getArtist(providerArtistId, signal) {
    const cleanId = providerArtistId.trim();
    if (!cleanId) return { supported: true, item: null };
    const data = await this.request(
      `/artists/${encodeURIComponent(cleanId)}`,
      {},
      signal
    );
    const raw = Array.isArray(data) ? data[0] : data;
    if (!raw?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapArtist(raw) };
  }
  async request(path, queryParams, signal) {
    if (!this.baseUrl) {
      throw new MusicEngineError({
        code: "PROVIDER_NOT_CONFIGURED",
        message: this.configErrorReason ?? "JioSaavn API base URL is not safely configured.",
        providerId: this.id
      });
    }
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "MelodyX/1.0 (JioSaavn Integration)"
      },
      signal
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "JioSaavn",
        response.headers.get("Retry-After")
      );
    }
    const envelope = await response.json();
    if (!envelope || typeof envelope !== "object") {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "JioSaavn returned an unexpected empty response.",
        providerId: this.id
      });
    }
    if ("data" in envelope && envelope.data !== void 0) {
      return envelope.data;
    }
    throw new MusicEngineError({
      code: "MALFORMED_RESPONSE",
      message: envelope.message || "JioSaavn returned an unexpected payload format.",
      providerId: this.id
    });
  }
  mapSong(raw) {
    const title = cleanText(decodeHtmlEntities(raw.name ?? raw.title), "Untitled JioSaavn Track");
    const artistInfo = extractPrimaryArtists(raw);
    const albumName = typeof raw.album === "object" && raw.album ? decodeHtmlEntities(raw.album.name) || null : typeof raw.album === "string" ? decodeHtmlEntities(raw.album) || null : null;
    const albumId = typeof raw.album === "object" && raw.album?.id ? String(raw.album.id) : null;
    const { url: directAudioUrl, quality } = pickBestDownloadUrl(raw.downloadUrl);
    const sourceUrl = validateSafeExternalPlaybackUrl(raw.url);
    const playbackType = directAudioUrl ? "direct-audio" : sourceUrl ? "external-link" : "unsupported";
    const availability = directAudioUrl ? "available" : "unavailable";
    const yearStr = raw.year !== null && raw.year !== void 0 ? String(raw.year).trim() : "";
    const releaseDate = raw.releaseDate ? raw.releaseDate.slice(0, 10) : /^\d{4}$/.test(yearStr) ? `${yearStr}-01-01` : null;
    const rights = buildProviderRestrictedRights({
      providerName: "JioSaavn",
      playbackPermission: directAudioUrl ? "direct-stream-allowed" : "external-link-only",
      licenseName: raw.copyright ? decodeHtmlEntities(raw.copyright) : "JioSaavn Streaming Catalog",
      licenseUrl: "https://www.jiosaavn.com/terms",
      attributionText: `"${title}" by ${artistInfo.name} via JioSaavn`,
      notice: directAudioUrl ? "Authorized for direct in-player streaming via JioSaavn CDN. Offline export is disabled." : "Direct stream unavailable; open on JioSaavn to view."
    });
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: String(raw.id),
      title,
      artist: artistInfo.name,
      artistId: artistInfo.id,
      album: albumName,
      albumId,
      artworkUrl: pickBestImage(raw.image),
      duration: parseFlexibleDuration(raw.duration),
      releaseDate,
      genre: raw.language ? cleanText(decodeHtmlEntities(raw.language)) : null,
      sourceUrl,
      playbackType,
      availability,
      explicit: Boolean(raw.explicitContent && raw.explicitContent !== "0"),
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        audioBitrate: quality,
        language: raw.language ?? null,
        label: raw.label ? decodeHtmlEntities(raw.label) : null,
        copyright: raw.copyright ? decodeHtmlEntities(raw.copyright) : null,
        playCount: raw.playCount ?? null
      }
    });
  }
  mapAlbum(raw) {
    const title = cleanText(decodeHtmlEntities(raw.name ?? raw.title), "Untitled JioSaavn Album");
    const artistInfo = extractPrimaryArtists(raw);
    const tracks = Array.isArray(raw.songs) ? raw.songs.filter((s) => Boolean(s?.id)).map((s) => this.mapSong(s)) : [];
    const yearStr = raw.year !== null && raw.year !== void 0 ? String(raw.year).trim() : "";
    const parsedCount = typeof raw.songCount === "number" ? raw.songCount : typeof raw.songCount === "string" && /^\d+$/.test(raw.songCount) ? Number(raw.songCount) : null;
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: String(raw.id),
      title,
      artist: artistInfo.name,
      artistId: artistInfo.id,
      artworkUrl: pickBestImage(raw.image),
      releaseDate: /^\d{4}$/.test(yearStr) ? `${yearStr}-01-01` : null,
      trackCount: parsedCount ?? (tracks.length > 0 ? tracks.length : null),
      tracks,
      sourceUrl: validateSafeExternalPlaybackUrl(raw.url),
      metadata: {
        language: raw.language ?? null,
        description: raw.description ? decodeHtmlEntities(raw.description) : null,
        playCount: raw.playCount ?? null
      }
    });
  }
  mapArtist(raw) {
    const albums = Array.isArray(raw.topAlbums) ? raw.topAlbums.filter((a) => Boolean(a?.id)).map((a) => this.mapAlbum(a)) : [];
    const rawBio = Array.isArray(raw.bio) ? raw.bio.map((section) => decodeHtmlEntities(section?.text)).filter(Boolean).join("\n\n") : decodeHtmlEntities(raw.bio);
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: String(raw.id),
      name: cleanText(decodeHtmlEntities(raw.name), "JioSaavn Artist"),
      artworkUrl: pickBestImage(raw.image),
      biography: rawBio ? cleanText(rawBio) : null,
      genres: raw.dominantLanguage ? [cleanText(raw.dominantLanguage)] : [],
      albums,
      sourceUrl: validateSafeExternalPlaybackUrl(raw.url),
      metadata: {
        isVerified: Boolean(raw.isVerified),
        followerCount: raw.followerCount ?? null,
        role: raw.role ?? null
      }
    });
  }
};

// src/core/data/mockCatalog.ts
var ART = {
  monolith: "/src/assets/images/cover_monolith_echoes_1797276401415.jpg",
  silver: "/src/assets/images/cover_silver_harmonics_1797276401908.jpg",
  nocturne: "/src/assets/images/cover_nocturne_archive_1797276402322.jpg",
  frequencies: "/src/assets/images/cover_still_frequencies_1797276404374.jpg",
  horizon: "/src/assets/images/cover_violet_horizon_1797309641163.jpg",
  velvet: "/src/assets/images/cover_velvet_nocturne_1797309641425.jpg",
  prism: "/src/assets/images/cover_prism_drift_1797309642193.jpg",
  rain: "/src/assets/images/cover_analog_rain_1797309643079.jpg",
  tides: "/src/assets/images/cover_lunar_tides_1797309643619.jpg",
  kinetic: "/src/assets/images/cover_kinetic_pulse_1797309643604.jpg"
};
var MOCK_ARTISTS = [
  {
    id: "art-soren-vale",
    providerId: "placeholder",
    name: "Soren Vale",
    genre: "Electronic",
    artworkUrl: ART.horizon,
    sourceUrl: null,
    bio: "Stockholm-based electronic producer crafting widescreen twilight synths, deep sub-bass textures, and organic percussion built for late-night headphones.",
    monthlyListeners: 482400,
    relatedArtistIds: ["art-k-lindholm", "art-nyx-circuit", "art-vespera-trio"]
  },
  {
    id: "art-monolith",
    providerId: "placeholder",
    name: "Monolith Ensemble",
    genre: "Ambient",
    artworkUrl: ART.monolith,
    sourceUrl: null,
    bio: "Architectural ambient collective combining bowed cello, tape loops, and cavernous field recordings from Reykjavik and Oslo.",
    monthlyListeners: 318900,
    relatedArtistIds: ["art-archival-strings", "art-vespera-trio", "art-soren-vale"]
  },
  {
    id: "art-k-lindholm",
    providerId: "placeholder",
    name: "K. Lindholm",
    genre: "Electronic",
    artworkUrl: ART.silver,
    sourceUrl: null,
    bio: "Minimalist sound designer exploring metallic resonance, micro-rhythms, and precision modular synthesis.",
    monthlyListeners: 264100,
    relatedArtistIds: ["art-soren-vale", "art-nyx-circuit", "art-prism-collective"]
  },
  {
    id: "art-miles-harbor",
    providerId: "placeholder",
    name: "Miles Harbor Quartet",
    genre: "Late Night Jazz",
    artworkUrl: ART.velvet,
    sourceUrl: null,
    bio: "Contemporary acoustic quartet blending smoky tenor saxophone lines with muted upright bass and brushed snare grooves.",
    monthlyListeners: 529800,
    relatedArtistIds: ["art-mira-chen", "art-archival-strings", "art-vespera-trio"]
  },
  {
    id: "art-mira-chen",
    providerId: "placeholder",
    name: "Mira Chen",
    genre: "Lo-Fi & Chill",
    artworkUrl: ART.rain,
    sourceUrl: null,
    bio: "Tape-saturated Rhodes chords, rainy window ambience, and gentle boom-bap drums recorded in a quiet Taipei apartment studio.",
    monthlyListeners: 712300,
    relatedArtistIds: ["art-miles-harbor", "art-prism-collective", "art-vespera-trio"]
  },
  {
    id: "art-archival-strings",
    providerId: "placeholder",
    name: "Archival Strings",
    genre: "Modern Classical",
    artworkUrl: ART.nocturne,
    sourceUrl: null,
    bio: "Chamber string ensemble performing original modern classical compositions inside resonant concrete halls.",
    monthlyListeners: 215600,
    relatedArtistIds: ["art-monolith", "art-vespera-trio", "art-miles-harbor"]
  },
  {
    id: "art-salt-and-glass",
    providerId: "placeholder",
    name: "Salt & Glass",
    genre: "Indie & Post-Rock",
    artworkUrl: ART.tides,
    sourceUrl: null,
    bio: "Coastal indie post-rock four-piece known for shimmering delay guitars, soaring dynamic builds, and understated vocal harmonies.",
    monthlyListeners: 394500,
    relatedArtistIds: ["art-monolith", "art-soren-vale", "art-prism-collective"]
  },
  {
    id: "art-nyx-circuit",
    providerId: "placeholder",
    name: "Nyx Circuit",
    genre: "Synth & Pulse",
    artworkUrl: ART.kinetic,
    sourceUrl: null,
    bio: "High-energy dark synth and arpeggiated club electronics driven by analog drum machines and crisp stereo basslines.",
    monthlyListeners: 618200,
    relatedArtistIds: ["art-soren-vale", "art-k-lindholm", "art-prism-collective"]
  },
  {
    id: "art-prism-collective",
    providerId: "placeholder",
    name: "Prism Collective",
    genre: "Electronic",
    artworkUrl: ART.prism,
    sourceUrl: null,
    bio: "Audio-visual duo creating crystalline downtempo beats and spectral vocal chops.",
    monthlyListeners: 289700,
    relatedArtistIds: ["art-mira-chen", "art-k-lindholm", "art-nyx-circuit"]
  },
  {
    id: "art-vespera-trio",
    providerId: "placeholder",
    name: "Vespera Trio",
    genre: "Ambient",
    artworkUrl: ART.frequencies,
    sourceUrl: null,
    bio: "Piano, upright bass, and subtle granular electronics shaped into meditative minimalist suites.",
    monthlyListeners: 196400,
    relatedArtistIds: ["art-monolith", "art-archival-strings", "art-mira-chen"]
  }
];
var MOCK_ALBUMS = [
  {
    id: "alb-violet-horizon",
    providerId: "placeholder",
    title: "Violet Horizon",
    artist: "Soren Vale",
    artistId: "art-soren-vale",
    artworkUrl: ART.horizon,
    releaseYear: 2026,
    genre: "Electronic",
    description: "Twilight analog synths and steady nocturnal grooves recorded along the Nordic coast.",
    trackCount: 3,
    isFeatured: true,
    isNewRelease: true,
    addedAt: "2026-12-10",
    sourceUrl: null
  },
  {
    id: "alb-velvet-nocturne",
    providerId: "placeholder",
    title: "Velvet Nocturne",
    artist: "Miles Harbor Quartet",
    artistId: "art-miles-harbor",
    artworkUrl: ART.velvet,
    releaseYear: 2026,
    genre: "Late Night Jazz",
    description: "Intimate after-hours jazz quartet session captured live to two-inch magnetic tape.",
    trackCount: 3,
    isFeatured: true,
    isNewRelease: true,
    addedAt: "2026-12-08",
    sourceUrl: null
  },
  {
    id: "alb-kinetic-pulse",
    providerId: "placeholder",
    title: "Kinetic Pulse",
    artist: "Nyx Circuit",
    artistId: "art-nyx-circuit",
    artworkUrl: ART.kinetic,
    releaseYear: 2026,
    genre: "Synth & Pulse",
    description: "Propulsive darkwave arpeggios and sculpted sub-bass architecture.",
    trackCount: 3,
    isFeatured: true,
    isNewRelease: true,
    addedAt: "2026-12-04",
    sourceUrl: null
  },
  {
    id: "alb-analog-rain",
    providerId: "placeholder",
    title: "Analog Rain",
    artist: "Mira Chen",
    artistId: "art-mira-chen",
    artworkUrl: ART.rain,
    releaseYear: 2025,
    genre: "Lo-Fi & Chill",
    description: "Warm electric piano vignettes layered with soft city rain and cassette hiss.",
    trackCount: 3,
    isFeatured: true,
    isNewRelease: false,
    addedAt: "2026-11-28",
    sourceUrl: null
  },
  {
    id: "alb-obsidian-studies",
    providerId: "placeholder",
    title: "Obsidian Studies Vol. I",
    artist: "Monolith Ensemble",
    artistId: "art-monolith",
    artworkUrl: ART.monolith,
    releaseYear: 2026,
    genre: "Ambient",
    description: "Deep harmonic drones and sparse acoustic resonance designed for long-form focus.",
    trackCount: 2,
    isFeatured: false,
    isNewRelease: true,
    addedAt: "2026-12-02",
    sourceUrl: null
  },
  {
    id: "alb-prism-drift",
    providerId: "placeholder",
    title: "Prism Drift",
    artist: "Prism Collective",
    artistId: "art-prism-collective",
    artworkUrl: ART.prism,
    releaseYear: 2026,
    genre: "Electronic",
    description: "Refracted downtempo electronica balancing sharp rhythmic textures with soft pads.",
    trackCount: 2,
    isFeatured: false,
    isNewRelease: true,
    addedAt: "2026-11-30",
    sourceUrl: null
  },
  {
    id: "alb-lunar-tides",
    providerId: "placeholder",
    title: "Lunar Tides",
    artist: "Salt & Glass",
    artistId: "art-salt-and-glass",
    artworkUrl: ART.tides,
    releaseYear: 2025,
    genre: "Indie & Post-Rock",
    description: "Expansive instrumental rock passages built around oceanic crescendos.",
    trackCount: 2,
    isFeatured: false,
    isNewRelease: false,
    addedAt: "2026-11-20",
    sourceUrl: null
  },
  {
    id: "alb-acoustic-geometry",
    providerId: "placeholder",
    title: "Acoustic Geometry",
    artist: "K. Lindholm",
    artistId: "art-k-lindholm",
    artworkUrl: ART.silver,
    releaseYear: 2026,
    genre: "Electronic",
    description: "Crisp minimalist percussion studies inspired by brushed steel acoustics.",
    trackCount: 2,
    isFeatured: false,
    isNewRelease: false,
    addedAt: "2026-11-15",
    sourceUrl: null
  },
  {
    id: "alb-late-hall-sessions",
    providerId: "placeholder",
    title: "Late Hall Sessions",
    artist: "Archival Strings",
    artistId: "art-archival-strings",
    artworkUrl: ART.nocturne,
    releaseYear: 2025,
    genre: "Modern Classical",
    description: "Minimalist string quartets recorded at midnight in an empty brutalist conservatory.",
    trackCount: 2,
    isFeatured: false,
    isNewRelease: false,
    addedAt: "2026-11-12",
    sourceUrl: null
  },
  {
    id: "alb-refraction-field",
    providerId: "placeholder",
    title: "Refraction Field",
    artist: "Vespera Trio",
    artistId: "art-vespera-trio",
    artworkUrl: ART.frequencies,
    releaseYear: 2026,
    genre: "Ambient",
    description: "Quiet acoustic minimalism hovering between silence and warm felt piano.",
    trackCount: 2,
    isFeatured: false,
    isNewRelease: true,
    addedAt: "2026-12-06",
    sourceUrl: null
  },
  {
    id: "sng-afterglow-signal",
    providerId: "placeholder",
    title: "Afterglow Signal",
    artist: "Soren Vale",
    artistId: "art-soren-vale",
    artworkUrl: ART.prism,
    releaseYear: 2026,
    genre: "Electronic",
    description: "Standalone single exploring hushed breakbeats and shimmering pads.",
    trackCount: 1,
    isSingle: true,
    isNewRelease: true,
    addedAt: "2026-12-12",
    sourceUrl: null
  },
  {
    id: "sng-midnight-ferry",
    providerId: "placeholder",
    title: "Midnight Ferry",
    artist: "Mira Chen",
    artistId: "art-mira-chen",
    artworkUrl: ART.tides,
    releaseYear: 2026,
    genre: "Lo-Fi & Chill",
    description: "Late-night lo-fi single featuring soft harbor ambience and warm tape wobble.",
    trackCount: 1,
    isSingle: true,
    isNewRelease: true,
    addedAt: "2026-12-11",
    sourceUrl: null
  }
];
var MOCK_TRACKS = [
  // Violet Horizon — Soren Vale
  {
    id: "trk-01",
    providerId: "placeholder",
    title: "Dusk Over Basalt",
    artist: "Soren Vale",
    artistId: "art-soren-vale",
    album: "Violet Horizon",
    albumId: "alb-violet-horizon",
    artworkUrl: ART.horizon,
    durationSec: 248,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 184200,
    addedAt: "2026-12-10"
  },
  {
    id: "trk-02",
    providerId: "placeholder",
    title: "Ultraviolet Coastline",
    artist: "Soren Vale",
    artistId: "art-soren-vale",
    album: "Violet Horizon",
    albumId: "alb-violet-horizon",
    artworkUrl: ART.horizon,
    durationSec: 221,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 142900,
    addedAt: "2026-12-10"
  },
  {
    id: "trk-03",
    providerId: "placeholder",
    title: "Polaris Fade",
    artist: "Soren Vale",
    artistId: "art-soren-vale",
    album: "Violet Horizon",
    albumId: "alb-violet-horizon",
    artworkUrl: ART.horizon,
    durationSec: 263,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 98400,
    addedAt: "2026-12-10"
  },
  // Velvet Nocturne — Miles Harbor Quartet
  {
    id: "trk-04",
    providerId: "placeholder",
    title: "Blue Brass at 2AM",
    artist: "Miles Harbor Quartet",
    artistId: "art-miles-harbor",
    album: "Velvet Nocturne",
    albumId: "alb-velvet-nocturne",
    artworkUrl: ART.velvet,
    durationSec: 294,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Late Night Jazz",
    releaseYear: 2026,
    plays: 231500,
    addedAt: "2026-12-08"
  },
  {
    id: "trk-05",
    providerId: "placeholder",
    title: "Amber Smoke Waltz",
    artist: "Miles Harbor Quartet",
    artistId: "art-miles-harbor",
    album: "Velvet Nocturne",
    albumId: "alb-velvet-nocturne",
    artworkUrl: ART.velvet,
    durationSec: 256,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Late Night Jazz",
    releaseYear: 2026,
    plays: 167800,
    addedAt: "2026-12-08"
  },
  {
    id: "trk-06",
    providerId: "placeholder",
    title: "Last Train Downtown",
    artist: "Miles Harbor Quartet",
    artistId: "art-miles-harbor",
    album: "Velvet Nocturne",
    albumId: "alb-velvet-nocturne",
    artworkUrl: ART.velvet,
    durationSec: 312,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Late Night Jazz",
    releaseYear: 2026,
    plays: 118300,
    addedAt: "2026-12-08"
  },
  // Kinetic Pulse — Nyx Circuit
  {
    id: "trk-07",
    providerId: "placeholder",
    title: "Carbon Ribbon",
    artist: "Nyx Circuit",
    artistId: "art-nyx-circuit",
    album: "Kinetic Pulse",
    albumId: "alb-kinetic-pulse",
    artworkUrl: ART.kinetic,
    durationSec: 214,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Synth & Pulse",
    releaseYear: 2026,
    plays: 274100,
    addedAt: "2026-12-04"
  },
  {
    id: "trk-08",
    providerId: "placeholder",
    title: "Neon Telemetry",
    artist: "Nyx Circuit",
    artistId: "art-nyx-circuit",
    album: "Kinetic Pulse",
    albumId: "alb-kinetic-pulse",
    artworkUrl: ART.kinetic,
    durationSec: 205,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Synth & Pulse",
    releaseYear: 2026,
    plays: 193600,
    addedAt: "2026-12-04"
  },
  {
    id: "trk-09",
    providerId: "placeholder",
    title: "Voltage Corridor",
    artist: "Nyx Circuit",
    artistId: "art-nyx-circuit",
    album: "Kinetic Pulse",
    albumId: "alb-kinetic-pulse",
    artworkUrl: ART.kinetic,
    durationSec: 238,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Synth & Pulse",
    releaseYear: 2026,
    plays: 149e3,
    addedAt: "2026-12-04"
  },
  // Analog Rain — Mira Chen
  {
    id: "trk-10",
    providerId: "placeholder",
    title: "Windowpane Echo",
    artist: "Mira Chen",
    artistId: "art-mira-chen",
    album: "Analog Rain",
    albumId: "alb-analog-rain",
    artworkUrl: ART.rain,
    durationSec: 174,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Lo-Fi & Chill",
    releaseYear: 2025,
    plays: 342500,
    addedAt: "2026-11-28"
  },
  {
    id: "trk-11",
    providerId: "placeholder",
    title: "Warm Cassette Tea",
    artist: "Mira Chen",
    artistId: "art-mira-chen",
    album: "Analog Rain",
    albumId: "alb-analog-rain",
    artworkUrl: ART.rain,
    durationSec: 162,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Lo-Fi & Chill",
    releaseYear: 2025,
    plays: 256900,
    addedAt: "2026-11-28"
  },
  {
    id: "trk-12",
    providerId: "placeholder",
    title: "Taipei Streetlight",
    artist: "Mira Chen",
    artistId: "art-mira-chen",
    album: "Analog Rain",
    albumId: "alb-analog-rain",
    artworkUrl: ART.rain,
    durationSec: 189,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Lo-Fi & Chill",
    releaseYear: 2025,
    plays: 211400,
    addedAt: "2026-11-28"
  },
  // Obsidian Studies Vol. I — Monolith Ensemble
  {
    id: "trk-13",
    providerId: "placeholder",
    title: "Basalt Resonance",
    artist: "Monolith Ensemble",
    artistId: "art-monolith",
    album: "Obsidian Studies Vol. I",
    albumId: "alb-obsidian-studies",
    artworkUrl: ART.monolith,
    durationSec: 234,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Ambient",
    releaseYear: 2026,
    plays: 164e3,
    addedAt: "2026-12-02"
  },
  {
    id: "trk-14",
    providerId: "placeholder",
    title: "Subterranean Mist",
    artist: "Monolith Ensemble",
    artistId: "art-monolith",
    album: "Obsidian Studies Vol. I",
    albumId: "alb-obsidian-studies",
    artworkUrl: ART.monolith,
    durationSec: 286,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Ambient",
    releaseYear: 2026,
    plays: 112700,
    addedAt: "2026-12-02"
  },
  // Prism Drift — Prism Collective
  {
    id: "trk-15",
    providerId: "placeholder",
    title: "Spectral Glass",
    artist: "Prism Collective",
    artistId: "art-prism-collective",
    album: "Prism Drift",
    albumId: "alb-prism-drift",
    artworkUrl: ART.prism,
    durationSec: 227,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 158400,
    addedAt: "2026-11-30"
  },
  {
    id: "trk-16",
    providerId: "placeholder",
    title: "Refracted Motion",
    artist: "Prism Collective",
    artistId: "art-prism-collective",
    album: "Prism Drift",
    albumId: "alb-prism-drift",
    artworkUrl: ART.prism,
    durationSec: 209,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 121900,
    addedAt: "2026-11-30"
  },
  // Lunar Tides — Salt & Glass
  {
    id: "trk-17",
    providerId: "placeholder",
    title: "Silver Surf",
    artist: "Salt & Glass",
    artistId: "art-salt-and-glass",
    album: "Lunar Tides",
    albumId: "alb-lunar-tides",
    artworkUrl: ART.tides,
    durationSec: 267,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Indie & Post-Rock",
    releaseYear: 2025,
    plays: 194300,
    addedAt: "2026-11-20"
  },
  {
    id: "trk-18",
    providerId: "placeholder",
    title: "Breakwater Hymn",
    artist: "Salt & Glass",
    artistId: "art-salt-and-glass",
    album: "Lunar Tides",
    albumId: "alb-lunar-tides",
    artworkUrl: ART.tides,
    durationSec: 304,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Indie & Post-Rock",
    releaseYear: 2025,
    plays: 147200,
    addedAt: "2026-11-20"
  },
  // Acoustic Geometry — K. Lindholm
  {
    id: "trk-19",
    providerId: "placeholder",
    title: "Brushed Silver Harmonics",
    artist: "K. Lindholm",
    artistId: "art-k-lindholm",
    album: "Acoustic Geometry",
    albumId: "alb-acoustic-geometry",
    artworkUrl: ART.silver,
    durationSec: 198,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 138600,
    addedAt: "2026-11-15"
  },
  {
    id: "trk-20",
    providerId: "placeholder",
    title: "Concentric Pulse",
    artist: "K. Lindholm",
    artistId: "art-k-lindholm",
    album: "Acoustic Geometry",
    albumId: "alb-acoustic-geometry",
    artworkUrl: ART.silver,
    durationSec: 217,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 109500,
    addedAt: "2026-11-15"
  },
  // Late Hall Sessions — Archival Strings
  {
    id: "trk-21",
    providerId: "placeholder",
    title: "Concrete Vault Nocturne",
    artist: "Archival Strings",
    artistId: "art-archival-strings",
    album: "Late Hall Sessions",
    albumId: "alb-late-hall-sessions",
    artworkUrl: ART.nocturne,
    durationSec: 276,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Modern Classical",
    releaseYear: 2025,
    plays: 132100,
    addedAt: "2026-11-12"
  },
  {
    id: "trk-22",
    providerId: "placeholder",
    title: "Skylight Elegy",
    artist: "Archival Strings",
    artistId: "art-archival-strings",
    album: "Late Hall Sessions",
    albumId: "alb-late-hall-sessions",
    artworkUrl: ART.nocturne,
    durationSec: 244,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Modern Classical",
    releaseYear: 2025,
    plays: 94800,
    addedAt: "2026-11-12"
  },
  // Refraction Field — Vespera Trio
  {
    id: "trk-23",
    providerId: "placeholder",
    title: "Still Frequencies",
    artist: "Vespera Trio",
    artistId: "art-vespera-trio",
    album: "Refraction Field",
    albumId: "alb-refraction-field",
    artworkUrl: ART.frequencies,
    durationSec: 215,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Ambient",
    releaseYear: 2026,
    plays: 126400,
    addedAt: "2026-12-06"
  },
  {
    id: "trk-24",
    providerId: "placeholder",
    title: "Glass Caustics",
    artist: "Vespera Trio",
    artistId: "art-vespera-trio",
    album: "Refraction Field",
    albumId: "alb-refraction-field",
    artworkUrl: ART.frequencies,
    durationSec: 239,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Ambient",
    releaseYear: 2026,
    plays: 88200,
    addedAt: "2026-12-06"
  },
  // Singles
  {
    id: "trk-25",
    providerId: "placeholder",
    title: "Afterglow Signal",
    artist: "Soren Vale",
    artistId: "art-soren-vale",
    album: "Afterglow Signal",
    albumId: "sng-afterglow-signal",
    artworkUrl: ART.prism,
    durationSec: 203,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Electronic",
    releaseYear: 2026,
    plays: 171300,
    addedAt: "2026-12-12",
    isSingle: true
  },
  {
    id: "trk-26",
    providerId: "placeholder",
    title: "Midnight Ferry",
    artist: "Mira Chen",
    artistId: "art-mira-chen",
    album: "Midnight Ferry",
    albumId: "sng-midnight-ferry",
    artworkUrl: ART.tides,
    durationSec: 168,
    playbackMethod: "placeholder",
    sourceUrl: null,
    availabilityStatus: "placeholder",
    genre: "Lo-Fi & Chill",
    releaseYear: 2026,
    plays: 205900,
    addedAt: "2026-12-11",
    isSingle: true
  }
];
var CURATED_PLAYLISTS = [
  {
    id: "pl-midnight-violet",
    name: "Midnight Violet",
    description: "Widescreen twilight electronics, dark synth grooves, and crisp nocturnal beats.",
    ownerMode: "curated",
    curatorName: "Unified Editorial",
    artworkUrl: ART.horizon,
    trackIds: ["trk-01", "trk-07", "trk-15", "trk-02", "trk-08", "trk-25"],
    createdAt: "2026-11-01",
    updatedAt: "2026-12-12"
  },
  {
    id: "pl-deep-focus-obsidian",
    name: "Deep Focus Architecture",
    description: "Minimalist ambient textures and resonant modern strings built for uninterrupted work.",
    ownerMode: "curated",
    curatorName: "Unified Editorial",
    artworkUrl: ART.monolith,
    trackIds: ["trk-13", "trk-23", "trk-21", "trk-14", "trk-24", "trk-22"],
    createdAt: "2026-11-05",
    updatedAt: "2026-12-10"
  },
  {
    id: "pl-rainy-lofi-jazz",
    name: "After-Hours Jazz & Lo-Fi",
    description: "Warm tenor brass, rainy Rhodes chords, and mellow analog grooves.",
    ownerMode: "curated",
    curatorName: "Unified Editorial",
    artworkUrl: ART.velvet,
    trackIds: ["trk-04", "trk-10", "trk-05", "trk-11", "trk-26", "trk-06"],
    createdAt: "2026-11-10",
    updatedAt: "2026-12-11"
  },
  {
    id: "pl-kinetic-drive",
    name: "Kinetic Night Drive",
    description: "High-contrast synthwave, rolling basslines, and coastal post-rock builds.",
    ownerMode: "curated",
    curatorName: "Unified Editorial",
    artworkUrl: ART.kinetic,
    trackIds: ["trk-07", "trk-17", "trk-09", "trk-19", "trk-18", "trk-20"],
    createdAt: "2026-11-18",
    updatedAt: "2026-12-09"
  },
  {
    id: "pl-new-discoveries",
    name: "Fresh Independent Arrivals",
    description: "The latest demo selections across electronic, jazz, lo-fi, and ambient scenes.",
    ownerMode: "curated",
    curatorName: "Unified Editorial",
    artworkUrl: ART.prism,
    trackIds: ["trk-25", "trk-26", "trk-01", "trk-04", "trk-15", "trk-23"],
    createdAt: "2026-12-01",
    updatedAt: "2026-12-13"
  }
];
function getTrackById(trackId) {
  return MOCK_TRACKS.find((t) => t.id === trackId);
}
function getAlbumById(albumId) {
  return MOCK_ALBUMS.find((a) => a.id === albumId);
}
function getArtistById(artistId) {
  return MOCK_ARTISTS.find((a) => a.id === artistId);
}
function getTracksByAlbum(albumId) {
  return MOCK_TRACKS.filter((t) => t.albumId === albumId);
}
function getAlbumsByArtist(artistId) {
  return MOCK_ALBUMS.filter((a) => a.artistId === artistId);
}

// src/services/music/providers/mock/MockProvider.ts
function paginate(items, page, limit) {
  const start = (page - 1) * limit;
  const slice = items.slice(start, start + limit);
  return {
    slice,
    total: items.length,
    hasMore: start + limit < items.length
  };
}
var MockProvider = class {
  constructor(options = {}) {
    this.id = "mock";
    this.enabled = options.enabled ?? true;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: true,
      getTrack: true,
      getAlbum: true,
      getArtist: true,
      pagination: true,
      directAudioMetadata: false,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    return {
      id: this.id,
      displayName: "Local Mock Catalog",
      description: "Built-in Phase 2 demo dataset for offline development and fallback discovery.",
      officialDocsUrl: null,
      integrationStatus: "fully-operational",
      lifecycleStatus: "operational",
      licensingSummary: "Built-in local demonstration metadata (no external audio streaming).",
      attributionPolicy: "Clearly tagged as Local Mock in all search results.",
      rateLimitSummary: "Local in-memory dataset (no network calls).",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      limitations: [
        "Contains local demonstration metadata only \u2014 clearly marked as Mock in all search results.",
        "Uses simulated timer playback for offline UI previews."
      ],
      isMock: true,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const q = params.query.trim().toLowerCase();
    const matched = MOCK_TRACKS.filter(
      (t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q) || t.album.toLowerCase().includes(q) || t.genre.toLowerCase().includes(q)
    );
    const { slice, total, hasMore } = paginate(matched, params.page, params.limit);
    return {
      supported: true,
      items: slice.map((track) => this.mapTrack(track)),
      total,
      hasMore
    };
  }
  async searchAlbums(params) {
    const q = params.query.trim().toLowerCase();
    const matched = MOCK_ALBUMS.filter(
      (a) => a.title.toLowerCase().includes(q) || a.artist.toLowerCase().includes(q) || a.genre.toLowerCase().includes(q)
    );
    const { slice, total, hasMore } = paginate(matched, params.page, params.limit);
    return {
      supported: true,
      items: slice.map((album) => this.mapAlbum(album, false)),
      total,
      hasMore
    };
  }
  async searchArtists(params) {
    const q = params.query.trim().toLowerCase();
    const matched = MOCK_ARTISTS.filter(
      (a) => a.name.toLowerCase().includes(q) || a.genre.toLowerCase().includes(q) || a.bio.toLowerCase().includes(q)
    );
    const { slice, total, hasMore } = paginate(matched, params.page, params.limit);
    return {
      supported: true,
      items: slice.map((artist) => this.mapArtist(artist, false)),
      total,
      hasMore
    };
  }
  async getTrack(providerTrackId) {
    const found = getTrackById(providerTrackId);
    return { supported: true, item: found ? this.mapTrack(found) : null };
  }
  async getAlbum(providerAlbumId) {
    const found = getAlbumById(providerAlbumId);
    return { supported: true, item: found ? this.mapAlbum(found, true) : null };
  }
  async getArtist(providerArtistId) {
    const found = getArtistById(providerArtistId);
    return { supported: true, item: found ? this.mapArtist(found, true) : null };
  }
  mapTrack(track) {
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: track.id,
      title: track.title,
      artist: track.artist,
      artistId: track.artistId,
      album: track.album,
      albumId: track.albumId,
      artworkUrl: track.artworkUrl,
      duration: track.durationSec,
      releaseDate: `${track.releaseYear}-01-01`,
      genre: track.genre,
      sourceUrl: null,
      playbackType: "mock-demo",
      availability: "mock",
      explicit: false,
      metadata: {
        isMock: true,
        localTrackId: track.id,
        localAlbumId: track.albumId,
        localArtistId: track.artistId,
        plays: track.plays,
        addedAt: track.addedAt
      }
    });
  }
  mapAlbum(album, includeTracks) {
    const tracks = includeTracks ? getTracksByAlbum(album.id).map((t) => this.mapTrack(t)) : [];
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: album.id,
      title: album.title,
      artist: album.artist,
      artistId: album.artistId,
      artworkUrl: album.artworkUrl,
      releaseDate: `${album.releaseYear}-01-01`,
      trackCount: album.trackCount,
      tracks,
      sourceUrl: null,
      metadata: {
        isMock: true,
        localAlbumId: album.id,
        localArtistId: album.artistId,
        genre: album.genre,
        description: album.description,
        isSingle: Boolean(album.isSingle)
      }
    });
  }
  mapArtist(artist, includeAlbums) {
    const albums = includeAlbums ? getAlbumsByArtist(artist.id).map((a) => this.mapAlbum(a, false)) : [];
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: artist.id,
      name: artist.name,
      artworkUrl: artist.artworkUrl,
      biography: artist.bio,
      genres: [artist.genre],
      albums,
      sourceUrl: null,
      metadata: {
        isMock: true,
        localArtistId: artist.id,
        monthlyListeners: artist.monthlyListeners
      }
    });
  }
};

// src/services/music/providers/openverse/OpenverseProvider.ts
var OPENVERSE_API_BASE = "https://api.openverse.org/v1";
var OPENVERSE_TOKEN_URL = `${OPENVERSE_API_BASE}/auth_tokens/token/`;
var OpenverseProvider = class {
  constructor(options = {}) {
    this.id = "openverse";
    this.tokenCache = null;
    this.clientId = options.clientId?.trim() || void 0;
    this.clientSecret = options.clientSecret?.trim() || void 0;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: true,
      getAlbum: false,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    const hasOAuth = Boolean(this.clientId && this.clientSecret);
    return {
      id: this.id,
      displayName: "Openverse Audio",
      description: "Open-licensed Creative Commons & Public Domain music catalog powered by the official Openverse API v1.",
      officialDocsUrl: "https://api.openverse.org/v1/",
      integrationStatus: "configured-and-tested",
      lifecycleStatus: "configured",
      licensingSummary: "Every result includes explicit Creative Commons (CC BY, CC BY-SA, etc.) or CC0 / Public Domain licensing and attribution text.",
      attributionPolicy: "Preserves and displays Openverse-provided attribution text, creator credit, and license URL.",
      rateLimitSummary: hasOAuth ? "Authenticated OAuth client active (higher Openverse rate quota)." : "Anonymous read-only access (~20 req/min, 200 req/day, max page_size 20). Optional OAuth keys increase limits.",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ["OPENVERSE_CLIENT_ID", "OPENVERSE_CLIENT_SECRET"],
      limitations: [
        "Anonymous searches are limited to 20 results per page and 200 requests/day; optional Openverse OAuth credentials unlock higher quotas.",
        "Openverse indexes audio works rather than standalone artist or album catalogs (searchAlbums/searchArtists return unsupported).",
        "Audio files are hosted by upstream open sources (Jamendo, Wikimedia, Freesound, etc.); direct playback is validated against approved audio hosts."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const safePageSize = Math.min(Math.max(1, params.limit), 20);
    const data = await this.request(
      "/audio/",
      {
        q: params.query,
        category: "music",
        page: String(params.page),
        page_size: String(safePageSize)
      },
      params.signal
    );
    const rawResults = Array.isArray(data.results) ? data.results : [];
    const items = rawResults.filter((raw) => Boolean(raw?.id)).map((raw) => this.mapAudioToTrack(raw));
    const pageCount = data.page_count ?? 0;
    return {
      supported: true,
      items,
      total: data.result_count ?? items.length,
      hasMore: pageCount > 0 ? params.page < pageCount : items.length === safePageSize
    };
  }
  async searchAlbums() {
    return unsupportedListResult(
      "Openverse indexes individual Creative Commons audio tracks rather than structured albums."
    );
  }
  async searchArtists() {
    return unsupportedListResult(
      "Openverse does not provide a standalone artist directory endpoint."
    );
  }
  async getTrack(providerTrackId, signal) {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };
    const data = await this.request(
      `/audio/${encodeURIComponent(cleanId)}/`,
      {},
      signal
    );
    if (!data?.id) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapAudioToTrack(data) };
  }
  async getAlbum() {
    return unsupportedSingleResult(
      "Openverse does not expose a standalone album endpoint."
    );
  }
  async getArtist() {
    return unsupportedSingleResult(
      "Openverse does not expose a standalone artist endpoint."
    );
  }
  async getOptionalBearerToken(signal) {
    if (!this.clientId || !this.clientSecret) {
      return null;
    }
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAtMs) {
      return this.tokenCache.accessToken;
    }
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.clientId,
      client_secret: this.clientSecret
    });
    const response = await this.fetchFn(OPENVERSE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": "MelodyX/1.0 (Open Audio Discovery)"
      },
      body: body.toString(),
      signal
    });
    if (!response.ok) {
      return null;
    }
    const tokenData = await response.json();
    if (!tokenData?.access_token) {
      return null;
    }
    const ttlSec = Math.max(60, (tokenData.expires_in ?? 3600) - 60);
    this.tokenCache = {
      accessToken: tokenData.access_token,
      expiresAtMs: Date.now() + ttlSec * 1e3
    };
    return this.tokenCache.accessToken;
  }
  async request(path, queryParams, signal) {
    const url = new URL(`${OPENVERSE_API_BASE}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const headers = {
      Accept: "application/json",
      "User-Agent": "MelodyX/1.0 (Open Audio Discovery)"
    };
    const bearer = await this.getOptionalBearerToken(signal);
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers,
      signal
    });
    if (response.status === 401 && bearer) {
      this.tokenCache = null;
    }
    if (!response.ok) {
      const classified = classifyHttpStatus(
        response.status,
        this.id,
        "Openverse Audio",
        response.headers.get("Retry-After")
      );
      if (response.status === 429 && !bearer) {
        throw new MusicEngineError({
          code: classified.code,
          message: classified.message,
          providerId: this.id,
          retryable: true,
          httpStatus: 429,
          retryAfterSec: Math.max(classified.retryAfterSec ?? 0, 180)
        });
      }
      throw classified;
    }
    const payload = await response.json();
    if (!payload || typeof payload !== "object") {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Openverse returned an unreadable response payload.",
        providerId: this.id
      });
    }
    return payload;
  }
  mapAudioToTrack(raw) {
    const title = cleanText(raw.title, "Untitled Openverse Audio");
    const artist = cleanText(raw.creator, "Openverse Creator");
    const durationSec = typeof raw.duration === "number" && Number.isFinite(raw.duration) && raw.duration > 0 ? Math.max(1, Math.round(raw.duration / 1e3)) : null;
    const directAudioUrl = raw.url?.trim() || null;
    const sourceUrl = raw.foreign_landing_url?.trim() || directAudioUrl;
    const playbackPermission = directAudioUrl ? "direct-stream-allowed" : sourceUrl ? "external-link-only" : "unavailable";
    const rights = parseCreativeCommonsOrPdRights({
      licenseUrl: raw.license_url,
      licenseCode: raw.license,
      licenseVersion: raw.license_version,
      creator: artist,
      title,
      attributionText: raw.attribution,
      playbackPermission,
      verificationStatus: "verified"
    }) ?? buildUnknownRights({
      playbackPermission,
      attributionText: raw.attribution ?? `"${title}" by ${artist}`,
      licenseUrl: raw.license_url
    });
    const primaryGenre = raw.genres?.[0] ?? raw.tags?.find((t) => Boolean(t?.name))?.name ?? raw.category ?? null;
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: raw.id,
      title,
      artist,
      artistId: null,
      album: raw.audio_set?.title ? cleanText(raw.audio_set.title) : null,
      albumId: null,
      artworkUrl: raw.thumbnail ?? raw.audio_set?.thumbnail ?? null,
      duration: durationSec,
      releaseDate: null,
      genre: primaryGenre ? cleanText(primaryGenre) : null,
      sourceUrl,
      playbackType: directAudioUrl ? "direct-audio" : "external-link",
      availability: directAudioUrl || sourceUrl ? "available" : "unavailable",
      explicit: false,
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        upstreamSource: raw.source ?? raw.provider ?? null,
        filetype: raw.filetype ?? null,
        license: raw.license ?? null,
        licenseVersion: raw.license_version ?? null,
        licenseUrl: raw.license_url ?? null,
        attribution: raw.attribution ?? null,
        creatorUrl: raw.creator_url ?? null
      }
    });
  }
};

// src/services/music/providers/radiobrowser/RadioBrowserProvider.ts
var RADIO_BROWSER_API_BASE = "https://de1.api.radio-browser.info/json";
function pickPrimaryTagGenre(tags) {
  if (!tags) return "Live Radio";
  const parts = tags.split(",").map((t) => t.trim()).filter((t) => t.length > 1 && t.length <= 28);
  if (parts.length === 0) return "Live Radio";
  const first = parts[0];
  return first.charAt(0).toUpperCase() + first.slice(1);
}
var RadioBrowserProvider = class {
  constructor(options = {}) {
    this.id = "radiobrowser";
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: true,
      getAlbum: false,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    return {
      id: this.id,
      displayName: "Radio Browser",
      description: "Community-maintained global directory of free live internet radio stations via the public Radio Browser API (no API key required).",
      officialDocsUrl: "https://de1.api.radio-browser.info/",
      integrationStatus: "configured-and-tested",
      lifecycleStatus: "configured",
      licensingSummary: "Public live broadcast streams submitted by community contributors; filtered to secure HTTPS stations only.",
      attributionPolicy: "Credits station name, genre tags, and official station homepage link.",
      rateLimitSummary: "Public community REST API; fair-use caching and request caps apply.",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: [],
      limitations: [
        "Only live HTTPS radio streams are surfaced to guarantee browser and Android mixed-content safety.",
        "Live radio streams are continuous broadcasts without fixed track durations or offline downloading."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const offset = (params.page - 1) * params.limit;
    const trimmed = params.query.trim();
    const fetchLimit = String(Math.min(Math.max(params.limit * 2, 10), 40));
    const namePromise = this.requestStations(
      "/stations/search",
      {
        name: trimmed,
        hidebroken: "true",
        order: "clickcount",
        reverse: "true",
        limit: fetchLimit,
        offset: String(offset)
      },
      params.signal
    );
    const shouldAlsoQueryTag = trimmed.length >= 2 && trimmed.length <= 24 && !trimmed.includes(" ");
    const tagPromise = shouldAlsoQueryTag ? this.requestStations(
      "/stations/search",
      {
        tag: trimmed.toLowerCase(),
        hidebroken: "true",
        order: "clickcount",
        reverse: "true",
        limit: String(Math.min(params.limit, 15)),
        offset: String(offset)
      },
      params.signal
    ) : Promise.resolve([]);
    const [nameSettled, tagSettled] = await Promise.allSettled([namePromise, tagPromise]);
    if (nameSettled.status === "rejected" && (!shouldAlsoQueryTag || tagSettled.status === "rejected")) {
      throw nameSettled.reason;
    }
    const byName = nameSettled.status === "fulfilled" ? nameSettled.value : [];
    const byTag = tagSettled.status === "fulfilled" ? tagSettled.value : [];
    const seen = /* @__PURE__ */ new Set();
    const combined = [];
    for (const station of [...byName, ...byTag]) {
      const uuid = station?.stationuuid?.trim();
      if (!uuid || seen.has(uuid)) continue;
      seen.add(uuid);
      combined.push(station);
    }
    const mapped = combined.filter((station) => {
      if (station.lastcheckok === 0) return false;
      const safeUrl = validateSafePublicHttpsAudioUrl(station.url_resolved || station.url);
      return Boolean(safeUrl);
    }).slice(0, params.limit).map((station) => this.mapStationToTrack(station));
    return {
      supported: true,
      items: mapped,
      hasMore: byName.length >= Number(fetchLimit)
    };
  }
  async searchAlbums() {
    return unsupportedListResult("Radio Browser indexes live stations rather than albums.");
  }
  async searchArtists() {
    return unsupportedListResult("Radio Browser indexes live stations rather than artists.");
  }
  async getTrack(providerTrackId, signal) {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };
    const stations = await this.requestStations(
      "/stations/byuuid",
      { uuids: cleanId },
      signal
    );
    const first = stations[0];
    if (!first?.stationuuid) {
      return { supported: true, item: null };
    }
    const safeUrl = validateSafePublicHttpsAudioUrl(first.url_resolved || first.url);
    if (!safeUrl) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapStationToTrack(first) };
  }
  async getAlbum() {
    return unsupportedSingleResult("Radio Browser does not expose album endpoints.");
  }
  async getArtist() {
    return unsupportedSingleResult("Radio Browser does not expose artist endpoints.");
  }
  async requestStations(path, queryParams, signal) {
    const url = new URL(`${RADIO_BROWSER_API_BASE}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "UnifiedMusic/1.1 (Live Radio Discovery)"
      },
      signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "Radio Browser",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!Array.isArray(payload)) {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Radio Browser returned an unexpected response payload.",
        providerId: this.id
      });
    }
    return payload;
  }
  mapStationToTrack(station) {
    const uuid = String(station.stationuuid ?? "");
    const title = cleanText(station.name, "Live Radio Station");
    const countryLabel = station.countrycode?.trim() || station.country?.trim() || "Global";
    const genre = pickPrimaryTagGenre(station.tags);
    const streamUrl = validateSafePublicHttpsAudioUrl(station.url_resolved || station.url);
    const sourceUrl = sanitizeExternalUrl(station.homepage) ?? streamUrl;
    const artistSubtitle = `${genre} \xB7 ${countryLabel} Live Radio`;
    const rights = buildProviderRestrictedRights({
      providerName: "Radio Browser",
      playbackPermission: streamUrl ? "direct-stream-allowed" : "external-link-only",
      licenseName: "Live Internet Radio Broadcast (Streaming Only)",
      licenseUrl: sourceUrl,
      attributionText: title,
      notice: "Live community radio stream; offline caching is disabled."
    });
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: uuid,
      title,
      artist: artistSubtitle,
      artistId: null,
      album: "Live Radio Broadcast",
      albumId: null,
      artworkUrl: sanitizeExternalUrl(station.favicon),
      duration: null,
      releaseDate: null,
      genre,
      sourceUrl,
      playbackType: streamUrl ? "direct-audio" : "external-link",
      availability: streamUrl ? "available" : "unavailable",
      explicit: false,
      rights,
      metadata: {
        directAudioUrl: streamUrl,
        audioStreamUrl: streamUrl,
        isLiveStream: true,
        codec: station.codec ?? null,
        bitrate: station.bitrate ?? null,
        countryCode: station.countrycode ?? null,
        clickCount: station.clickcount ?? 0
      }
    });
  }
};

// src/services/music/providers/spotify/SpotifyProvider.ts
var SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
var SPOTIFY_API_BASE = "https://api.spotify.com/v1";
function encodeBasicCredentials(clientId, clientSecret) {
  const raw = `${clientId}:${clientSecret}`;
  if (typeof Buffer !== "undefined") {
    return Buffer.from(raw, "utf8").toString("base64");
  }
  return btoa(raw);
}
function pickBestSpotifyImage(images) {
  if (!Array.isArray(images) || images.length === 0) return null;
  const sorted = [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  for (const img of sorted) {
    const safe = sanitizeSafeImageUrl(img?.url);
    if (safe) return safe;
  }
  return null;
}
function joinArtistNames(artists, fallback = "Spotify Artist") {
  if (!Array.isArray(artists) || artists.length === 0) return fallback;
  const names = artists.map((a) => a?.name?.trim()).filter(Boolean);
  return names.length > 0 ? cleanText(names.join(", "), fallback) : fallback;
}
var SpotifyProvider = class {
  constructor(options = {}) {
    this.id = "spotify";
    this.tokenCache = null;
    this.clientId = options.clientId?.trim() || void 0;
    this.clientSecret = options.clientSecret?.trim() || void 0;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  isConfigured() {
    return Boolean(this.clientId && this.clientSecret);
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: true,
      searchArtists: true,
      getTrack: true,
      getAlbum: true,
      getArtist: true,
      pagination: true,
      directAudioMetadata: false,
      officialEmbed: true
    };
  }
  getProviderInfo() {
    const configured = this.isConfigured();
    return {
      id: this.id,
      displayName: "Spotify",
      description: "Official Spotify Web API catalog IDs, ISRCs, audio features, user playlists, and Spotify Web Playback SDK / official embeds.",
      officialDocsUrl: "https://developer.spotify.com/documentation/web-api",
      integrationStatus: configured ? "configured-and-tested" : "implemented-not-configured",
      lifecycleStatus: configured ? "configured" : "requires-credentials",
      licensingSummary: "Official Spotify Web API metadata, audio features, playlists, and Web Playback SDK / embed playback only. 30-second preview clips and stream ripping are never used.",
      attributionPolicy: "Displays canonical Spotify Track ID, URI, ISRC, artist credits, and official Spotify links.",
      rateLimitSummary: "Uses Spotify OAuth 2.0 Client Credentials (catalog/public playlists) and User Authorization Code OAuth (Web Playback SDK & private playlists).",
      enabled: this.enabled,
      configured,
      requiresCredentials: true,
      requiredEnvVars: ["SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"],
      limitations: [
        "Requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET on the server.",
        "Interactive full-track Web Playback SDK requires a connected Spotify Premium account; non-Premium / guest sessions use official Spotify Embeds or non-YouTube/YouTube full-length resolution.",
        "Spotify may restrict /audio-features on newly registered Developer apps depending on Spotify quota policies."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest(
      "/search",
      {
        q: params.query,
        type: "track",
        limit: String(Math.min(params.limit, 50)),
        offset: String(offset)
      },
      { signal: params.signal }
    );
    const items = (raw.tracks?.items ?? []).filter((item) => isValidSpotifyBase62Id(item?.id)).map((item) => this.mapTrack(item));
    return {
      supported: true,
      items,
      total: raw.tracks?.total,
      hasMore: Boolean(raw.tracks?.next)
    };
  }
  async searchAlbums(params) {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest(
      "/search",
      {
        q: params.query,
        type: "album",
        limit: String(Math.min(params.limit, 50)),
        offset: String(offset)
      },
      { signal: params.signal }
    );
    const items = (raw.albums?.items ?? []).filter((item) => isValidSpotifyBase62Id(item?.id)).map((item) => this.mapAlbum(item));
    return {
      supported: true,
      items,
      total: raw.albums?.total,
      hasMore: Boolean(raw.albums?.next)
    };
  }
  async searchArtists(params) {
    const offset = (params.page - 1) * params.limit;
    const raw = await this.apiRequest(
      "/search",
      {
        q: params.query,
        type: "artist",
        limit: String(Math.min(params.limit, 50)),
        offset: String(offset)
      },
      { signal: params.signal }
    );
    const items = (raw.artists?.items ?? []).filter((item) => isValidSpotifyBase62Id(item?.id)).map((item) => this.mapArtist(item));
    return {
      supported: true,
      items,
      total: raw.artists?.total,
      hasMore: Boolean(raw.artists?.next)
    };
  }
  async getTrack(providerTrackId, signal) {
    const cleanId = providerTrackId.replace(/^spotify:track:/, "").trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return { supported: true, item: null };
    }
    const raw = await this.apiRequest(
      `/tracks/${encodeURIComponent(cleanId)}`,
      {},
      { signal }
    );
    return {
      supported: true,
      item: raw && isValidSpotifyBase62Id(raw.id) ? this.mapTrack(raw) : null
    };
  }
  async getAlbum(providerAlbumId, signal) {
    const cleanId = providerAlbumId.replace(/^spotify:album:/, "").trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return { supported: true, item: null };
    }
    const raw = await this.apiRequest(
      `/albums/${encodeURIComponent(cleanId)}`,
      {},
      { signal }
    );
    return {
      supported: true,
      item: raw && isValidSpotifyBase62Id(raw.id) ? this.mapAlbum(raw) : null
    };
  }
  async getArtist(providerArtistId, signal) {
    const cleanId = providerArtistId.replace(/^spotify:artist:/, "").trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return { supported: true, item: null };
    }
    const raw = await this.apiRequest(
      `/artists/${encodeURIComponent(cleanId)}`,
      {},
      { signal }
    );
    return {
      supported: true,
      item: raw && isValidSpotifyBase62Id(raw.id) ? this.mapArtist(raw) : null
    };
  }
  async getAudioFeatures(trackId, options) {
    const cleanId = trackId.replace(/^spotify:track:/, "").trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      return {
        available: false,
        trackId: cleanId,
        features: null,
        reason: "Invalid Spotify Track ID."
      };
    }
    try {
      const token = options?.accessToken || await this.getClientCredentialsToken(options?.signal);
      const url = `${SPOTIFY_API_BASE}/audio-features/${encodeURIComponent(cleanId)}`;
      const response = await this.fetchFn(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json"
        },
        signal: options?.signal
      });
      if (response.status === 403 || response.status === 404) {
        return {
          available: false,
          trackId: cleanId,
          features: null,
          reason: response.status === 403 ? "Spotify Audio Features access is restricted for this Spotify Developer app quota." : "Audio features are not available for this Spotify track."
        };
      }
      if (response.status === 401 && !options?.accessToken) {
        this.tokenCache = null;
      }
      if (!response.ok) {
        throw classifyHttpStatus(
          response.status,
          this.id,
          "Spotify",
          response.headers.get("Retry-After")
        );
      }
      const raw = await response.json();
      if (!raw || typeof raw !== "object") {
        return {
          available: false,
          trackId: cleanId,
          features: null,
          reason: "Malformed Spotify audio features response."
        };
      }
      return {
        available: true,
        trackId: cleanId,
        features: {
          tempo: typeof raw.tempo === "number" ? Math.round(raw.tempo * 10) / 10 : null,
          energy: typeof raw.energy === "number" ? raw.energy : null,
          danceability: typeof raw.danceability === "number" ? raw.danceability : null,
          valence: typeof raw.valence === "number" ? raw.valence : null,
          acousticness: typeof raw.acousticness === "number" ? raw.acousticness : null,
          instrumentalness: typeof raw.instrumentalness === "number" ? raw.instrumentalness : null,
          liveness: typeof raw.liveness === "number" ? raw.liveness : null,
          speechiness: typeof raw.speechiness === "number" ? raw.speechiness : null,
          loudness: typeof raw.loudness === "number" ? raw.loudness : null,
          key: typeof raw.key === "number" ? raw.key : null,
          mode: typeof raw.mode === "number" ? raw.mode : null,
          timeSignature: typeof raw.time_signature === "number" ? raw.time_signature : null
        }
      };
    } catch (error) {
      if (error instanceof MusicEngineError) throw error;
      return {
        available: false,
        trackId: cleanId,
        features: null,
        reason: "Unable to fetch Spotify audio features right now."
      };
    }
  }
  async getUserPlaylists(accessToken, limit = 50, signal, options) {
    const pageLimit = Math.min(Math.max(limit, 1), 50);
    const maxItems = Math.min(Math.max(options?.maxItems ?? 200, 1), 500);
    const collected = [];
    let currentOffset = Math.max(0, Math.floor(options?.offset ?? 0));
    const fetchAll = options?.fetchAll ?? true;
    while (collected.length < maxItems) {
      const raw = await this.apiRequest(
        "/me/playlists",
        {
          limit: String(pageLimit),
          offset: String(currentOffset)
        },
        { accessToken, signal }
      );
      const pageItems = (raw.items ?? []).filter((item) => isValidSpotifyBase62Id(item?.id)).map((item) => ({
        id: item.id,
        name: cleanText(item.name, "Untitled Spotify Playlist"),
        description: item.description ? cleanText(item.description) : null,
        artworkUrl: pickBestSpotifyImage(item.images),
        ownerName: cleanText(item.owner?.display_name, "Spotify User"),
        trackCount: item.tracks?.total ?? item.items?.total ?? 0,
        isPublic: item.public ?? null,
        uri: item.uri || `spotify:playlist:${item.id}`,
        externalUrl: validateSafeExternalPlaybackUrl(item.external_urls?.spotify)
      }));
      collected.push(...pageItems);
      if (!fetchAll || !raw.next || (raw.items?.length ?? 0) === 0) {
        break;
      }
      currentOffset += raw.items?.length ?? pageLimit;
    }
    return collected.slice(0, maxItems);
  }
  async getPlaylistTracksPage(playlistId, options) {
    const cleanId = playlistId.replace(/^spotify:playlist:/, "").trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      throw new MusicEngineError({
        code: "INVALID_QUERY",
        message: "Invalid Spotify Playlist ID.",
        providerId: this.id
      });
    }
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = Math.min(Math.max(Math.floor(options.limit ?? 100), 1), 100);
    const raw = await this.apiRequest(
      `/playlists/${encodeURIComponent(cleanId)}/tracks`,
      {
        offset: String(offset),
        limit: String(limit),
        additional_types: "track"
      },
      { accessToken: options.accessToken, signal: options.signal }
    );
    const items = [];
    let skippedUnavailableCount = 0;
    for (const entry of raw.items ?? []) {
      const candidate = entry?.track ?? entry?.item;
      if (!candidate || !isValidSpotifyBase62Id(candidate.id)) {
        skippedUnavailableCount += 1;
        continue;
      }
      const mapped = this.mapTrack(candidate);
      items.push({
        id: candidate.id,
        title: mapped.title,
        artist: mapped.artist,
        album: mapped.album,
        durationSec: mapped.duration,
        isrc: mapped.isrc ?? null,
        artworkUrl: mapped.artworkUrl
      });
    }
    const total = typeof raw.total === "number" ? raw.total : offset + items.length;
    const rawCount = (raw.items ?? []).length;
    const hasMore = Boolean(raw.next) && rawCount > 0 && offset + rawCount < total;
    return {
      playlistId: cleanId,
      items,
      offset,
      limit,
      total,
      hasMore,
      nextOffset: hasMore ? offset + rawCount : null,
      skippedUnavailableCount
    };
  }
  async getPlaylist(playlistId, options) {
    const cleanId = playlistId.replace(/^spotify:playlist:/, "").trim();
    if (!isValidSpotifyBase62Id(cleanId)) {
      throw new MusicEngineError({
        code: "INVALID_QUERY",
        message: "Invalid Spotify Playlist ID.",
        providerId: this.id
      });
    }
    const raw = await this.apiRequest(
      `/playlists/${encodeURIComponent(cleanId)}`,
      { additional_types: "track" },
      { accessToken: options?.accessToken, signal: options?.signal }
    );
    if (!raw || !isValidSpotifyBase62Id(raw.id)) {
      return null;
    }
    const rawItems = raw.tracks?.items ?? [];
    const tracks = [];
    for (const entry of rawItems) {
      const candidate = entry?.track ?? entry?.item;
      if (candidate && isValidSpotifyBase62Id(candidate.id)) {
        tracks.push(this.mapTrack(candidate));
      }
    }
    return {
      id: raw.id,
      name: cleanText(raw.name, "Untitled Spotify Playlist"),
      description: raw.description ? cleanText(raw.description) : null,
      artworkUrl: pickBestSpotifyImage(raw.images),
      ownerName: cleanText(raw.owner?.display_name, "Spotify User"),
      trackCount: raw.tracks?.total ?? tracks.length,
      isPublic: raw.public ?? null,
      uri: raw.uri || `spotify:playlist:${raw.id}`,
      externalUrl: validateSafeExternalPlaybackUrl(raw.external_urls?.spotify),
      tracks
    };
  }
  async getClientCredentialsToken(signal) {
    if (!this.clientId || !this.clientSecret) {
      throw new MusicEngineError({
        code: "PROVIDER_NOT_CONFIGURED",
        message: "Spotify requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET on the server.",
        providerId: this.id
      });
    }
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAtMs) {
      return this.tokenCache.accessToken;
    }
    const basic = encodeBasicCredentials(this.clientId, this.clientSecret);
    const response = await this.fetchFn(SPOTIFY_TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: "grant_type=client_credentials",
      signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "Spotify",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!payload?.access_token) {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Spotify token response did not include an access token.",
        providerId: this.id
      });
    }
    const ttlSec = Math.max(60, (payload.expires_in ?? 3600) - 60);
    this.tokenCache = {
      accessToken: payload.access_token,
      expiresAtMs: Date.now() + ttlSec * 1e3
    };
    return this.tokenCache.accessToken;
  }
  async apiRequest(path, queryParams, options = {}) {
    const token = options.accessToken || await this.getClientCredentialsToken(options.signal);
    const url = new URL(`${SPOTIFY_API_BASE}${path}`);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json"
      },
      signal: options.signal
    });
    if (response.status === 401 && !options.accessToken) {
      this.tokenCache = null;
    }
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "Spotify",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!payload || typeof payload !== "object") {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Spotify Web API returned an unreadable payload.",
        providerId: this.id
      });
    }
    return payload;
  }
  mapTrack(raw, fallbackAlbum) {
    const album = raw.album ?? fallbackAlbum;
    const title = cleanText(raw.name, "Untitled Spotify Track");
    const artist = joinArtistNames(raw.artists, "Spotify Artist");
    const primaryArtistId = raw.artists?.[0]?.id ?? null;
    const durationSec = typeof raw.duration_ms === "number" && Number.isFinite(raw.duration_ms) && raw.duration_ms > 0 ? Math.round(raw.duration_ms / 1e3) : null;
    const spotifyId = raw.id;
    const spotifyUri = raw.uri || `spotify:track:${spotifyId}`;
    const sourceUrl = validateSafeExternalPlaybackUrl(raw.external_urls?.spotify) ?? `https://open.spotify.com/track/${encodeURIComponent(spotifyId)}`;
    const embedUrl = buildOfficialSpotifyEmbedUrl(spotifyId);
    const availability = raw.is_playable === false ? "region-restricted" : "available";
    const rights = buildProviderRestrictedRights({
      providerName: "Spotify",
      playbackPermission: "official-embed-only",
      licenseName: "Spotify Official Web Playback SDK / Embed",
      licenseUrl: "https://www.spotify.com/legal/end-user-agreement/",
      attributionText: `"${title}" by ${artist} on Spotify`,
      notice: "Full interactive playback uses Spotify Web Playback SDK (Premium) or the official Spotify Embed player; 30-second preview clips and stream extraction are never used."
    });
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: spotifyId,
      isrc: raw.external_ids?.isrc ?? null,
      title,
      artist,
      artistId: primaryArtistId,
      album: album?.name ? cleanText(album.name) : null,
      albumId: album?.id ?? null,
      artworkUrl: pickBestSpotifyImage(album?.images),
      duration: durationSec,
      releaseDate: album?.release_date ? album.release_date.slice(0, 10) : null,
      genre: null,
      sourceUrl,
      playbackType: embedUrl ? "official-embed" : "external-link",
      availability,
      explicit: Boolean(raw.explicit),
      rights,
      metadata: {
        spotifyId,
        spotifyUri,
        popularity: typeof raw.popularity === "number" ? raw.popularity : null,
        trackNumber: typeof raw.track_number === "number" ? raw.track_number : null,
        discNumber: typeof raw.disc_number === "number" ? raw.disc_number : null,
        embedUrl
      }
    });
  }
  mapAlbum(raw) {
    const title = cleanText(raw.name, "Untitled Spotify Album");
    const artist = joinArtistNames(raw.artists, "Spotify Artist");
    const tracks = (raw.tracks?.items ?? []).filter((t) => isValidSpotifyBase62Id(t?.id)).map((t) => this.mapTrack(t, raw));
    return normalizeAlbum({
      providerId: this.id,
      providerAlbumId: raw.id,
      title,
      artist,
      artistId: raw.artists?.[0]?.id ?? null,
      artworkUrl: pickBestSpotifyImage(raw.images),
      releaseDate: raw.release_date ? raw.release_date.slice(0, 10) : null,
      trackCount: raw.total_tracks ?? raw.tracks?.total ?? (tracks.length > 0 ? tracks.length : null),
      tracks,
      sourceUrl: validateSafeExternalPlaybackUrl(raw.external_urls?.spotify) ?? `https://open.spotify.com/album/${encodeURIComponent(raw.id)}`,
      metadata: {
        spotifyId: raw.id,
        spotifyUri: raw.uri || `spotify:album:${raw.id}`,
        albumType: raw.album_type ?? null,
        label: raw.label ?? null
      }
    });
  }
  mapArtist(raw) {
    return normalizeArtist({
      providerId: this.id,
      providerArtistId: raw.id,
      name: cleanText(raw.name, "Spotify Artist"),
      artworkUrl: pickBestSpotifyImage(raw.images),
      biography: null,
      genres: Array.isArray(raw.genres) ? raw.genres.slice(0, 6) : [],
      albums: [],
      sourceUrl: validateSafeExternalPlaybackUrl(raw.external_urls?.spotify) ?? `https://open.spotify.com/artist/${encodeURIComponent(raw.id)}`,
      metadata: {
        spotifyId: raw.id,
        spotifyUri: raw.uri || `spotify:artist:${raw.id}`,
        followerCount: raw.followers?.total ?? null,
        popularity: raw.popularity ?? null
      }
    });
  }
};

// src/services/music/providers/wikimedia/WikimediaProvider.ts
var WIKIMEDIA_API_ENDPOINT = "https://commons.wikimedia.org/w/api.php";
var WIKIMEDIA_USER_AGENT = "UnifiedMusic/0.6.0 (https://unifiedmusic.local; open-audio-discovery)";
var PLAYABLE_WIKIMEDIA_MIMES = /* @__PURE__ */ new Set([
  "audio/ogg",
  "application/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/flac",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
  "audio/mp4"
]);
function sanitizeSearchTerms(input) {
  return input.replace(/[{}[\]"<>\\]/g, " ").replace(/\s+/g, " ").trim();
}
function cleanWikimediaTitle(rawTitle) {
  return rawTitle.replace(/^File:/i, "").replace(/\.(ogg|oga|mp3|flac|wav|opus|m4a|webm)$/i, "").replace(/_/g, " ").trim();
}
function isPlayableAudioInfo(info) {
  if (!info?.url) return false;
  const mime = (info.mime ?? "").toLowerCase();
  if (PLAYABLE_WIKIMEDIA_MIMES.has(mime) || mime.startsWith("audio/")) {
    return true;
  }
  const lowerUrl = info.url.toLowerCase();
  return lowerUrl.endsWith(".ogg") || lowerUrl.endsWith(".oga") || lowerUrl.endsWith(".mp3") || lowerUrl.endsWith(".flac") || lowerUrl.endsWith(".wav");
}
var WikimediaProvider = class {
  constructor(options = {}) {
    this.id = "wikimedia";
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: false,
      getTrack: true,
      getAlbum: false,
      getArtist: false,
      pagination: true,
      directAudioMetadata: true,
      officialEmbed: false
    };
  }
  getProviderInfo() {
    return {
      id: this.id,
      displayName: "Wikimedia Commons",
      description: "Public Domain and Creative Commons classical, archival, and acoustic audio recordings via the official MediaWiki Action API.",
      officialDocsUrl: "https://www.mediawiki.org/wiki/API:Main_page",
      integrationStatus: "configured-and-tested",
      lifecycleStatus: "configured",
      licensingSummary: "Structured Public Domain and Creative Commons rights parsed directly from Wikimedia Commons extmetadata.",
      attributionPolicy: "Displays parsed Artist/Creator credit, LicenseShortName, and direct Commons file description link.",
      rateLimitSummary: "Free anonymous access with polite User-Agent header; follows Wikimedia API etiquette guidelines.",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      limitations: [
        "Wikimedia Commons stores individual media files rather than structured album or artist pages (searchAlbums/searchArtists return unsupported).",
        "Many classical recordings are encoded in Ogg Vorbis (.ogg/.oga), which plays natively on Chromium/Firefox/Android WebView and may require fallback links on older Safari versions.",
        "Uploader-supplied extmetadata is normalized conservatively; ambiguous licenses are marked unknown rather than assumed."
      ],
      isMock: false,
      capabilities: this.getCapabilities()
    };
  }
  async searchTracks(params) {
    const cleanQuery = sanitizeSearchTerms(params.query);
    if (!cleanQuery) {
      return { supported: true, items: [], total: 0, hasMore: false };
    }
    const offset = (params.page - 1) * params.limit;
    const data = await this.request(
      {
        action: "query",
        format: "json",
        generator: "search",
        gsrnamespace: "6",
        gsrsearch: `filetype:audio ${cleanQuery}`,
        gsrlimit: String(Math.min(params.limit, 25)),
        gsroffset: String(offset),
        prop: "imageinfo",
        iiprop: "url|mime|size|extmetadata|metadata"
      },
      params.signal
    );
    const pages = Object.values(data.query?.pages ?? {});
    const items = [];
    for (const page of pages) {
      const mapped = this.mapPageToTrack(page);
      if (mapped) {
        items.push(mapped);
      }
    }
    return {
      supported: true,
      items,
      total: data.query?.searchinfo?.totalhits ?? items.length,
      hasMore: Boolean(data.continue?.gsroffset)
    };
  }
  async searchAlbums() {
    return unsupportedListResult(
      "Wikimedia Commons indexes individual audio files rather than album records."
    );
  }
  async searchArtists() {
    return unsupportedListResult(
      "Wikimedia Commons does not provide a dedicated artist profile endpoint."
    );
  }
  async getTrack(providerTrackId, signal) {
    const cleanId = providerTrackId.trim();
    if (!cleanId) return { supported: true, item: null };
    const queryParams = {
      action: "query",
      format: "json",
      prop: "imageinfo",
      iiprop: "url|mime|size|extmetadata|metadata"
    };
    if (/^\d+$/.test(cleanId)) {
      queryParams.pageids = cleanId;
    } else {
      queryParams.titles = cleanId.startsWith("File:") ? cleanId : `File:${cleanId}`;
    }
    const data = await this.request(queryParams, signal);
    const pages = Object.values(data.query?.pages ?? {});
    const first = pages[0];
    if (!first) {
      return { supported: true, item: null };
    }
    return { supported: true, item: this.mapPageToTrack(first) };
  }
  async getAlbum() {
    return unsupportedSingleResult(
      "Wikimedia Commons does not provide structured album endpoints."
    );
  }
  async getArtist() {
    return unsupportedSingleResult(
      "Wikimedia Commons does not provide structured artist endpoints."
    );
  }
  async request(queryParams, signal) {
    const url = new URL(WIKIMEDIA_API_ENDPOINT);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": WIKIMEDIA_USER_AGENT
      },
      signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "Wikimedia Commons",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!payload || typeof payload !== "object") {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "Wikimedia Commons returned an unreadable payload.",
        providerId: this.id
      });
    }
    return payload;
  }
  mapPageToTrack(page) {
    const info = page.imageinfo?.[0];
    if (!isPlayableAudioInfo(info)) {
      return null;
    }
    const ext = info.extmetadata ?? {};
    const rawObjectName = stripHtmlToPlainText(ext.ObjectName?.value);
    const title = cleanText(
      rawObjectName || cleanWikimediaTitle(page.title ?? ""),
      "Wikimedia Audio Recording"
    );
    const artist = cleanText(
      stripHtmlToPlainText(ext.Artist?.value) || stripHtmlToPlainText(ext.Credit?.value),
      "Wikimedia Commons Contributor"
    );
    const licenseShort = stripHtmlToPlainText(ext.LicenseShortName?.value);
    const licenseUrl = stripHtmlToPlainText(ext.LicenseUrl?.value) || null;
    const usageTerms = stripHtmlToPlainText(ext.UsageTerms?.value);
    const dateCreated = stripHtmlToPlainText(ext.DateTimeOriginal?.value) || null;
    const directAudioUrl = info.url ?? null;
    const sourceUrl = info.descriptionurl ?? directAudioUrl;
    const rights = parseCreativeCommonsOrPdRights({
      licenseUrl,
      licenseCode: `${licenseShort} ${usageTerms}`,
      creator: artist,
      title,
      playbackPermission: directAudioUrl ? "direct-stream-allowed" : "external-link-only",
      verificationStatus: "verified"
    }) ?? buildUnknownRights({
      playbackPermission: directAudioUrl ? "direct-stream-allowed" : "external-link-only",
      attributionText: `"${title}" by ${artist} (Wikimedia Commons)`,
      licenseUrl,
      notice: licenseShort ? `Wikimedia Commons reports "${licenseShort}". Verify reuse terms on the file description page.` : void 0
    });
    const providerTrackId = page.pageid != null ? String(page.pageid) : page.title ?? title;
    return normalizeTrack({
      providerId: this.id,
      providerTrackId,
      title,
      artist,
      artistId: null,
      album: "Wikimedia Commons Audio",
      albumId: null,
      artworkUrl: null,
      duration: parseFlexibleDuration(info.duration),
      releaseDate: dateCreated ? dateCreated.slice(0, 10) : null,
      genre: "Open Audio",
      sourceUrl,
      playbackType: directAudioUrl ? "direct-audio" : "external-link",
      availability: directAudioUrl ? "available" : "unavailable",
      explicit: false,
      rights,
      metadata: {
        directAudioUrl,
        audioStreamUrl: directAudioUrl,
        mime: info.mime ?? null,
        sizeBytes: info.size ?? null,
        pageTitle: page.title ?? null,
        licenseShortName: licenseShort || null,
        licenseUrl
      }
    });
  }
};

// src/services/music/providers/youtube/YouTubeProvider.ts
var YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
function decodeHtmlEntities2(input) {
  return input.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
function pickBestThumbnail(thumbs) {
  return thumbs?.high?.url ?? thumbs?.medium?.url ?? thumbs?.default?.url ?? null;
}
var YouTubeProvider = class {
  constructor(options = {}) {
    this.id = "youtube";
    this.apiKey = options.apiKey?.trim() || void 0;
    this.enabled = options.enabled ?? true;
    this.fetchFn = options.fetchFn ?? fetch;
  }
  getCapabilities() {
    return {
      searchTracks: true,
      searchAlbums: false,
      searchArtists: true,
      getTrack: true,
      getAlbum: false,
      getArtist: true,
      pagination: false,
      directAudioMetadata: false,
      officialEmbed: true
    };
  }
  getProviderInfo() {
    const hasApiKey = Boolean(this.apiKey);
    return {
      id: this.id,
      displayName: "YouTube",
      description: "Full-length music discovery with official YouTube IFrame Player embeds (zero-key public search active; optional YOUTUBE_DATA_API_KEY enables channel & Data API v3 quota).",
      officialDocsUrl: "https://developers.google.com/youtube/v3",
      integrationStatus: "configured-and-tested",
      lifecycleStatus: "configured",
      licensingSummary: "Provider-restricted YouTube Terms of Service; playback strictly via official YouTube IFrame Player embed (no audio extraction).",
      attributionPolicy: "Preserves video title, channel attribution, and canonical youtube.com/watch link.",
      rateLimitSummary: hasApiKey ? "YouTube Data API v3 key configured (10,000 units/day default quota)." : "Zero-key public full-track discovery active; optional YOUTUBE_DATA_API_KEY unlocks official Data API v3.",
      enabled: this.enabled,
      configured: true,
      requiresCredentials: false,
      requiredEnvVars: [],
      optionalEnvVars: ["YOUTUBE_DATA_API_KEY"],
      limitations: [
        "Playback is strictly via the official YouTube IFrame Player embed \u2014 audio extraction is prohibited.",
        "Does not expose a canonical album catalog endpoint (searchAlbums/getAlbum return unsupported).",
        "Uses token-based pagination natively; numeric page > 1 returns empty rather than duplicating results."
      ],
      isMock: false,
      capabilities: {
        ...this.getCapabilities(),
        searchArtists: hasApiKey,
        getArtist: hasApiKey
      }
    };
  }
  async searchTracks(params) {
    if (params.page > 1) {
      return { supported: true, items: [], hasMore: false };
    }
    if (!this.apiKey) {
      const publicCandidates = await searchYouTubePublicVideos({
        query: `${params.query} official audio`,
        limit: Math.min(Math.max(params.limit, 1), 15),
        fetchFn: this.fetchFn,
        signal: params.signal
      });
      const items2 = publicCandidates.map(mapPublicVideoToUnifiedTrack);
      return {
        supported: true,
        items: items2,
        total: items2.length,
        hasMore: false
      };
    }
    const searchData = await this.request(
      "/search",
      {
        part: "snippet",
        type: "video",
        videoCategoryId: "10",
        videoEmbeddable: "true",
        q: params.query,
        maxResults: String(Math.min(params.limit, 25))
      },
      params.signal
    );
    const searchItems = (searchData.items ?? []).filter(
      (item) => Boolean(item.id?.videoId)
    );
    if (searchItems.length === 0) {
      return { supported: true, items: [], hasMore: false };
    }
    const videoIds = searchItems.map((i) => i.id.videoId);
    const durationMap = /* @__PURE__ */ new Map();
    try {
      const detailsData = await this.request(
        "/videos",
        {
          part: "contentDetails,snippet",
          id: videoIds.join(",")
        },
        params.signal
      );
      for (const video of detailsData.items ?? []) {
        if (video.id) {
          durationMap.set(video.id, video);
        }
      }
    } catch {
    }
    const items = searchItems.map((item) => {
      const videoId = item.id.videoId;
      const detail = durationMap.get(videoId);
      return this.mapVideoToTrack(videoId, detail?.snippet ?? item.snippet, detail?.contentDetails);
    });
    return {
      supported: true,
      items,
      total: searchData.pageInfo?.totalResults,
      hasMore: false
    };
  }
  async searchAlbums() {
    return unsupportedListResult(
      "YouTube Data API v3 does not expose a structured music album catalog endpoint."
    );
  }
  async searchArtists(params) {
    if (!this.apiKey) {
      return unsupportedListResult(
        "YouTube channel search requires YOUTUBE_DATA_API_KEY."
      );
    }
    if (params.page > 1) {
      return { supported: true, items: [], hasMore: false };
    }
    const searchData = await this.request(
      "/search",
      {
        part: "snippet",
        type: "channel",
        q: params.query,
        maxResults: String(Math.min(params.limit, 20))
      },
      params.signal
    );
    const items = (searchData.items ?? []).filter(
      (item) => Boolean(item.id?.channelId)
    ).map(
      (item) => normalizeArtist({
        providerId: this.id,
        providerArtistId: item.id.channelId,
        name: decodeHtmlEntities2(item.snippet?.channelTitle ?? item.snippet?.title ?? "YouTube Channel"),
        artworkUrl: pickBestThumbnail(item.snippet?.thumbnails),
        biography: item.snippet?.description ? decodeHtmlEntities2(item.snippet.description) : null,
        genres: [],
        albums: [],
        sourceUrl: `https://www.youtube.com/channel/${encodeURIComponent(item.id.channelId)}`,
        metadata: {
          channelId: item.id.channelId
        }
      })
    );
    return {
      supported: true,
      items,
      total: searchData.pageInfo?.totalResults,
      hasMore: false
    };
  }
  async getTrack(providerTrackId, signal) {
    if (!this.apiKey) {
      const videoId = extractValidYouTubeVideoId(providerTrackId);
      if (!videoId) return { supported: true, item: null };
      const oembedRes = await this.fetchFn(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${videoId}`
        )}&format=json`,
        { method: "GET", headers: { Accept: "application/json" }, signal }
      );
      if (!oembedRes.ok) return { supported: true, item: null };
      const meta = await oembedRes.json();
      return {
        supported: true,
        item: this.mapVideoToTrack(
          videoId,
          {
            title: meta.title ?? "YouTube Track",
            channelTitle: meta.author_name ?? "YouTube Creator",
            thumbnails: meta.thumbnail_url ? { high: { url: meta.thumbnail_url } } : void 0
          },
          void 0
        )
      };
    }
    const data = await this.request(
      "/videos",
      {
        part: "snippet,contentDetails",
        id: providerTrackId
      },
      signal
    );
    const video = data.items?.[0];
    if (!video || !video.id) {
      return { supported: true, item: null };
    }
    return {
      supported: true,
      item: this.mapVideoToTrack(video.id, video.snippet, video.contentDetails)
    };
  }
  async getAlbum() {
    return unsupportedSingleResult(
      "YouTube Data API v3 does not expose a structured music album catalog endpoint."
    );
  }
  async getArtist(providerArtistId, signal) {
    const data = await this.request(
      "/channels",
      {
        part: "snippet",
        id: providerArtistId
      },
      signal
    );
    const channel = data.items?.[0];
    if (!channel || !channel.id) {
      return { supported: true, item: null };
    }
    return {
      supported: true,
      item: normalizeArtist({
        providerId: this.id,
        providerArtistId: channel.id,
        name: decodeHtmlEntities2(channel.snippet?.title ?? "YouTube Channel"),
        artworkUrl: pickBestThumbnail(channel.snippet?.thumbnails),
        biography: channel.snippet?.description ? decodeHtmlEntities2(channel.snippet.description) : null,
        genres: [],
        albums: [],
        sourceUrl: `https://www.youtube.com/channel/${encodeURIComponent(channel.id)}`,
        metadata: {
          customUrl: channel.snippet?.customUrl ?? null
        }
      })
    };
  }
  async request(path, queryParams, signal) {
    if (!this.apiKey) {
      throw new MusicEngineError({
        code: "PROVIDER_NOT_CONFIGURED",
        message: "YouTube requires YOUTUBE_DATA_API_KEY to be configured on the server.",
        providerId: this.id
      });
    }
    const url = new URL(`${YOUTUBE_API_BASE}${path}`);
    url.searchParams.set("key", this.apiKey);
    for (const [key, value] of Object.entries(queryParams)) {
      if (value) url.searchParams.set(key, value);
    }
    const response = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal
    });
    if (!response.ok) {
      throw classifyHttpStatus(
        response.status,
        this.id,
        "YouTube",
        response.headers.get("Retry-After")
      );
    }
    const payload = await response.json();
    if (!payload || typeof payload !== "object") {
      throw new MusicEngineError({
        code: "MALFORMED_RESPONSE",
        message: "YouTube Data API returned an unreadable payload.",
        providerId: this.id
      });
    }
    return payload;
  }
  mapVideoToTrack(videoId, snippet, contentDetails) {
    const rawTitle = decodeHtmlEntities2(snippet?.title ?? "Untitled YouTube Track");
    const rawArtist = decodeHtmlEntities2(snippet?.channelTitle ?? "YouTube Channel").replace(
      /\s*-\s*Topic$/i,
      ""
    );
    const hasRegionBlock = Boolean(
      contentDetails?.regionRestriction?.blocked && contentDetails.regionRestriction.blocked.length > 0
    );
    const rights = buildProviderRestrictedRights({
      providerName: "YouTube",
      playbackPermission: "official-embed-only",
      licenseName: "YouTube Standard License (Official Embed Only)",
      licenseUrl: "https://www.youtube.com/t/terms",
      attributionText: `"${rawTitle}" by ${rawArtist} on YouTube`
    });
    return normalizeTrack({
      providerId: this.id,
      providerTrackId: videoId,
      title: rawTitle,
      artist: rawArtist,
      artistId: snippet?.channelId ?? null,
      album: null,
      albumId: null,
      artworkUrl: pickBestThumbnail(snippet?.thumbnails),
      duration: parseIsoDuration(contentDetails?.duration),
      releaseDate: snippet?.publishedAt ? snippet.publishedAt.slice(0, 10) : null,
      genre: "Music Video",
      sourceUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      playbackType: "official-embed",
      availability: hasRegionBlock ? "region-restricted" : "available",
      explicit: false,
      rights,
      metadata: {
        videoId,
        channelId: snippet?.channelId ?? null,
        embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(videoId)}`,
        regionRestriction: contentDetails?.regionRestriction ?? null
      }
    });
  }
};

// src/services/music/createMusicEngine.ts
function createMusicEngine(options = {}) {
  const settings = options.settings ?? loadServerProviderSettings();
  const registry = new MusicRegistry();
  registry.register(
    new InternetArchiveProvider({
      enabled: settings.enabledProviders.archive,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.archive
  );
  registry.register(
    new AudiusProvider({
      appName: settings.credentials.audiusAppName,
      enabled: settings.enabledProviders.audius,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.audius
  );
  registry.register(
    new JioSaavnProvider({
      baseUrl: settings.credentials.jiosaavnApiBaseUrl,
      enabled: settings.enabledProviders.jiosaavn,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.jiosaavn
  );
  registry.register(
    new OpenverseProvider({
      clientId: settings.credentials.openverseClientId,
      clientSecret: settings.credentials.openverseClientSecret,
      enabled: settings.enabledProviders.openverse,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.openverse
  );
  registry.register(
    new WikimediaProvider({
      enabled: settings.enabledProviders.wikimedia,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.wikimedia
  );
  registry.register(
    new CcMixterProvider({
      enabled: settings.enabledProviders.ccmixter,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.ccmixter
  );
  registry.register(
    new RadioBrowserProvider({
      enabled: settings.enabledProviders.radiobrowser,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.radiobrowser
  );
  registry.register(
    new JamendoProvider({
      clientId: settings.credentials.jamendoClientId,
      enabled: settings.enabledProviders.jamendo,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.jamendo
  );
  registry.register(
    new SpotifyProvider({
      clientId: settings.credentials.spotifyClientId,
      clientSecret: settings.credentials.spotifyClientSecret,
      enabled: settings.enabledProviders.spotify,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.spotify
  );
  registry.register(
    new YouTubeProvider({
      apiKey: settings.credentials.youtubeApiKey,
      enabled: settings.enabledProviders.youtube,
      fetchFn: options.fetchFn
    }),
    settings.enabledProviders.youtube
  );
  registry.register(
    new MockProvider({
      enabled: settings.enabledProviders.mock
    }),
    settings.enabledProviders.mock
  );
  const engine = new MusicEngine(registry, {
    defaultTimeoutMs: settings.defaultTimeoutMs,
    cacheTtlMs: settings.cacheTtlMs,
    enableCache: options.enableCache
  });
  return { engine, registry };
}

// src/services/music/core/NonYouTubeSourceResolver.ts
var DIRECT_AUDIO_ALLOWLISTED_PROVIDERS = /* @__PURE__ */ new Set([
  "archive",
  "internet-archive",
  "jamendo",
  "audius",
  "jiosaavn",
  "openverse",
  "wikimedia",
  "ccmixter"
]);
var verificationCache = /* @__PURE__ */ new Map();
var VERIFY_CACHE_TTL_MS = 5 * 6e4;
var VERIFY_CACHE_MAX = 250;
function normalizeProviderForAllowlist(providerId) {
  const lower = providerId.toLowerCase();
  if (lower === "archive" || lower === "internet-archive") return "internet-archive";
  if (lower === "jamendo" || lower === "audius" || lower === "jiosaavn" || lower === "openverse" || lower === "wikimedia" || lower === "ccmixter") {
    return lower;
  }
  return null;
}
function validateProviderAudioOrEmbedUrl(params) {
  const lowerProvider = params.providerId.toLowerCase();
  if (params.playbackType === "direct-audio") {
    if (lowerProvider === "radiobrowser") {
      return validateSafePublicHttpsAudioUrl(params.streamUrl);
    }
    const mapped = normalizeProviderForAllowlist(lowerProvider);
    if (!mapped) return null;
    return validateAuthorizedDirectAudioUrl(params.streamUrl, mapped);
  }
  if (params.playbackType === "official-embed") {
    if (lowerProvider === "archive" || lowerProvider === "internet-archive") {
      return buildOfficialArchiveEmbedUrl(params.embedUrl ?? params.sourceUrl ?? "");
    }
  }
  return null;
}
var REDIRECT_STATUS_CODES = /* @__PURE__ */ new Set([301, 302, 303, 307, 308]);
async function fetchWithSafeRedirects(options) {
  const fetchFn = options.fetchFn ?? fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  const requireHttps = options.requireHttps ?? true;
  let currentUrl = options.url;
  let currentMethod = options.method;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let parsed;
    try {
      parsed = new URL(currentUrl);
    } catch {
      throw new Error("Blocked invalid media URL.");
    }
    if (requireHttps ? parsed.protocol !== "https:" : parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Blocked insecure redirect protocol.");
    }
    if (parsed.username || parsed.password) {
      throw new Error("Blocked URL containing embedded credentials.");
    }
    if (isPrivateHost(parsed.hostname)) {
      throw new Error("Blocked redirect to private, loopback, or internal host.");
    }
    const response = await fetchFn(parsed.toString(), {
      method: currentMethod,
      headers: options.headers,
      redirect: "manual",
      signal: options.signal
    });
    if (!REDIRECT_STATUS_CODES.has(response.status)) {
      return { response, finalUrl: parsed.toString() };
    }
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => {
    });
    if (!location) {
      return { response, finalUrl: parsed.toString() };
    }
    if (hop === maxRedirects) {
      throw new Error("Exceeded maximum safe redirect limit.");
    }
    let nextUrl;
    try {
      nextUrl = new URL(location, parsed);
    } catch {
      throw new Error("Blocked malformed redirect Location header.");
    }
    if (requireHttps ? nextUrl.protocol !== "https:" : nextUrl.protocol !== "https:" && nextUrl.protocol !== "http:") {
      throw new Error("Blocked insecure redirect target protocol.");
    }
    if (nextUrl.username || nextUrl.password) {
      throw new Error("Blocked redirect target with embedded credentials.");
    }
    if (isPrivateHost(nextUrl.hostname)) {
      throw new Error("Blocked redirect target pointing to private or local host.");
    }
    if (response.status === 303 && currentMethod === "HEAD") {
      currentMethod = "GET";
    }
    currentUrl = nextUrl.toString();
  }
  throw new Error("Exceeded maximum safe redirect limit.");
}
async function verifyAudioStreamAccessible(params) {
  const mapped = normalizeProviderForAllowlist(params.providerId);
  const validatedUrl = params.providerId.toLowerCase() === "radiobrowser" ? validateSafePublicHttpsAudioUrl(params.url) : mapped ? validateAuthorizedDirectAudioUrl(params.url, mapped) : null;
  if (!validatedUrl) {
    return {
      playable: false,
      normalizedUrl: null,
      reason: "Stream URL failed provider host and security validation."
    };
  }
  const cacheKey = `${params.providerId.toLowerCase()}::${validatedUrl}`;
  const cached = verificationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }
  const fetchFn = params.fetchFn ?? fetch;
  const timeoutMs = params.timeoutMs ?? 2500;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
  const isAudioContentType = (contentType) => {
    const lower = contentType.toLowerCase();
    if (!lower) return true;
    if (lower.includes("text/html") || lower.includes("application/json") || lower.includes("application/xml") || lower.includes("text/plain")) {
      return false;
    }
    return lower.startsWith("audio/") || lower.includes("octet-stream") || lower.includes("ogg") || lower.includes("mp4") || lower.includes("mpeg");
  };
  let result;
  try {
    let { response } = await fetchWithSafeRedirects({
      url: validatedUrl,
      method: "HEAD",
      headers: {
        "User-Agent": "MelodyX/1.0 (Stream Playability Check)"
      },
      fetchFn,
      signal,
      maxRedirects: 3,
      requireHttps: true
    });
    if (response.status === 405 || response.status === 403 || response.status === 501) {
      await response.body?.cancel().catch(() => {
      });
      const getAttempt = await fetchWithSafeRedirects({
        url: validatedUrl,
        method: "GET",
        headers: {
          Range: "bytes=0-1",
          "User-Agent": "MelodyX/1.0 (Stream Playability Check)"
        },
        fetchFn,
        signal,
        maxRedirects: 3,
        requireHttps: true
      });
      response = getAttempt.response;
    }
    const contentType = response.headers.get("content-type") ?? "";
    await response.body?.cancel().catch(() => {
    });
    if (response.ok || response.status === 206) {
      if (!isAudioContentType(contentType)) {
        result = {
          playable: false,
          normalizedUrl: validatedUrl,
          statusCode: response.status,
          reason: `Upstream URL returned non-audio content type (${contentType}).`
        };
      } else {
        result = {
          playable: true,
          normalizedUrl: validatedUrl,
          statusCode: response.status,
          reason: "Verified accessible audio stream."
        };
      }
    } else {
      result = {
        playable: false,
        normalizedUrl: validatedUrl,
        statusCode: response.status,
        reason: `Audio source returned HTTP ${response.status}.`
      };
    }
  } catch (err) {
    result = {
      playable: false,
      normalizedUrl: validatedUrl,
      reason: err instanceof Error ? `Audio accessibility check failed: ${err.message}` : "Audio accessibility check failed."
    };
  }
  if (verificationCache.size >= VERIFY_CACHE_MAX) {
    const oldest = verificationCache.keys().next().value;
    if (oldest !== void 0) verificationCache.delete(oldest);
  }
  verificationCache.set(cacheKey, {
    expiresAt: Date.now() + VERIFY_CACHE_TTL_MS,
    result
  });
  return result;
}
async function resolveBestNonYouTubePlayableTrack(options) {
  const cleanTitle = cleanDisplayTitle(options.title);
  const cleanArtist = normalizeArtistForIdentity(options.artist).primary || options.artist.trim();
  if (!cleanTitle || !cleanArtist) return null;
  const excluded = new Set(
    (options.excludeProviders ?? []).map((p) => p.trim().toLowerCase())
  );
  excluded.add("youtube");
  excluded.add("mock");
  const enabledNonYouTube = options.engine.getProviders().filter(
    (p) => p.enabled && p.configured && !p.isMock && !excluded.has(p.id.toLowerCase()) && p.id !== "youtube"
  ).map((p) => p.id);
  if (enabledNonYouTube.length === 0) return null;
  const searchRes = await options.engine.search({
    query: `${cleanArtist} ${cleanTitle}`,
    types: ["track"],
    providers: enabledNonYouTube,
    limit: 12,
    page: 1,
    sort: "relevance",
    signal: options.signal
  });
  const matchingCandidates = [];
  for (const candidate of searchRes.tracks) {
    if (isYouTubePlaybackSource(candidate)) continue;
    if (excluded.has(candidate.providerId.toLowerCase())) continue;
    if (candidate.availability !== "available") continue;
    if (candidate.playbackType !== "direct-audio" && candidate.playbackType !== "official-embed") {
      continue;
    }
    if (options.preferFullLengthOnly !== false && isPreviewPlaybackSource(candidate)) {
      continue;
    }
    if (typeof candidate.duration === "number" && candidate.duration > 0 && candidate.duration <= 35 && (!options.durationSec || options.durationSec >= 60)) {
      continue;
    }
    const identityCheck = validateTrackIdentityMatch(
      {
        title: cleanTitle,
        artist: options.artist,
        durationSec: options.durationSec ?? null
      },
      candidate
    );
    if (!identityCheck.matches) continue;
    matchingCandidates.push(candidate);
  }
  if (matchingCandidates.length === 0) return null;
  const sorted = [...matchingCandidates].sort(
    (a, b) => scorePlaybackSourcePriority(b) - scorePlaybackSourcePriority(a)
  );
  const verifiedTracks = [];
  for (const candidate of sorted) {
    if (options.signal?.aborted) break;
    let hydrated = candidate;
    let streamUrl = extractStreamUrlFromMetadata(hydrated.metadata);
    let embedUrl = extractEmbedUrlFromMetadata(hydrated.metadata);
    if (hydrated.playbackType === "direct-audio" && !streamUrl && DIRECT_AUDIO_ALLOWLISTED_PROVIDERS.has(hydrated.providerId)) {
      try {
        const detail = await options.engine.getTrack(
          hydrated.providerId,
          hydrated.providerTrackId,
          options.signal
        );
        if (detail.supported && detail.item) {
          hydrated = {
            ...detail.item,
            alternateSources: hydrated.alternateSources
          };
          streamUrl = extractStreamUrlFromMetadata(hydrated.metadata);
          embedUrl = extractEmbedUrlFromMetadata(hydrated.metadata);
        }
      } catch {
        continue;
      }
    }
    const validUrl = validateProviderAudioOrEmbedUrl({
      providerId: hydrated.providerId,
      playbackType: hydrated.playbackType,
      streamUrl,
      embedUrl,
      sourceUrl: hydrated.sourceUrl
    });
    if (!validUrl) continue;
    if (hydrated.playbackType === "direct-audio" && options.verifyAccessibility !== false) {
      const check = await verifyAudioStreamAccessible({
        url: validUrl,
        providerId: hydrated.providerId,
        fetchFn: options.fetchFn,
        signal: options.signal
      });
      if (!check.playable) continue;
    }
    verifiedTracks.push(hydrated);
  }
  if (verifiedTracks.length === 0) return null;
  let merged = verifiedTracks[0];
  for (let i = 1; i < verifiedTracks.length; i += 1) {
    merged = mergeMatchingUnifiedTracks(merged, verifiedTracks[i]);
  }
  return merged;
}

// src/services/import/TrackMatchingEngine.ts
var NON_YOUTUBE_MATCH_PROVIDERS = [
  "jiosaavn",
  "audius",
  "jamendo",
  "archive",
  "openverse",
  "wikimedia",
  "ccmixter"
];
var YOUTUBE_FALLBACK_PROVIDERS = ["youtube"];
function tokenize(value) {
  return value.split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0);
}
function tokenJaccard(a, b) {
  const setA = new Set(tokenize(a));
  const setB = new Set(tokenize(b));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}
function scoreImportCandidateMatch(target, candidate) {
  if (candidate.providerId === "spotify") {
    return {
      confidence: 0,
      status: "unmatched",
      reason: "Spotify metadata entries are not direct Melody X audio streams."
    };
  }
  if (isPreviewPlaybackSource(candidate)) {
    return {
      confidence: 0,
      status: "unmatched",
      reason: "Excluded short preview clip."
    };
  }
  if (candidate.availability !== "available") {
    return {
      confidence: 0,
      status: "unmatched",
      reason: "Candidate is not currently available for playback."
    };
  }
  const targetIsrc = extractNormalizedIsrc(target.isrc);
  const candIsrc = extractNormalizedIsrc(candidate.isrc ?? candidate.metadata);
  if (targetIsrc && candIsrc) {
    if (targetIsrc === candIsrc) {
      return {
        confidence: 1,
        status: "matched",
        reason: "Matched exact ISRC recording identifier."
      };
    }
    return {
      confidence: 0.1,
      status: "unmatched",
      reason: "ISRC identifier mismatch."
    };
  }
  const targetTitle = normalizeTitleForIdentity(target.title);
  const candTitle = normalizeTitleForIdentity(candidate.title);
  if (!targetTitle || !candTitle) {
    return {
      confidence: 0,
      status: "unmatched",
      reason: "Missing track title for reliable matching."
    };
  }
  let titleScore = 0;
  if (targetTitle === candTitle) {
    titleScore = 1;
  } else {
    const jaccard = tokenJaccard(targetTitle, candTitle);
    const contains = targetTitle.length >= 4 && candTitle.length >= 4 && (candTitle.includes(targetTitle) || targetTitle.includes(candTitle));
    titleScore = contains ? Math.max(jaccard, 0.78) : jaccard;
  }
  if (titleScore < 0.55) {
    return {
      confidence: Math.round(titleScore * 30) / 100,
      status: "unmatched",
      reason: "Track title does not sufficiently match."
    };
  }
  const targetArtist = normalizeArtistForIdentity(target.artist);
  const candArtist = normalizeArtistForIdentity(candidate.artist);
  const targetHasKnownArtist = Boolean(targetArtist.primary) && targetArtist.primary !== "unknown artist";
  const candHasKnownArtist = Boolean(candArtist.primary) && candArtist.primary !== "unknown artist";
  let artistScore = 0;
  if (targetHasKnownArtist && candHasKnownArtist) {
    if (targetArtist.full === candArtist.full) {
      artistScore = 1;
    } else if (targetArtist.primary === candArtist.primary) {
      artistScore = 0.94;
    } else if (candArtist.tokens.some((t) => t.length > 1 && targetArtist.tokens.includes(t))) {
      artistScore = 0.8;
    } else {
      const artistJaccard = tokenJaccard(targetArtist.full, candArtist.full);
      artistScore = artistJaccard;
    }
  } else if (targetHasKnownArtist && candTitle.includes(targetArtist.primary) && targetArtist.primary.length >= 3) {
    artistScore = 0.7;
  }
  if (targetHasKnownArtist && artistScore < 0.45) {
    return {
      confidence: Math.round(titleScore * 40) / 100,
      status: "unmatched",
      reason: "Artist does not match the imported track."
    };
  }
  const targetVariant = extractRecordingVariantSignature({
    title: target.title,
    album: target.album
  });
  const candVariant = extractRecordingVariantSignature({
    title: candidate.title,
    album: candidate.album,
    metadata: candidate.metadata
  });
  const variantPenalty = targetVariant !== candVariant ? 0.32 : 0;
  const targetDur = typeof target.durationSec === "number" && Number.isFinite(target.durationSec) && target.durationSec > 0 ? Math.round(target.durationSec) : null;
  const candDur = typeof candidate.duration === "number" && Number.isFinite(candidate.duration) && candidate.duration > 0 ? Math.round(candidate.duration) : null;
  let durationScore = 0.7;
  let durationReason = "";
  if (targetDur !== null && candDur !== null) {
    const diff = Math.abs(targetDur - candDur);
    if (diff <= 5) {
      durationScore = 1;
    } else if (diff <= 12) {
      durationScore = 0.88;
    } else if (diff <= 25) {
      durationScore = 0.55;
      durationReason = `Duration differs by ${diff}s.`;
    } else {
      durationScore = 0.15;
      durationReason = `Duration differs substantially (${diff}s).`;
    }
  }
  const targetAlbum = normalizeAlbumForIdentity(target.album);
  const candAlbum = normalizeAlbumForIdentity(candidate.album);
  const albumBonus = targetAlbum && candAlbum && targetAlbum === candAlbum ? 0.06 : 0;
  const weighted = titleScore * 0.44 + (targetHasKnownArtist ? artistScore : 0.6) * 0.36 + durationScore * 0.2 + albumBonus - variantPenalty;
  const confidence = Math.max(0, Math.min(0.99, Math.round(weighted * 100) / 100));
  if (variantPenalty > 0) {
    return {
      confidence,
      status: confidence >= 0.5 ? "needs_review" : "unmatched",
      reason: `Recording variant differs (${targetVariant || "studio"} vs ${candVariant || "studio"}).`
    };
  }
  if (confidence >= 0.8 && (!targetHasKnownArtist || artistScore >= 0.7)) {
    return {
      confidence,
      status: "matched",
      reason: durationReason || (albumBonus > 0 ? "Matched title, artist, album, and duration." : "Matched title, artist, and duration.")
    };
  }
  if (confidence >= 0.55) {
    return {
      confidence,
      status: "needs_review",
      reason: durationReason || "Partial match \u2014 please review before relying on this version."
    };
  }
  return {
    confidence,
    status: "unmatched",
    reason: durationReason || "No confident match found across Melody X providers."
  };
}
function buildSearchQuery(track) {
  const cleanTitle = track.title.replace(/[\(\[][^\)\]]{0,40}[\)\]]/g, " ").trim();
  const cleanArtist = track.artist && track.artist.toLowerCase() !== "unknown artist" ? track.artist.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim() : "";
  return `${cleanArtist} ${cleanTitle || track.title}`.trim().slice(0, 140);
}
async function matchImportedTrack(params) {
  const query = buildSearchQuery(params.track);
  const baseResult = {
    position: params.track.position,
    source: params.track.source,
    sourceTrackId: params.track.sourceTrackId,
    title: params.track.title,
    artist: params.track.artist,
    album: params.track.album ?? null,
    durationSec: params.track.durationSec ?? null,
    isrc: params.track.isrc ?? null,
    artworkUrl: params.track.artworkUrl ?? null
  };
  if (!query) {
    return {
      ...baseResult,
      status: "unmatched",
      confidence: 0,
      reason: "Missing title and artist metadata.",
      matchedTrack: null
    };
  }
  const pickBest = (candidates) => {
    let best = null;
    for (const candidate of candidates) {
      const score = scoreImportCandidateMatch(params.track, candidate);
      if (score.status === "unmatched") continue;
      const priority = scorePlaybackSourcePriority(candidate);
      if (!best || score.confidence > best.score.confidence + 0.03 || Math.abs(score.confidence - best.score.confidence) <= 0.03 && priority > best.priority) {
        best = { track: candidate, score, priority };
      }
    }
    return best ? { track: best.track, score: best.score } : null;
  };
  let bestNonYouTube = null;
  try {
    const nonYtResponse = await params.engine.search({
      query,
      types: ["track"],
      providers: NON_YOUTUBE_MATCH_PROVIDERS,
      limit: 6,
      page: 1,
      sort: "relevance",
      signal: params.signal
    });
    bestNonYouTube = pickBest(nonYtResponse.tracks);
  } catch {
  }
  if (bestNonYouTube && bestNonYouTube.score.status === "matched") {
    return {
      ...baseResult,
      status: "matched",
      confidence: bestNonYouTube.score.confidence,
      reason: bestNonYouTube.score.reason,
      matchedTrack: bestNonYouTube.track
    };
  }
  if (params.allowYouTubeFallback !== false) {
    try {
      const ytResponse = await params.engine.search({
        query,
        types: ["track"],
        providers: YOUTUBE_FALLBACK_PROVIDERS,
        limit: 4,
        page: 1,
        sort: "relevance",
        signal: params.signal
      });
      const bestYt = pickBest(ytResponse.tracks);
      if (bestYt && bestYt.score.status === "matched") {
        return {
          ...baseResult,
          status: "matched",
          confidence: bestYt.score.confidence,
          reason: bestYt.score.reason,
          matchedTrack: bestYt.track
        };
      }
      if (bestYt && (!bestNonYouTube || bestYt.score.confidence > bestNonYouTube.score.confidence)) {
        return {
          ...baseResult,
          status: bestYt.score.status,
          confidence: bestYt.score.confidence,
          reason: bestYt.score.reason,
          matchedTrack: bestYt.track
        };
      }
    } catch {
    }
  }
  if (bestNonYouTube) {
    return {
      ...baseResult,
      status: bestNonYouTube.score.status,
      confidence: bestNonYouTube.score.confidence,
      reason: bestNonYouTube.score.reason,
      matchedTrack: bestNonYouTube.track
    };
  }
  return {
    ...baseResult,
    status: "unmatched",
    confidence: 0,
    reason: "No matching full-length track found in Melody X right now.",
    matchedTrack: null
  };
}

// src/services/music/providers/youtube/YouTubePlaylistClient.ts
var YOUTUBE_API_BASE2 = "https://www.googleapis.com/youtube/v3";
var SAFE_YOUTUBE_PLAYLIST_ID = /^[A-Za-z0-9_-]{2,80}$/;
function pickBestThumbnail2(thumbs) {
  if (!thumbs) return null;
  const candidates = [
    thumbs.high?.url,
    thumbs.medium?.url,
    thumbs.standard?.url,
    thumbs.maxres?.url,
    thumbs.default?.url
  ];
  for (const url of candidates) {
    const safe = sanitizeSafeImageUrl(url);
    if (safe) return safe;
  }
  return null;
}
function isValidYouTubePlaylistId(id) {
  return SAFE_YOUTUBE_PLAYLIST_ID.test(id.trim());
}
function parseYouTubeMusicTitleAndArtist(rawTitle, channelTitle) {
  const cleanedChannel = cleanText(channelTitle, "").replace(/\s*-\s*Topic$/i, "").replace(/\bVEVO$/i, "").replace(/\s+Official$/i, "").trim();
  const cleanedTitle = cleanDisplayTitle(cleanText(rawTitle, "Untitled Video"));
  const sepMatch = /^(.{2,80}?)\s+[–—-]\s+(.{2,140})$/.exec(cleanedTitle);
  if (sepMatch) {
    const maybeArtist = sepMatch[1].trim();
    const maybeTitle = cleanDisplayTitle(sepMatch[2].trim());
    if (maybeArtist && maybeTitle) {
      return {
        artist: maybeArtist,
        title: maybeTitle
      };
    }
  }
  return {
    title: cleanedTitle,
    artist: cleanedChannel || "Unknown Artist"
  };
}
async function fetchUserYouTubePlaylistsPage(params) {
  const fetchFn = params.fetchFn ?? fetch;
  const maxResults = Math.min(Math.max(Math.floor(params.maxResults ?? 50), 1), 50);
  const url = new URL(`${YOUTUBE_API_BASE2}/playlists`);
  url.searchParams.set("part", "snippet,contentDetails,status");
  url.searchParams.set("mine", "true");
  url.searchParams.set("maxResults", String(maxResults));
  if (params.pageToken) {
    url.searchParams.set("pageToken", params.pageToken);
  }
  const response = await fetchFn(url.toString(), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: "application/json"
    },
    signal: params.signal
  });
  if (!response.ok) {
    throw classifyHttpStatus(
      response.status,
      "youtube",
      "YouTube Data API",
      response.headers.get("Retry-After")
    );
  }
  const data = await response.json();
  const playlists = [];
  for (const item of data.items ?? []) {
    const id = item.id?.trim();
    if (!id || !isValidYouTubePlaylistId(id)) continue;
    const rawPrivacy = (item.status?.privacyStatus || "").toLowerCase();
    const privacyStatus = rawPrivacy === "public" || rawPrivacy === "unlisted" || rawPrivacy === "private" ? rawPrivacy : "unknown";
    playlists.push({
      id,
      name: cleanText(item.snippet?.title, "Untitled YouTube Playlist"),
      description: item.snippet?.description ? cleanText(item.snippet.description) : null,
      artworkUrl: pickBestThumbnail2(item.snippet?.thumbnails),
      ownerName: cleanText(item.snippet?.channelTitle, "YouTube Account"),
      trackCount: Math.max(0, Math.floor(item.contentDetails?.itemCount ?? 0)),
      privacyStatus,
      externalUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`
    });
  }
  return {
    playlists,
    nextPageToken: data.nextPageToken ?? null,
    totalResults: typeof data.pageInfo?.totalResults === "number" ? data.pageInfo.totalResults : null
  };
}
async function fetchYouTubePlaylistItemsPage(params) {
  const cleanPlaylistId = params.playlistId.trim();
  if (!isValidYouTubePlaylistId(cleanPlaylistId)) {
    throw new MusicEngineError({
      code: "INVALID_QUERY",
      message: "Invalid YouTube Playlist ID.",
      providerId: "youtube"
    });
  }
  const fetchFn = params.fetchFn ?? fetch;
  const maxResults = Math.min(Math.max(Math.floor(params.maxResults ?? 50), 1), 50);
  const itemsUrl = new URL(`${YOUTUBE_API_BASE2}/playlistItems`);
  itemsUrl.searchParams.set("part", "snippet,contentDetails,status");
  itemsUrl.searchParams.set("playlistId", cleanPlaylistId);
  itemsUrl.searchParams.set("maxResults", String(maxResults));
  if (params.pageToken) {
    itemsUrl.searchParams.set("pageToken", params.pageToken);
  }
  const response = await fetchFn(itemsUrl.toString(), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      Accept: "application/json"
    },
    signal: params.signal
  });
  if (!response.ok) {
    throw classifyHttpStatus(
      response.status,
      "youtube",
      "YouTube Data API",
      response.headers.get("Retry-After")
    );
  }
  const raw = await response.json();
  const rawItems = raw.items ?? [];
  const candidateVideoIds = Array.from(
    new Set(
      rawItems.map((item) => item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId ?? "").map((id) => id.trim()).filter((id) => /^[A-Za-z0-9_-]{6,20}$/.test(id))
    )
  );
  const durationMap = /* @__PURE__ */ new Map();
  const videoStatusMap = /* @__PURE__ */ new Map();
  if (candidateVideoIds.length > 0) {
    try {
      const videosUrl = new URL(`${YOUTUBE_API_BASE2}/videos`);
      videosUrl.searchParams.set("part", "contentDetails,status");
      videosUrl.searchParams.set("id", candidateVideoIds.slice(0, 50).join(","));
      const vidResp = await fetchFn(videosUrl.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          Accept: "application/json"
        },
        signal: params.signal
      });
      if (vidResp.ok) {
        const vidData = await vidResp.json();
        for (const vid of vidData.items ?? []) {
          if (!vid.id) continue;
          const parsedDur = vid.contentDetails?.duration ? parseIsoDuration(vid.contentDetails.duration) : null;
          durationMap.set(vid.id, parsedDur);
          videoStatusMap.set(vid.id, {
            privacy: vid.status?.privacyStatus,
            uploadStatus: vid.status?.uploadStatus
          });
        }
      }
    } catch {
    }
  }
  const items = [];
  let unavailableCount = 0;
  for (const entry of rawItems) {
    const videoId = (entry.contentDetails?.videoId ?? entry.snippet?.resourceId?.videoId ?? "").trim();
    const rawTitle = entry.snippet?.title?.trim() ?? "";
    const itemPrivacy = (entry.status?.privacyStatus || "").toLowerCase();
    const videoMeta = videoId ? videoStatusMap.get(videoId) : void 0;
    const isDeletedOrPrivate = !videoId || rawTitle === "Deleted video" || rawTitle === "Private video" || itemPrivacy === "private" || itemPrivacy === "privacyStatusUnspecified" || videoMeta?.uploadStatus === "rejected" || videoMeta?.uploadStatus === "deleted";
    if (isDeletedOrPrivate) {
      unavailableCount += 1;
      items.push({
        videoId: videoId || `unavailable-${items.length}`,
        title: rawTitle || "Unavailable video",
        artist: cleanText(entry.snippet?.videoOwnerChannelTitle, "YouTube"),
        album: null,
        durationSec: null,
        artworkUrl: null,
        availability: "unavailable",
        unavailableReason: rawTitle === "Private video" || itemPrivacy === "private" ? "Private YouTube video cannot be accessed." : "Deleted or unavailable YouTube video."
      });
      continue;
    }
    const parsed = parseYouTubeMusicTitleAndArtist(
      rawTitle,
      entry.snippet?.videoOwnerChannelTitle ?? entry.snippet?.channelTitle
    );
    items.push({
      videoId,
      title: parsed.title,
      artist: parsed.artist,
      album: null,
      durationSec: durationMap.get(videoId) ?? null,
      artworkUrl: pickBestThumbnail2(entry.snippet?.thumbnails),
      availability: "available",
      unavailableReason: null
    });
  }
  return {
    playlistId: cleanPlaylistId,
    items,
    nextPageToken: raw.nextPageToken ?? null,
    totalResults: typeof raw.pageInfo?.totalResults === "number" ? raw.pageInfo.totalResults : null,
    unavailableCount
  };
}

// src/server/googleOAuth.ts
import crypto3 from "node:crypto";

// src/server/spotifyOAuth.ts
import crypto2 from "node:crypto";

// src/server/tokenCrypto.ts
import crypto from "node:crypto";
var ENVELOPE_VERSION = "v1";
var IV_LENGTH_BYTES = 12;
var AUTH_TAG_LENGTH_BYTES = 16;
var globalCryptoStore = globalThis;
function resolveEncryptionKey() {
  const configured = process.env["OAUTH_TOKEN_ENCRYPTION_KEY"]?.trim();
  if (configured) {
    if (/^[0-9a-fA-F]{64}$/.test(configured)) {
      return Buffer.from(configured, "hex");
    }
    if (/^[A-Za-z0-9+/=]{43,44}$/.test(configured)) {
      const decoded = Buffer.from(configured, "base64");
      if (decoded.length === 32) {
        return decoded;
      }
    }
    return crypto.createHash("sha256").update(configured, "utf8").digest();
  }
  if (!globalCryptoStore.__melodyXOAuthEphemeralKey) {
    globalCryptoStore.__melodyXOAuthEphemeralKey = crypto.randomBytes(32);
  }
  return globalCryptoStore.__melodyXOAuthEphemeralKey;
}
function encryptOAuthToken(plaintext) {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENVELOPE_VERSION}.${iv.toString("base64url")}.${authTag.toString("base64url")}.${encrypted.toString("base64url")}`;
}
function decryptOAuthToken(envelope) {
  if (!envelope || typeof envelope !== "string") return null;
  const parts = envelope.split(".");
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) return null;
  try {
    const key = resolveEncryptionKey();
    const iv = Buffer.from(parts[1], "base64url");
    const authTag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      return null;
    }
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES
    });
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}
function createPkcePair() {
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
  return { codeVerifier, codeChallenge };
}

// src/server/spotifyOAuth.ts
var SPOTIFY_AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
var SPOTIFY_TOKEN_URL2 = "https://accounts.spotify.com/api/token";
var SPOTIFY_ME_URL = "https://api.spotify.com/v1/me";
var SPOTIFY_PLAYER_PLAY_URL = "https://api.spotify.com/v1/me/player/play";
var SPOTIFY_IMPORT_SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative"
].join(" ");
var SPOTIFY_SCOPES = [
  "streaming",
  "user-read-email",
  "user-read-private",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-modify-playback-state",
  "user-read-playback-state"
].join(" ");
var STATE_COOKIE_NAME = "oauth_state_nonce";
var SESSION_COOKIE_NAME = "oauth_session";
var STATE_TTL_MS = 10 * 60 * 1e3;
var MAX_PENDING_STATES = 1e3;
var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var MAX_SESSIONS = 5e3;
var globalStore = globalThis;
var pendingStates = globalStore.__melodyXSpotifyPendingStates ??= /* @__PURE__ */ new Map();
var spotifySessions = globalStore.__melodyXSpotifySessions ??= /* @__PURE__ */ new Map();
function getAppUrl() {
  const raw = process.env["APP_URL"] || "http://localhost:3000";
  return raw.trim().replace(/\/+$/, "");
}
function getExpectedAppOrigin() {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return "http://localhost:3000";
  }
}
function getSpotifyRedirectUri() {
  return `${getAppUrl()}/auth/callback`;
}
function isAllowedOAuthMutationOrigin(originHeader, allowedOrigins) {
  if (!originHeader || typeof originHeader !== "string") return false;
  if (originHeader === getExpectedAppOrigin()) return true;
  if (allowedOrigins && allowedOrigins.size > 0) {
    return isOriginAllowed({ originHeader, hostHeader: void 0, allowedOrigins });
  }
  return false;
}
function getSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/"
  };
}
function getStateCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/auth/callback"
  };
}
function sha256Hex(value) {
  return crypto2.createHash("sha256").update(value, "utf8").digest("hex");
}
function createOAuthState() {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto2.randomBytes(32).toString("hex");
  const nonce = crypto2.randomBytes(32).toString("hex");
  const { codeVerifier, codeChallenge } = createPkcePair();
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS
  });
  return { state, nonce, codeVerifier, codeChallenge };
}
function consumeOAuthStateEntry(incomingState, cookieNonce) {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false };
  const expectedBuf = Buffer.from(entry.nonceHash, "utf8");
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), "utf8");
  const valid = expectedBuf.length === actualBuf.length && crypto2.timingSafeEqual(expectedBuf, actualBuf);
  return valid ? { valid: true, codeVerifier: entry.codeVerifier } : { valid: false };
}
function decryptSpotifyRefreshToken(session) {
  if (!session?.encryptedRefreshToken) return null;
  return decryptOAuthToken(session.encryptedRefreshToken);
}
function saveSpotifySession(entry) {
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
function getSpotifySession(sessionId) {
  if (!sessionId) return null;
  const entry = spotifySessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAtMs <= Date.now()) {
    spotifySessions.delete(sessionId);
    return null;
  }
  return entry;
}
function deleteSpotifySession(sessionId) {
  if (sessionId) spotifySessions.delete(sessionId);
}
function encodeBasicAuthHeader(clientId, clientSecret) {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")}`;
}
async function getValidSpotifySession(sessionId, fetchFn = fetch) {
  const session = getSpotifySession(sessionId);
  if (!session) return null;
  if (Date.now() < session.accessTokenExpiresAtMs - 6e4) {
    return session;
  }
  const refreshToken = decryptSpotifyRefreshToken(session);
  if (!refreshToken) {
    return session;
  }
  const clientId = process.env["SPOTIFY_CLIENT_ID"]?.trim();
  const clientSecret = process.env["SPOTIFY_CLIENT_SECRET"]?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  try {
    const response = await fetchFn(SPOTIFY_TOKEN_URL2, {
      method: "POST",
      headers: {
        Authorization: encodeBasicAuthHeader(clientId, clientSecret),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken
      })
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        spotifySessions.delete(session.sessionId);
        return null;
      }
      return session;
    }
    const tokenData = await response.json();
    if (!tokenData.access_token) {
      return session;
    }
    const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
    const updated = {
      ...session,
      accessToken: tokenData.access_token,
      encryptedRefreshToken: tokenData.refresh_token ? encryptOAuthToken(tokenData.refresh_token) : session.encryptedRefreshToken,
      accessTokenExpiresAtMs: Date.now() + expiresInSec * 1e3,
      scope: tokenData.scope ?? session.scope
    };
    spotifySessions.set(session.sessionId, updated);
    return updated;
  } catch {
    return session;
  }
}
function buildSpotifyAuthorizeUrl(clientId, state, purpose = "full", codeChallenge) {
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: getSpotifyRedirectUri(),
    scope: purpose === "import" ? SPOTIFY_IMPORT_SCOPES : SPOTIFY_SCOPES,
    state,
    show_dialog: "true"
  });
  if (codeChallenge) {
    params.set("code_challenge_method", "S256");
    params.set("code_challenge", codeChallenge);
  }
  return `${SPOTIFY_AUTHORIZE_URL}?${params.toString()}`;
}
async function exchangeSpotifyCodeForSession(params) {
  const fetchFn = params.fetchFn ?? fetch;
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: getSpotifyRedirectUri()
  });
  if (params.codeVerifier) {
    form.set("code_verifier", params.codeVerifier);
  }
  const tokenResp = await fetchFn(SPOTIFY_TOKEN_URL2, {
    method: "POST",
    headers: {
      Authorization: encodeBasicAuthHeader(params.clientId, params.clientSecret),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: form
  });
  const tokenData = await tokenResp.json().catch(() => null);
  if (!tokenResp.ok || !tokenData?.access_token) {
    throw new Error(
      tokenData?.error_description || tokenData?.error || "Spotify token exchange failed."
    );
  }
  let user = {
    id: "spotify-user",
    displayName: "Spotify Account",
    product: "open",
    isPremium: false,
    country: null
  };
  try {
    const profileResp = await fetchFn(SPOTIFY_ME_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json"
      }
    });
    if (profileResp.ok) {
      const profile = await profileResp.json();
      const product = (profile.product || "open").toLowerCase();
      user = {
        id: profile.id || "spotify-user",
        displayName: profile.display_name?.trim() || profile.id || "Spotify Account",
        product,
        isPremium: product === "premium",
        country: profile.country ?? null
      };
    }
  } catch {
  }
  const now = Date.now();
  const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
  const sessionId = crypto2.randomBytes(32).toString("hex");
  const entry = {
    sessionId,
    accessToken: tokenData.access_token,
    encryptedRefreshToken: tokenData.refresh_token ? encryptOAuthToken(tokenData.refresh_token) : null,
    accessTokenExpiresAtMs: now + expiresInSec * 1e3,
    sessionExpiresAtMs: now + SESSION_TTL_MS,
    scope: tokenData.scope ?? SPOTIFY_IMPORT_SCOPES,
    user
  };
  saveSpotifySession(entry);
  return entry;
}
function renderOAuthCallbackHtml(success, errorMessage) {
  const payload = success ? { type: "OAUTH_AUTH_SUCCESS" } : { type: "OAUTH_AUTH_ERROR", error: errorMessage || "Authentication failed" };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success ? "Spotify connected successfully. This window will close automatically." : "Spotify sign-in failed. You can close this window and try again.";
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
function extractSpotifyPlaylistId(input) {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("spotify:playlist:")) {
    const id = trimmed.slice("spotify:playlist:".length).trim();
    return isValidSpotifyBase62Id(id) ? id : null;
  }
  if (isValidSpotifyBase62Id(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() === "open.spotify.com" || parsed.hostname.toLowerCase().endsWith(".spotify.com")) {
      const segments = parsed.pathname.split("/").filter(Boolean);
      const idx = segments.indexOf("playlist");
      const candidate = idx !== -1 ? segments[idx + 1] : void 0;
      return candidate && isValidSpotifyBase62Id(candidate) ? candidate : null;
    }
  } catch {
    return null;
  }
  return null;
}

// src/server/googleOAuth.ts
var GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
var GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
var GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
var YOUTUBE_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels";
var GOOGLE_YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly"
].join(" ");
var GOOGLE_STATE_COOKIE_NAME = "google_oauth_state_nonce";
var GOOGLE_SESSION_COOKIE_NAME = "google_oauth_session";
var STATE_TTL_MS2 = 10 * 60 * 1e3;
var MAX_PENDING_STATES2 = 1e3;
var MAX_SESSIONS2 = 5e3;
var globalStore2 = globalThis;
var pendingStates2 = globalStore2.__melodyXGooglePendingStates ??= /* @__PURE__ */ new Map();
var googleSessions = globalStore2.__melodyXGoogleSessions ??= /* @__PURE__ */ new Map();
function getGoogleRedirectUri() {
  return `${getAppUrl()}/auth/google/callback`;
}
function getGoogleSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/"
  };
}
function getGoogleStateCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/auth/google/callback"
  };
}
function sha256Hex2(value) {
  return crypto3.createHash("sha256").update(value, "utf8").digest("hex");
}
function createGoogleOAuthState() {
  const now = Date.now();
  for (const [key, entry] of pendingStates2.entries()) {
    if (entry.expiresAt <= now) pendingStates2.delete(key);
  }
  while (pendingStates2.size >= MAX_PENDING_STATES2) {
    const oldestKey = pendingStates2.keys().next().value;
    if (!oldestKey) break;
    pendingStates2.delete(oldestKey);
  }
  const state = crypto3.randomBytes(32).toString("hex");
  const nonce = crypto3.randomBytes(32).toString("hex");
  const { codeVerifier, codeChallenge } = createPkcePair();
  pendingStates2.set(state, {
    nonceHash: sha256Hex2(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS2
  });
  return { state, nonce, codeVerifier, codeChallenge };
}
function consumeGoogleOAuthStateEntry(incomingState, cookieNonce) {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates2.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates2.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false };
  const expectedBuf = Buffer.from(entry.nonceHash, "utf8");
  const actualBuf = Buffer.from(sha256Hex2(cookieNonce), "utf8");
  const valid = expectedBuf.length === actualBuf.length && crypto3.timingSafeEqual(expectedBuf, actualBuf);
  return valid ? { valid: true, codeVerifier: entry.codeVerifier } : { valid: false };
}
function decryptGoogleRefreshToken(session) {
  if (!session?.encryptedRefreshToken) return null;
  return decryptOAuthToken(session.encryptedRefreshToken);
}
function saveGoogleSession(entry) {
  const now = Date.now();
  for (const [key, existing] of googleSessions.entries()) {
    if (existing.sessionExpiresAtMs <= now) googleSessions.delete(key);
  }
  while (googleSessions.size >= MAX_SESSIONS2) {
    const oldestKey = googleSessions.keys().next().value;
    if (!oldestKey) break;
    googleSessions.delete(oldestKey);
  }
  googleSessions.set(entry.sessionId, entry);
}
function getGoogleSession(sessionId) {
  if (!sessionId) return null;
  const entry = googleSessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAtMs <= Date.now()) {
    googleSessions.delete(sessionId);
    return null;
  }
  return entry;
}
function deleteGoogleSession(sessionId) {
  if (sessionId) googleSessions.delete(sessionId);
}
function buildGoogleAuthorizeUrl(clientId, state, codeChallenge) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getGoogleRedirectUri(),
    response_type: "code",
    scope: GOOGLE_YOUTUBE_SCOPES,
    access_type: "offline",
    include_granted_scopes: "true",
    prompt: "consent",
    state
  });
  if (codeChallenge) {
    params.set("code_challenge_method", "S256");
    params.set("code_challenge", codeChallenge);
  }
  return `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`;
}
async function getValidGoogleSession(sessionId, fetchFn = fetch) {
  const session = getGoogleSession(sessionId);
  if (!session) return null;
  if (Date.now() < session.accessTokenExpiresAtMs - 6e4) {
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
  const clientId = process.env["GOOGLE_CLIENT_ID"]?.trim();
  const clientSecret = process.env["GOOGLE_CLIENT_SECRET"]?.trim();
  if (!clientId || !clientSecret) {
    return null;
  }
  try {
    const response = await fetchFn(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json"
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken
      })
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        googleSessions.delete(session.sessionId);
        return null;
      }
      return session;
    }
    const tokenData = await response.json();
    if (!tokenData.access_token) {
      return session;
    }
    const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
    const updated = {
      ...session,
      accessToken: tokenData.access_token,
      encryptedRefreshToken: tokenData.refresh_token ? encryptOAuthToken(tokenData.refresh_token) : session.encryptedRefreshToken,
      accessTokenExpiresAtMs: Date.now() + expiresInSec * 1e3,
      scope: tokenData.scope ?? session.scope
    };
    googleSessions.set(session.sessionId, updated);
    return updated;
  } catch {
    return session;
  }
}
async function exchangeGoogleCodeForSession(params) {
  const fetchFn = params.fetchFn ?? fetch;
  const form = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: getGoogleRedirectUri(),
    grant_type: "authorization_code"
  });
  if (params.codeVerifier) {
    form.set("code_verifier", params.codeVerifier);
  }
  const tokenResp = await fetchFn(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: form
  });
  const tokenData = await tokenResp.json().catch(() => null);
  if (!tokenResp.ok || !tokenData?.access_token) {
    throw new Error(
      tokenData?.error_description || tokenData?.error || "Google token exchange failed."
    );
  }
  let user = {
    id: "youtube-user",
    displayName: "YouTube Account",
    channelHandle: null,
    avatarUrl: null
  };
  try {
    const channelUrl = new URL(YOUTUBE_CHANNELS_URL);
    channelUrl.searchParams.set("part", "snippet");
    channelUrl.searchParams.set("mine", "true");
    const channelResp = await fetchFn(channelUrl.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/json"
      }
    });
    if (channelResp.ok) {
      const data = await channelResp.json();
      const first = data.items?.[0];
      if (first) {
        const avatarCandidate = first.snippet?.thumbnails?.medium?.url ?? first.snippet?.thumbnails?.default?.url ?? null;
        user = {
          id: first.id || "youtube-user",
          displayName: first.snippet?.title?.trim() || "YouTube Account",
          channelHandle: first.snippet?.customUrl?.trim() || null,
          avatarUrl: avatarCandidate && avatarCandidate.startsWith("https://") ? avatarCandidate : null
        };
      }
    }
  } catch {
  }
  const now = Date.now();
  const expiresInSec = Math.max(120, tokenData.expires_in ?? 3600);
  const sessionId = crypto3.randomBytes(32).toString("hex");
  const entry = {
    sessionId,
    accessToken: tokenData.access_token,
    encryptedRefreshToken: tokenData.refresh_token ? encryptOAuthToken(tokenData.refresh_token) : null,
    accessTokenExpiresAtMs: now + expiresInSec * 1e3,
    sessionExpiresAtMs: now + SESSION_TTL_MS,
    scope: tokenData.scope ?? GOOGLE_YOUTUBE_SCOPES,
    user
  };
  saveGoogleSession(entry);
  return entry;
}
async function revokeGoogleToken(token, fetchFn = fetch) {
  if (!token) return;
  try {
    await fetchFn(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ token })
    });
  } catch {
  }
}
function renderGoogleOAuthCallbackHtml(success, errorMessage) {
  const payload = success ? { type: "GOOGLE_OAUTH_AUTH_SUCCESS" } : {
    type: "GOOGLE_OAUTH_AUTH_ERROR",
    error: errorMessage || "Google authorization failed"
  };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success ? "YouTube account connected successfully. This window will close automatically." : "Google sign-in failed. You can close this window and try again.";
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

// src/server/createApp.ts
var APP_VERSION = "1.0.0";
var ALLOWED_PROVIDERS = /* @__PURE__ */ new Set([
  "archive",
  "audius",
  "jiosaavn",
  "openverse",
  "wikimedia",
  "ccmixter",
  "radiobrowser",
  "jamendo",
  "spotify",
  "youtube",
  "mock"
]);
var ALLOWED_TYPES = /* @__PURE__ */ new Set(["track", "album", "artist"]);
var ALLOWED_SORTS = /* @__PURE__ */ new Set([
  "relevance",
  "title",
  "duration-asc",
  "duration-desc",
  "newest"
]);
var MIN_LIMIT = 1;
var MAX_LIMIT2 = 30;
var MIN_PAGE = 1;
var MAX_PAGE = 20;
function parseBoundedInt(raw, fallback, min, max) {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}
function parseProviderList(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parsed = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const valid = [];
  for (const item of parsed) {
    if (!ALLOWED_PROVIDERS.has(item)) {
      throw new MusicEngineError({
        code: "INVALID_QUERY",
        message: `Unsupported provider filter "${item}".`
      });
    }
    if (!valid.includes(item)) {
      valid.push(item);
    }
  }
  return valid.length > 0 ? valid : null;
}
function parseTypeList(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return ["track", "album", "artist"];
  }
  const parsed = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const valid = [];
  for (const item of parsed) {
    if (!ALLOWED_TYPES.has(item)) {
      throw new MusicEngineError({
        code: "INVALID_QUERY",
        message: `Unsupported entity type "${item}".`
      });
    }
    if (!valid.includes(item)) {
      valid.push(item);
    }
  }
  return valid.length > 0 ? valid : ["track", "album", "artist"];
}
function parseSort(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "relevance";
  const normalized = raw.trim().toLowerCase();
  if (!ALLOWED_SORTS.has(normalized)) {
    throw new MusicEngineError({
      code: "INVALID_QUERY",
      message: `Unsupported sort option "${normalized}".`
    });
  }
  return normalized;
}
function sendSafeError(res, error) {
  if (error instanceof MusicEngineError) {
    const status = error.code === "INVALID_QUERY" ? 400 : error.code === "PROVIDER_NOT_CONFIGURED" ? 503 : error.code === "RATE_LIMITED" ? 429 : error.code === "INVALID_CREDENTIALS" ? 502 : 500;
    res.status(status).json({
      error: {
        code: error.code,
        message: error.message
      }
    });
    return;
  }
  serverLogger.error("app_error", "Unhandled discovery API exception", {
    error: error instanceof Error ? error.message : "Unknown error"
  });
  res.status(500).json({
    error: {
      code: "UNKNOWN_ERROR",
      message: "An unexpected error occurred while querying music providers."
    }
  });
}
function createRateLimitMiddleware(limiter, routeGroup) {
  return (req, res, next) => {
    const forwardedFor = req.headers["x-forwarded-for"];
    const forwardedIp = typeof forwardedFor === "string" ? forwardedFor.split(",")[0]?.trim() : Array.isArray(forwardedFor) ? forwardedFor[0]?.trim() : void 0;
    const clientIp = req.ip || forwardedIp || req.socket?.remoteAddress || "unknown";
    const decision = limiter.check(`${routeGroup}:${clientIp}`);
    res.setHeader("RateLimit-Limit", String(decision.limit));
    res.setHeader("RateLimit-Remaining", String(decision.remaining));
    res.setHeader("RateLimit-Reset", String(Math.ceil(decision.resetAtMs / 1e3)));
    if (!decision.allowed) {
      res.setHeader("Retry-After", String(decision.retryAfterSec));
      serverLogger.warn("rate_limit", "Client exceeded API rate limit", {
        routeGroup,
        retryAfterSec: decision.retryAfterSec
      });
      res.status(429).json({
        error: {
          code: "RATE_LIMITED",
          message: `Too many requests. Please wait ${decision.retryAfterSec}s before trying again.`
        }
      });
      return;
    }
    next();
  };
}
function createApiApp(options = {}) {
  const app = express();
  const isProd = options.isProduction ?? (process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL));
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));
  app.use(cookieParser());
  const allowedOrigins = options.allowedOriginsOverride ?? parseAllowedOrigins(process.env.ALLOWED_ORIGINS, process.env.APP_URL, [
    process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
  ]);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (isProd) {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains"
      );
    }
    next();
  });
  const created = options.engine ? null : createMusicEngine();
  const engine = options.engine ?? created.engine;
  const serverSettings = loadServerProviderSettings();
  const oauthFetchFn = options.oauthFetchFn ?? fetch;
  const registeredSpotify = created?.registry.get("spotify");
  const spotifyProvider = options.spotifyProvider ?? (registeredSpotify instanceof SpotifyProvider ? registeredSpotify : new SpotifyProvider({
    clientId: serverSettings.credentials.spotifyClientId,
    clientSecret: serverSettings.credentials.spotifyClientSecret,
    fetchFn: oauthFetchFn
  }));
  const latestSongsService = options.latestSongsService ?? new LatestSongsReferenceService();
  const searchLimiter = new InMemoryRateLimiter({
    windowMs: 6e4,
    maxRequests: options.searchRateLimit ?? parseBoundedInt(process.env.API_SEARCH_RATE_LIMIT, 60, 10, 600)
  });
  const detailLimiter = new InMemoryRateLimiter({
    windowMs: 6e4,
    maxRequests: options.detailRateLimit ?? parseBoundedInt(process.env.API_DETAIL_RATE_LIMIT, 120, 20, 1e3)
  });
  app.get(["/auth/callback", "/auth/callback/"], async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const oauthError = typeof req.query["error"] === "string" ? req.query["error"] : void 0;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : void 0;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : void 0;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME];
    res.clearCookie(STATE_COOKIE_NAME, getStateCookieOptions());
    const stateEntry = consumeOAuthStateEntry(state, stateNonce);
    if (oauthError || !code || !stateEntry.valid) {
      res.status(400).type("html").send(
        renderOAuthCallbackHtml(
          false,
          oauthError || "Invalid or expired Spotify authorization state."
        )
      );
      return;
    }
    const clientId = process.env["SPOTIFY_CLIENT_ID"]?.trim();
    const clientSecret = process.env["SPOTIFY_CLIENT_SECRET"]?.trim();
    if (!clientId || !clientSecret) {
      res.status(500).type("html").send(
        renderOAuthCallbackHtml(
          false,
          "SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are not configured on the server."
        )
      );
      return;
    }
    try {
      const session = await exchangeSpotifyCodeForSession({
        code,
        clientId,
        clientSecret,
        codeVerifier: stateEntry.codeVerifier,
        fetchFn: oauthFetchFn
      });
      res.cookie(SESSION_COOKIE_NAME, session.sessionId, {
        ...getSessionCookieOptions(),
        maxAge: SESSION_TTL_MS
      });
      res.status(200).type("html").send(renderOAuthCallbackHtml(true));
    } catch (err) {
      serverLogger.warn("provider_failure", "Spotify OAuth code exchange failed", {
        error: err instanceof Error ? err.message : "Unknown error"
      });
      res.status(500).type("html").send(
        renderOAuthCallbackHtml(
          false,
          err instanceof Error ? err.message : "Spotify token exchange failed."
        )
      );
    }
  });
  app.get(["/auth/google/callback", "/auth/google/callback/"], async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const oauthError = typeof req.query["error"] === "string" ? req.query["error"] : void 0;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : void 0;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : void 0;
    const stateNonce = req.cookies?.[GOOGLE_STATE_COOKIE_NAME];
    res.clearCookie(GOOGLE_STATE_COOKIE_NAME, getGoogleStateCookieOptions());
    const stateEntry = consumeGoogleOAuthStateEntry(state, stateNonce);
    if (oauthError || !code || !stateEntry.valid) {
      res.status(400).type("html").send(
        renderGoogleOAuthCallbackHtml(
          false,
          oauthError || "Invalid or expired Google authorization state."
        )
      );
      return;
    }
    const clientId = process.env["GOOGLE_CLIENT_ID"]?.trim();
    const clientSecret = process.env["GOOGLE_CLIENT_SECRET"]?.trim();
    if (!clientId || !clientSecret) {
      res.status(500).type("html").send(
        renderGoogleOAuthCallbackHtml(
          false,
          "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the server."
        )
      );
      return;
    }
    try {
      const session = await exchangeGoogleCodeForSession({
        code,
        clientId,
        clientSecret,
        codeVerifier: stateEntry.codeVerifier,
        fetchFn: oauthFetchFn
      });
      res.cookie(GOOGLE_SESSION_COOKIE_NAME, session.sessionId, {
        ...getGoogleSessionCookieOptions(),
        maxAge: SESSION_TTL_MS
      });
      res.status(200).type("html").send(renderGoogleOAuthCallbackHtml(true));
    } catch (err) {
      serverLogger.warn("provider_failure", "Google OAuth code exchange failed", {
        error: err instanceof Error ? err.message : "Unknown error"
      });
      res.status(500).type("html").send(
        renderGoogleOAuthCallbackHtml(
          false,
          err instanceof Error ? err.message : "Google token exchange failed."
        )
      );
    }
  });
  app.use("/api", (req, res, next) => {
    const startMs = Date.now();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Origin");
    const originHeader = req.headers.origin;
    const forwardedHost = typeof req.headers["x-forwarded-host"] === "string" ? req.headers["x-forwarded-host"].split(",")[0] : req.headers.host;
    if (!isOriginAllowed({
      originHeader,
      hostHeader: forwardedHost,
      allowedOrigins
    })) {
      res.status(403).json({
        error: {
          code: "FORBIDDEN_ORIGIN",
          message: "Cross-origin API access from this origin is not permitted."
        }
      });
      return;
    }
    if (originHeader) {
      res.setHeader("Access-Control-Allow-Origin", originHeader);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Accept, Content-Type");
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    res.on("finish", () => {
      serverLogger.recordHttpMetric({
        route: req.path,
        status: res.statusCode,
        durationMs: Date.now() - startMs,
        isSearch: req.path === "/music/search"
      });
    });
    next();
  });
  app.get(
    ["/api/auth/url", "/api/auth/spotify/url"],
    createRateLimitMiddleware(detailLimiter, "spotify-auth"),
    (req, res) => {
      const clientId = process.env["SPOTIFY_CLIENT_ID"]?.trim();
      const clientSecret = process.env["SPOTIFY_CLIENT_SECRET"]?.trim();
      if (!clientId || !clientSecret) {
        res.status(503).json({
          error: {
            code: "PROVIDER_NOT_CONFIGURED",
            message: "Spotify OAuth requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Settings > Secrets."
          },
          callbackUrl: getSpotifyRedirectUri()
        });
        return;
      }
      const purposeParam = typeof req.query.purpose === "string" && req.query.purpose.trim().toLowerCase() === "import" ? "import" : "full";
      const { state, nonce, codeChallenge } = createOAuthState();
      res.cookie(STATE_COOKIE_NAME, nonce, {
        ...getStateCookieOptions(),
        maxAge: 10 * 60 * 1e3
      });
      res.json({
        url: buildSpotifyAuthorizeUrl(clientId, state, purposeParam, codeChallenge),
        callbackUrl: getSpotifyRedirectUri()
      });
    }
  );
  app.get(
    "/api/auth/status",
    createRateLimitMiddleware(detailLimiter, "spotify-auth"),
    async (req, res) => {
      const sid = req.cookies?.[SESSION_COOKIE_NAME];
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      const configured = Boolean(
        process.env["SPOTIFY_CLIENT_ID"]?.trim() && process.env["SPOTIFY_CLIENT_SECRET"]?.trim()
      );
      res.json({
        connected: Boolean(session),
        configured,
        callbackUrl: getSpotifyRedirectUri(),
        scopes: session ? session.scope.split(/\s+/).filter(Boolean) : [],
        user: session ? session.user : null
      });
    }
  );
  app.post(
    "/api/auth/logout",
    createRateLimitMiddleware(detailLimiter, "spotify-auth"),
    (req, res) => {
      if (!isAllowedOAuthMutationOrigin(req.headers.origin, allowedOrigins)) {
        res.status(403).json({
          error: {
            code: "FORBIDDEN_ORIGIN",
            message: "Origin mismatch on logout request."
          }
        });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME];
      deleteSpotifySession(sid);
      res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
      res.json({ ok: true });
    }
  );
  app.get(
    "/api/spotify/sdk-token",
    createRateLimitMiddleware(detailLimiter, "spotify-sdk"),
    async (req, res) => {
      const sid = req.cookies?.[SESSION_COOKIE_NAME];
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: "UNAUTHORIZED",
            message: "Connect your Spotify account to enable Web Playback SDK."
          }
        });
        return;
      }
      if (!session.user.isPremium) {
        res.status(403).json({
          error: {
            code: "PREMIUM_REQUIRED",
            message: "Spotify Web Playback SDK requires Spotify Premium. Official Spotify Embed will be used instead."
          }
        });
        return;
      }
      res.json({
        accessToken: session.accessToken,
        expiresAtMs: session.accessTokenExpiresAtMs,
        isPremium: true,
        user: session.user
      });
    }
  );
  app.post(
    "/api/spotify/play",
    createRateLimitMiddleware(detailLimiter, "spotify-play"),
    async (req, res) => {
      if (!isAllowedOAuthMutationOrigin(req.headers.origin, allowedOrigins)) {
        res.status(403).json({
          error: {
            code: "FORBIDDEN_ORIGIN",
            message: "Origin validation failed for Spotify playback control."
          }
        });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME];
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: "UNAUTHORIZED",
            message: "Connect your Spotify account first."
          }
        });
        return;
      }
      const body = req.body ?? {};
      const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
      const trackUri = typeof body.trackUri === "string" ? body.trackUri.trim() : "";
      const positionMs = typeof body.positionMs === "number" && Number.isFinite(body.positionMs) && body.positionMs >= 0 && body.positionMs <= 864e5 ? Math.round(body.positionMs) : 0;
      if (!/^[a-zA-Z0-9_-]{8,128}$/.test(deviceId)) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "Valid Spotify Web Playback deviceId is required."
          }
        });
        return;
      }
      const uriMatch = /^spotify:track:([a-zA-Z0-9]{15,30})$/.exec(trackUri);
      if (!uriMatch) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "Valid Spotify track URI (spotify:track:...) is required."
          }
        });
        return;
      }
      try {
        const playUrl = `${SPOTIFY_PLAYER_PLAY_URL}?device_id=${encodeURIComponent(deviceId)}`;
        const upstream = await oauthFetchFn(playUrl, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            uris: [trackUri],
            position_ms: positionMs
          })
        });
        if (upstream.status === 204 || upstream.ok) {
          res.json({ ok: true });
          return;
        }
        const errPayload = await upstream.json().catch(() => null);
        res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({
          error: {
            code: "SPOTIFY_PLAY_FAILED",
            message: errPayload?.error?.message || `Spotify player returned HTTP ${upstream.status}.`
          }
        });
      } catch {
        res.status(500).json({
          error: {
            code: "SPOTIFY_PLAY_FAILED",
            message: "Unable to communicate with Spotify playback service."
          }
        });
      }
    }
  );
  app.get(
    "/api/spotify/features/:id",
    createRateLimitMiddleware(detailLimiter, "spotify-features"),
    async (req, res) => {
      const trackId = typeof req.params.id === "string" ? req.params.id.trim() : "";
      if (!isValidSpotifyBase62Id(trackId)) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "Invalid Spotify Track ID."
          }
        });
        return;
      }
      try {
        const sid = req.cookies?.[SESSION_COOKIE_NAME];
        const session = await getValidSpotifySession(sid, oauthFetchFn);
        const result = await spotifyProvider.getAudioFeatures(trackId, {
          accessToken: session?.accessToken
        });
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/spotify/playlists",
    createRateLimitMiddleware(detailLimiter, "spotify-playlists"),
    async (req, res) => {
      const sid = req.cookies?.[SESSION_COOKIE_NAME];
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: "UNAUTHORIZED",
            message: "Connect your Spotify account to view your Spotify playlists."
          }
        });
        return;
      }
      try {
        const fetchAll = req.query.all !== "false";
        const offset = parseBoundedInt(req.query.offset, 0, 0, 1e3);
        const limit = parseBoundedInt(req.query.limit, 50, 1, 50);
        const playlists = await spotifyProvider.getUserPlaylists(
          session.accessToken,
          limit,
          void 0,
          { fetchAll, offset, maxItems: 500 }
        );
        res.json({ playlists, user: session.user, total: playlists.length });
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/spotify/playlists/:id/tracks",
    createRateLimitMiddleware(detailLimiter, "spotify-playlists"),
    async (req, res) => {
      const rawParam = typeof req.params.id === "string" ? req.params.id.trim() : "";
      const playlistId = extractSpotifyPlaylistId(rawParam);
      if (!playlistId) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "Invalid Spotify Playlist ID or URL."
          }
        });
        return;
      }
      const sid = req.cookies?.[SESSION_COOKIE_NAME];
      const session = await getValidSpotifySession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: "UNAUTHORIZED",
            message: "Connect your Spotify account to import Spotify playlists."
          }
        });
        return;
      }
      try {
        const offset = parseBoundedInt(req.query.offset, 0, 0, 5e3);
        const limit = parseBoundedInt(req.query.limit, 100, 1, 100);
        const page = await spotifyProvider.getPlaylistTracksPage(playlistId, {
          accessToken: session.accessToken,
          offset,
          limit
        });
        res.json(page);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/spotify/playlists/:id",
    createRateLimitMiddleware(detailLimiter, "spotify-playlists"),
    async (req, res) => {
      const rawParam = typeof req.params.id === "string" ? req.params.id.trim() : "";
      const playlistId = extractSpotifyPlaylistId(rawParam);
      if (!playlistId) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "Invalid Spotify Playlist ID or URL."
          }
        });
        return;
      }
      try {
        const sid = req.cookies?.[SESSION_COOKIE_NAME];
        const session = await getValidSpotifySession(sid, oauthFetchFn);
        const playlist = await spotifyProvider.getPlaylist(playlistId, {
          accessToken: session?.accessToken
        });
        if (!playlist) {
          res.status(404).json({
            error: {
              code: "NOT_FOUND",
              message: "Spotify playlist not found."
            }
          });
          return;
        }
        res.json({ playlist });
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/auth/google/url",
    createRateLimitMiddleware(detailLimiter, "google-auth"),
    (_req, res) => {
      const clientId = process.env["GOOGLE_CLIENT_ID"]?.trim();
      const clientSecret = process.env["GOOGLE_CLIENT_SECRET"]?.trim();
      if (!clientId || !clientSecret) {
        res.status(503).json({
          error: {
            code: "PROVIDER_NOT_CONFIGURED",
            message: "Google YouTube import requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server."
          },
          callbackUrl: getGoogleRedirectUri()
        });
        return;
      }
      const { state, nonce, codeChallenge } = createGoogleOAuthState();
      res.cookie(GOOGLE_STATE_COOKIE_NAME, nonce, {
        ...getGoogleStateCookieOptions(),
        maxAge: 10 * 60 * 1e3
      });
      res.json({
        url: buildGoogleAuthorizeUrl(clientId, state, codeChallenge),
        callbackUrl: getGoogleRedirectUri()
      });
    }
  );
  app.get(
    "/api/auth/google/status",
    createRateLimitMiddleware(detailLimiter, "google-auth"),
    async (req, res) => {
      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME];
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      const configured = Boolean(
        process.env["GOOGLE_CLIENT_ID"]?.trim() && process.env["GOOGLE_CLIENT_SECRET"]?.trim()
      );
      res.json({
        connected: Boolean(session),
        configured,
        callbackUrl: getGoogleRedirectUri(),
        scopes: session ? session.scope.split(/\s+/).filter(Boolean) : [],
        user: session ? session.user : null
      });
    }
  );
  app.post(
    "/api/auth/google/logout",
    createRateLimitMiddleware(detailLimiter, "google-auth"),
    async (req, res) => {
      if (!isAllowedOAuthMutationOrigin(req.headers.origin, allowedOrigins)) {
        res.status(403).json({
          error: {
            code: "FORBIDDEN_ORIGIN",
            message: "Origin mismatch on Google logout request."
          }
        });
        return;
      }
      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME];
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      if (session) {
        await revokeGoogleToken(
          decryptGoogleRefreshToken(session) ?? session.accessToken,
          oauthFetchFn
        );
      }
      deleteGoogleSession(sid);
      res.clearCookie(GOOGLE_SESSION_COOKIE_NAME, getGoogleSessionCookieOptions());
      res.json({ ok: true });
    }
  );
  app.get(
    "/api/youtube/playlists",
    createRateLimitMiddleware(detailLimiter, "youtube-playlists"),
    async (req, res) => {
      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME];
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: "UNAUTHORIZED",
            message: "Connect your Google account to view your YouTube playlists."
          }
        });
        return;
      }
      try {
        const pageToken = typeof req.query.pageToken === "string" && req.query.pageToken.trim() ? req.query.pageToken.trim().slice(0, 200) : void 0;
        const maxResults = parseBoundedInt(req.query.maxResults, 50, 1, 50);
        const page = await fetchUserYouTubePlaylistsPage({
          accessToken: session.accessToken,
          pageToken,
          maxResults,
          fetchFn: oauthFetchFn
        });
        res.json({ ...page, user: session.user });
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/youtube/playlists/:id/items",
    createRateLimitMiddleware(detailLimiter, "youtube-playlists"),
    async (req, res) => {
      const playlistId = typeof req.params.id === "string" ? req.params.id.trim() : "";
      if (!isValidYouTubePlaylistId(playlistId)) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "Invalid YouTube Playlist ID."
          }
        });
        return;
      }
      const sid = req.cookies?.[GOOGLE_SESSION_COOKIE_NAME];
      const session = await getValidGoogleSession(sid, oauthFetchFn);
      if (!session) {
        res.status(401).json({
          error: {
            code: "UNAUTHORIZED",
            message: "Connect your Google account to import YouTube playlists."
          }
        });
        return;
      }
      try {
        const pageToken = typeof req.query.pageToken === "string" && req.query.pageToken.trim() ? req.query.pageToken.trim().slice(0, 200) : void 0;
        const maxResults = parseBoundedInt(req.query.maxResults, 50, 1, 50);
        const page = await fetchYouTubePlaylistItemsPage({
          accessToken: session.accessToken,
          playlistId,
          pageToken,
          maxResults,
          fetchFn: oauthFetchFn
        });
        res.json(page);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.post(
    "/api/import/match",
    createRateLimitMiddleware(searchLimiter, "import-match"),
    async (req, res) => {
      const body = req.body ?? {};
      if (!Array.isArray(body.tracks) || body.tracks.length === 0) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: 'Provide a non-empty "tracks" array to match.'
          }
        });
        return;
      }
      if (body.tracks.length > 6) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "Maximum 6 tracks may be matched per request batch."
          }
        });
        return;
      }
      const sanitizedInputs = [];
      for (const raw of body.tracks) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw;
        const source = item.source === "youtube" ? "youtube" : "spotify";
        const sourceTrackId = typeof item.sourceTrackId === "string" ? item.sourceTrackId.trim().slice(0, 180) : "";
        const title = typeof item.title === "string" ? item.title.trim().slice(0, 200) : "";
        const artist = typeof item.artist === "string" ? item.artist.trim().slice(0, 200) : "";
        const position = typeof item.position === "number" && Number.isFinite(item.position) && item.position >= 0 ? Math.floor(item.position) : sanitizedInputs.length;
        const album = typeof item.album === "string" && item.album.trim() ? item.album.trim().slice(0, 200) : null;
        const durationSec = typeof item.durationSec === "number" && Number.isFinite(item.durationSec) && item.durationSec > 0 && item.durationSec < 86400 ? Math.round(item.durationSec) : null;
        const isrc = typeof item.isrc === "string" && item.isrc.trim() ? item.isrc.trim().slice(0, 20) : null;
        const artworkUrl = typeof item.artworkUrl === "string" && item.artworkUrl.trim().startsWith("https://") ? item.artworkUrl.trim().slice(0, 2048) : null;
        if (!sourceTrackId || !title) continue;
        sanitizedInputs.push({
          source,
          sourceTrackId,
          position,
          title,
          artist,
          album,
          durationSec,
          isrc,
          artworkUrl
        });
      }
      if (sanitizedInputs.length === 0) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: "No valid track metadata items found in request."
          }
        });
        return;
      }
      const allowYouTubeFallback = body.allowYouTubeFallback !== false;
      const batchSignal = AbortSignal.timeout(process.env.VERCEL ? 6500 : 12e3);
      try {
        const results = await Promise.all(
          sanitizedInputs.map(
            (track) => matchImportedTrack({
              engine,
              track,
              allowYouTubeFallback,
              signal: batchSignal
            })
          )
        );
        res.json({ results });
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/health",
    createRateLimitMiddleware(detailLimiter, "status"),
    (_req, res) => {
      const providers = engine.getProviders();
      const health = engine.getProviderHealth();
      const configuredCount = providers.filter(
        (p) => p.enabled && p.id !== "mock" && p.lifecycleStatus !== "requires-credentials"
      ).length;
      const degradedCount = health.filter(
        (h) => h.availabilityStatus === "degraded" || h.availabilityStatus === "unavailable" || h.availabilityStatus === "rate-limited"
      ).length;
      res.json({
        status: "ok",
        service: "melody-x-api",
        version: APP_VERSION,
        environment: isProd ? "production" : "development",
        runtime: process.env.VERCEL ? "vercel-serverless" : "node-server",
        uptimeSec: Math.round(process.uptime()),
        providers: {
          total: providers.length,
          configuredReal: configuredCount,
          degradedOrDown: degradedCount
        },
        metrics: serverLogger.getMetrics()
      });
    }
  );
  app.get(
    "/api/music/providers",
    createRateLimitMiddleware(detailLimiter, "status"),
    (_req, res) => {
      res.json({
        providers: engine.getProviders(),
        unavailableProviders: UNAVAILABLE_RESEARCHED_PROVIDERS
      });
    }
  );
  app.get(
    "/api/music/providers/health",
    createRateLimitMiddleware(detailLimiter, "status"),
    (_req, res) => {
      res.json({
        checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
        health: engine.getProviderHealth()
      });
    }
  );
  app.get(
    "/api/music/latest",
    createRateLimitMiddleware(detailLimiter, "latest"),
    async (req, res) => {
      const abortController = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded && !res.headersSent) {
          abortController.abort();
        }
      });
      try {
        const bypassCache = req.query.refresh === "true";
        const payload = await latestSongsService.getLatestSongs({
          bypassCache,
          signal: abortController.signal
        });
        res.json(payload);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/music/search",
    createRateLimitMiddleware(searchLimiter, "search"),
    async (req, res) => {
      const abortController = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded && !res.headersSent) {
          abortController.abort();
        }
      });
      try {
        const rawQuery = typeof req.query.q === "string" ? req.query.q.trim() : "";
        if (rawQuery.length > MAX_QUERY_LENGTH) {
          throw new MusicEngineError({
            code: "INVALID_QUERY",
            message: `Search query must be ${MAX_QUERY_LENGTH} characters or fewer.`
          });
        }
        const providers = parseProviderList(req.query.providers);
        const types = parseTypeList(req.query.types);
        const sort = parseSort(req.query.sort);
        const limit = parseBoundedInt(req.query.limit, 12, MIN_LIMIT, MAX_LIMIT2);
        const page = parseBoundedInt(req.query.page, 1, MIN_PAGE, MAX_PAGE);
        const includeMockFallback = req.query.includeMockFallback === "true";
        const bypassCache = req.query.bypassCache === "true";
        const fastSettle = req.query.fastSettle === "true";
        const rawTimeoutMs = typeof req.query.timeoutMs === "string" ? Number.parseInt(req.query.timeoutMs, 10) : Number.NaN;
        const timeoutMs = Number.isFinite(rawTimeoutMs) ? Math.min(Math.max(rawTimeoutMs, 1500), 15e3) : void 0;
        const result = await engine.search({
          query: rawQuery,
          types,
          providers: providers ?? void 0,
          sort,
          limit,
          page,
          includeMockFallback,
          bypassCache,
          timeoutMs,
          fastSettle,
          signal: abortController.signal
        });
        if (!result.fromCache) {
          const hardFailures = result.providerStatuses.filter(
            (p) => (p.status === "error" || p.status === "timeout") && p.durationMs > 0
          );
          const hasSuccessfulProvider = result.providerStatuses.some(
            (p) => p.status === "success" || p.status === "partial"
          );
          if (hardFailures.length > 0) {
            const payload = {
              failedProviders: hardFailures.map((p) => ({
                providerId: p.providerId,
                status: p.status,
                durationMs: p.durationMs
              })),
              fromCache: false
            };
            if (hasSuccessfulProvider) {
              serverLogger.info(
                "provider_failure",
                "Partial provider failure during search",
                payload
              );
            } else {
              serverLogger.warn(
                "provider_failure",
                "All queried providers failed during search",
                payload
              );
            }
          }
          const freshRateLimits = result.providerStatuses.filter(
            (p) => p.status === "rate-limited" && p.durationMs > 0
          );
          if (freshRateLimits.length > 0) {
            serverLogger.info(
              "search",
              "Upstream provider rate-limited; cooldown active",
              {
                rateLimitedProviders: freshRateLimits.map((p) => ({
                  providerId: p.providerId,
                  durationMs: p.durationMs
                }))
              }
            );
          }
        }
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/music/track/:providerId/:id",
    createRateLimitMiddleware(detailLimiter, "detail"),
    async (req, res) => {
      try {
        const { providerId, entityId } = validateSafeEntityParams(
          req.params.providerId,
          req.params.id,
          ALLOWED_PROVIDERS
        );
        const result = await engine.getTrack(providerId, entityId);
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/music/album/:providerId/:id",
    createRateLimitMiddleware(detailLimiter, "detail"),
    async (req, res) => {
      try {
        const { providerId, entityId } = validateSafeEntityParams(
          req.params.providerId,
          req.params.id,
          ALLOWED_PROVIDERS
        );
        const result = await engine.getAlbum(providerId, entityId);
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  app.get(
    "/api/music/artist/:providerId/:id",
    createRateLimitMiddleware(detailLimiter, "detail"),
    async (req, res) => {
      try {
        const { providerId, entityId } = validateSafeEntityParams(
          req.params.providerId,
          req.params.id,
          ALLOWED_PROVIDERS
        );
        const result = await engine.getArtist(providerId, entityId);
        res.json(result);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  const fullSourceCache = /* @__PURE__ */ new Map();
  const FULL_SOURCE_CACHE_TTL_MS = 10 * 6e4;
  const MAX_FULL_SOURCE_CACHE_SIZE = 200;
  app.get(
    "/api/music/full-source",
    createRateLimitMiddleware(detailLimiter, "full-source"),
    async (req, res) => {
      const title = typeof req.query.title === "string" ? req.query.title.trim().slice(0, 140) : "";
      const artist = typeof req.query.artist === "string" ? req.query.artist.trim().slice(0, 140) : "";
      const durationRaw = typeof req.query.duration === "string" ? Number.parseInt(req.query.duration, 10) : 0;
      const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 && durationRaw < 14400 ? durationRaw : void 0;
      const rawMode = typeof req.query.mode === "string" ? req.query.mode.trim().toLowerCase() : "auto";
      const mode = rawMode === "non-youtube" ? "non-youtube" : rawMode === "youtube-fallback" ? "youtube-fallback" : "auto";
      const fullLengthOnly = req.query.fullLengthOnly === "true";
      const excludeProviders = typeof req.query.exclude === "string" ? req.query.exclude.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 15) : [];
      if (!title || !artist) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: 'Both "title" and "artist" query parameters are required.'
          }
        });
        return;
      }
      const excludeKey = [...excludeProviders].sort().join(",");
      const cacheKey = `${mode}::${fullLengthOnly ? "full" : "any"}::${excludeKey}::${title.toLowerCase()}::${artist.toLowerCase()}`;
      const cached = fullSourceCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({
          track: cached.track,
          fromCache: true,
          sourceStage: cached.track?.providerId === "youtube" ? "youtube-fallback" : cached.track ? "non-youtube" : "none"
        });
        return;
      }
      try {
        const resolveStartedAt = Date.now();
        const timeoutMs = process.env.VERCEL ? 4500 : 6e3;
        const signal = AbortSignal.timeout(timeoutMs);
        let track = null;
        if (mode === "youtube-fallback") {
          const resolveYtFn = options.resolveFullSourceTrack ?? findBestYouTubeEmbedForTrack;
          track = await resolveYtFn({
            title,
            artist,
            durationSec,
            signal
          });
        } else if (mode === "non-youtube") {
          track = await resolveBestNonYouTubePlayableTrack({
            engine,
            title,
            artist,
            durationSec,
            excludeProviders,
            preferFullLengthOnly: fullLengthOnly,
            signal
          });
        } else if (options.resolveFullSourceTrack) {
          track = await options.resolveFullSourceTrack({
            title,
            artist,
            durationSec,
            signal
          });
        } else {
          track = await resolveBestNonYouTubePlayableTrack({
            engine,
            title,
            artist,
            durationSec,
            excludeProviders,
            preferFullLengthOnly: fullLengthOnly,
            signal
          });
          if (!track) {
            track = await findBestYouTubeEmbedForTrack({
              title,
              artist,
              durationSec,
              signal
            });
          }
        }
        if (track) {
          engine.recordProviderSuccess(track.providerId, Date.now() - resolveStartedAt);
        }
        if (fullSourceCache.size >= MAX_FULL_SOURCE_CACHE_SIZE) {
          const oldest = fullSourceCache.keys().next().value;
          if (oldest) fullSourceCache.delete(oldest);
        }
        fullSourceCache.set(cacheKey, {
          expiresAt: Date.now() + FULL_SOURCE_CACHE_TTL_MS,
          track
        });
        res.json({
          track,
          fromCache: false,
          sourceStage: track?.providerId === "youtube" ? "youtube-fallback" : track ? "non-youtube" : "none"
        });
      } catch {
        res.json({ track: null, fromCache: false, sourceStage: "none" });
      }
    }
  );
  app.get(
    "/api/music/verify-source",
    createRateLimitMiddleware(detailLimiter, "verify-source"),
    async (req, res) => {
      const url = typeof req.query.url === "string" ? req.query.url.trim() : "";
      const provider = typeof req.query.provider === "string" ? req.query.provider.trim().toLowerCase() : "";
      if (!url || url.length > 2048 || !provider || provider.length > 40) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: 'Valid "url" and "provider" query parameters are required.'
          }
        });
        return;
      }
      try {
        const result = await verifyAudioStreamAccessible({
          url,
          providerId: provider,
          signal: AbortSignal.timeout(process.env.VERCEL ? 2500 : 3e3)
        });
        res.json(result);
      } catch {
        res.json({
          playable: false,
          normalizedUrl: null,
          reason: "Unable to verify audio source accessibility."
        });
      }
    }
  );
  const lyricsCache = /* @__PURE__ */ new Map();
  const LYRICS_CACHE_TTL_MS = 10 * 6e4;
  const MAX_LYRICS_CACHE_SIZE = 200;
  app.get(
    "/api/lyrics",
    createRateLimitMiddleware(detailLimiter, "lyrics"),
    async (req, res) => {
      const title = typeof req.query.title === "string" ? req.query.title.trim().slice(0, 140) : "";
      const artist = typeof req.query.artist === "string" ? req.query.artist.trim().slice(0, 140) : "";
      const album = typeof req.query.album === "string" ? req.query.album.trim().slice(0, 140) : "";
      const durationRaw = typeof req.query.duration === "string" ? Number.parseInt(req.query.duration, 10) : 0;
      const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 && durationRaw < 14400 ? durationRaw : void 0;
      if (!title || !artist) {
        res.status(400).json({
          error: {
            code: "INVALID_QUERY",
            message: 'Both "title" and "artist" query parameters are required for lyrics lookup.'
          }
        });
        return;
      }
      const cacheKey = `${title.toLowerCase()}::${artist.toLowerCase()}::${album.toLowerCase()}`;
      const cached = lyricsCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json(cached.payload);
        return;
      }
      try {
        const payload = await fetchAuthorizedLyricsFromLrclib({
          title,
          artist,
          album: album || void 0,
          durationSec
        });
        if (lyricsCache.size >= MAX_LYRICS_CACHE_SIZE) {
          const oldestKey = lyricsCache.keys().next().value;
          if (oldestKey) lyricsCache.delete(oldestKey);
        }
        lyricsCache.set(cacheKey, {
          expiresAt: Date.now() + LYRICS_CACHE_TTL_MS,
          payload
        });
        res.json(payload);
      } catch (error) {
        sendSafeError(res, error);
      }
    }
  );
  const ALLOWED_OFFLINE_PROVIDERS = /* @__PURE__ */ new Set([
    "internet-archive",
    "jamendo",
    "audius",
    "openverse",
    "wikimedia",
    "ccmixter"
  ]);
  const MAX_OFFLINE_BYTES = 25 * 1024 * 1024;
  app.get(
    "/api/music/offline-stream",
    createRateLimitMiddleware(detailLimiter, "offline"),
    async (req, res) => {
      const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
      const rawProvider = typeof req.query.provider === "string" ? req.query.provider.trim().toLowerCase() : "";
      if (!rawUrl || rawUrl.length > 2048 || !ALLOWED_OFFLINE_PROVIDERS.has(rawProvider)) {
        res.status(400).json({
          error: {
            code: "OFFLINE_NOT_PERMITTED",
            message: "Offline download proxy only accepts allowlisted open-license direct audio providers."
          }
        });
        return;
      }
      const validatedUrl = validateAuthorizedDirectAudioUrl(
        rawUrl,
        rawProvider
      );
      if (!validatedUrl) {
        res.status(403).json({
          error: {
            code: "OFFLINE_URL_REJECTED",
            message: "The requested audio URL is not on the authorized host allowlist."
          }
        });
        return;
      }
      try {
        const { response: upstream } = await fetchWithSafeRedirects({
          url: validatedUrl,
          method: "GET",
          headers: {
            "User-Agent": "MelodyX/1.0 (Authorized Open-License Offline Cache)"
          },
          signal: AbortSignal.timeout(process.env.VERCEL ? 8e3 : 25e3),
          maxRedirects: 3,
          requireHttps: true
        });
        if (!upstream.ok) {
          await upstream.body?.cancel().catch(() => {
          });
          res.status(502).json({
            error: {
              code: "UPSTREAM_UNAVAILABLE",
              message: `Provider returned HTTP ${upstream.status} while fetching authorized audio.`
            }
          });
          return;
        }
        const contentType = upstream.headers.get("content-type") || "";
        if (!contentType.toLowerCase().startsWith("audio/") && !contentType.toLowerCase().includes("octet-stream") && !contentType.toLowerCase().includes("ogg")) {
          await upstream.body?.cancel().catch(() => {
          });
          res.status(415).json({
            error: {
              code: "UNSUPPORTED_MEDIA_TYPE",
              message: "Upstream resource did not return a valid audio content type."
            }
          });
          return;
        }
        const declaredLength = Number(upstream.headers.get("content-length") || "0");
        if (declaredLength > MAX_OFFLINE_BYTES) {
          await upstream.body?.cancel().catch(() => {
          });
          res.status(413).json({
            error: {
              code: "FILE_TOO_LARGE",
              message: "Audio file exceeds the 25 MB browser offline storage limit."
            }
          });
          return;
        }
        const reader = upstream.body?.getReader();
        let buffer;
        if (reader) {
          const chunks = [];
          let totalBytes = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > MAX_OFFLINE_BYTES) {
                await reader.cancel().catch(() => {
                });
                res.status(413).json({
                  error: {
                    code: "FILE_TOO_LARGE",
                    message: "Audio file exceeds the 25 MB browser offline storage limit."
                  }
                });
                return;
              }
              chunks.push(value);
            }
          }
          buffer = Buffer.concat(chunks, totalBytes);
        } else {
          buffer = Buffer.from(await upstream.arrayBuffer());
          if (buffer.byteLength > MAX_OFFLINE_BYTES) {
            res.status(413).json({
              error: {
                code: "FILE_TOO_LARGE",
                message: "Audio file exceeds the 25 MB browser offline storage limit."
              }
            });
            return;
          }
        }
        res.setHeader("Content-Type", contentType || "audio/mpeg");
        res.setHeader("Content-Length", String(buffer.byteLength));
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        res.send(buffer);
      } catch {
        res.status(502).json({
          error: {
            code: "OFFLINE_FETCH_FAILED",
            message: "Failed to retrieve authorized audio stream for offline caching."
          }
        });
      }
    }
  );
  app.use("/api", (_req, res) => {
    res.status(404).json({
      error: {
        code: "NOT_FOUND",
        message: "Requested API endpoint does not exist."
      }
    });
  });
  return app;
}

// src/server/vercelHandler.ts
var cachedApp = null;
function getServerlessApp() {
  if (!cachedApp) {
    cachedApp = createApiApp({ isProduction: process.env.NODE_ENV !== "test" });
  }
  return cachedApp;
}
function normalizeVercelRequestUrl(req) {
  const currentUrl = req.url || "/";
  if (currentUrl.startsWith("/api/") && !currentUrl.startsWith("/api/index") || currentUrl === "/auth/callback" || currentUrl.startsWith("/auth/callback?") || currentUrl.startsWith("/auth/callback/") || currentUrl === "/auth/google/callback" || currentUrl.startsWith("/auth/google/callback?") || currentUrl.startsWith("/auth/google/callback/")) {
    return currentUrl;
  }
  const headerOriginal = typeof req.headers["x-vercel-original-url"] === "string" && req.headers["x-vercel-original-url"] || typeof req.headers["x-forwarded-uri"] === "string" && req.headers["x-forwarded-uri"] || typeof req.headers["x-invoke-path"] === "string" && req.headers["x-invoke-path"] || "";
  if (headerOriginal.startsWith("/api/") || headerOriginal.startsWith("/auth/callback") || headerOriginal.startsWith("/auth/google/callback")) {
    const qIdx = currentUrl.indexOf("?");
    if (!headerOriginal.includes("?") && qIdx !== -1) {
      return `${headerOriginal}${currentUrl.slice(qIdx)}`;
    }
    return headerOriginal;
  }
  if (currentUrl === "/api" || currentUrl.startsWith("/api?") || currentUrl.startsWith("/api/index")) {
    const qIdx = currentUrl.indexOf("?");
    if (qIdx !== -1) {
      const params = new URLSearchParams(currentUrl.slice(qIdx + 1));
      const matchedSubpath = params.get("__path") || params.get("path");
      if (matchedSubpath) {
        params.delete("__path");
        params.delete("path");
        const cleanSub = matchedSubpath.replace(/^\/+/, "");
        const remainingQuery = params.toString();
        return `/api/${cleanSub}${remainingQuery ? `?${remainingQuery}` : ""}`;
      }
    }
  }
  if (!currentUrl.startsWith("/api")) {
    return `/api${currentUrl.startsWith("/") ? "" : "/"}${currentUrl}`;
  }
  return currentUrl;
}
function handler(req, res) {
  req.url = normalizeVercelRequestUrl(req);
  const app = getServerlessApp();
  app(req, res);
}
export {
  handler as default,
  normalizeVercelRequestUrl
};
