import { useEffect, useRef, useState } from 'react';
import {
  THEME_PALETTES,
  UI_DESIGNS,
  useLibraryStore,
  useNavigationStore,
  usePlayerStore,
  usePreferencesStore,
} from './core';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { MobileTopBar } from './components/layout/MobileTopBar';
import { NetworkStatusBanner } from './components/layout/NetworkStatusBanner';
import { Sidebar } from './components/layout/Sidebar';
import { AddToPlaylistModal } from './components/music/AddToPlaylistModal';
import { PlaylistModal } from './components/music/PlaylistModal';
import { EmbeddedPlayerHost } from './components/player/EmbeddedPlayerHost';
import { ExpandedPlayer } from './components/player/ExpandedPlayer';
import { MiniPlayer } from './components/player/MiniPlayer';
import { QueueDrawer } from './components/player/QueueDrawer';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { AuthModal } from './features/authentication/AuthModal';
import { useAuthStore } from './features/authentication/authStore';
import { GuestMigrationModal } from './features/authentication/GuestMigrationModal';
import { RecentlyPlayedScreen } from './features/history/RecentlyPlayedScreen';
import { ProfileScreen } from './features/profile/ProfileScreen';
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts';
import { usePlayerTimer } from './hooks/usePlayerTimer';
import { AlbumDetailScreen } from './screens/AlbumDetailScreen';
import { ArtistDetailScreen } from './screens/ArtistDetailScreen';
import { DownloadsScreen } from './screens/DownloadsScreen';
import { ExploreScreen } from './screens/ExploreScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { ListeningStatsScreen } from './screens/ListeningStatsScreen';
import { PlaylistDetailScreen } from './screens/PlaylistDetailScreen';
import { PlaylistsScreen } from './screens/PlaylistsScreen';
import { SettingsScreen } from './screens/SettingsScreen';

function ActiveScreen({ onCreatePlaylist }: { onCreatePlaylist: () => void }) {
  const currentView = useNavigationStore((s) => s.currentView);

  switch (currentView.name) {
    case 'home':
      return <HomeScreen />;
    case 'explore':
      return <ExploreScreen />;
    case 'search':
      return <ExploreScreen focusSearch />;
    case 'library':
      return <LibraryScreen onCreatePlaylist={onCreatePlaylist} />;
    case 'playlists':
      return <PlaylistsScreen onCreatePlaylist={onCreatePlaylist} />;
    case 'downloads':
      return <DownloadsScreen />;
    case 'stats':
      return <ListeningStatsScreen />;
    case 'settings':
      return <SettingsScreen />;
    case 'album':
      return <AlbumDetailScreen albumId={currentView.albumId} />;
    case 'artist':
      return <ArtistDetailScreen artistId={currentView.artistId} />;
    case 'playlist':
      return <PlaylistDetailScreen playlistId={currentView.playlistId} />;
    case 'profile':
      return <ProfileScreen />;
    case 'history':
      return <RecentlyPlayedScreen />;
  }
}

export default function App() {
  const currentView = useNavigationStore((s) => s.currentView);
  const navigate = useNavigationStore((s) => s.navigate);
  const openPlaylist = useNavigationStore((s) => s.openPlaylist);
  const createPlaylist = useLibraryStore((s) => s.createPlaylist);

  const theme = usePreferencesStore((s) => s.theme);
  const uiDesign = usePreferencesStore((s) => s.uiDesign);
  const reducedMotion = usePreferencesStore((s) => s.reducedMotion);
  const initializeAuth = useAuthStore((s) => s.initialize);
  const hasActiveEmbed = usePlayerStore((s) => Boolean(s.activeEmbed));
  const isExpandedPlayerOpen = useNavigationStore((s) => s.isExpandedPlayerOpen);

  const [isCreatePlaylistOpen, setIsCreatePlaylistOpen] = useState(false);
  const mainScrollRef = useRef<HTMLDivElement>(null);

  usePlayerTimer();
  useKeyboardShortcuts();

  // Initialize Supabase Auth session listener & cloud sync on startup
  useEffect(() => {
    void initializeAuth();
  }, [initializeAuth]);

  // Sync active theme token, UI design mode, and Tailwind dark class to document root
  useEffect(() => {
    const root = document.documentElement;
    const palette = THEME_PALETTES[theme];
    const designDef = UI_DESIGNS[uiDesign];
    const effectiveIsDark = designDef.isDark ?? palette.isDark;
    const effectiveThemeColor = designDef.usesCuratedPalette
      ? designDef.swatches[0]
      : palette.canvas;

    root.setAttribute('data-theme', theme);
    root.setAttribute('data-design', uiDesign);
    if (effectiveIsDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', effectiveThemeColor);
    }
  }, [theme, uiDesign]);

  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTo({
        top: 0,
        behavior: reducedMotion ? 'auto' : 'smooth',
      });
    }
  }, [currentView, reducedMotion]);

  return (
    <ErrorBoundary scopeLabel="Melody X">
      <div
        className={`flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] ${
          reducedMotion ? 'motion-reduce' : ''
        }`}
      >
        {/* Keyboard accessibility skip link */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-[var(--accent)] focus:px-4 focus:py-2 focus:text-[13px] focus:font-semibold focus:text-[var(--accent-ink)] focus:shadow-lg"
        >
          Skip to main content
        </a>

        <NetworkStatusBanner />

        {/* Main desktop row: Sidebar + Content Viewport */}
        <div
          className={`flex min-h-0 flex-1 overflow-hidden ${
            uiDesign === 'liquid-glass' ? 'md:gap-3 md:p-3 md:pb-0' : ''
          }`}
        >
          <Sidebar onCreatePlaylist={() => setIsCreatePlaylistOpen(true)} />

          <div
            className={`flex min-w-0 flex-1 flex-col overflow-hidden ${
              uiDesign === 'liquid-glass'
                ? 'md:rounded-[24px] md:border md:border-[var(--specular-border)]'
                : ''
            }`}
          >
            <MobileTopBar />

            <main
              id="main-content"
              ref={mainScrollRef}
              tabIndex={-1}
              className={`relative flex-1 overflow-y-auto overflow-x-hidden app-ambient app-grid-stage ${
                hasActiveEmbed && !isExpandedPlayerOpen
                  ? 'pb-[calc(412px+env(safe-area-inset-bottom,0px))]'
                  : 'pb-[calc(168px+env(safe-area-inset-bottom,0px))]'
              } md:pb-10 focus:outline-none`}
            >
              {/* Cosmic liquid gradient blobs (rendered exclusively in Lucidbloom mode) */}
              <div className="lucidbloom-blobs" aria-hidden="true">
                <div
                  className={`${reducedMotion ? '' : 'animate-blob '}absolute -top-24 -left-20 h-96 w-96 rounded-full bg-fuchsia-600/25 blur-3xl`}
                />
                <div
                  className={`${reducedMotion ? '' : 'animate-blob '}absolute top-1/3 -right-24 h-[26rem] w-[26rem] rounded-full bg-cyan-500/20 blur-3xl`}
                  style={{ animationDelay: '-3s' }}
                />
                <div
                  className={`${reducedMotion ? '' : 'animate-blob '}absolute -bottom-24 left-1/3 h-96 w-96 rounded-full bg-amber-500/15 blur-3xl`}
                  style={{ animationDelay: '-6s' }}
                />
              </div>

              <div className="relative z-10 mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
                <ErrorBoundary
                  key={currentView.name}
                  scopeLabel={`${currentView.name} screen`}
                  onResetHome={() => navigate('home')}
                >
                  <ActiveScreen onCreatePlaylist={() => setIsCreatePlaylistOpen(true)} />
                </ErrorBoundary>
              </div>
            </main>
          </div>
        </div>

        {/* Persistent Mini-Player */}
        <MiniPlayer />

        {/* Mobile / Android Bottom Navigation */}
        <MobileBottomNav />

        {/* Overlays & Global Modals */}
        <EmbeddedPlayerHost />
        <QueueDrawer />
        <ExpandedPlayer />
        <AddToPlaylistModal />
        <AuthModal />
        <GuestMigrationModal />
        <PlaylistModal
          isOpen={isCreatePlaylistOpen}
          mode="create"
          onSubmit={(name, description, isPublic) => {
            const created = createPlaylist(name, description, [], isPublic);
            openPlaylist(created.id);
          }}
          onClose={() => setIsCreatePlaylistOpen(false)}
        />
      </div>
    </ErrorBoundary>
  );
}
