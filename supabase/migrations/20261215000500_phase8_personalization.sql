-- ============================================================================
-- Unified Music — Phase 8: Personalization, Continuity & Smart Playlists
-- Non-destructive migration adding user-owned personalization tables with
-- strict Row Level Security (auth.uid() = user_id).
-- ============================================================================

-- 1. User Personalization & Privacy Settings
CREATE TABLE IF NOT EXISTS public.user_personalization_settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  recommendations_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  listening_history_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  playback_sync_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  preferred_genres TEXT[] NOT NULL DEFAULT ARRAY['Electronic', 'Ambient', 'Lo-Fi'],
  equalizer_config JSONB NOT NULL DEFAULT '{"enabled":false,"preset":"flat","bands":[0,0,0,0,0]}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_personalization_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "personalization_select_own" ON public.user_personalization_settings;
CREATE POLICY "personalization_select_own"
  ON public.user_personalization_settings
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "personalization_insert_own" ON public.user_personalization_settings;
CREATE POLICY "personalization_insert_own"
  ON public.user_personalization_settings
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "personalization_update_own" ON public.user_personalization_settings;
CREATE POLICY "personalization_update_own"
  ON public.user_personalization_settings
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "personalization_delete_own" ON public.user_personalization_settings;
CREATE POLICY "personalization_delete_own"
  ON public.user_personalization_settings
  FOR DELETE
  USING (auth.uid() = user_id);

-- 2. Dismissed Recommendations
CREATE TABLE IF NOT EXISTS public.dismissed_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL,
  dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, track_id)
);

CREATE INDEX IF NOT EXISTS idx_dismissed_recommendations_user
  ON public.dismissed_recommendations (user_id, dismissed_at DESC);

ALTER TABLE public.dismissed_recommendations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "dismissed_recs_select_own" ON public.dismissed_recommendations;
CREATE POLICY "dismissed_recs_select_own"
  ON public.dismissed_recommendations
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "dismissed_recs_insert_own" ON public.dismissed_recommendations;
CREATE POLICY "dismissed_recs_insert_own"
  ON public.dismissed_recommendations
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "dismissed_recs_delete_own" ON public.dismissed_recommendations;
CREATE POLICY "dismissed_recs_delete_own"
  ON public.dismissed_recommendations
  FOR DELETE
  USING (auth.uid() = user_id);

-- 3. Cross-Device Playback Continuity Sessions
CREATE TABLE IF NOT EXISTS public.playback_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL CHECK (char_length(device_name) BETWEEN 1 AND 80),
  platform TEXT NOT NULL CHECK (platform IN ('web', 'android')),
  current_track JSONB,
  position_sec INTEGER NOT NULL DEFAULT 0 CHECK (position_sec >= 0),
  duration_sec INTEGER NOT NULL DEFAULT 0 CHECK (duration_sec >= 0),
  queue_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  current_index INTEGER NOT NULL DEFAULT 0 CHECK (current_index >= 0),
  context_label TEXT NOT NULL DEFAULT 'Synced Queue',
  volume NUMERIC(3,2) NOT NULL DEFAULT 0.78 CHECK (volume >= 0 AND volume <= 1),
  repeat_mode TEXT NOT NULL DEFAULT 'off' CHECK (repeat_mode IN ('off', 'all', 'one')),
  is_shuffled BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_playback_sessions_user_updated
  ON public.playback_sessions (user_id, updated_at DESC);

ALTER TABLE public.playback_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "playback_sessions_select_own" ON public.playback_sessions;
CREATE POLICY "playback_sessions_select_own"
  ON public.playback_sessions
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "playback_sessions_insert_own" ON public.playback_sessions;
CREATE POLICY "playback_sessions_insert_own"
  ON public.playback_sessions
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "playback_sessions_update_own" ON public.playback_sessions;
CREATE POLICY "playback_sessions_update_own"
  ON public.playback_sessions
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "playback_sessions_delete_own" ON public.playback_sessions;
CREATE POLICY "playback_sessions_delete_own"
  ON public.playback_sessions
  FOR DELETE
  USING (auth.uid() = user_id);

-- 4. User-Defined Smart Playlists
CREATE TABLE IF NOT EXISTS public.smart_playlists (
  id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '',
  rule_type TEXT NOT NULL CHECK (
    rule_type IN (
      'recently-added',
      'recently-played',
      'most-played',
      'favorites-by-genre',
      'provider-match',
      'open-license'
    )
  ),
  genre_filter TEXT,
  provider_filter TEXT,
  max_tracks INTEGER NOT NULL DEFAULT 20 CHECK (max_tracks BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_smart_playlists_user
  ON public.smart_playlists (user_id, updated_at DESC);

ALTER TABLE public.smart_playlists ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "smart_playlists_select_own" ON public.smart_playlists;
CREATE POLICY "smart_playlists_select_own"
  ON public.smart_playlists
  FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "smart_playlists_insert_own" ON public.smart_playlists;
CREATE POLICY "smart_playlists_insert_own"
  ON public.smart_playlists
  FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "smart_playlists_update_own" ON public.smart_playlists;
CREATE POLICY "smart_playlists_update_own"
  ON public.smart_playlists
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "smart_playlists_delete_own" ON public.smart_playlists;
CREATE POLICY "smart_playlists_delete_own"
  ON public.smart_playlists
  FOR DELETE
  USING (auth.uid() = user_id);
