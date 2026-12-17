-- ============================================================================
-- Unified Music — Phase 7 Production Database Optimization & Hardening
-- ============================================================================
-- Non-destructive migration:
--   1. Hardens public.set_updated_at() with explicit search_path = public.
--   2. Adds composite indexes for high-frequency user library & history queries.
--   3. Updates user_preferences.preferred_providers default for NEW rows only
--      (existing user rows are untouched).
--   4. Adds transaction-safe public.reorder_playlist_tracks(...) RPC enforcing
--      auth.uid() playlist ownership under SECURITY INVOKER + RLS.
-- ============================================================================

-- 1. Harden trigger function search_path
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- 2. Production composite indexes for library filtering, deduplication, and pagination
CREATE INDEX IF NOT EXISTS idx_listening_history_user_provider_played
  ON public.listening_history (user_id, provider_id, played_at DESC);

CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist_track_id
  ON public.playlist_tracks (playlist_id, track_id);

CREATE INDEX IF NOT EXISTS idx_favorites_user_provider
  ON public.favorites (user_id, provider_id);

CREATE INDEX IF NOT EXISTS idx_saved_albums_user_provider
  ON public.saved_albums (user_id, provider_id);

CREATE INDEX IF NOT EXISTS idx_followed_artists_user_provider
  ON public.followed_artists (user_id, provider_id);

-- 3. Non-destructive default update for newly registered accounts
ALTER TABLE public.user_preferences
  ALTER COLUMN preferred_providers
  SET DEFAULT ARRAY[
    'internet-archive',
    'audius',
    'openverse',
    'wikimedia',
    'jamendo',
    'youtube',
    'soundcloud'
  ];

-- 4. Atomic, transaction-safe playlist track reordering RPC
-- Uses SECURITY INVOKER so PostgreSQL RLS policies remain active on every query.
CREATE OR REPLACE FUNCTION public.reorder_playlist_tracks(
  p_playlist_id UUID,
  p_ordered_track_ids TEXT[]
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_owner_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required to reorder playlist tracks.'
      USING ERRCODE = '42501';
  END IF;

  SELECT user_id
    INTO v_owner_id
    FROM public.playlists
   WHERE id = p_playlist_id;

  IF v_owner_id IS NULL OR v_owner_id <> auth.uid() THEN
    RAISE EXCEPTION 'You do not have permission to reorder tracks in this playlist.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ordered_track_ids IS NULL OR array_length(p_ordered_track_ids, 1) IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.playlist_tracks AS pt
     SET position = ord.pos - 1
    FROM unnest(p_ordered_track_ids) WITH ORDINALITY AS ord(track_id, pos)
   WHERE pt.playlist_id = p_playlist_id
     AND pt.track_id = ord.track_id;

  UPDATE public.playlists
     SET updated_at = NOW()
   WHERE id = p_playlist_id
     AND user_id = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.reorder_playlist_tracks(UUID, TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reorder_playlist_tracks(UUID, TEXT[]) TO authenticated;

COMMENT ON FUNCTION public.reorder_playlist_tracks(UUID, TEXT[]) IS
  'Atomically updates track positions for a user-owned playlist inside a single transaction with auth.uid() ownership verification.';
