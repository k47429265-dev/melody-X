import { ExternalLink, Maximize2, Plus } from 'lucide-react';
import {
  APP_ROUTES,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from '../../core';
import { useAuthStore } from '../../features/authentication/authStore';
import { validateSafeExternalPlaybackUrl } from '../../services/playback/MediaUrlValidator';
import { BrandMark } from '../ui/BrandMark';
import { RouteIcon } from '../ui/RouteIcon';

interface SidebarProps {
  onCreatePlaylist: () => void;
}

export function Sidebar({ onCreatePlaylist }: SidebarProps) {
  const currentView = useNavigationStore((s) => s.currentView);
  const activeRoute = useNavigationStore((s) => s.activeRoute);
  const isExpandedPlayerOpen = useNavigationStore((s) => s.isExpandedPlayerOpen);
  const navigate = useNavigationStore((s) => s.navigate);
  const openPlaylist = useNavigationStore((s) => s.openPlaylist);
  const openProfile = useNavigationStore((s) => s.openProfile);
  const setExpandedPlayerOpen = useNavigationStore((s) => s.setExpandedPlayerOpen);
  const userPlaylists = useLibraryStore((s) => s.userPlaylists);
  const uiDesign = usePreferencesStore((s) => s.uiDesign);
  const activeEmbed = usePlayerStore((s) => s.activeEmbed);
  const safeExternalEmbedUrl = validateSafeExternalPlaybackUrl(activeEmbed?.sourceUrl);

  const authMode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);

  const discoverRoutes = APP_ROUTES.filter((r) => r.section === 'discover');
  const personalRoutes = APP_ROUTES.filter((r) => r.section === 'personal');
  const systemRoutes = APP_ROUTES.filter((r) => r.section === 'system');

  const renderNavGroup = (heading: string, routes: typeof APP_ROUTES) => (
    <div className="space-y-1">
      <p className="px-3 pb-1.5 text-[11px] font-medium tracking-[0.04em] text-[var(--text-muted)]">
        {heading}
      </p>
      {routes.map((route) => {
        const isActive =
          currentView.name === route.id ||
          (currentView.name !== 'album' &&
            currentView.name !== 'artist' &&
            currentView.name !== 'playlist' &&
            currentView.name !== 'profile' &&
            currentView.name !== 'history' &&
            activeRoute === route.id);

        return (
          <button
            key={route.id}
            type="button"
            onClick={() => navigate(route.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`design-control group flex w-full items-center gap-3 px-3 py-2.5 text-left text-[14px] font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 whitespace-nowrap ${
              isActive
                ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
            }`}
          >
            <RouteIcon
              route={route.id}
              active={isActive}
              className={`h-[18px] w-[18px] shrink-0 transition-colors ${
                isActive
                  ? 'text-[var(--accent-text)]'
                  : 'text-[var(--text-muted)] group-hover:text-[var(--text-primary)]'
              }`}
            />
            <span className="truncate">{route.label}</span>
          </button>
        );
      })}
    </div>
  );

  const accountTitle =
    authMode === 'authenticated'
      ? profile?.display_name || user?.email?.split('@')[0] || 'Account'
      : 'Guest Mode';
  const accountSubtitle =
    authMode === 'authenticated'
      ? profile?.username
        ? `@${profile.username} · ${syncStatus}`
        : `Cloud sync · ${syncStatus}`
      : 'Local library · Sign in to sync';

  const asideDesignClass =
    uiDesign === 'liquid-glass'
      ? 'rounded-[24px] border border-[var(--specular-border)] bg-[var(--surface-card)] backdrop-blur-xl shadow-xl shadow-black/25'
      : uiDesign === 'aether' || uiDesign === 'lucidbloom'
        ? 'border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] backdrop-blur-xl'
        : uiDesign === 'editorial-vinyl' || uiDesign === 'cairn'
          ? 'border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)]'
          : 'border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]';

  return (
    <aside
      aria-label="Primary navigation"
      className={`hidden md:flex w-[264px] shrink-0 flex-col transition-all duration-200 ${asideDesignClass}`}
    >
      <div className="flex h-16 items-center px-5 border-b border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => navigate('home')}
          className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <BrandMark />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6">
        {renderNavGroup('Discover', discoverRoutes)}
        {renderNavGroup('Collection', personalRoutes)}

        {/* Quick-access user playlists */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-3 pb-1">
            <p className="text-[11px] font-medium tracking-[0.04em] text-[var(--text-muted)]">
              Your Playlists
            </p>
            <button
              type="button"
              onClick={onCreatePlaylist}
              aria-label="Create playlist"
              title="Create playlist"
              className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          {userPlaylists.length === 0 ? (
            <button
              type="button"
              onClick={onCreatePlaylist}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Create your first playlist</span>
            </button>
          ) : (
            userPlaylists.slice(0, 6).map((playlist) => {
              const isSelected =
                currentView.name === 'playlist' && currentView.playlistId === playlist.id;
              return (
                <button
                  key={playlist.id}
                  type="button"
                  onClick={() => openPlaylist(playlist.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                    isSelected
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="truncate">{playlist.name}</span>
                  <span className="font-mono-tabular text-[11px] text-[var(--text-muted)] shrink-0">
                    {playlist.trackIds.length}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {renderNavGroup('System', systemRoutes)}
      </nav>

      {activeEmbed && !isExpandedPlayerOpen && (
        <div className="border-t border-[var(--border-subtle)] px-3 py-3 space-y-2">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
              {activeEmbed.providerId === 'youtube'
                ? 'YouTube Video'
                : activeEmbed.providerId === 'soundcloud'
                  ? 'SoundCloud Player'
                  : 'Embedded Player'}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              {safeExternalEmbedUrl && (
                <a
                  href={safeExternalEmbedUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open track source externally"
                  title="Open source page"
                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setExpandedPlayerOpen(true)}
                aria-label="Expand video stage"
                title="Expand player"
                className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div
            data-embed-stage="desktop-sidebar"
            aria-label={`${activeEmbed.trackTitle} sidebar player stage`}
            className="h-[200px] w-full rounded-xl border border-[var(--border-subtle)] bg-black/50"
          />
        </div>
      )}

      <div className="border-t border-[var(--border-subtle)] p-4">
        <button
          type="button"
          onClick={() =>
            authMode === 'authenticated' ? openProfile() : openAuthModal('login')
          }
          className="design-control flex w-full items-center justify-between border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
        >
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-[var(--text-primary)] truncate">
              {accountTitle}
            </p>
            <p className="text-[11px] text-[var(--text-muted)] truncate">
              {accountSubtitle}
            </p>
          </div>
          <span className="text-[11px] font-medium text-[var(--accent-text)] whitespace-nowrap shrink-0 ml-2">
            {authMode === 'authenticated' ? 'Profile' : 'Sign In'}
          </span>
        </button>
      </div>
    </aside>
  );
}
