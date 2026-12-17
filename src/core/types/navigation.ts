/**
 * Shared route registry and navigation views used across Desktop Sidebar,
 * Mobile Bottom Navigation, and future Expo Router screen mapping.
 */

export type AppRoute =
  | 'home'
  | 'explore'
  | 'search'
  | 'library'
  | 'playlists'
  | 'downloads'
  | 'stats'
  | 'settings';

export type RouteView =
  | { readonly name: AppRoute }
  | { readonly name: 'album'; readonly albumId: string }
  | { readonly name: 'artist'; readonly artistId: string }
  | { readonly name: 'playlist'; readonly playlistId: string }
  | { readonly name: 'profile' }
  | { readonly name: 'history' };

export type LibraryTab = 'favorites' | 'albums' | 'artists' | 'playlists' | 'recent';

export type LibrarySortOption = 'recent' | 'title' | 'artist';

export interface RouteDefinition {
  readonly id: AppRoute;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly section: 'discover' | 'personal' | 'system';
  readonly expoPath: string;
}

export const APP_ROUTES: readonly RouteDefinition[] = [
  {
    id: 'home',
    label: 'Home',
    shortLabel: 'Home',
    description: 'Personalized discovery and quick listening',
    section: 'discover',
    expoPath: '/(tabs)/index',
  },
  {
    id: 'explore',
    label: 'Explore',
    shortLabel: 'Explore',
    description: 'New releases, categories, and trending artists',
    section: 'discover',
    expoPath: '/(tabs)/explore',
  },
  {
    id: 'search',
    label: 'Search',
    shortLabel: 'Search',
    description: 'Search songs, artists, albums, and playlists',
    section: 'discover',
    expoPath: '/(tabs)/search',
  },
  {
    id: 'library',
    label: 'Your Library',
    shortLabel: 'Library',
    description: 'Favorites, saved albums, followed artists, and history',
    section: 'personal',
    expoPath: '/(tabs)/library',
  },
  {
    id: 'playlists',
    label: 'Playlists',
    shortLabel: 'Playlists',
    description: 'Custom, smart, and curated track collections',
    section: 'personal',
    expoPath: '/playlists',
  },
  {
    id: 'downloads',
    label: 'Downloads',
    shortLabel: 'Offline',
    description: 'Authorized open-license offline tracks and storage',
    section: 'personal',
    expoPath: '/downloads',
  },
  {
    id: 'stats',
    label: 'Listening Stats',
    shortLabel: 'Stats',
    description: 'Personal listening summaries from recorded playback',
    section: 'personal',
    expoPath: '/stats',
  },
  {
    id: 'settings',
    label: 'Settings',
    shortLabel: 'Settings',
    description: 'Theme, privacy, personalization, and platform status',
    section: 'system',
    expoPath: '/settings',
  },
] as const;

export const MOBILE_BOTTOM_ROUTES: readonly AppRoute[] = [
  'home',
  'explore',
  'search',
  'library',
] as const;

export function getRouteDefinition(route: AppRoute): RouteDefinition {
  return APP_ROUTES.find((r) => r.id === route) ?? APP_ROUTES[0];
}
