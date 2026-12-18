import type { TrackRightsMetadata } from '../../services/music/core/RightsMetadata';
import type {
  MusicProviderId,
  ProviderIntegrationStatus,
  ProviderLifecycleStatus,
} from '../../services/music/core/types';

const PROVIDER_LABELS: Record<MusicProviderId, string> = {
  archive: 'Internet Archive',
  audius: 'Audius',
  openverse: 'Openverse',
  wikimedia: 'Wikimedia',
  ccmixter: 'ccMixter',
  radiobrowser: 'Radio Browser',
  jiosaavn: 'JioSaavn',
  spotify: 'Spotify',
  jamendo: 'Jamendo',
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  mock: 'Local Mock',
};

const PROVIDER_SHORT_STYLES: Record<MusicProviderId, string> = {
  archive: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  audius: 'border-fuchsia-500/30 bg-fuchsia-500/10 text-fuchsia-300',
  openverse: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
  wikimedia: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  ccmixter: 'border-teal-500/30 bg-teal-500/10 text-teal-300',
  radiobrowser: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
  jiosaavn: 'border-teal-400/35 bg-teal-500/15 text-teal-200',
  spotify: 'border-green-500/35 bg-green-500/15 text-green-300',
  jamendo: 'border-violet-500/30 bg-violet-500/10 text-violet-300',
  youtube: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  soundcloud: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  mock: 'border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] text-[var(--text-muted)]',
};

export function getMusicProviderLabel(providerId: MusicProviderId): string {
  return PROVIDER_LABELS[providerId] ?? providerId;
}

export function formatIntegrationStatusLabel(status: ProviderIntegrationStatus): string {
  switch (status) {
    case 'fully-operational':
      return 'Fully Operational';
    case 'configured-and-tested':
      return 'Configured & Tested';
    case 'implemented-not-configured':
      return 'Needs Credentials';
    case 'temporarily-unavailable':
      return 'Temporarily Unavailable';
    case 'not-implemented':
      return 'Not Implemented';
  }
}

export function formatLifecycleStatusLabel(status: ProviderLifecycleStatus): string {
  switch (status) {
    case 'operational':
      return 'Operational';
    case 'tested':
      return 'Tested';
    case 'configured':
      return 'Configured';
    case 'requires-credentials':
      return 'Requires Credentials';
    case 'implemented':
      return 'Implemented';
    case 'temporarily-unavailable':
      return 'Temporarily Unavailable';
    case 'not-implemented':
      return 'Not Implemented';
  }
}

export function formatRightsShortLabel(rights?: TrackRightsMetadata): string | null {
  if (!rights) return null;
  if (rights.licenseId) return rights.licenseId;
  switch (rights.category) {
    case 'public-domain':
      return 'Public Domain';
    case 'creative-commons':
      return 'Creative Commons';
    case 'provider-restricted':
      return rights.playbackPermission === 'official-embed-only'
        ? 'Official Embed'
        : rights.playbackPermission === 'requires-auth'
          ? 'Gated'
          : 'Stream Only';
    case 'unknown':
      return 'Unverified License';
    default:
      return null;
  }
}

interface ProviderBadgeProps {
  providerId: MusicProviderId;
  compact?: boolean;
}

export function ProviderBadge({ providerId, compact = false }: ProviderBadgeProps) {
  return (
    <span
      className={`inline-flex items-center rounded-md border font-medium whitespace-nowrap shrink-0 ${
        compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
      } ${PROVIDER_SHORT_STYLES[providerId]}`}
    >
      {getMusicProviderLabel(providerId)}
    </span>
  );
}
