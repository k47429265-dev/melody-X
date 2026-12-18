import type { AvailabilityStatus, PlaybackMethod, ProviderId } from '../types/music';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return '0:00';
  }
  const rounded = Math.floor(totalSeconds);
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function formatTotalDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return '0 min';
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes} min`;
  }
  return minutes === 0 ? `${hours} hr` : `${hours} hr ${minutes} min`;
}

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(value);
}

export function getTimeOfDayGreeting(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function formatProviderLabel(providerId: ProviderId): string {
  switch (providerId) {
    case 'placeholder':
      return 'Local Mock';
    case 'jamendo':
      return 'Jamendo';
    case 'internet-archive':
      return 'Internet Archive';
    case 'audius':
      return 'Audius';
    case 'openverse':
      return 'Openverse Audio';
    case 'wikimedia':
      return 'Wikimedia Commons';
    case 'ccmixter':
      return 'ccMixter';
    case 'radiobrowser':
      return 'Radio Browser';
    case 'jiosaavn':
      return 'JioSaavn';
    case 'spotify':
      return 'Spotify';
    case 'soundcloud':
      return 'SoundCloud';
    case 'youtube':
      return 'YouTube Music';
  }
}

export function formatPlaybackMethodLabel(method: PlaybackMethod): string {
  switch (method) {
    case 'placeholder':
      return 'Demo timer (no live audio stream)';
    case 'direct-audio':
      return 'Authorized direct audio';
    case 'official-embed':
      return 'Official embedded player';
    case 'external-link':
      return 'External source link';
  }
}

export function formatAvailabilityLabel(status: AvailabilityStatus): string {
  switch (status) {
    case 'placeholder':
      return 'Demo Playback';
    case 'available':
      return 'Available';
    case 'region-restricted':
      return 'Region Restricted';
    case 'unavailable':
      return 'Unavailable';
  }
}
