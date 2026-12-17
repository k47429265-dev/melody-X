-- Unified Music — Phase 5 Initial Schema Migration
-- Creates user profiles, playlists, playlist tracks, favorites, saved albums,
-- followed artists, listening history, and user preferences tables.
-- Note: Only metadata & provider identifiers are stored — never copyrighted audio files.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Utility trigger function for automatic updated_at maintenance
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. profiles
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username TEXT,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT profiles_username_format_chk CHECK (
    username IS NULL OR username ~ '^[a-z0-9_]{3,24}$'
  ),
  CONSTRAINT profiles_display_name_len_chk CHECK (
    char_length(display_name) <= 80
  ),
  CONSTRAINT profiles_avatar_url_chk CHECK (
    avatar_url IS NULL OR avatar_url ~ '^https?://'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_lower_unique
  ON public.profiles (LOWER(username))
  WHERE username IS NOT NULL;

DROP TRIGGER IF EXISTS trg_profiles_set_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. playlists
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.playlists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  artwork_url TEXT,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT playlists_name_len_chk CHECK (
    char_length(trim(name)) BETWEEN 1 AND 120
  ),
  CONSTRAINT playlists_description_len_chk CHECK (
    char_length(description) <= 500
  ),
  CONSTRAINT playlists_artwork_url_chk CHECK (
    artwork_url IS NULL OR artwork_url ~ '^https?://' OR artwork_url LIKE '/%'
  )
);

CREATE INDEX IF NOT EXISTS idx_playlists_user_updated
  ON public.playlists (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_playlists_public_updated
  ON public.playlists (updated_at DESC)
  WHERE is_public = TRUE;

DROP TRIGGER IF EXISTS trg_playlists_set_updated_at ON public.playlists;
CREATE TRIGGER trg_playlists_set_updated_at
  BEFORE UPDATE ON public.playlists
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. playlist_tracks
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.playlist_tracks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  playlist_id UUID NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_track_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT playlist_tracks_position_chk CHECK (position >= 0),
  CONSTRAINT uq_playlist_tracks_provider UNIQUE (playlist_id, provider_id, provider_track_id)
);

CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist_position
  ON public.playlist_tracks (playlist_id, position ASC);

-- ---------------------------------------------------------------------------
-- 5. favorites
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.favorites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_track_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_favorites_user_provider_track UNIQUE (user_id, provider_id, provider_track_id)
);

CREATE INDEX IF NOT EXISTS idx_favorites_user_created
  ON public.favorites (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 6. saved_albums
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.saved_albums (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  album_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_album_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_saved_albums_user_provider_album UNIQUE (user_id, provider_id, provider_album_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_albums_user_created
  ON public.saved_albums (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 7. followed_artists
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.followed_artists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  artist_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_artist_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_followed_artists_user_provider_artist UNIQUE (user_id, provider_id, provider_artist_id)
);

CREATE INDEX IF NOT EXISTS idx_followed_artists_user_created
  ON public.followed_artists (user_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 8. listening_history
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.listening_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_track_id TEXT NOT NULL,
  played_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  duration_played INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT listening_history_duration_chk CHECK (duration_played >= 0)
);

CREATE INDEX IF NOT EXISTS idx_listening_history_user_played
  ON public.listening_history (user_id, played_at DESC);

-- ---------------------------------------------------------------------------
-- 9. user_preferences
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'dark-violet',
  autoplay BOOLEAN NOT NULL DEFAULT TRUE,
  default_volume NUMERIC(3, 2) NOT NULL DEFAULT 0.78,
  preferred_providers TEXT[] NOT NULL DEFAULT ARRAY['internet-archive', 'jamendo', 'youtube', 'soundcloud'],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_preferences_theme_chk CHECK (
    theme IN ('dark-violet', 'dark-obsidian', 'light')
  ),
  CONSTRAINT user_preferences_volume_chk CHECK (
    default_volume >= 0 AND default_volume <= 1
  )
);

DROP TRIGGER IF EXISTS trg_user_preferences_set_updated_at ON public.user_preferences;
CREATE TRIGGER trg_user_preferences_set_updated_at
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 10. Automatic profile & preferences provisioning on auth.users signup
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  derived_name TEXT;
BEGIN
  derived_name := COALESCE(
    NULLIF(TRIM(NEW.raw_user_meta_data ->> 'display_name'), ''),
    SPLIT_PART(COALESCE(NEW.email, ''), '@', 1),
    'Listener'
  );

  INSERT INTO public.profiles (id, display_name)
  VALUES (NEW.id, LEFT(derived_name, 80))
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_preferences (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();
