# Unified Music — Database Schema & RLS Reference

All schema definitions live in:
- [`supabase/migrations/20261215000100_initial_schema.sql`](./supabase/migrations/20261215000100_initial_schema.sql)
- [`supabase/migrations/20261215000200_rls_and_storage_policies.sql`](./supabase/migrations/20261215000200_rls_and_storage_policies.sql)

> **Copyright Policy:** Unified Music stores only catalog metadata, user relationships, and authorized provider identifiers (`provider_id`, `provider_track_id`, etc.). Copyrighted audio files are never stored in PostgreSQL or Supabase Storage.

---

## Tables Overview

### 1. `public.profiles`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE` |
| `username` | `TEXT` | Nullable; `CHECK (username ~ '^[a-z0-9_]{3,24}$')`; case-insensitive unique partial index |
| `display_name` | `TEXT` | `NOT NULL DEFAULT ''`; max 80 chars |
| `avatar_url` | `TEXT` | Nullable; `CHECK (avatar_url ~ '^https?://')` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` (auto-maintained by trigger) |

### 2. `public.playlists`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `name` | `TEXT` | `NOT NULL`; trimmed length 1–120 chars |
| `description` | `TEXT` | `NOT NULL DEFAULT ''`; max 500 chars |
| `artwork_url` | `TEXT` | Nullable; safe `http(s)` or local asset path |
| `is_public` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` (auto-maintained by trigger) |

Indexes: `(user_id, updated_at DESC)`, partial index `(updated_at DESC) WHERE is_public = TRUE`.

### 3. `public.playlist_tracks`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `playlist_id` | `UUID` | `NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE` |
| `track_id` | `TEXT` | `NOT NULL` (canonical app track ID) |
| `provider_id` | `TEXT` | `NOT NULL` (`internet-archive`, `jamendo`, `youtube`, `soundcloud`, `placeholder`) |
| `provider_track_id` | `TEXT` | `NOT NULL` (provider-native track identifier) |
| `position` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (position >= 0)` |
| `added_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Constraints & Indexes: `UNIQUE (playlist_id, provider_id, provider_track_id)` prevents duplicate tracks in a playlist; index on `(playlist_id, position ASC)`.

### 4. `public.favorites`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `track_id` | `TEXT` | `NOT NULL` |
| `provider_id` | `TEXT` | `NOT NULL` |
| `provider_track_id` | `TEXT` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Constraints & Indexes: `UNIQUE (user_id, provider_id, provider_track_id)`; index on `(user_id, created_at DESC)`.

### 5. `public.saved_albums`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `album_id` | `TEXT` | `NOT NULL` |
| `provider_id` | `TEXT` | `NOT NULL` |
| `provider_album_id` | `TEXT` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Constraints & Indexes: `UNIQUE (user_id, provider_id, provider_album_id)`; index on `(user_id, created_at DESC)`.

### 6. `public.followed_artists`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `artist_id` | `TEXT` | `NOT NULL` |
| `provider_id` | `TEXT` | `NOT NULL` |
| `provider_artist_id` | `TEXT` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

Constraints & Indexes: `UNIQUE (user_id, provider_id, provider_artist_id)`; index on `(user_id, created_at DESC)`.

### 7. `public.listening_history`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` |
| `user_id` | `UUID` | `NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE` |
| `track_id` | `TEXT` | `NOT NULL` |
| `provider_id` | `TEXT` | `NOT NULL` |
| `provider_track_id` | `TEXT` | `NOT NULL` |
| `played_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `duration_played` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK (duration_played >= 0)` |

Indexes: `(user_id, played_at DESC)`.

### 8. `public.user_preferences`
| Column | Type | Constraints |
| :--- | :--- | :--- |
| `user_id` | `UUID` | `PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE` |
| `theme` | `TEXT` | `NOT NULL DEFAULT 'dark-violet' CHECK (theme IN ('dark-violet', 'dark-obsidian', 'light'))` |
| `autoplay` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |
| `default_volume` | `NUMERIC(3, 2)` | `NOT NULL DEFAULT 0.78 CHECK (default_volume BETWEEN 0 AND 1)` |
| `preferred_providers` | `TEXT[]` | `NOT NULL DEFAULT ARRAY['internet-archive', 'jamendo', 'youtube', 'soundcloud']` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` (auto-maintained by trigger) |

---

## Row Level Security (RLS) Summary

RLS is enabled on **all 8 tables** (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`):

| Table | `SELECT` | `INSERT` | `UPDATE` | `DELETE` |
| :--- | :--- | :--- | :--- | :--- |
| `profiles` | Owner (`auth.uid() = id`) | Owner | Owner | Owner |
| `playlists` | Owner **or** `is_public = TRUE` (read-only for non-owners) | Owner (`auth.uid() = user_id`) | Owner | Owner |
| `playlist_tracks` | Parent playlist owner **or** parent `is_public = TRUE` | Parent playlist owner only | Parent playlist owner only | Parent playlist owner only |
| `favorites` | Owner (`auth.uid() = user_id`) | Owner | — | Owner |
| `saved_albums` | Owner (`auth.uid() = user_id`) | Owner | — | Owner |
| `followed_artists` | Owner (`auth.uid() = user_id`) | Owner | — | Owner |
| `listening_history` | Owner (`auth.uid() = user_id`) | Owner | — | Owner |
| `user_preferences` | Owner (`auth.uid() = user_id`) | Owner | Owner | — |
| `storage.objects` (`avatars`) | Public read in `avatars` bucket | Authenticated owner folder (`(storage.foldername(name))[1] = auth.uid()::text`) | Owner folder | Owner folder |

---

## Synchronization & Listening History Behavior

1. **Optimistic UI with Rollback**: Toggling favorites, saved albums, followed artists, or editing playlists reflects in Zustand immediately. If the device is offline or encounters a transient network error, the operation is persisted to `unified_music_sync_queue_v1` (coalescing opposite toggles and repeated updates) and flushed upon reconnect. If the server rejects an operation with a non-retryable permission or validation error (e.g., RLS `42501`), the UI rolls back cleanly.
2. **Non-Destructive Guest Migration**: When a guest creates or signs into an account, existing cloud records are never overwritten. Only non-duplicate guest playlists, favorites, saved albums, followed artists, and listening history items selected by the user are imported, with live progress and per-item failure isolation.
3. **Meaningful Listening Threshold**: Tracks are recorded in `listening_history` only after **>= 30 seconds** of active playback (or **>= 50% of duration**, minimum 5 seconds, for tracks shorter than 60s). Cloud inserts are batched (every 5 entries, after 15 seconds, or on sign-out) to minimize write volume.
