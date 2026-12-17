-- Unified Music — Phase 5 Row Level Security (RLS) & Storage Policies
-- Enforces strict database-level authorization for every user-owned table.

-- ---------------------------------------------------------------------------
-- 1. Enable RLS on all application tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.playlists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.playlist_tracks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.followed_artists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listening_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2. profiles policies (owner read/write; private by default)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
CREATE POLICY "profiles_select_own"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own"
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_delete_own" ON public.profiles;
CREATE POLICY "profiles_delete_own"
  ON public.profiles
  FOR DELETE
  TO authenticated
  USING (auth.uid() = id);

-- ---------------------------------------------------------------------------
-- 3. playlists policies (owner full CRUD; non-owners read-only on public playlists)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "playlists_select_own_or_public" ON public.playlists;
CREATE POLICY "playlists_select_own_or_public"
  ON public.playlists
  FOR SELECT
  TO anon, authenticated
  USING (auth.uid() = user_id OR is_public = TRUE);

DROP POLICY IF EXISTS "playlists_insert_own" ON public.playlists;
CREATE POLICY "playlists_insert_own"
  ON public.playlists
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "playlists_update_own" ON public.playlists;
CREATE POLICY "playlists_update_own"
  ON public.playlists
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "playlists_delete_own" ON public.playlists;
CREATE POLICY "playlists_delete_own"
  ON public.playlists
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 4. playlist_tracks policies (derived from parent playlist ownership / visibility)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "playlist_tracks_select_accessible" ON public.playlist_tracks;
CREATE POLICY "playlist_tracks_select_accessible"
  ON public.playlist_tracks
  FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.playlists p
      WHERE p.id = playlist_id
        AND (p.user_id = auth.uid() OR p.is_public = TRUE)
    )
  );

DROP POLICY IF EXISTS "playlist_tracks_insert_owner" ON public.playlist_tracks;
CREATE POLICY "playlist_tracks_insert_owner"
  ON public.playlist_tracks
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.playlists p
      WHERE p.id = playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "playlist_tracks_update_owner" ON public.playlist_tracks;
CREATE POLICY "playlist_tracks_update_owner"
  ON public.playlist_tracks
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.playlists p
      WHERE p.id = playlist_id
        AND p.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.playlists p
      WHERE p.id = playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "playlist_tracks_delete_owner" ON public.playlist_tracks;
CREATE POLICY "playlist_tracks_delete_owner"
  ON public.playlist_tracks
  FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.playlists p
      WHERE p.id = playlist_id
        AND p.user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- 5. favorites policies (strictly owner-only)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "favorites_select_own" ON public.favorites;
CREATE POLICY "favorites_select_own"
  ON public.favorites
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "favorites_insert_own" ON public.favorites;
CREATE POLICY "favorites_insert_own"
  ON public.favorites
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "favorites_delete_own" ON public.favorites;
CREATE POLICY "favorites_delete_own"
  ON public.favorites
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 6. saved_albums policies (strictly owner-only)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "saved_albums_select_own" ON public.saved_albums;
CREATE POLICY "saved_albums_select_own"
  ON public.saved_albums
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "saved_albums_insert_own" ON public.saved_albums;
CREATE POLICY "saved_albums_insert_own"
  ON public.saved_albums
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "saved_albums_delete_own" ON public.saved_albums;
CREATE POLICY "saved_albums_delete_own"
  ON public.saved_albums
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 7. followed_artists policies (strictly owner-only)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "followed_artists_select_own" ON public.followed_artists;
CREATE POLICY "followed_artists_select_own"
  ON public.followed_artists
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "followed_artists_insert_own" ON public.followed_artists;
CREATE POLICY "followed_artists_insert_own"
  ON public.followed_artists
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "followed_artists_delete_own" ON public.followed_artists;
CREATE POLICY "followed_artists_delete_own"
  ON public.followed_artists
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 8. listening_history policies (strictly owner-only)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "listening_history_select_own" ON public.listening_history;
CREATE POLICY "listening_history_select_own"
  ON public.listening_history
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "listening_history_insert_own" ON public.listening_history;
CREATE POLICY "listening_history_insert_own"
  ON public.listening_history
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "listening_history_delete_own" ON public.listening_history;
CREATE POLICY "listening_history_delete_own"
  ON public.listening_history
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 9. user_preferences policies (strictly owner-only)
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "user_preferences_select_own" ON public.user_preferences;
CREATE POLICY "user_preferences_select_own"
  ON public.user_preferences
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_preferences_insert_own" ON public.user_preferences;
CREATE POLICY "user_preferences_insert_own"
  ON public.user_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_preferences_update_own" ON public.user_preferences;
CREATE POLICY "user_preferences_update_own"
  ON public.user_preferences
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 10. Optional Storage bucket & RLS policies for user profile avatars
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  TRUE,
  2097152,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "avatars_public_read" ON storage.objects;
CREATE POLICY "avatars_public_read"
  ON storage.objects
  FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'avatars');

DROP POLICY IF EXISTS "avatars_owner_insert" ON storage.objects;
CREATE POLICY "avatars_owner_insert"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "avatars_owner_update" ON storage.objects;
CREATE POLICY "avatars_owner_update"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "avatars_owner_delete" ON storage.objects;
CREATE POLICY "avatars_owner_delete"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
