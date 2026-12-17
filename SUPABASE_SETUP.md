# Unified Music — Supabase Setup Guide

This guide walks through configuring a Supabase project for **Unified Music** (Web and Expo / Android) without committing any private secrets.

---

## 1. Create a Supabase Project

1. Sign in at [supabase.com](https://supabase.com) and create a new project.
2. Wait for the PostgreSQL database and Auth service to finish provisioning.
3. Open **Project Settings -> API** and copy:
   - **Project URL** (`https://<project-ref>.supabase.co`)
   - **Publishable Key** (`sb_publishable_...`, recommended) or **Anon Public Key** (`eyJ...`)

> **Security Warning:** Never place your `service_role` key (`sb_secret_...`) or database password in `.env` variables prefixed with `EXPO_PUBLIC_` or `VITE_`, or anywhere inside frontend code. Unified Music's client config resolver automatically rejects service-role keys.

---

## 2. Configure Environment Variables

Copy `.env.example` to `.env` (which is gitignored) and populate:

```bash
EXPO_PUBLIC_SUPABASE_URL="https://<project-ref>.supabase.co"
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY="sb_publishable_..."
# Or if your project still uses legacy anon keys:
# EXPO_PUBLIC_SUPABASE_ANON_KEY="eyJ..."
```

`vite.config.ts` enables `envPrefix: ['VITE_', 'EXPO_PUBLIC_']`, so a single pair of `EXPO_PUBLIC_SUPABASE_*` variables works for both the Vite Web app and the Expo Android companion app. See [`ENVIRONMENT.md`](./ENVIRONMENT.md) for all variables.

---

## 3. Apply SQL Migrations

Apply all four SQL migration files in order using either the **Supabase CLI** or the **Supabase Dashboard SQL Editor**:

### Option A: Supabase CLI
```bash
supabase login
supabase link --project-ref <project-ref>
supabase db push
```

### Option B: Supabase Dashboard SQL Editor
1. Open **SQL Editor** in your Supabase project.
2. Run [`supabase/migrations/20261215000100_initial_schema.sql`](./supabase/migrations/20261215000100_initial_schema.sql) — creates core tables, constraints, indexes, `updated_at` triggers, and the `handle_new_user()` trigger on `auth.users`.
3. Run [`supabase/migrations/20261215000200_rls_and_storage_policies.sql`](./supabase/migrations/20261215000200_rls_and_storage_policies.sql) — enables Row Level Security (RLS) on all tables, adds owner/public-playlist policies, and provisions the `avatars` storage bucket.
4. Run [`supabase/migrations/20261215000300_phase6_providers_and_rights.sql`](./supabase/migrations/20261215000300_phase6_providers_and_rights.sql) — adds `provider_preferences` (owner-only RLS) and `track_rights_metadata` (read-only client cache).
5. Run [`supabase/migrations/20261215000400_phase7_production_optimization.sql`](./supabase/migrations/20261215000400_phase7_production_optimization.sql) — adds composite production indexes, hardens trigger `search_path`, and creates the transaction-safe `reorder_playlist_tracks` RPC.

### Production Backups
- In the Supabase Dashboard under **Database -> Backups**, verify daily automated backups are enabled (Supabase Pro supports Point-in-Time Recovery for production workloads).
- Never run destructive `DROP` or `TRUNCATE` commands against live user tables during upgrades.

---

## 4. Configure Supabase Authentication Redirects

Open **Authentication -> URL Configuration** in the Supabase Dashboard:

1. **Site URL**:
   - Local development: `http://localhost:3000`
   - Production web: your deployed HTTPS origin (e.g., `https://unified-music.example.com`)
2. **Additional Redirect URLs**:
   - `http://localhost:3000/auth/callback`
   - `http://localhost:3000/auth/reset`
   - `https://<your-production-domain>/auth/callback`
   - `https://<your-production-domain>/auth/reset`
   - `unifiedmusic://auth/callback` (Expo Android deep link)
   - `unifiedmusic://auth/reset` (Expo Android password recovery deep link)
3. Under **Authentication -> Providers -> Email**:
   - Enable **Email** provider.
   - Enable **Confirm email** for production email verification.

---

## 5. Android (Expo) Session Persistence & Deep Linking

When building the companion Expo Android app:

1. Install `expo-secure-store` and `expo-linking` in the Expo workspace.
2. Add `"scheme": "unifiedmusic"` to `app.json`.
3. Register the chunked SecureStore adapter on app boot (`app/_layout.tsx`) so Supabase sessions larger than Android SecureStore's 2048-byte entry limit persist safely in Android Keystore:

```ts
import * as SecureStore from 'expo-secure-store';
import {
  configureSupabaseAuthStorage,
  createExpoSecureStoreAdapter,
} from './src/services/supabase/storage';

configureSupabaseAuthStorage(createExpoSecureStoreAdapter(SecureStore));
```

4. Forward incoming deep-link URLs to `handleAuthRedirectUrl(url)` in `src/services/supabase/auth.ts` to complete PKCE email verification and password reset flows.

---

## 6. Verifying RLS with Two Live Accounts

After applying migrations and setting `.env`:
1. Register **User A** and **User B** (confirm both emails).
2. As User A, create one **Private** playlist and one **Public** playlist, favorite a track, and listen past 30 seconds.
3. Sign out and sign in as **User B**:
   - Confirm User B cannot see User A's private playlist, favorites, saved albums, followed artists, listening history, profile, or preferences.
   - Confirm User B can read User A's public playlist read-only and receives an RLS permission denial (`42501`) on any attempted edit or delete.
