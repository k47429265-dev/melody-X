-- ============================================================================
-- Unified Music — Phase 6 Migration: Provider Preferences & Track Rights Cache
-- ============================================================================
-- Adds:
--   1. public.provider_preferences  (per-user enabled/disabled provider rows)
--   2. public.track_rights_metadata (normalized license & attribution metadata)
--
-- Security Notes:
--   - Private API credentials / OAuth secrets are NEVER stored in the database.
--   - RLS is strictly enforced on every table.
--   - provider_preferences is strictly owner-only via auth.uid().
--   - track_rights_metadata is read-only for anon/authenticated clients; writes
--     are restricted to server-side service_role ingestion pipelines.
-- ============================================================================

-- 1. Per-user provider preferences (granular source enable/disable & ordering)
create table if not exists public.provider_preferences (
  user_id uuid not null references auth.users(id) on delete cascade,
  provider_id text not null check (
    provider_id in (
      'internet-archive',
      'audius',
      'openverse',
      'wikimedia',
      'jamendo',
      'youtube',
      'soundcloud'
    )
  ),
  enabled boolean not null default true,
  priority integer not null default 100 check (priority >= 0 and priority <= 1000),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (user_id, provider_id)
);

create index if not exists idx_provider_preferences_user_priority
  on public.provider_preferences (user_id, priority asc);

drop trigger if exists trg_provider_preferences_updated_at on public.provider_preferences;
create trigger trg_provider_preferences_updated_at
  before update on public.provider_preferences
  for each row execute function public.set_updated_at();

alter table public.provider_preferences enable row level security;

drop policy if exists "provider_preferences_select_own" on public.provider_preferences;
create policy "provider_preferences_select_own"
  on public.provider_preferences
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "provider_preferences_insert_own" on public.provider_preferences;
create policy "provider_preferences_insert_own"
  on public.provider_preferences
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "provider_preferences_update_own" on public.provider_preferences;
create policy "provider_preferences_update_own"
  on public.provider_preferences
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "provider_preferences_delete_own" on public.provider_preferences;
create policy "provider_preferences_delete_own"
  on public.provider_preferences
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- 2. Normalized Track Rights & Licensing Metadata Cache
create table if not exists public.track_rights_metadata (
  provider_id text not null check (
    provider_id in (
      'archive',
      'internet-archive',
      'audius',
      'openverse',
      'wikimedia',
      'jamendo',
      'youtube',
      'soundcloud'
    )
  ),
  provider_track_id text not null check (char_length(trim(provider_track_id)) between 1 and 200),
  license_category text not null check (
    license_category in (
      'public-domain',
      'creative-commons',
      'free-to-listen',
      'free-to-download',
      'free-to-redistribute',
      'provider-restricted',
      'unknown'
    )
  ),
  verification_status text not null default 'unknown' check (
    verification_status in ('verified', 'unverified', 'unknown')
  ),
  license_id text,
  license_name text not null,
  license_url text check (license_url is null or license_url ~ '^https?://'),
  attribution_required boolean not null default true,
  attribution_text text,
  commercial_use boolean,
  derivatives_allowed boolean,
  share_alike_required boolean,
  playback_permission text not null check (
    playback_permission in (
      'direct-stream-allowed',
      'official-embed-only',
      'external-link-only',
      'requires-auth',
      'unavailable'
    )
  ),
  redistribution_permission text not null default 'unknown' check (
    redistribution_permission in (
      'allowed',
      'allowed-with-attribution',
      'non-commercial-only',
      'prohibited',
      'unknown'
    )
  ),
  notice text,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (provider_id, provider_track_id)
);

create index if not exists idx_track_rights_metadata_category
  on public.track_rights_metadata (license_category, verification_status);

drop trigger if exists trg_track_rights_metadata_updated_at on public.track_rights_metadata;
create trigger trg_track_rights_metadata_updated_at
  before update on public.track_rights_metadata
  for each row execute function public.set_updated_at();

alter table public.track_rights_metadata enable row level security;

-- Read-only for app clients; server service_role bypasses RLS for verified cache writes
drop policy if exists "track_rights_metadata_select_public" on public.track_rights_metadata;
create policy "track_rights_metadata_select_public"
  on public.track_rights_metadata
  for select
  to anon, authenticated
  using (true);

-- Explicitly allow authenticated users to store updated default preferred_providers list
-- on public.user_preferences (table already exists from Phase 5 with strict auth.uid() RLS).
comment on table public.provider_preferences is
  'Per-user music discovery provider enable/disable and priority preferences. Contains zero API secrets.';

comment on table public.track_rights_metadata is
  'Normalized Creative Commons, Public Domain, and provider-restricted track licensing metadata cache.';
