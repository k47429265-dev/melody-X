/**
 * Expo SDK 53/54+ Android Audio Companion Specification (`expo-audio`).
 *
 * NOTE: `expo-av` was deprecated in Expo SDK 53 and removed in SDK 54.
 * When pairing this shared core with an Expo Router Android client, install
 * `expo-audio` and configure its config plugin in `app.json`:
 *
 *   plugins: [
 *     ["expo-audio", { "enableBackgroundPlayback": true, "enableBackgroundRecording": false }]
 *   ]
 *
 * Native Android background audio requires a physical device or Android emulator
 * build (`npx expo run:android`) and is explicitly documented as untested until
 * executed on Android hardware.
 */

export interface ExpoAudioModeConfig {
  readonly playsInSilentMode: boolean;
  readonly shouldPlayInBackground: boolean;
  readonly interruptionModeAndroid: 'doNotMix' | 'duckOthers';
}

export interface ExpoAudioDriver {
  configureAudioSession(config: ExpoAudioModeConfig): Promise<void>;
  loadStream(url: string): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(seconds: number): Promise<void>;
  setVolume(volume: number): Promise<void>;
  release(): Promise<void>;
}

export const RECOMMENDED_EXPO_AUDIO_MODE: ExpoAudioModeConfig = {
  playsInSilentMode: true,
  shouldPlayInBackground: true,
  interruptionModeAndroid: 'duckOthers',
};

export const ANDROID_EXPO_AUDIO_REQUIREMENTS = {
  recommendedPackage: 'expo-audio',
  deprecatedPackage: 'expo-av (removed in Expo SDK 54)',
  configPluginFlag: 'enableBackgroundPlayback: true',
  testedOnPhysicalAndroid: false,
} as const;
