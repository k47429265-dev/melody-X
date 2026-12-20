import { Compass, Home, Library } from 'lucide-react';
import {
  MOBILE_BOTTOM_ROUTES,
  useNavigationStore,
  type AppRoute,
} from '../../core';

function isTabActive(tab: AppRoute, activeRoute: AppRoute, viewName: string): boolean {
  if (tab === 'home') {
    return activeRoute === 'home' || viewName === 'home';
  }
  if (tab === 'explore') {
    return (
      activeRoute === 'explore' ||
      activeRoute === 'search' ||
      viewName === 'explore' ||
      viewName === 'search'
    );
  }
  if (tab === 'library') {
    return (
      activeRoute === 'library' ||
      activeRoute === 'playlists' ||
      activeRoute === 'downloads' ||
      viewName === 'library' ||
      viewName === 'playlists' ||
      viewName === 'playlist' ||
      viewName === 'downloads' ||
      viewName === 'history'
    );
  }
  return activeRoute === tab;
}

function renderTabIcon(tab: AppRoute, active: boolean) {
  const strokeWidth = active ? 2.15 : 1.75;
  const className = 'h-[23px] w-[23px] transition-transform duration-200';
  switch (tab) {
    case 'home':
      return <Home className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'explore':
      return <Compass className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'library':
      return <Library className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    default:
      return <Home className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
  }
}

const TAB_LABELS: Partial<Record<AppRoute, string>> = {
  home: 'Flow',
  explore: 'Discover',
  library: 'Library',
};

export function MobileBottomNav() {
  const activeRoute = useNavigationStore((s) => s.activeRoute);
  const currentView = useNavigationStore((s) => s.currentView);
  const navigate = useNavigationStore((s) => s.navigate);

  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed bottom-0 left-0 right-0 z-40 grid md:hidden grid-cols-3 items-center rounded-t-[26px] border-t border-[var(--border-strong)]/60 bg-[var(--bg-player)] px-3 pt-1 pb-safe backdrop-blur-2xl shadow-[0_-12px_40px_rgba(0,0,0,0.62)]"
    >
      {MOBILE_BOTTOM_ROUTES.map((routeId) => {
        const active = isTabActive(routeId, activeRoute, currentView.name);
        const label = TAB_LABELS[routeId] ?? routeId;

        return (
          <button
            key={routeId}
            type="button"
            onClick={() => navigate(routeId)}
            aria-current={active ? 'page' : undefined}
            className={`relative flex min-h-[58px] flex-col items-center justify-center gap-1 rounded-2xl transition-colors duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
              active
                ? 'text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {renderTabIcon(routeId, active)}
            <span
              className={`text-[11px] leading-none tracking-[0.015em] whitespace-nowrap ${
                active ? 'font-semibold' : 'font-medium'
              }`}
            >
              {label}
            </span>
            <span
              aria-hidden="true"
              className={`absolute bottom-0 h-[3px] w-14 rounded-full bg-[var(--accent)] transition-all duration-250 ${
                active
                  ? 'opacity-100 scale-x-100 shadow-[0_0_12px_var(--accent)]'
                  : 'opacity-0 scale-x-50'
              }`}
            />
          </button>
        );
      })}
    </nav>
  );
}

export { MobileBottomNav as BottomNavigation };
