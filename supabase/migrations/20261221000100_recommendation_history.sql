-- ============================================================================
-- Melody X — Smart Recommendation History Migration
-- Tracks recently recommended tracks, cooldown timestamps, and user feedback
-- (played / liked / skipped) per user with zero duplicate rows.
-- Enforces strict Row Level Security (auth.uid() = user_id).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.recommendation_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  canonical_track_id TEXT NOT NULL CHECK (char_length(canonical_track_id) BETWEEN 1 AND 300),
  track_id TEXT NOT NULL CHECK (char_length(track_id) BETWEEN 1 AND 300),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  artist TEXT NOT NULL DEFAULT '' CHECK (char_length(artist) <= 300),
  genre TEXT CHECK (genre IS NULL OR char_length(genre) <= 120),
  provider_id TEXT CHECK (provider_id IS NULL OR char_length(provider_id) <= 80),
  recommended_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  times_recommended INTEGER NOT NULL DEFAULT 1 CHECK (times_recommended >= 1),
  played BOOLEAN NOT NULL DEFAULT FALSE,
  liked BOOLEAN NOT NULL DEFAULT FALSE,
  skipped BOOLEAN NOT NULL DEFAULT FALSE,
  last_interaction_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT recommendation_history_user_canonical_unique UNIQUE (user_id, canonical_track_id)
);

CREATE INDEX IF NOT EXISTS idx_recommendation_history_user_recommended_at
  ON public.recommendation_history (user_id, recommended_at DESC);

CREATE INDEX IF NOT EXISTS idx_recommendation_history_user_feedback
  ON public.recommendation_history (user_id, played, liked, skipped);

DROP TRIGGER IF EXISTS trg_recommendation_history_set_updated_at ON public.recommendation_history;
CREATE TRIGGER trg_recommendation_history_set_updated_at
  BEFORE UPDATE ON public.recommendation_history
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.recommendation_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "recommendation_history_select_own" ON public.recommendation_history;
CREATE POLICY "recommendation_history_select_own"
  ON public.recommendation_history
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "recommendation_history_insert_own" ON public.recommendation_history;
CREATE POLICY "recommendation_history_insert_own"
  ON public.recommendation_history
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "recommendation_history_update_own" ON public.recommendation_history;
CREATE POLICY "recommendation_history_update_own"
  ON public.recommendation_history
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "recommendation_history_delete_own" ON public.recommendation_history;
CREATE POLICY "recommendation_history_delete_own"
  ON public.recommendation_history
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
