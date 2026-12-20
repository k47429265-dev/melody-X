import type { AppTheme, UiDesignMode } from '../types/music';

/**
 * Platform-agnostic design tokens shared between Web CSS variables
 * and Expo / React Native StyleSheets.
 */
export interface UiDesignDefinition {
  readonly id: UiDesignMode;
  readonly number: number;
  readonly label: string;
  readonly tagline: string;
  readonly badge: string | null;
  readonly description: string;
  readonly fontsLabel: string;
  readonly radiusLabel: string;
  readonly swatches: readonly [string, string, string, string];
  readonly highlights: readonly [string, string, string];
  readonly cardRadiusPx: number;
  readonly controlRadiusPx: number;
  readonly artworkRadiusPx: number;
  readonly isDark: boolean | null;
  readonly usesCuratedPalette: boolean;
  readonly useGlassBackdrop: boolean;
  readonly useVinylStage: boolean;
}

export const DESIGN_DIRECTION_IDS: readonly UiDesignMode[] = [
  'penumbra',
  'marque',
  'cairn',
  'aether',
  'lucidbloom',
  'cirrus',
];

export const CLASSIC_STAGE_IDS: readonly UiDesignMode[] = [
  'studio-stage',
  'editorial-vinyl',
  'liquid-glass',
];

export const UI_DESIGNS: Record<UiDesignMode, UiDesignDefinition> = {
  penumbra: {
    id: 'penumbra',
    number: 1,
    label: 'Penumbra',
    tagline: 'dark mint-teal',
    badge: 'Recommended',
    description:
      'Cinematic dark emerald-obsidian surfaces with soft mint-teal accents, rounded cards, and editorial serif titles.',
    fontsLabel: 'Fraunces + Plus Jakarta',
    radiusLabel: '18px Soft',
    swatches: ['#050807', '#0d1412', '#1a2824', '#7cf0c4'],
    highlights: ['Mint-teal glow accents', 'Obsidian charcoal cards', 'Editorial serif titles'],
    cardRadiusPx: 18,
    controlRadiusPx: 12,
    artworkRadiusPx: 14,
    isDark: true,
    usesCuratedPalette: true,
    useGlassBackdrop: false,
    useVinylStage: false,
  },
  marque: {
    id: 'marque',
    number: 2,
    label: 'Marque',
    tagline: 'violet & lavender',
    badge: null,
    description:
      'Deep violet ink with layered lavender surfaces and geometric Space Grotesk typography.',
    fontsLabel: 'Space Grotesk + Plus Jakarta',
    radiusLabel: '14px Soft',
    swatches: ['#0f0a1e', '#18122e', '#a78bfa', '#c4b5fd'],
    highlights: ['Deep violet canvas', 'Soft lavender glow', 'Geometric display type'],
    cardRadiusPx: 14,
    controlRadiusPx: 10,
    artworkRadiusPx: 10,
    isDark: true,
    usesCuratedPalette: true,
    useGlassBackdrop: false,
    useVinylStage: false,
  },
  cairn: {
    id: 'cairn',
    number: 3,
    label: 'Cairn',
    tagline: 'editorial dark',
    badge: 'Editorial',
    description:
      'High-contrast serif headlines on near-black obsidian, architectural hairline grids, and a crisp mint accent.',
    fontsLabel: 'Playfair Display + Inter',
    radiusLabel: '2px Crisp',
    swatches: ['#09090b', '#141418', '#27272a', '#34d399'],
    highlights: ['Hairline background grid', 'Mint accent precision', 'Analog vinyl turntable'],
    cardRadiusPx: 2,
    controlRadiusPx: 2,
    artworkRadiusPx: 2,
    isDark: true,
    usesCuratedPalette: true,
    useGlassBackdrop: false,
    useVinylStage: true,
  },
  aether: {
    id: 'aether',
    number: 4,
    label: 'Aether',
    tagline: 'bold editorial',
    badge: 'Prismatic',
    description:
      'Brutalist hairline grids, oversized italic serifs, frosted glass cards, and prismatic iridescent borders.',
    fontsLabel: 'Playfair Italic + Space Grotesk',
    radiusLabel: '0px Brutalist',
    swatches: ['#07070c', '#181828', '#f0abfc', '#38bdf8'],
    highlights: ['Prismatic card borders', 'Italic magazine serifs', 'Gradient CTA accents'],
    cardRadiusPx: 0,
    controlRadiusPx: 0,
    artworkRadiusPx: 0,
    isDark: true,
    usesCuratedPalette: true,
    useGlassBackdrop: true,
    useVinylStage: false,
  },
  lucidbloom: {
    id: 'lucidbloom',
    number: 5,
    label: 'Lucidbloom',
    tagline: 'psychedelic gradients',
    badge: null,
    description:
      'Dark cosmic stage with floating liquid gradient clouds, neon pink-to-cyan accents, and playful rounded geometry.',
    fontsLabel: 'Fredoka + Plus Jakarta',
    radiusLabel: '22px Playful',
    swatches: ['#0c0816', '#2a1846', '#f472b6', '#22d3ee'],
    highlights: ['Cosmic ambient blobs', 'Pink & cyan gradients', 'Playful rounded cards'],
    cardRadiusPx: 22,
    controlRadiusPx: 16,
    artworkRadiusPx: 16,
    isDark: true,
    usesCuratedPalette: true,
    useGlassBackdrop: true,
    useVinylStage: false,
  },
  cirrus: {
    id: 'cirrus',
    number: 6,
    label: 'Cirrus',
    tagline: 'light & airy',
    badge: 'Light Theme',
    description:
      'Light, airy daylight surface with soft cloud shadows, pill-shaped controls, and uniform-weight DM Sans type.',
    fontsLabel: 'DM Sans (Uniform 500)',
    radiusLabel: '9999px Pill',
    swatches: ['#f4f7fb', '#ffffff', '#e2e8f0', '#2563eb'],
    highlights: ['Airy daylight canvas', 'Pill-shaped controls', 'Uniform DM Sans weight'],
    cardRadiusPx: 20,
    controlRadiusPx: 9999,
    artworkRadiusPx: 14,
    isDark: false,
    usesCuratedPalette: true,
    useGlassBackdrop: false,
    useVinylStage: false,
  },
  'studio-stage': {
    id: 'studio-stage',
    number: 7,
    label: 'Obsidian Studio',
    tagline: 'Precision Hi-Fi Workspace',
    badge: null,
    description:
      'Crisp architectural surfaces paired with your selected Color Palette below.',
    fontsLabel: 'Plus Jakarta Sans + Manrope',
    radiusLabel: '16px Studio',
    swatches: ['#0A0A0E', '#13131B', '#222230', '#8B5CF6'],
    highlights: ['Uses Color Palette', 'Razor 1px hairlines', 'Balanced studio grids'],
    cardRadiusPx: 16,
    controlRadiusPx: 12,
    artworkRadiusPx: 12,
    isDark: null,
    usesCuratedPalette: false,
    useGlassBackdrop: false,
    useVinylStage: false,
  },
  'editorial-vinyl': {
    id: 'editorial-vinyl',
    number: 8,
    label: 'Editorial Vinyl',
    tagline: 'Print Typography & Analog Deck',
    badge: null,
    description:
      'Fraunces serif headlines with an interactive spinning vinyl turntable synced to your Color Palette.',
    fontsLabel: 'Fraunces + Plus Jakarta',
    radiusLabel: '8px Vinyl',
    swatches: ['#0A0A0E', '#13131B', '#34344A', '#A78BFA'],
    highlights: ['Uses Color Palette', 'Interactive vinyl deck', 'Fraunces serif type'],
    cardRadiusPx: 8,
    controlRadiusPx: 8,
    artworkRadiusPx: 6,
    isDark: null,
    usesCuratedPalette: false,
    useGlassBackdrop: false,
    useVinylStage: true,
  },
  'liquid-glass': {
    id: 'liquid-glass',
    number: 9,
    label: 'Liquid Glass',
    tagline: 'Spatial Frosted Immersion',
    badge: null,
    description:
      'Translucent frosted-glass panels with floating capsule-dock ergonomics synced to your Color Palette.',
    fontsLabel: 'Outfit + Manrope',
    radiusLabel: '22px Glass',
    swatches: ['#0A0A0E', '#1A1A25', '#34344A', '#8B5CF6'],
    highlights: ['Uses Color Palette', 'Frosted backdrop blur', 'Floating spatial dock'],
    cardRadiusPx: 22,
    controlRadiusPx: 16,
    artworkRadiusPx: 18,
    isDark: null,
    usesCuratedPalette: false,
    useGlassBackdrop: true,
    useVinylStage: false,
  },
};

export const THEME_PALETTES: Record<
  AppTheme,
  {
    label: string;
    description: string;
    isDark: boolean;
    canvas: string;
    surface: string;
    surfaceElevated: string;
    surfaceHover: string;
    border: string;
    borderStrong: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    accent: string;
    accentHover: string;
    accentSoft: string;
    accentInk: string;
  }
> = {
  'dark-violet': {
    label: 'Charcoal Violet',
    description: 'Near-black charcoal surfaces with electric violet accents (Default)',
    isDark: true,
    canvas: '#0A0A0E',
    surface: '#121218',
    surfaceElevated: '#181822',
    surfaceHover: '#20202D',
    border: '#242433',
    borderStrong: '#34344A',
    textPrimary: '#F4F4F8',
    textSecondary: '#A8A8BC',
    textMuted: '#72728A',
    accent: '#8B5CF6',
    accentHover: '#9D74FA',
    accentSoft: 'rgba(139, 92, 246, 0.14)',
    accentInk: '#FFFFFF',
  },
  'dark-obsidian': {
    label: 'Obsidian Silver',
    description: 'Monochrome obsidian canvas with muted brushed silver accents',
    isDark: true,
    canvas: '#08090B',
    surface: '#101216',
    surfaceElevated: '#171A20',
    surfaceHover: '#1D2129',
    border: '#22262E',
    borderStrong: '#323845',
    textPrimary: '#F2F4F8',
    textSecondary: '#A4ACB9',
    textMuted: '#6F7785',
    accent: '#E6E9EF',
    accentHover: '#FFFFFF',
    accentSoft: 'rgba(230, 233, 239, 0.12)',
    accentInk: '#090A0D',
  },
  light: {
    label: 'Studio Light',
    description: 'Crisp studio alabaster canvas with deep violet controls',
    isDark: false,
    canvas: '#F6F6FA',
    surface: '#FFFFFF',
    surfaceElevated: '#EFEFF6',
    surfaceHover: '#E6E6F0',
    border: '#E2E2EC',
    borderStrong: '#C8C8DC',
    textPrimary: '#12121A',
    textSecondary: '#4E4E63',
    textMuted: '#76768E',
    accent: '#6D28D9',
    accentHover: '#5B21B6',
    accentSoft: 'rgba(109, 40, 217, 0.10)',
    accentInk: '#FFFFFF',
  },
};

export const OBSIDIAN_TOKENS = {
  colors: THEME_PALETTES['dark-violet'],
  typography: {
    displayFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
    bodyFamily: "'Manrope', system-ui, -apple-system, sans-serif",
    monoFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",
  },
  layout: {
    sidebarWidthPx: 256,
    miniPlayerHeightPx: 84,
    mobileBottomNavHeightPx: 64,
    minTouchTargetPx: 44,
  },
} as const;
