import type { AppTheme, UiDesignMode } from '../types/music';

/**
 * Platform-agnostic design tokens shared between Web CSS variables
 * and Expo / React Native StyleSheets.
 */
export interface UiDesignDefinition {
  readonly id: UiDesignMode;
  readonly label: string;
  readonly tagline: string;
  readonly description: string;
  readonly highlights: readonly [string, string, string];
  readonly cardRadiusPx: number;
  readonly controlRadiusPx: number;
  readonly artworkRadiusPx: number;
  readonly useGlassBackdrop: boolean;
  readonly useVinylStage: boolean;
}

export const UI_DESIGNS: Record<UiDesignMode, UiDesignDefinition> = {
  'studio-stage': {
    id: 'studio-stage',
    label: 'Obsidian Studio',
    tagline: 'Precision Hi-Fi Workspace',
    description:
      'Crisp architectural surfaces, geometric neo-grotesque typography, and balanced studio grids engineered for high-density listening.',
    highlights: ['Clean studio grids', 'Razor 1px hairlines', 'Persistent hi-fi dock'],
    cardRadiusPx: 16,
    controlRadiusPx: 12,
    artworkRadiusPx: 12,
    useGlassBackdrop: false,
    useVinylStage: false,
  },
  'editorial-vinyl': {
    id: 'editorial-vinyl',
    label: 'Editorial Vinyl',
    tagline: 'Print Typography & Analog Deck',
    description:
      'High-contrast serif headlines, magazine-grade spacing with hairline rules, and a tactile spinning vinyl turntable in the player.',
    highlights: ['Fraunces editorial serif', 'Interactive vinyl deck', 'Liner-note spotlight'],
    cardRadiusPx: 8,
    controlRadiusPx: 8,
    artworkRadiusPx: 6,
    useGlassBackdrop: false,
    useVinylStage: true,
  },
  'liquid-glass': {
    id: 'liquid-glass',
    label: 'Liquid Glass',
    tagline: 'Spatial Frosted Immersion',
    description:
      'Translucent frosted-glass panels with specular edge highlights, ambient artwork bloom, and floating capsule-dock ergonomics.',
    highlights: ['Frosted backdrop blur', 'Floating spatial dock', 'Ambient artwork aura'],
    cardRadiusPx: 22,
    controlRadiusPx: 16,
    artworkRadiusPx: 18,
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
