import { sanitizeExternalUrl } from './MusicNormalizer.ts';

export type LicenseCategory =
  | 'public-domain'
  | 'creative-commons'
  | 'free-to-listen'
  | 'free-to-download'
  | 'free-to-redistribute'
  | 'provider-restricted'
  | 'unknown';

export type RightsVerificationStatus = 'verified' | 'unverified' | 'unknown';

export type PlaybackPermission =
  | 'direct-stream-allowed'
  | 'official-embed-only'
  | 'external-link-only'
  | 'requires-auth'
  | 'unavailable';

export type RedistributionPermission =
  | 'allowed'
  | 'allowed-with-attribution'
  | 'non-commercial-only'
  | 'prohibited'
  | 'unknown';

export interface TrackRightsMetadata {
  readonly category: LicenseCategory;
  readonly verificationStatus: RightsVerificationStatus;
  readonly licenseId: string | null;
  readonly licenseName: string;
  readonly licenseUrl: string | null;
  readonly attributionRequired: boolean;
  readonly attributionText: string | null;
  readonly commercialUse: boolean | null;
  readonly derivativesAllowed: boolean | null;
  readonly shareAlikeRequired: boolean | null;
  readonly playbackPermission: PlaybackPermission;
  readonly redistributionPermission: RedistributionPermission;
  readonly notice: string | null;
}

/**
 * Strips HTML markup (such as links inside Wikimedia extmetadata) to plain text safely.
 */
export function stripHtmlToPlainText(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses a Creative Commons or Public Domain license URL/code into explicit normalized rights.
 * Returns null if the string cannot be confidently identified — callers must fall back to `unknown`
 * rather than fabricating a permissive license.
 */
export function parseCreativeCommonsOrPdRights(input: {
  licenseUrl?: string | null;
  licenseCode?: string | null;
  licenseVersion?: string | null;
  creator?: string | null;
  title?: string | null;
  attributionText?: string | null;
  playbackPermission: PlaybackPermission;
  verificationStatus?: RightsVerificationStatus;
  sourceNotice?: string | null;
}): TrackRightsMetadata | null {
  const safeUrl = sanitizeExternalUrl(input.licenseUrl);
  const combined = `${input.licenseCode ?? ''} ${input.licenseUrl ?? ''}`.toLowerCase();

  if (!combined.trim()) {
    return null;
  }

  const creator = (input.creator ?? '').trim();
  const title = (input.title ?? '').trim();
  const defaultAttribution =
    input.attributionText?.trim() ||
    (title && creator ? `"${title}" by ${creator}` : creator || null);

  // Public Domain Mark / CC0
  if (
    combined.includes('publicdomain/zero') ||
    combined.includes('/zero/') ||
    /\bcc0\b/.test(combined)
  ) {
    return {
      category: 'public-domain',
      verificationStatus: input.verificationStatus ?? 'verified',
      licenseId: 'CC0-1.0',
      licenseName: 'CC0 1.0 Universal (Public Domain Dedication)',
      licenseUrl: safeUrl ?? 'https://creativecommons.org/publicdomain/zero/1.0/',
      attributionRequired: false,
      attributionText: defaultAttribution,
      commercialUse: true,
      derivativesAllowed: true,
      shareAlikeRequired: false,
      playbackPermission: input.playbackPermission,
      redistributionPermission: 'allowed',
      notice: input.sourceNotice ?? null,
    };
  }

  if (
    combined.includes('publicdomain/mark') ||
    combined.includes('public domain') ||
    /\bpdm\b/.test(combined) ||
    /\bpd\b/.test(combined)
  ) {
    return {
      category: 'public-domain',
      verificationStatus: input.verificationStatus ?? 'unverified',
      licenseId: 'PDM-1.0',
      licenseName: 'Public Domain',
      licenseUrl: safeUrl ?? 'https://creativecommons.org/publicdomain/mark/1.0/',
      attributionRequired: false,
      attributionText: defaultAttribution,
      commercialUse: true,
      derivativesAllowed: true,
      shareAlikeRequired: false,
      playbackPermission: input.playbackPermission,
      redistributionPermission: 'allowed',
      notice: input.sourceNotice ?? null,
    };
  }

  // Standard Creative Commons licenses (BY, BY-SA, BY-NC, BY-NC-SA, BY-ND, BY-NC-ND)
  const ccMatch =
    /(?:licenses\/|cc[-_\s])(by(?:-(?:nc|nd|sa))*)(?:\/|[-_\s])?(\d\.\d)?/i.exec(
      combined,
    ) ?? /^(by(?:-(?:nc|nd|sa))*)$/i.exec((input.licenseCode ?? '').trim().toLowerCase());

  if (ccMatch) {
    const clauses = ccMatch[1].toLowerCase();
    const version = (ccMatch[2] || input.licenseVersion || '4.0').trim();
    const isNonCommercial = clauses.includes('nc');
    const isNoDerivatives = clauses.includes('nd');
    const isShareAlike = clauses.includes('sa');
    const upperClauses = clauses.toUpperCase();
    const licenseId = `CC-${upperClauses}-${version}`;
    const licenseUrl =
      safeUrl ?? `https://creativecommons.org/licenses/${clauses}/${encodeURIComponent(version)}/`;

    return {
      category: 'creative-commons',
      verificationStatus: input.verificationStatus ?? 'verified',
      licenseId,
      licenseName: `Creative Commons ${upperClauses} ${version}`,
      licenseUrl,
      attributionRequired: true,
      attributionText: defaultAttribution
        ? `${defaultAttribution} (${licenseId})`
        : `Licensed under ${licenseId}`,
      commercialUse: !isNonCommercial,
      derivativesAllowed: !isNoDerivatives,
      shareAlikeRequired: isShareAlike,
      playbackPermission: input.playbackPermission,
      redistributionPermission: isNonCommercial
        ? 'non-commercial-only'
        : 'allowed-with-attribution',
      notice: input.sourceNotice ?? null,
    };
  }

  return null;
}

/**
 * Builds an explicit provider-restricted rights record for services whose content is
 * free to listen via official APIs/embeds but NOT licensed for redistribution or extraction.
 */
export function buildProviderRestrictedRights(input: {
  providerName: string;
  playbackPermission: PlaybackPermission;
  licenseName?: string;
  licenseUrl?: string | null;
  attributionText?: string | null;
  notice?: string | null;
}): TrackRightsMetadata {
  return {
    category: 'provider-restricted',
    verificationStatus: 'verified',
    licenseId: null,
    licenseName: input.licenseName ?? `${input.providerName} Standard Terms (Streaming Only)`,
    licenseUrl: sanitizeExternalUrl(input.licenseUrl),
    attributionRequired: true,
    attributionText: input.attributionText ?? null,
    commercialUse: false,
    derivativesAllowed: false,
    shareAlikeRequired: null,
    playbackPermission: input.playbackPermission,
    redistributionPermission: 'prohibited',
    notice:
      input.notice ??
      `Authorized for playback only through ${input.providerName}'s official API/player. Audio extraction and redistribution are prohibited.`,
  };
}

/**
 * Builds an honest `unknown` rights record whenever provider metadata does not declare
 * a verifiable license. Never fabricates Creative Commons or Public Domain rights.
 */
export function buildUnknownRights(input: {
  playbackPermission: PlaybackPermission;
  attributionText?: string | null;
  licenseUrl?: string | null;
  notice?: string | null;
}): TrackRightsMetadata {
  return {
    category: 'unknown',
    verificationStatus: 'unknown',
    licenseId: null,
    licenseName: 'Unverified / Unknown License',
    licenseUrl: sanitizeExternalUrl(input.licenseUrl),
    attributionRequired: true,
    attributionText: input.attributionText ?? null,
    commercialUse: null,
    derivativesAllowed: null,
    shareAlikeRequired: null,
    playbackPermission: input.playbackPermission,
    redistributionPermission: 'unknown',
    notice:
      input.notice ??
      'Licensing terms could not be automatically verified from provider metadata. Verify rights at the source page before reuse.',
  };
}
