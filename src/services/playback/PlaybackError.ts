import type { ProviderId } from '../../core/types/music';
import { validateSafeExternalPlaybackUrl } from './MediaUrlValidator';

export type PlaybackErrorCode =
  | 'MEDIA_URL_INVALID'
  | 'MEDIA_URL_EXPIRED'
  | 'AUTOPLAY_BLOCKED'
  | 'NETWORK_ERROR'
  | 'DECODE_ERROR'
  | 'UNSUPPORTED_PROVIDER'
  | 'UNAVAILABLE_TRACK'
  | 'EMBED_ERROR'
  | 'EXTERNAL_ONLY'
  | 'UNKNOWN_ERROR';

export interface PlaybackError {
  readonly code: PlaybackErrorCode;
  readonly message: string;
  readonly providerId?: ProviderId;
  readonly retryable: boolean;
  readonly requiresUserGesture?: boolean;
  readonly externalUrl?: string | null;
}

const PROVIDER_BRAND_PATTERNS: readonly RegExp[] = [
  /\b(?:youtube|soundcloud|internet\s+archive|jamendo|audius|openverse|wikimedia\s+commons|wikimedia|spotify|apple\s+music)\b/gi,
  /\bupload\.wikimedia\.org\b/gi,
];

/**
 * Strips music provider names from user-facing playback error messages so
 * playback failures always present as unified catalog errors.
 */
export function sanitizePlaybackErrorMessage(rawMessage: string): string {
  let cleaned = rawMessage;
  for (const pattern of PROVIDER_BRAND_PATTERNS) {
    cleaned = cleaned.replace(pattern, 'the audio source');
  }
  return cleaned
    .replace(/\bthe audio source's\b/gi, 'the source')
    .replace(/\bon the audio source\b/gi, 'externally')
    .replace(/\bfrom the audio source\b/gi, 'right now')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function createPlaybackError(input: {
  code: PlaybackErrorCode;
  message: string;
  providerId?: ProviderId;
  retryable?: boolean;
  requiresUserGesture?: boolean;
  externalUrl?: string | null;
}): PlaybackError {
  return {
    code: input.code,
    message: sanitizePlaybackErrorMessage(input.message),
    providerId: input.providerId,
    retryable: input.retryable ?? false,
    requiresUserGesture: input.requiresUserGesture,
    externalUrl: validateSafeExternalPlaybackUrl(input.externalUrl),
  };
}

/**
 * Classifies HTMLMediaElement errors or runtime playback failures into clean,
 * user-friendly PlaybackError objects without exposing internal details.
 */
export function classifyMediaElementError(
  mediaErrorCode: number | undefined,
  providerId?: ProviderId,
  externalUrl?: string | null,
): PlaybackError {
  // HTMLMediaElement MediaError constants:
  // 1 = MEDIA_ERR_ABORTED, 2 = MEDIA_ERR_NETWORK, 3 = MEDIA_ERR_DECODE, 4 = MEDIA_ERR_SRC_NOT_SUPPORTED
  if (mediaErrorCode === 2) {
    return createPlaybackError({
      code: 'NETWORK_ERROR',
      message: 'Playback interrupted due to a network issue. Check your connection and retry.',
      providerId,
      retryable: true,
      externalUrl,
    });
  }
  if (mediaErrorCode === 3) {
    return createPlaybackError({
      code: 'DECODE_ERROR',
      message: 'This audio format could not be decoded by your browser.',
      providerId,
      retryable: false,
      externalUrl,
    });
  }
  if (mediaErrorCode === 4) {
    return createPlaybackError({
      code: 'MEDIA_URL_EXPIRED',
      message: 'This authorized media stream is unavailable or its temporary link has expired.',
      providerId,
      retryable: true,
      externalUrl,
    });
  }
  return createPlaybackError({
    code: 'UNKNOWN_ERROR',
    message: 'Unable to play this track right now.',
    providerId,
    retryable: true,
    externalUrl,
  });
}

export function isAutoplayBlockedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? String((error as { name?: unknown }).name) : '';
  const msg = 'message' in error ? String((error as { message?: unknown }).message) : '';
  return (
    name === 'NotAllowedError' ||
    msg.toLowerCase().includes('autoplay') ||
    msg.toLowerCase().includes('user didn') ||
    msg.toLowerCase().includes('user gesture')
  );
}
