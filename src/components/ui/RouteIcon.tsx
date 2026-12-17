import {
  BarChart3,
  Compass,
  Download,
  Home,
  Library,
  ListMusic,
  Search,
  Settings,
} from 'lucide-react';
import type { AppRoute } from '../../core';

interface RouteIconProps {
  route: AppRoute;
  active?: boolean;
  className?: string;
}

export function RouteIcon({ route, active = false, className = 'h-[18px] w-[18px]' }: RouteIconProps) {
  const strokeWidth = active ? 2.1 : 1.7;

  switch (route) {
    case 'home':
      return <Home className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'explore':
      return <Compass className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'search':
      return <Search className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'library':
      return <Library className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'playlists':
      return <ListMusic className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'downloads':
      return <Download className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'stats':
      return <BarChart3 className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
    case 'settings':
      return <Settings className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
  }
}
