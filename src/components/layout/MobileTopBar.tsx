import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  CircleUserRound,
  ListMusic,
  LogIn,
  LogOut,
  Settings,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import {
  getRouteDefinition,
  useLibraryStore,
  useNavigationStore,
} from '../../core';
import { useAuthStore } from '../../features/authentication/authStore';
import {
  collectLiveAlbums,
  collectLiveArtists,
} from '../../services/music/charts/catalogLookup';
import { usePersonalizationStore } from '../../services/personalization/personalizationStore';
import { BrandMark } from '../ui/BrandMark';

const TOP_LEVEL_ROUTES = new Set(['home', 'explore', 'search', 'library']);

export function MobileTopBar() {
  const currentView = useNavigationStore((s) => s.currentView);
  const history = useNavigationStore((s) => s.history);
  const isQueueOpen = useNavigationStore((s) => s.isQueueOpen);
  const goBack = useNavigationStore((s) => s.goBack);
  const navigate = useNavigationStore((s) => s.navigate);
  const toggleQueue = useNavigationStore((s) => s.toggleQueue);
  const openProfile = useNavigationStore((s) => s.openProfile);
  const getUserPlaylistById = useLibraryStore((s) => s.getUserPlaylistById);
  const discoveredTracks = usePersonalizationStore((s) => s.discoveredTracks);

  const authMode = useAuthStore((s) => s.mode);
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const syncStatus = useAuthStore((s) => s.syncStatus);
  const openAuthModal = useAuthStore((s) => s.openAuthModal);
  const logout = useAuthStore((s) => s.logout);

  const [isAccountSheetOpen, setIsAccountSheetOpen] = useState(false);

  const isTopLevel = TOP_LEVEL_ROUTES.has(currentView.name);
  const showBack = !isTopLevel && history.length > 1;

  useEffect(() => {
    if (!isAccountSheetOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsAccountSheetOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAccountSheetOpen]);

  const resolveDetailTitle = (): string => {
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
      default:
        return getRouteDefinition(currentView.name).label;
    }
  };

  const displayName =
    authMode === 'authenticated'
      ? profile?.display_name || user?.email?.split('@')[0] || 'Account'
      : 'Guest Mode';

  const accountMeta =
    authMode === 'authenticated'
      ? user?.email || `Cloud sync · ${syncStatus}`
      : 'Sign in to sync playlists and favorites across devices';

  return (
    <>
      <header className="sticky top-0 z-30 flex md:hidden flex-col pt-safe bg-gradient-to-b from-[#050807]/95 via-[#050807]/82 to-transparent backdrop-blur-md">
        <div className="flex h-15 items-center justify-between gap-2 px-4">
          <div className="flex min-w-0 items-center gap-2">
            {showBack ? (
              <>
                <button
                  type="button"
                  onClick={goBack}
                  aria-label="Go back"
                  className="flex h-11 w-11 -ml-2 shrink-0 items-center justify-center rounded-full text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
                >
                  <ArrowLeft className="h-5 w-5" strokeWidth={1.9} />
                </button>
                <h1 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)] truncate">
                  {resolveDetailTitle()}
                </h1>
              </>
            ) : (
              <button
                type="button"
                onClick={() => navigate('home')}
                aria-label="Go to Flow home"
                className="flex items-center rounded-xl py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60"
              >
                <BrandMark size="md" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={toggleQueue}
              aria-label="Open playback queue"
              aria-pressed={isQueueOpen}
              className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                isQueueOpen
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-primary)]/90 hover:bg-[var(--bg-surface-elevated)]'
              }`}
            >
              <ListMusic className="h-[22px] w-[22px]" strokeWidth={1.85} />
            </button>

            <button
              type="button"
              onClick={() => setIsAccountSheetOpen(true)}
              aria-label="Open account menu"
              aria-expanded={isAccountSheetOpen}
              aria-haspopup="dialog"
              className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                currentView.name === 'profile' || currentView.name === 'settings'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-primary)]/90 hover:bg-[var(--bg-surface-elevated)]'
              }`}
            >
              <CircleUserRound className="h-[25px] w-[25px]" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </header>

      {/* Account & Settings Bottom Sheet */}
      {isAccountSheetOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden items-end justify-center bg-black/65 backdrop-blur-sm animate-in fade-in duration-150"
          role="dialog"
          aria-modal="true"
          aria-label="Account menu"
          onClick={() => setIsAccountSheetOpen(false)}
        >
          <div
            className="w-full rounded-t-[28px] border-t border-[var(--border-strong)] bg-[#0b1311] px-5 pt-2.5 pb-[calc(24px+env(safe-area-inset-bottom,0px))] shadow-2xl shadow-black/70"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              aria-hidden="true"
              className="mx-auto mb-4 h-1 w-10 rounded-full bg-[var(--text-muted)]/45"
            />

            <div className="flex items-start justify-between gap-3 pb-4 border-b border-[var(--border-subtle)]">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--accent-soft)] text-[var(--accent)]">
                  <User className="h-5 w-5" strokeWidth={1.8} />
                </div>
                <div className="min-w-0">
                  <p className="font-display text-[19px] font-semibold text-[var(--text-primary)] truncate">
                    {displayName}
                  </p>
                  <p className="mt-0.5 text-[12px] text-[var(--text-secondary)] line-clamp-2">
                    {accountMeta}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsAccountSheetOpen(false)}
                aria-label="Close account menu"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-surface-elevated)] hover:text-[var(--text-primary)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-2">
              {authMode === 'authenticated' ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setIsAccountSheetOpen(false);
                      openProfile();
                    }}
                    className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-left transition-colors hover:bg-[var(--bg-surface-elevated)] active:scale-[0.99]"
                  >
                    <span className="flex items-center gap-3 text-[14px] font-medium text-[var(--text-primary)]">
                      <User className="h-[18px] w-[18px] text-[var(--accent)]" strokeWidth={1.8} />
                      <span>Account Profile</span>
                    </span>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setIsAccountSheetOpen(false);
                      openAuthModal('login');
                    }}
                    className="flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[var(--accent)] px-4 text-[14px] font-semibold text-[var(--accent-ink)] transition-colors hover:bg-[var(--accent-hover)] active:scale-[0.99]"
                  >
                    <LogIn className="h-[18px] w-[18px]" strokeWidth={2} />
                    <span>Sign in</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsAccountSheetOpen(false);
                      openAuthModal('register');
                    }}
                    className="flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-[14px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-elevated)] active:scale-[0.99]"
                  >
                    <UserPlus className="h-[18px] w-[18px] text-[var(--accent)]" strokeWidth={1.8} />
                    <span>Create account</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setIsAccountSheetOpen(false);
                  navigate('settings');
                }}
                className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-left transition-colors hover:bg-[var(--bg-surface-elevated)] active:scale-[0.99]"
              >
                <span className="flex items-center gap-3 text-[14px] font-medium text-[var(--text-primary)]">
                  <Settings className="h-[18px] w-[18px] text-[var(--accent)]" strokeWidth={1.8} />
                  <span>Settings</span>
                </span>
                <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
              </button>

              {authMode === 'authenticated' && (
                <button
                  type="button"
                  onClick={() => {
                    setIsAccountSheetOpen(false);
                    void logout();
                  }}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-[13px] font-medium text-rose-300 transition-colors hover:bg-rose-500/10"
                >
                  <LogOut className="h-4 w-4" strokeWidth={1.8} />
                  <span>Sign out</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export { MobileTopBar as TopBar };
