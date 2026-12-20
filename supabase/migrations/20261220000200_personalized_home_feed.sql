-- ============================================================================
-- Melody X — Personalized Home Feed & Listening History Migration
-- Non-destructive extension to public.listening_history plus owner-scoped
-- taste profile (user_music_preferences) and cached feed (recommendation_cache).
-- Enforces strict Row Level Security (auth.uid() = user_id) on every table.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Extend public.listening_history with rich playback metadata
-- ---------------------------------------------------------------------------
ALTER TABLE public.listening_history
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS artist TEXT,
  ADD COLUMN IF NOT EXISTS album TEXT,
  ADD COLUMN IF NOT EXISTS artwork_url TEXT,
  ADD COLUMN IF NOT EXISTS genre TEXT,
  ADD COLUMN IF NOT EXISTS total_duration_sec INTEGER,
  ADD COLUMN IF NOT EXISTS completed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS skipped BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'listening_history_total_duration_chk'
  ) THEN
    ALTER TABLE public.listening_history
      ADD CONSTRAINT listening_history_total_duration_chk
      CHECK (total_duration_sec IS NULL OR total_duration_sec >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'listening_history_artwork_url_chk'
  ) THEN
    ALTER TABLE public.listening_history
      ADD CONSTRAINT listening_history_artwork_url_chk
      CHECK (
        artwork_url IS NULL
        OR artwork_url ~ '^https?://'
        OR artwork_url LIKE '/%'
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_listening_history_user_track_played
  ON public.listening_history (user_id, track_id, played_at DESC);

CREATE INDEX IF NOT EXISTS idx_listening_history_user_completed_played
  ON public.listening_history (user_id, completed, played_at DESC)
  WHERE skipped = FALSE;

DROP POLICY IF EXISTS "listening_history_update_own" ON public.listening_history;
CREATE POLICY "listening_history_update_own"
  ON public.listening_history
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 2. Aggregated User Music Preferences (avoids full history scans on Home load)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_music_preferences (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  top_artists JSONB NOT NULL DEFAULT '[]'::jsonb,
  top_genres JSONB NOT NULL DEFAULT '[]'::jsonb,
  replayed_track_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  skipped_track_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  skip_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_listens INTEGER NOT NULL DEFAULT 0 CHECK (total_listens >= 0),
  total_skips INTEGER NOT NULL DEFAULT 0 CHECK (total_skips >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_user_music_preferences_set_updated_at ON public.user_music_preferences;
CREATE TRIGGER trg_user_music_preferences_set_updated_at
  BEFORE UPDATE ON public.user_music_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_music_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_music_preferences_select_own" ON public.user_music_preferences;
CREATE POLICY "user_music_preferences_select_own"
  ON public.user_music_preferences
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_music_preferences_insert_own" ON public.user_music_preferences;
CREATE POLICY "user_music_preferences_insert_own"
  ON public.user_music_preferences
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_music_preferences_update_own" ON public.user_music_preferences;
CREATE POLICY "user_music_preferences_update_own"
  ON public.user_music_preferences
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_music_preferences_delete_own" ON public.user_music_preferences;
CREATE POLICY "user_music_preferences_delete_own"
  ON public.user_music_preferences
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 3. Personalized Recommendation Feed Cache
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.recommendation_cache (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  feed_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  profile_signature TEXT NOT NULL DEFAULT '',
  is_discovery_fallback BOOLEAN NOT NULL DEFAULT TRUE,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 minutes')
);

CREATE INDEX IF NOT EXISTS idx_recommendation_cache_expires
  ON public.recommendation_cache (expires_at);

ALTER TABLE public.recommendation_cache ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "recommendation_cache_select_own" ON public.recommendation_cache;
CREATE POLICY "recommendation_cache_select_own"
  ON public.recommendation_cache
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "recommendation_cache_insert_own" ON public.recommendation_cache;
CREATE POLICY "recommendation_cache_insert_own"
  ON public.recommendation_cache
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "recommendation_cache_update_own" ON public.recommendation_cache;
CREATE POLICY "recommendation_cache_update_own"
  ON public.recommendation_cache
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "recommendation_cache_delete_own" ON public.recommendation_cache;
CREATE POLICY "recommendation_cache_delete_own"
  ON public.recommendation_cache
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
