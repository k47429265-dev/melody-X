/**
 * Unified Music — Expo / Android Production Configuration (EAS Ready)
 *
 * Keeps zero private secrets in source code; reads only public EXPO_PUBLIC_*
 * configuration at build time for the companion Expo / React Native Android app.
 */

export interface UnifiedExpoConfig {
  readonly name: string;
  readonly slug: string;
  readonly version: string;
  readonly orientation: 'portrait' | 'default';
  readonly scheme: string;
  readonly userInterfaceStyle: 'dark' | 'automatic';
  readonly icon: string;
  readonly splash: {
    readonly image: string;
    readonly resizeMode: 'contain' | 'cover';
    readonly backgroundColor: string;
  };
  readonly android: {
    readonly package: string;
    readonly versionCode: number;
    readonly adaptiveIcon: {
      readonly foregroundImage: string;
      readonly backgroundColor: string;
    };
    readonly permissions: readonly string[];
    readonly blockedPermissions: readonly string[];
    readonly intentFilters: readonly {
      readonly action: string;
      readonly autoVerify?: boolean;
      readonly data: readonly {
        readonly scheme: string;
        readonly host?: string;
        readonly pathPrefix?: string;
      }[];
      readonly category: readonly string[];
    }[];
  };
  readonly web: {
    readonly bundler: 'metro' | 'webpack';
    readonly output: 'single' | 'static';
  };
  readonly plugins: readonly (string | readonly [string, Record<string, unknown>])[];
  readonly extra: {
    readonly apiBaseUrl: string;
    readonly supabaseUrl: string;
    readonly audioSessionPolicy: {
      readonly staysActiveInBackground: boolean;
      readonly shouldDuckAndroid: boolean;
      readonly playThroughEarpieceAndroid: boolean;
      readonly interruptionModeAndroid: 'doNotMix';
    };
    readonly eas: {
      readonly projectId: string;
    };
  };
}

export function createExpoConfig(): UnifiedExpoConfig {
  const appDomain = (process.env.EXPO_PUBLIC_APP_DOMAIN ?? 'unifiedmusic.app').replace(
    /^https?:\/\//,
    '',
  );

  return {
    name: 'Unified Music',
    slug: 'unified-music',
    version: '1.0.0',
    orientation: 'portrait',
    scheme: 'unifiedmusic',
    userInterfaceStyle: 'dark',
    icon: './assets/icon.jpg',
    splash: {
      image: './assets/splash-icon.jpg',
      resizeMode: 'contain',
      backgroundColor: '#0A0A0E',
    },
    android: {
      package: 'com.unifiedmusic.app',
      versionCode: 1,
      adaptiveIcon: {
        foregroundImage: './assets/adaptive-icon.jpg',
        backgroundColor: '#0A0A0E',
      },
      // Least-privilege Android permissions strictly required for streaming & background media
      permissions: [
        'android.permission.INTERNET',
        'android.permission.ACCESS_NETWORK_STATE',
        'android.permission.WAKE_LOCK',
        'android.permission.FOREGROUND_SERVICE',
        'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      ],
      blockedPermissions: [
        'android.permission.RECORD_AUDIO',
        'android.permission.CAMERA',
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.ACCESS_COARSE_LOCATION',
      ],
      intentFilters: [
        {
          action: 'VIEW',
          data: [
            { scheme: 'unifiedmusic', host: 'auth', pathPrefix: '/callback' },
            { scheme: 'unifiedmusic', host: 'auth', pathPrefix: '/reset' },
          ],
          category: ['BROWSABLE', 'DEFAULT'],
        },
        {
          action: 'VIEW',
          autoVerify: true,
          data: [
            { scheme: 'https', host: appDomain, pathPrefix: '/auth/callback' },
            { scheme: 'https', host: appDomain, pathPrefix: '/auth/reset' },
          ],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
    },
    web: {
      bundler: 'metro',
      output: 'single',
    },
    plugins: [
      'expo-router',
      'expo-secure-store',
      [
        'expo-audio',
        {
          microphonePermission: false,
        },
      ],
    ],
    extra: {
      apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? '',
      supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
      audioSessionPolicy: {
        staysActiveInBackground: true,
        shouldDuckAndroid: true,
        playThroughEarpieceAndroid: false,
        interruptionModeAndroid: 'doNotMix',
      },
      eas: {
        projectId: process.env.EAS_PROJECT_ID ?? 'REPLACE_WITH_EAS_PROJECT_ID',
      },
    },
  };
}

export default createExpoConfig;
