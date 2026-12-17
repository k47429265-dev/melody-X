import { create } from 'zustand';
import type { SearchScope } from '../types/music';
import type { AppRoute, LibraryTab, RouteView } from '../types/navigation';

export interface NavigationState {
  currentView: RouteView;
  activeRoute: AppRoute;
  history: RouteView[];
  isExpandedPlayerOpen: boolean;
  isQueueOpen: boolean;
  libraryTab: LibraryTab;
  searchQuery: string;
  searchScope: SearchScope;
  exploreMood: string;
  addToPlaylistTrackId: string | null;
  navigate: (route: AppRoute) => void;
  openAlbum: (albumId: string) => void;
  openArtist: (artistId: string) => void;
  openPlaylist: (playlistId: string) => void;
  openProfile: () => void;
  openHistory: () => void;
  goBack: () => void;
  canGoBack: () => boolean;
  setExpandedPlayerOpen: (open: boolean) => void;
  toggleExpandedPlayer: () => void;
  setQueueOpen: (open: boolean) => void;
  toggleQueue: () => void;
  setLibraryTab: (tab: LibraryTab) => void;
  setSearchQuery: (query: string) => void;
  setSearchScope: (scope: SearchScope) => void;
  setExploreMood: (mood: string) => void;
  openAddToPlaylistModal: (trackId: string | null) => void;
}

function isSameView(a: RouteView, b: RouteView): boolean {
  if (a.name !== b.name) return false;
  if (a.name === 'album' && b.name === 'album') return a.albumId === b.albumId;
  if (a.name === 'artist' && b.name === 'artist') return a.artistId === b.artistId;
  if (a.name === 'playlist' && b.name === 'playlist') return a.playlistId === b.playlistId;
  return true;
}

function deriveTabFromView(view: RouteView, fallback: AppRoute): AppRoute {
  switch (view.name) {
    case 'home':
    case 'explore':
    case 'search':
    case 'library':
    case 'playlists':
    case 'downloads':
    case 'stats':
    case 'settings':
      return view.name;
    case 'playlist':
      return 'playlists';
    case 'profile':
      return 'settings';
    case 'history':
      return 'library';
    default:
      return fallback;
  }
}

export const useNavigationStore = create<NavigationState>((set, get) => ({
  currentView: { name: 'home' },
  activeRoute: 'home',
  history: [{ name: 'home' }],
  isExpandedPlayerOpen: false,
  isQueueOpen: false,
  libraryTab: 'favorites',
  searchQuery: '',
  searchScope: 'all',
  exploreMood: 'All',
  addToPlaylistTrackId: null,

  navigate: (route) => {
    const nextView: RouteView = { name: route };
    const { currentView, history } = get();
    if (isSameView(currentView, nextView)) {
      set({ isExpandedPlayerOpen: false });
      return;
    }
    set({
      currentView: nextView,
      activeRoute: route,
      history: [...history.slice(-24), nextView],
      isExpandedPlayerOpen: false,
    });
  },

  openAlbum: (albumId) => {
    const nextView: RouteView = { name: 'album', albumId };
    const { currentView, history } = get();
    if (isSameView(currentView, nextView)) {
      set({ isExpandedPlayerOpen: false });
      return;
    }
    set({
      currentView: nextView,
      history: [...history.slice(-24), nextView],
      isExpandedPlayerOpen: false,
    });
  },

  openArtist: (artistId) => {
    const nextView: RouteView = { name: 'artist', artistId };
    const { currentView, history } = get();
    if (isSameView(currentView, nextView)) {
      set({ isExpandedPlayerOpen: false });
      return;
    }
    set({
      currentView: nextView,
      history: [...history.slice(-24), nextView],
      isExpandedPlayerOpen: false,
    });
  },

  openPlaylist: (playlistId) => {
    const nextView: RouteView = { name: 'playlist', playlistId };
    const { currentView, history } = get();
    if (isSameView(currentView, nextView)) {
      set({ isExpandedPlayerOpen: false });
      return;
    }
    set({
      currentView: nextView,
      activeRoute: 'playlists',
      history: [...history.slice(-24), nextView],
      isExpandedPlayerOpen: false,
    });
  },

  openProfile: () => {
    const nextView: RouteView = { name: 'profile' };
    const { currentView, history } = get();
    if (isSameView(currentView, nextView)) {
      set({ isExpandedPlayerOpen: false });
      return;
    }
    set({
      currentView: nextView,
      activeRoute: 'settings',
      history: [...history.slice(-24), nextView],
      isExpandedPlayerOpen: false,
    });
  },

  openHistory: () => {
    const nextView: RouteView = { name: 'history' };
    const { currentView, history } = get();
    if (isSameView(currentView, nextView)) {
      set({ isExpandedPlayerOpen: false });
      return;
    }
    set({
      currentView: nextView,
      activeRoute: 'library',
      history: [...history.slice(-24), nextView],
      isExpandedPlayerOpen: false,
    });
  },

  goBack: () => {
    const { addToPlaylistTrackId, isExpandedPlayerOpen, isQueueOpen, history, activeRoute } =
      get();
    if (addToPlaylistTrackId) {
      set({ addToPlaylistTrackId: null });
      return;
    }
    if (isExpandedPlayerOpen) {
      set({ isExpandedPlayerOpen: false });
      return;
    }
    if (isQueueOpen) {
      set({ isQueueOpen: false });
      return;
    }
    if (history.length <= 1) {
      return;
    }
    const nextHistory = history.slice(0, -1);
    const previousView = nextHistory[nextHistory.length - 1] ?? { name: 'home' };
    set({
      currentView: previousView,
      activeRoute: deriveTabFromView(previousView, activeRoute),
      history: nextHistory,
    });
  },

  canGoBack: () => {
    const { history, isExpandedPlayerOpen, isQueueOpen, addToPlaylistTrackId } = get();
    return (
      Boolean(addToPlaylistTrackId) ||
      isExpandedPlayerOpen ||
      isQueueOpen ||
      history.length > 1
    );
  },

  setExpandedPlayerOpen: (open) =>
    set((state) => ({
      isExpandedPlayerOpen: open,
      isQueueOpen: open ? false : state.isQueueOpen,
    })),

  toggleExpandedPlayer: () =>
    set((state) => ({
      isExpandedPlayerOpen: !state.isExpandedPlayerOpen,
      isQueueOpen: !state.isExpandedPlayerOpen ? false : state.isQueueOpen,
    })),

  setQueueOpen: (open) => set({ isQueueOpen: open }),

  toggleQueue: () => set((state) => ({ isQueueOpen: !state.isQueueOpen })),

  setLibraryTab: (tab) => set({ libraryTab: tab }),

  setSearchQuery: (query) => set({ searchQuery: query }),

  setSearchScope: (scope) => set({ searchScope: scope }),

  setExploreMood: (mood) => set({ exploreMood: mood }),

  openAddToPlaylistModal: (trackId) => set({ addToPlaylistTrackId: trackId }),
}));
