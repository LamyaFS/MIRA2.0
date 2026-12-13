-- MIRA Phase 3A — kiosk session pairing.
--
-- Flow: a patient generates a short-lived 6-digit code for their own pending,
-- unbound session (create-session-pairing Edge Function); an authenticated kiosk
-- enters it (pair-session Edge Function); the session is bound to the kiosk's
-- own device and becomes active in ONE transaction.
--
-- * Codes are generated and HMAC-hashed in the Edge Functions with a server-only
--   secret; the database stores ONLY the 64-hex hash, never the plaintext code.
-- * Pairings are single-use, expire after ~5 minutes, and at most one usable
--   pairing exists per session (regenerating invalidates the previous code).
-- * Online brute force is limited per device (failed attempts tracked here).
-- * Existing triggers still enforce binding/activation rules (bind once, while
--   pending, active device only; active requires exercises + bound device).
-- * Lock order everywhere: (patient | device) -> rehab_session -> pairing,
--   so concurrent create/cancel/pair cannot deadlock or interleave.
-- * New tables are not exposed to clients (RLS on, no grants). The two mutation
--   functions are service_role only; the kiosk read RPC is auth.uid()-scoped.
-- EXECUTE on every function below is controlled explicitly with REVOKE/GRANT.

-- =============================================================================
-- One open session per device
-- =============================================================================

-- A device may hold at most one pending/active session at a time.
create unique index rehab_sessions_one_open_per_device_idx
  on public.rehab_sessions (device_id)
  where device_id is not null and status in ('pending', 'active');

-- =============================================================================
-- public.session_pairings
-- =============================================================================

create table public.session_pairings (
  id                    uuid        primary key default gen_random_uuid(),
  session_id            uuid        not null
                                    references public.rehab_sessions (id) on delete restrict,
  code_hash             text        not null,
  expires_at            timestamptz not null,
  consumed_at           timestamptz,
  consumed_by_device_id uuid
                                    references public.devices (id) on delete restrict,
  invalidated_at        timestamptz,
  created_at            timestamptz not null default now(),

  -- HMAC-SHA256 hex digest only; plaintext codes are never stored.
  constraint session_pairings_code_hash_format check (code_hash ~ '^[0-9a-f]{64}$'),
  constraint session_pairings_expiry_after_creation check (expires_at > created_at),
  -- A pairing is either consumed or invalidated, never both.
  constraint session_pairings_single_outcome check (consumed_at is null or invalidated_at is null),
  constraint session_pairings_consumed_device check ((consumed_at is null) = (consumed_by_device_id is null))
);

comment on table public.session_pairings is
  'Short-lived single-use kiosk pairing codes (hash only). Server-side access only.';

-- At most one usable (not consumed, not invalidated) pairing per session.
create unique index session_pairings_one_live_per_session_idx
  on public.session_pairings (session_id)
  where consumed_at is null and invalidated_at is null;

-- A code hash identifies at most one live pairing, so a kiosk code is never
-- ambiguous. Expired live rows are invalidated before a colliding code is issued.
create unique index session_pairings_live_code_idx
  on public.session_pairings (code_hash)
  where consumed_at is null and invalidated_at is null;

create index session_pairings_consumed_by_device_id_idx
  on public.session_pairings (consumed_by_device_id);

-- =============================================================================
-- public.pairing_attempts (online brute-force protection)
-- =============================================================================

create table public.pairing_attempts (
  id         uuid        primary key default gen_random_uuid(),
  device_id  uuid        not null references public.devices (id) on delete restrict,
  succeeded  boolean     not null,
  created_at timestamptz not null default now()
);

comment on table public.pairing_attempts is
  'Kiosk pairing attempts per device, used to rate-limit code guessing. Server-side access only.';

create index pairing_attempts_device_time_idx
  on public.pairing_attempts (device_id, created_at desc);

-- No client access to either table.
alter table public.session_pairings enable row level security;
alter table public.pairing_attempts enable row level security;
revoke all on table public.session_pairings from public, anon, authenticated, service_role;
revoke all on table public.pairing_attempts from public, anon, authenticated, service_role;

-- =============================================================================
-- create_session_pairing (service_role only)
-- Patient generates a fresh code for THEIR OWN pending, unbound session.
-- =============================================================================

create function public.create_session_pairing(
  p_caller_profile_id uuid,
  p_session_id        uuid,
  p_code_hash         text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role       text;
  v_expires_at timestamptz;
  v_patient    uuid;
  v_status     text;
  v_device_id  uuid;
  v_pairing_expires timestamptz := now() + interval '5 minutes';
begin
  select p.role, p.temporary_password_expires_at into v_role, v_expires_at
  from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'patient' then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;
  if not private.is_profile_fully_onboarded(p_caller_profile_id) or v_expires_at is not null then
    return jsonb_build_object('ok', false, 'code', 'not_onboarded');
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- Lock order: patient -> session -> pairing (same as start/cancel).
  select pt.id into v_patient
  from public.patients pt where pt.profile_id = p_caller_profile_id
  for update;
  if v_patient is null then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;

  -- Own session only; a foreign session is indistinguishable from an unknown one.
  select rs.status, rs.device_id into v_status, v_device_id
  from public.rehab_sessions rs
  where rs.id = p_session_id and rs.patient_id = v_patient
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'session_not_available');
  end if;
  if v_status <> 'pending' or v_device_id is not null then
    return jsonb_build_object('ok', false, 'code', 'session_not_pairable');
  end if;

  -- Regenerating invalidates any previous usable code for this session.
  update public.session_pairings
  set invalidated_at = now()
  where session_id = p_session_id and consumed_at is null and invalidated_at is null;

  -- Free the hash if it only belongs to an EXPIRED live pairing elsewhere.
  update public.session_pairings
  set invalidated_at = now()
  where code_hash = p_code_hash and consumed_at is null and invalidated_at is null
    and expires_at <= now();

  begin
    insert into public.session_pairings (session_id, code_hash, expires_at)
    values (p_session_id, p_code_hash, v_pairing_expires);
  exception when unique_violation then
    -- Another session holds the same live code: the Edge Function retries
    -- with a new code. (The previous code for this session stays invalidated.)
    return jsonb_build_object('ok', false, 'code', 'code_collision');
  end;

  return jsonb_build_object('ok', true, 'expires_at', v_pairing_expires,
                            'expires_in_seconds', 300);
end;
$$;

-- =============================================================================
-- pair_kiosk_session (service_role only)
-- An authenticated kiosk claims a session by code. The device is ALWAYS derived
-- from the kiosk's own profile; nothing about the session/device comes from input.
-- =============================================================================

create function public.pair_kiosk_session(
  p_caller_profile_id uuid,
  p_code_hash         text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role       text;
  v_device     uuid;
  v_active     boolean;
  v_failures   integer;
  v_session_id uuid;
  v_status     text;
  v_bound      uuid;
  v_pairing    uuid;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'kiosk' then
    return jsonb_build_object('ok', false, 'code', 'not_kiosk');
  end if;

  -- Lock the kiosk's own device: pairing attempts per device are serialized.
  select d.id, d.is_active into v_device, v_active
  from public.devices d where d.profile_id = p_caller_profile_id
  for update;
  if v_device is null then
    return jsonb_build_object('ok', false, 'code', 'no_device');
  end if;
  if not v_active then
    return jsonb_build_object('ok', false, 'code', 'device_inactive');
  end if;

  -- Online brute-force protection: max 5 failed attempts per device per 10 min.
  select count(*) into v_failures
  from public.pairing_attempts pa
  where pa.device_id = v_device and not pa.succeeded
    and pa.created_at > now() - interval '10 minutes';
  if v_failures >= 5 then
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;

  -- One open session per device (also enforced by a unique index).
  if exists (
    select 1 from public.rehab_sessions rs
    where rs.device_id = v_device and rs.status in ('pending', 'active')
  ) then
    return jsonb_build_object('ok', false, 'code', 'device_busy');
  end if;

  -- Find the live pairing (unlocked read only to learn its session).
  if p_code_hash ~ '^[0-9a-f]{64}$' then
    select sp.session_id into v_session_id
    from public.session_pairings sp
    where sp.code_hash = p_code_hash and sp.consumed_at is null
      and sp.invalidated_at is null and sp.expires_at > now();
  end if;

  if v_session_id is not null then
    -- Lock order: session -> pairing (matches create/cancel).
    select rs.status, rs.device_id into v_status, v_bound
    from public.rehab_sessions rs where rs.id = v_session_id
    for update;

    -- Re-check the pairing under lock (it may have been regenerated/consumed).
    select sp.id into v_pairing
    from public.session_pairings sp
    where sp.session_id = v_session_id and sp.code_hash = p_code_hash
      and sp.consumed_at is null and sp.invalidated_at is null and sp.expires_at > now()
    for update;

    if v_pairing is not null and (v_status <> 'pending' or v_bound is not null) then
      -- Session was cancelled/claimed meanwhile: the code is dead.
      update public.session_pairings set invalidated_at = now() where id = v_pairing;
      v_pairing := null;
    end if;
  end if;

  if v_pairing is null then
    -- Unknown, expired, consumed, invalidated, or no-longer-pairable: one
    -- generic outcome, and it counts towards the rate limit.
    insert into public.pairing_attempts (device_id, succeeded) values (v_device, false);
    return jsonb_build_object('ok', false, 'code', 'invalid_code');
  end if;

  -- Bind + activate in one statement; existing triggers validate the binding
  -- (pending, unbound, active device) and activation (exercises present).
  update public.rehab_sessions
  set device_id = v_device, status = 'active', started_at = now()
  where id = v_session_id;

  update public.session_pairings
  set consumed_at = now(), consumed_by_device_id = v_device
  where id = v_pairing;

  insert into public.pairing_attempts (device_id, succeeded) values (v_device, true);

  return jsonb_build_object('ok', true, 'session_id', v_session_id, 'status', 'active');
end;
$$;

-- =============================================================================
-- get_my_active_kiosk_session (authenticated kiosk; caller only)
-- Returns at most the caller kiosk's OWN active session and its exercise plan:
-- patient display name, ordered exercises (code, name, description, how-to),
-- prescribed sets/repetitions and therapist instructions. Nothing else (no
-- patient code/email/IDs, no notes, no scores). NULL if there is none.
-- SECURITY DEFINER is required: kiosks have no table SELECT access.
-- =============================================================================

create function public.get_my_active_kiosk_session()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'session_id', rs.id,
    'status', rs.status,
    'started_at', rs.started_at,
    'patient_display_name', pr.full_name,
    'exercises', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sequence_number', se.sequence_number,
        'code', e.code,
        'name', e.name,
        'description', e.description,
        'instructions', e.instructions,
        'prescribed_sets', se.prescribed_sets,
        'prescribed_repetitions', se.prescribed_repetitions,
        'prescribed_instructions', se.prescribed_instructions,
        'status', se.status
      ) order by se.sequence_number)
      from public.session_exercises se
      join public.exercises e on e.id = se.exercise_id
      where se.rehab_session_id = rs.id
    ), '[]'::jsonb)
  )
  from public.profiles kp
  join public.devices d on d.profile_id = kp.id and d.is_active
  join public.rehab_sessions rs on rs.device_id = d.id and rs.status = 'active'
  join public.patients pt on pt.id = rs.patient_id
  join public.profiles pr on pr.id = pt.profile_id
  where kp.id = (select auth.uid()) and kp.role = 'kiosk'
  limit 1;
$$;

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on function public.create_session_pairing(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.pair_kiosk_session(uuid, text)           from public, anon, authenticated, service_role;
revoke all on function public.get_my_active_kiosk_session()            from public, anon, authenticated, service_role;

grant execute on function public.create_session_pairing(uuid, uuid, text) to service_role;
grant execute on function public.pair_kiosk_session(uuid, text)           to service_role;
grant execute on function public.get_my_active_kiosk_session()            to authenticated;
