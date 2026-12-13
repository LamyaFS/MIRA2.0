-- MIRA Phase 1C.1 — profiles foundation
-- Creates the internal helper schema, the updated_at trigger function, and
-- public.profiles with constraints, grants, and Row Level Security.
-- Profiles are created only by trusted provisioning flows (no auth.users trigger).

-- =============================================================================
-- Internal helper schema (not exposed through the Data API)
-- =============================================================================

create schema if not exists private;

revoke all on schema private from public;
revoke all on schema private from anon, authenticated;

comment on schema private is
  'Internal MIRA helpers. Not exposed through the Data API; no client access.';

-- =============================================================================
-- updated_at trigger function
-- =============================================================================

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Trigger functions are invoked by the trigger itself; no role needs EXECUTE.
revoke all on function private.set_updated_at() from public;
revoke all on function private.set_updated_at() from anon, authenticated;

comment on function private.set_updated_at() is
  'BEFORE UPDATE trigger function that maintains updated_at. Not callable by clients.';

-- =============================================================================
-- public.profiles
-- =============================================================================

create table public.profiles (
  id                            uuid        primary key
                                            references auth.users (id) on delete restrict,
  full_name                     text        not null,
  role                          text        not null,
  avatar_url                    text,
  must_change_password          boolean     not null default false,
  temporary_password_expires_at timestamptz,
  profile_completed_at          timestamptz,
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now(),

  constraint profiles_role_check
    check (role in ('patient', 'therapist', 'kiosk')),

  -- Must contain at least one non-whitespace character; no format/ASCII rules.
  constraint profiles_full_name_not_blank
    check (full_name ~ '[^[:space:]]'),

  constraint profiles_full_name_length
    check (char_length(full_name) <= 200),

  constraint profiles_avatar_url_length
    check (avatar_url is null or char_length(avatar_url) <= 2048),

  -- The temporary-password workflow applies to patients only.
  constraint profiles_temp_password_patient_only
    check (
      role = 'patient'
      or (must_change_password = false and temporary_password_expires_at is null)
    )
);

comment on table public.profiles is
  'One profile per auth user. Created only by trusted provisioning flows; clients cannot insert or delete.';
comment on column public.profiles.role is
  'Privileged, canonical role. Assigned only by trusted flows; never from user_metadata. Not client-updatable.';
comment on column public.profiles.must_change_password is
  'Onboarding/security field. Changed only by the trusted MIRA password-change flow. Not client-updatable.';
comment on column public.profiles.temporary_password_expires_at is
  'Onboarding/security field. Enforced by MIRA, not Supabase Auth. Not client-updatable.';
comment on column public.profiles.profile_completed_at is
  'Onboarding field. Set only by the trusted onboarding flow. Not client-updatable.';

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row
  execute function private.set_updated_at();

-- =============================================================================
-- Privileges
-- =============================================================================

-- Remove all default/broad privileges, then grant the minimum explicitly.
revoke all on table public.profiles from public;
revoke all on table public.profiles from anon, authenticated, service_role;

-- Authenticated clients: read own profile (row restriction via RLS below).
grant select (
  id,
  full_name,
  role,
  avatar_url,
  must_change_password,
  temporary_password_expires_at,
  profile_completed_at,
  created_at,
  updated_at
) on table public.profiles to authenticated;

-- Authenticated clients: update only non-clinical, non-security fields.
grant update (full_name, avatar_url) on table public.profiles to authenticated;

-- Trusted backend (Edge Functions / provisioning). No DELETE: no hard deletes in the MVP.
grant select, insert, update on table public.profiles to service_role;

-- =============================================================================
-- Row Level Security
-- =============================================================================

alter table public.profiles enable row level security;

create policy profiles_select_own
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id);

create policy profiles_update_own
  on public.profiles
  for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- No INSERT or DELETE policies: clients can never create or delete profiles.
-- No policies for anon: anonymous users have no access.
