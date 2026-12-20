-- ============================================================================
-- Melody X — Playlist Import System Migration
-- Adds import metadata columns to public.playlists, creates owner-isolated
-- public.imported_playlist_tracks for full track matching status & retry,
-- and creates a server-only public.oauth_provider_tokens table (RLS enabled,
-- zero anon/authenticated policies so OAuth tokens never leak to browsers).
-- ============================================================================

-- 1. Extend public.playlists with optional external import metadata
ALTER TABLE public.playlists
  ADD COLUMN IF NOT EXISTS source TEXT,
  ADD COLUMN IF NOT EXISTS source_playlist_id TEXT,
  ADD COLUMN IF NOT EXISTS source_url TEXT,
  ADD COLUMN IF NOT EXISTS source_owner_name TEXT,
  ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS import_status TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'playlists_source_check'
  ) THEN
    ALTER TABLE public.playlists
      ADD CONSTRAINT playlists_source_check
      CHECK (source IS NULL OR source IN ('spotify', 'youtube'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'playlists_import_status_check'
  ) THEN
    ALTER TABLE public.playlists
      ADD CONSTRAINT playlists_import_status_check
      CHECK (import_status IS NULL OR import_status IN ('completed', 'partial', 'in_progress'));
  END IF;
END $$;

-- Prevent importing the same external playlist twice for the same user
CREATE UNIQUE INDEX IF NOT EXISTS playlists_user_source_unique_idx
  ON public.playlists (user_id, source, source_playlist_id)
  WHERE source IS NOT NULL AND source_playlist_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS playlists_user_source_lookup_idx
  ON public.playlists (user_id, source)
  WHERE source IS NOT NULL;

-- 2. Imported Playlist Tracks (preserves original order, metadata & match status)
CREATE TABLE IF NOT EXISTS public.imported_playlist_tracks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  playlist_id UUID NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  source TEXT NOT NULL CHECK (source IN ('spotify', 'youtube')),
  source_track_id TEXT NOT NULL CHECK (char_length(source_track_id) BETWEEN 1 AND 180),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  artist TEXT NOT NULL DEFAULT '' CHECK (char_length(artist) <= 300),
  album TEXT CHECK (album IS NULL OR char_length(album) <= 300),
  duration_sec INTEGER CHECK (duration_sec IS NULL OR (duration_sec >= 0 AND duration_sec <= 86400)),
  isrc TEXT CHECK (isrc IS NULL OR char_length(isrc) <= 20),
  artwork_url TEXT CHECK (
    artwork_url IS NULL
    OR (artwork_url ~* '^https://' AND char_length(artwork_url) <= 2048)
  ),
  match_status TEXT NOT NULL CHECK (match_status IN ('matched', 'unmatched', 'duplicate', 'needs_review')),
  match_confidence NUMERIC(4, 3) CHECK (
    match_confidence IS NULL OR (match_confidence >= 0 AND match_confidence <= 1)
  ),
  match_reason TEXT CHECK (match_reason IS NULL OR char_length(match_reason) <= 500),
  matched_track_id TEXT CHECK (matched_track_id IS NULL OR char_length(matched_track_id) <= 240),
  matched_provider_id TEXT CHECK (matched_provider_id IS NULL OR char_length(matched_provider_id) <= 64),
  matched_provider_track_id TEXT CHECK (matched_provider_track_id IS NULL OR char_length(matched_provider_track_id) <= 240),
  matched_track_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (playlist_id, position)
);

CREATE INDEX IF NOT EXISTS imported_playlist_tracks_playlist_idx
  ON public.imported_playlist_tracks (playlist_id, position ASC);

CREATE INDEX IF NOT EXISTS imported_playlist_tracks_user_status_idx
  ON public.imported_playlist_tracks (user_id, match_status);

DROP TRIGGER IF EXISTS trg_imported_playlist_tracks_updated_at ON public.imported_playlist_tracks;
CREATE TRIGGER trg_imported_playlist_tracks_updated_at
  BEFORE UPDATE ON public.imported_playlist_tracks
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.imported_playlist_tracks ENABLE ROW LEVEL SECURITY;

-- Strict owner-only RLS policies on imported_playlist_tracks
DROP POLICY IF EXISTS "imported_playlist_tracks_select_own" ON public.imported_playlist_tracks;
CREATE POLICY "imported_playlist_tracks_select_own"
  ON public.imported_playlist_tracks
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "imported_playlist_tracks_insert_own" ON public.imported_playlist_tracks;
CREATE POLICY "imported_playlist_tracks_insert_own"
  ON public.imported_playlist_tracks
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "imported_playlist_tracks_update_own" ON public.imported_playlist_tracks;
CREATE POLICY "imported_playlist_tracks_update_own"
  ON public.imported_playlist_tracks
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  )
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "imported_playlist_tracks_delete_own" ON public.imported_playlist_tracks;
CREATE POLICY "imported_playlist_tracks_delete_own"
  ON public.imported_playlist_tracks
  FOR DELETE
  TO authenticated
  USING (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.playlists p
      WHERE p.id = imported_playlist_tracks.playlist_id
        AND p.user_id = auth.uid()
    )
  );

-- 3. Server-only encrypted OAuth token store (ZERO client RLS access)
-- Accessible strictly via server-side service role key; anon and authenticated
-- roles are explicitly denied all operations so tokens can never reach browsers.
CREATE TABLE IF NOT EXISTS public.oauth_provider_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('spotify', 'youtube')),
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT,
  token_expires_at TIMESTAMPTZ,
  scope TEXT,
  provider_account_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (user_id, provider)
);

DROP TRIGGER IF EXISTS trg_oauth_provider_tokens_updated_at ON public.oauth_provider_tokens;
CREATE TRIGGER trg_oauth_provider_tokens_updated_at
  BEFORE UPDATE ON public.oauth_provider_tokens
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.oauth_provider_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.oauth_provider_tokens FROM anon, authenticated;
