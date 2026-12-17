import {
  getRouteDefinition,
  MOBILE_BOTTOM_ROUTES,
  useNavigationStore,
} from '../../core';
import { RouteIcon } from '../ui/RouteIcon';

export function MobileBottomNav() {
  const activeRoute = useNavigationStore((s) => s.activeRoute);
  const navigate = useNavigationStore((s) => s.navigate);

  return (
    <nav
      aria-label="Mobile navigation"
      className="fixed bottom-0 left-0 right-0 z-40 grid md:hidden h-16 grid-cols-4 items-center border-t border-[var(--border-subtle)] bg-[var(--bg-player)] px-1 backdrop-blur-xl"
    >
      {MOBILE_BOTTOM_ROUTES.map((routeId) => {
        const route = getRouteDefinition(routeId);
        const isActive = activeRoute === routeId;

        return (
          <button
            key={routeId}
            type="button"
            onClick={() => navigate(routeId)}
            aria-current={isActive ? 'page' : undefined}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
              isActive
                ? 'text-[var(--accent-text)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <RouteIcon route={routeId} active={isActive} className="h-5 w-5" />
            <span className="text-[11px] font-medium leading-none tracking-[0.01em] whitespace-nowrap">
              {route.shortLabel}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

export { MobileBottomNav as BottomNavigation };
