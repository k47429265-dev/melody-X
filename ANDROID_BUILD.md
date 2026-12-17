# Unified Music — Android Production Build Guide (Expo / EAS)

> **Build & Store Hold:** This web workspace does not contain an Android SDK/Gradle toolchain or Expo EAS credentials, so native `.apk`/`.aab` binaries have **not** been compiled or submitted to Google Play. All Expo configuration (`app.config.ts`), EAS profiles (`eas.json`), icon/splash assets (`/assets/`), and shared TypeScript modules are prepared for execution in your Expo EAS environment.

---

## 1. Pre-Configured Android Settings (`app.config.ts` & `eas.json`)

- **App Name:** `Unified Music`
- **Package Identifier:** `com.unifiedmusic.app`
- **Deep Link Scheme:** `unifiedmusic://` (`unifiedmusic://auth/callback`, `unifiedmusic://auth/reset`) + Android App Links (`https://<domain>/auth/callback`, `https://<domain>/auth/reset`)
- **Theme & Splash:** Near-black charcoal background (`#0A0A0E`) with Unified Music icon (`/assets/icon.jpg`, `/assets/adaptive-icon.jpg`, `/assets/splash-icon.jpg`)
- **Least-Privilege Permissions:**
  - Included: `INTERNET`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`
  - Explicitly blocked: `RECORD_AUDIO`, `CAMERA`, `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`
- **Audio Behavior Policy:** Background playback enabled (`staysActiveInBackground: true`), audio focus set to `doNotMix`, navigation ducking enabled (`shouldDuckAndroid: true`), routed to speaker/Bluetooth (`playThroughEarpieceAndroid: false`), paired with `src/services/playback/AudioInterruptionHandler.ts`.

---

## 2. APK vs. AAB Output Formats (`eas.json`)

| Profile | Format | Purpose |
| :--- | :--- | :--- |
| `development` | **APK** (`developmentClient: true`) | Local development & debugging on Android emulator or USB device with Expo Dev Client. |
| `preview` | **APK** (`distribution: "internal"`) | Direct sideloading onto physical Android QA devices to test playback, interruptions, and Supabase auth before Play Store upload. |
| `production` | **AAB** (`buildType: "app-bundle"`) | Required release format for **Google Play Store** (Play Console generates optimized per-device APKs and handles Play App Signing). Auto-increments `versionCode`. |

---

## 3. Prerequisites (Manual Setup)

1. Install Expo / EAS CLI locally:
   ```bash
   npm install -g eas-cli
   eas login
   ```
2. Link the companion Expo React Native project (sharing `src/core/`, `src/services/`, and `src/features/`):
   ```bash
   eas init
   ```
   Copy the generated EAS Project ID into the `EAS_PROJECT_ID` secret/env var (referenced by `app.config.ts`).
3. Configure Expo environment variables (via `eas env:create` or EAS Dashboard — **public client vars only, never server API secrets**):
   - `EXPO_PUBLIC_API_BASE_URL` — HTTPS URL of your deployed Unified Music Express API (e.g. Cloud Run)
   - `EXPO_PUBLIC_SUPABASE_URL` — Supabase Project URL
   - `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — Supabase Publishable Key (`sb_publishable_...`)
   - `EXPO_PUBLIC_APP_DOMAIN` — Production web domain for HTTPS App Links
4. **Icon Recommendation before Play Store submission:** Convert `/assets/icon.jpg` and `/assets/adaptive-icon.jpg` to 1024×1024 PNGs (with transparent padding for the adaptive foreground layer) and update the file extensions in `app.config.ts`.
5. **Android Keystore:** Let EAS Manage Credentials generate and securely store your upload keystore during the first build (`eas credentials -p android`), and enroll in **Google Play App Signing**.

---

## 4. Exact EAS Build Commands (Do Not Submit Until Verified)

```bash
# 1. Build an internal QA APK for physical Android device testing
eas build --platform android --profile preview

# 2. Build a signed Google Play production App Bundle (.aab)
eas build --platform android --profile production

# 3. ONLY after explicit approval & QA sign-off, upload to Google Play Internal Testing track:
# eas submit --platform android --profile production
```

---

## 5. Physical Android Device Verification Checklist

Before authorizing Google Play publication, test the `preview` APK on a real Android device:
- [ ] Cold launch splash screen renders `#0A0A0E` cleanly with no white flash.
- [ ] Direct audio playback streams cleanly from Internet Archive, Audius, Openverse, and Wikimedia Commons.
- [ ] Locking the screen keeps direct audio playing via Foreground Media Service notification controls.
- [ ] Incoming phone call pauses playback (`interruption-began`) and resumes cleanly when the call ends.
- [ ] Unplugging wired headphones or disconnecting Bluetooth pauses playback (`becoming-noisy`) without auto-resuming.
- [ ] YouTube / SoundCloud embeds respect provider policies (note: YouTube IFrame background playback is restricted by YouTube policy).
- [ ] Supabase email verification and password reset deep links (`unifiedmusic://auth/callback`) return to the app and persist sessions in Android Keystore via the chunked SecureStore adapter.
- [ ] Airplane mode switches cleanly to offline state with local playlists & offline mock catalog usable, and syncs queued changes upon reconnection.
