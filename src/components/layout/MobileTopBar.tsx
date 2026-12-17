import { ArrowLeft, ListMusic, Settings } from 'lucide-react';
import {
  getRouteDefinition,
  useLibraryStore,
  useNavigationStore,
} from '../../core';
import {
  collectLiveAlbums,
  collectLiveArtists,
} from '../../services/music/charts/catalogLookup';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { BrandMark } from '../ui/BrandMark';

export function MobileTopBar() {
  const currentView = useNavigationStore((s) => s.currentView);
  const history = useNavigationStore((s) => s.history);
  const goBack = useNavigationStore((s) => s.goBack);
  const navigate = useNavigationStore((s) => s.navigate);
  const getUserPlaylistById = useLibraryStore((s) => s.getUserPlaylistById);

  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);
  const canGoBack = history.length > 1;

  const resolveTitle = (): string => {
    switch (currentView.name) {
      case 'album':
        return (
          collectLiveAlbums(discoveredTracks).find((a) => a.id === currentView.albumId)?.title ??
          'Album'
        );
      case 'artist':
        return (
          collectLiveArtists(discoveredTracks).find((a) => a.id === currentView.artistId)?.name ??
          'Artist'
        );
      case 'playlist':
        return getUserPlaylistById(currentView.playlistId)?.name ?? 'Playlist';
      case 'profile':
        return 'Account Profile';
      case 'history':
        return 'Recently Played';
      case 'home':
        return canGoBack ? 'Home' : 'Unified Music';
      default:
        return getRouteDefinition(currentView.name).label;
    }
  };

  return (
    <header className="sticky top-0 z-30 flex md:hidden h-14 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-player)] px-3 backdrop-blur-xl">
      <div className="flex min-w-0 items-center gap-1.5">
        {canGoBack ? (
          <button
            type="button"
            onClick={goBack}
            aria-label="Go back"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
          >
            <ArrowLeft className="h-5 w-5" strokeWidth={1.8} />
          </button>
        ) : (
          <div className="pl-1.5">
            <BrandMark compact />
          </div>
        )}
        <h1 className="font-display text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)] truncate">
          {resolveTitle()}
        </h1>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => navigate('playlists')}
          aria-label="Open Playlists"
          aria-current={currentView.name === 'playlists' ? 'page' : undefined}
          className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
            currentView.name === 'playlists' || currentView.name === 'playlist'
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
          }`}
        >
          <ListMusic className="h-[19px] w-[19px]" strokeWidth={1.8} />
        </button>
        <button
          type="button"
          onClick={() => navigate('settings')}
          aria-label="Open Settings"
          aria-current={currentView.name === 'settings' ? 'page' : undefined}
          className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
            currentView.name === 'settings'
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Settings className="h-[19px] w-[19px]" strokeWidth={1.8} />
        </button>
      </div>
    </header>
  );
}

export { MobileTopBar as TopBar };
