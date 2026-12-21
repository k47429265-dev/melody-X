-- ============================================================================
-- Melody X — Unified Spotify & YouTube Music Playlist Importer Migration
-- Adds:
--   1. public.connected_music_accounts (owner-scoped account metadata, NO tokens)
--   2. public.imported_playlists (canonical link & duplicate guard per user/source)
--   3. public.provider_import_history (audit trail of import/update/skip attempts)
-- Preserves existing public.playlists, public.playlist_tracks,
-- public.imported_playlist_tracks, and server-only public.oauth_provider_tokens.
-- ============================================================================

-- 1. Connected Music Accounts (metadata ONLY — OAuth tokens live strictly server-side)
CREATE TABLE IF NOT EXISTS public.connected_music_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('spotify', 'youtube')),
  provider_account_id TEXT NOT NULL CHECK (char_length(provider_account_id) BETWEEN 1 AND 180),
  display_name TEXT NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 200),
  handle TEXT CHECK (handle IS NULL OR char_length(handle) <= 200),
  avatar_url TEXT CHECK (
    avatar_url IS NULL
    OR (avatar_url ~* '^https://' AND char_length(avatar_url) <= 2048)
  ),
  account_tier TEXT CHECK (account_tier IS NULL OR char_length(account_tier) <= 64),
  granted_scopes TEXT[] NOT NULL DEFAULT '{}'::text[],
  status TEXT NOT NULL DEFAULT 'connected'
    CHECK (status IN ('connected', 'expired', 'revoked', 'disconnected')),
  connected_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (user_id, provider)
);

CREATE INDEX IF NOT EXISTS connected_music_accounts_user_idx
  ON public.connected_music_accounts (user_id, provider);

DROP TRIGGER IF EXISTS trg_connected_music_accounts_updated_at ON public.connected_music_accounts;
CREATE TRIGGER trg_connected_music_accounts_updated_at
  BEFORE UPDATE ON public.connected_music_accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.connected_music_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "connected_music_accounts_select_own" ON public.connected_music_accounts;
CREATE POLICY "connected_music_accounts_select_own"
  ON public.connected_music_accounts
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "connected_music_accounts_insert_own" ON public.connected_music_accounts;
CREATE POLICY "connected_music_accounts_insert_own"
  ON public.connected_music_accounts
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "connected_music_accounts_update_own" ON public.connected_music_accounts;
CREATE POLICY "connected_music_accounts_update_own"
  ON public.connected_music_accounts
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "connected_music_accounts_delete_own" ON public.connected_music_accounts;
CREATE POLICY "connected_music_accounts_delete_own"
  ON public.connected_music_accounts
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- 2. Imported Playlists (tracks source metadata, duplicate prevention, and sync counts)
CREATE TABLE IF NOT EXISTS public.imported_playlists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  playlist_id UUID NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('spotify', 'youtube')),
  source_playlist_id TEXT NOT NULL CHECK (char_length(source_playlist_id) BETWEEN 1 AND 180),
  source_name TEXT NOT NULL CHECK (char_length(source_name) BETWEEN 1 AND 200),
  source_description TEXT CHECK (source_description IS NULL OR char_length(source_description) <= 1000),
  source_artwork_url TEXT CHECK (
    source_artwork_url IS NULL
    OR (source_artwork_url ~* '^https://' AND char_length(source_artwork_url) <= 2048)
  ),
  source_owner_name TEXT CHECK (source_owner_name IS NULL OR char_length(source_owner_name) <= 200),
  source_url TEXT CHECK (
    source_url IS NULL
    OR (source_url ~* '^https://' AND char_length(source_url) <= 2048)
  ),
  track_count INTEGER NOT NULL DEFAULT 0 CHECK (track_count >= 0),
  matched_count INTEGER NOT NULL DEFAULT 0 CHECK (matched_count >= 0),
  needs_review_count INTEGER NOT NULL DEFAULT 0 CHECK (needs_review_count >= 0),
  unmatched_count INTEGER NOT NULL DEFAULT 0 CHECK (unmatched_count >= 0),
  duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  unavailable_count INTEGER NOT NULL DEFAULT 0 CHECK (unavailable_count >= 0),
  import_status TEXT NOT NULL DEFAULT 'completed'
    CHECK (import_status IN ('completed', 'partial', 'in_progress', 'failed')),
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (user_id, source, source_playlist_id)
);

CREATE INDEX IF NOT EXISTS imported_playlists_user_source_idx
  ON public.imported_playlists (user_id, source, last_synced_at DESC);

CREATE INDEX IF NOT EXISTS imported_playlists_playlist_idx
  ON public.imported_playlists (playlist_id);

DROP TRIGGER IF EXISTS trg_imported_playlists_updated_at ON public.imported_playlists;
CREATE TRIGGER trg_imported_playlists_updated_at
  BEFORE UPDATE ON public.imported_playlists
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.imported_playlists ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "imported_playlists_select_own" ON public.imported_playlists;
CREATE POLICY "imported_playlists_select_own"
  ON public.imported_playlists
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlists.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "imported_playlists_insert_own" ON public.imported_playlists;
CREATE POLICY "imported_playlists_insert_own"
  ON public.imported_playlists
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlists.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "imported_playlists_update_own" ON public.imported_playlists;
CREATE POLICY "imported_playlists_update_own"
  ON public.imported_playlists
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlists.playlist_id
        AND p.user_id = auth.uid()
    )
  )
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlists.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "imported_playlists_delete_own" ON public.imported_playlists;
CREATE POLICY "imported_playlists_delete_own"
  ON public.imported_playlists
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- 3. Provider Import History (per-user log of every import/update/skip/error run)
CREATE TABLE IF NOT EXISTS public.provider_import_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  playlist_id UUID REFERENCES public.playlists(id) ON DELETE SET NULL,
  source TEXT NOT NULL CHECK (source IN ('spotify', 'youtube')),
  source_playlist_id TEXT NOT NULL CHECK (char_length(source_playlist_id) BETWEEN 1 AND 180),
  source_playlist_name TEXT NOT NULL CHECK (char_length(source_playlist_name) BETWEEN 1 AND 200),
  action TEXT NOT NULL DEFAULT 'imported'
    CHECK (action IN ('imported', 'updated', 'skipped', 'failed')),
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'partial', 'skipped', 'failed', 'cancelled')),
  total_tracks INTEGER NOT NULL DEFAULT 0 CHECK (total_tracks >= 0),
  matched_count INTEGER NOT NULL DEFAULT 0 CHECK (matched_count >= 0),
  needs_review_count INTEGER NOT NULL DEFAULT 0 CHECK (needs_review_count >= 0),
  unmatched_count INTEGER NOT NULL DEFAULT 0 CHECK (unmatched_count >= 0),
  duplicate_count INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  unavailable_count INTEGER NOT NULL DEFAULT 0 CHECK (unavailable_count >= 0),
  error_message TEXT CHECK (error_message IS NULL OR char_length(error_message) <= 600),
  started_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS provider_import_history_user_idx
  ON public.provider_import_history (user_id, created_at DESC);

ALTER TABLE public.provider_import_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "provider_import_history_select_own" ON public.provider_import_history;
CREATE POLICY "provider_import_history_select_own"
  ON public.provider_import_history
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "provider_import_history_insert_own" ON public.provider_import_history;
CREATE POLICY "provider_import_history_insert_own"
  ON public.provider_import_history
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND (
      playlist_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.playlists p
        WHERE p.id = provider_import_history.playlist_id
          AND p.user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "provider_import_history_delete_own" ON public.provider_import_history;
CREATE POLICY "provider_import_history_delete_own"
  ON public.provider_import_history
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- Ensure server-only token table remains strictly locked against browser roles
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'oauth_provider_tokens'
  ) THEN
    ALTER TABLE public.oauth_provider_tokens ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.oauth_provider_tokens FROM anon, authenticated;
  END IF;
END $$;
