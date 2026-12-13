-- MIRA Phase 1C.4 — devices, rehab_sessions, session_exercises
-- All writes happen only through trusted backend operations (session start,
-- device pairing, kiosk Edge Functions) using service_role. Clients have no
-- write access. Client read policies are deferred to Phase 1C.6, so every
-- client currently receives zero rows from these tables.

-- =============================================================================
-- public.devices
-- =============================================================================

create table public.devices (
  id           uuid        primary key default gen_random_uuid(),
  profile_id   uuid        not null unique
                           references public.profiles (id) on delete restrict,
  device_code  text        not null unique,
  name         text        not null,
  is_active    boolean     not null default true,
  last_seen_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  constraint devices_device_code_not_blank check (device_code ~ '[^[:space:]]'),
  constraint devices_name_not_blank        check (name ~ '[^[:space:]]')
);

comment on table public.devices is
  'Registered MIRA robot/kiosk devices. Each has its own auth identity (profile role = kiosk). Admin-provisioned only.';

create trigger devices_set_updated_at
  before update on public.devices
  for each row
  execute function private.set_updated_at();

-- devices: profile must have role = 'kiosk'; profile_id is immutable.
create function private.enforce_device_row()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_role text;
begin
  if tg_op = 'UPDATE' and new.profile_id is distinct from old.profile_id then
    raise exception 'devices.profile_id is immutable'
      using errcode = 'check_violation';
  end if;

  select p.role into v_role
  from public.profiles p
  where p.id = new.profile_id
  for share;

  if v_role is distinct from 'kiosk' then
    raise exception 'devices.profile_id must reference a profile with role = kiosk'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger devices_enforce_row
  before insert or update on public.devices
  for each row
  execute function private.enforce_device_row();

-- =============================================================================
-- Extend the profiles role-change guard (Phase 1C.2) to cover devices.
-- =============================================================================

create or replace function private.prevent_linked_profile_role_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.role is distinct from old.role and (
       exists (select 1 from public.patients   where profile_id = old.id)
    or exists (select 1 from public.therapists where profile_id = old.id)
    or exists (select 1 from public.devices    where profile_id = old.id)
  ) then
    raise exception 'profiles.role cannot change while the profile is linked to a patients, therapists or devices row'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

-- =============================================================================
-- public.rehab_sessions
-- Device binding:
--   * sessions are created pending with device_id = NULL
--   * clients can never set device_id (no client write privileges)
--   * the future trusted pairing flow binds device_id once, while pending,
--     and only to an active device
--   * kiosks must never browse unassigned sessions (no kiosk read policy yet)
-- =============================================================================

create table public.rehab_sessions (
  id           uuid        primary key default gen_random_uuid(),
  patient_id   uuid        not null
                           references public.patients (id) on delete restrict,
  device_id    uuid
                           references public.devices (id) on delete restrict,
  status       text        not null default 'pending',
  started_at   timestamptz,
  completed_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  constraint rehab_sessions_status_check
    check (status in ('pending', 'active', 'completed', 'cancelled')),

  constraint rehab_sessions_completed_after_started
    check (completed_at is null or started_at is null or completed_at >= started_at),

  -- Timestamps and device binding must match the lifecycle state.
  constraint rehab_sessions_state_consistency
    check (
         (status = 'pending'   and started_at is null     and completed_at is null)
      or (status = 'active'    and started_at is not null and completed_at is null
                               and device_id is not null)
      or (status = 'completed' and started_at is not null and completed_at is not null
                               and device_id is not null)
      or (status = 'cancelled' and completed_at is null)
    )
);

comment on table public.rehab_sessions is
  'One rehabilitation session. Created pending/unbound by the trusted session-start flow; '
  'device_id is bound only by the trusted pairing flow.';
comment on column public.rehab_sessions.device_id is
  'Set once, while pending, by the trusted pairing flow to an active device. Never client-controlled.';

create index rehab_sessions_patient_id_idx
  on public.rehab_sessions (patient_id);

-- MVP: at most one open (pending or active) session per patient. Completed and
-- cancelled history is unrestricted. A session must be completed or cancelled
-- before another can start; trusted session-start logic must handle stale
-- pending sessions explicitly.
create unique index rehab_sessions_one_open_per_patient_idx
  on public.rehab_sessions (patient_id)
  where status in ('pending', 'active');

-- Kiosk lookups ("sessions bound to this device in a given state") and device_id FK checks.
create index rehab_sessions_device_status_idx
  on public.rehab_sessions (device_id, status);

-- Open (non-terminal) sessions, e.g. finding stale pending/active sessions.
create index rehab_sessions_open_status_idx
  on public.rehab_sessions (status)
  where status in ('pending', 'active');

create trigger rehab_sessions_set_updated_at
  before update on public.rehab_sessions
  for each row
  execute function private.set_updated_at();

-- =============================================================================
-- public.session_exercises
-- =============================================================================

create table public.session_exercises (
  id                      uuid        primary key default gen_random_uuid(),
  rehab_session_id        uuid        not null
                                      references public.rehab_sessions (id) on delete restrict,
  exercise_id             uuid        not null
                                      references public.exercises (id) on delete restrict,
  assignment_id           uuid        not null
                                      references public.assignments (id) on delete restrict,
  sequence_number         integer     not null,
  prescribed_sets         integer     not null,
  prescribed_repetitions  integer     not null,
  prescribed_instructions text,
  sets_completed          integer     not null default 0,
  repetitions_completed   integer     not null default 0,
  status                  text        not null default 'pending',
  started_at              timestamptz,
  completed_at            timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint session_exercises_status_check
    check (status in ('pending', 'active', 'completed', 'skipped')),
  constraint session_exercises_sequence_number_positive        check (sequence_number > 0),
  constraint session_exercises_prescribed_sets_positive        check (prescribed_sets > 0),
  constraint session_exercises_prescribed_repetitions_positive check (prescribed_repetitions > 0),
  constraint session_exercises_sets_completed_nonnegative        check (sets_completed >= 0),
  constraint session_exercises_repetitions_completed_nonnegative check (repetitions_completed >= 0),
  constraint session_exercises_completed_after_started
    check (completed_at is null or started_at is null or completed_at >= started_at),

  -- Also indexes lookups by rehab_session_id (leading column).
  constraint session_exercises_session_sequence_unique
    unique (rehab_session_id, sequence_number),

  -- Each assignment produces at most one session exercise per session.
  constraint session_exercises_session_assignment_unique
    unique (rehab_session_id, assignment_id)
);

comment on table public.session_exercises is
  'Exercises within one rehab session. Created only by the trusted session-start flow from active '
  'assignments; the prescription snapshot must equal the assignment at creation.';

create index session_exercises_exercise_id_idx
  on public.session_exercises (exercise_id);

create index session_exercises_assignment_id_idx
  on public.session_exercises (assignment_id);

-- Session completion check ("any non-terminal exercise in this session?").
create index session_exercises_session_status_idx
  on public.session_exercises (rehab_session_id, status);

create trigger session_exercises_set_updated_at
  before update on public.session_exercises
  for each row
  execute function private.set_updated_at();

-- =============================================================================
-- Integrity triggers (SECURITY INVOKER, fixed search_path)
-- Only trusted roles can write these tables, so the invoker is always trusted.
-- =============================================================================

-- rehab_sessions: creation state, device binding, and status transitions.
create function private.enforce_rehab_session()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.device_id is not null then
      raise exception 'rehab sessions must be created pending and unbound'
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  -- UPDATE: terminal sessions are frozen.
  if old.status in ('completed', 'cancelled') then
    raise exception 'completed or cancelled rehab sessions cannot be modified'
      using errcode = 'check_violation';
  end if;

  if new.id         is distinct from old.id
     or new.patient_id is distinct from old.patient_id
     or new.created_at is distinct from old.created_at
     or (old.started_at is not null and new.started_at is distinct from old.started_at) then
    raise exception 'rehab_sessions.id, patient_id, created_at and started_at (once set) are immutable'
      using errcode = 'check_violation';
  end if;

  -- Device binding: once, while pending, to an active device.
  if new.device_id is distinct from old.device_id then
    if old.device_id is not null then
      raise exception 'rehab session device binding cannot be changed once set'
        using errcode = 'check_violation';
    end if;
    if old.status <> 'pending' then
      raise exception 'a device can only be bound to a pending rehab session'
        using errcode = 'check_violation';
    end if;
    perform 1 from public.devices d where d.id = new.device_id and d.is_active for share;
    if not found then
      raise exception 'only an active device can be bound to a rehab session'
        using errcode = 'check_violation';
    end if;
  end if;

  if new.status is distinct from old.status then
    if not (
         (old.status = 'pending' and new.status in ('active', 'cancelled'))
      or (old.status = 'active'  and new.status in ('completed', 'cancelled'))
    ) then
      raise exception 'invalid rehab session status transition: % -> %', old.status, new.status
        using errcode = 'check_violation';
    end if;

    if new.status = 'active' then
      if not exists (
        select 1 from public.session_exercises se where se.rehab_session_id = new.id
      ) then
        raise exception 'a rehab session cannot become active without session exercises'
          using errcode = 'check_violation';
      end if;
      perform 1 from public.devices d where d.id = new.device_id and d.is_active for share;
      if not found then
        raise exception 'an active rehab session requires an active bound device'
          using errcode = 'check_violation';
      end if;
    end if;

    if new.status = 'completed' and exists (
      select 1
      from public.session_exercises se
      where se.rehab_session_id = new.id
        and se.status not in ('completed', 'skipped')
    ) then
      raise exception 'a rehab session can be completed only when all session exercises are completed or skipped'
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

create trigger rehab_sessions_enforce
  before insert or update on public.rehab_sessions
  for each row
  execute function private.enforce_rehab_session();

-- session_exercises: creation consistency with the assignment, snapshot integrity,
-- immutability, and status transitions.
create function private.enforce_session_exercise()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_session    public.rehab_sessions%rowtype;
  v_assignment public.assignments%rowtype;
begin
  if tg_op = 'INSERT' then
    -- Lock the parent session so it cannot change state concurrently.
    select * into v_session
    from public.rehab_sessions s
    where s.id = new.rehab_session_id
    for share;

    if v_session.status is distinct from 'pending' then
      raise exception 'session exercises can only be added to a pending rehab session'
        using errcode = 'check_violation';
    end if;

    -- Lock the assignment so it cannot be deactivated concurrently.
    select * into v_assignment
    from public.assignments a
    where a.id = new.assignment_id
    for share;

    if v_assignment.patient_id is distinct from v_session.patient_id then
      raise exception 'assignment must belong to the rehab session patient'
        using errcode = 'check_violation';
    end if;

    if v_assignment.exercise_id is distinct from new.exercise_id then
      raise exception 'session exercise must match the assignment exercise'
        using errcode = 'check_violation';
    end if;

    if not v_assignment.is_active then
      raise exception 'session exercises can only be created from an active assignment'
        using errcode = 'check_violation';
    end if;

    perform 1 from public.exercises e where e.id = new.exercise_id and e.is_active;
    if not found then
      raise exception 'session exercises can only be created for an active exercise'
        using errcode = 'check_violation';
    end if;

    if new.prescribed_sets            is distinct from v_assignment.sets
       or new.prescribed_repetitions  is distinct from v_assignment.repetitions
       or new.prescribed_instructions is distinct from v_assignment.instructions then
      raise exception 'prescription snapshot must equal the assignment values'
        using errcode = 'check_violation';
    end if;

    if new.status <> 'pending'
       or new.sets_completed <> 0
       or new.repetitions_completed <> 0
       or new.started_at is not null
       or new.completed_at is not null then
      raise exception 'session exercises must be created pending with no progress'
        using errcode = 'check_violation';
    end if;

    return new;
  end if;

  -- UPDATE: terminal session exercises are frozen.
  if old.status in ('completed', 'skipped') then
    raise exception 'completed or skipped session exercises cannot be modified'
      using errcode = 'check_violation';
  end if;

  if new.id                         is distinct from old.id
     or new.rehab_session_id        is distinct from old.rehab_session_id
     or new.exercise_id             is distinct from old.exercise_id
     or new.assignment_id           is distinct from old.assignment_id
     or new.sequence_number         is distinct from old.sequence_number
     or new.prescribed_sets         is distinct from old.prescribed_sets
     or new.prescribed_repetitions  is distinct from old.prescribed_repetitions
     or new.prescribed_instructions is distinct from old.prescribed_instructions
     or new.created_at              is distinct from old.created_at
     or (old.started_at is not null and new.started_at is distinct from old.started_at) then
    raise exception 'session exercise identity, prescription snapshot and started_at (once set) are immutable'
      using errcode = 'check_violation';
  end if;

  -- Progress and status may change only while the parent session is active.
  -- FOR SHARE serializes with session completion/cancellation.
  select * into v_session
  from public.rehab_sessions s
  where s.id = old.rehab_session_id
  for share;

  if v_session.status is distinct from 'active' then
    raise exception 'session exercises can change only while the rehab session is active'
      using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status and not (
       (old.status = 'pending' and new.status in ('active', 'skipped'))
    or (old.status = 'active'  and new.status in ('completed', 'skipped'))
  ) then
    raise exception 'invalid session exercise status transition: % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger session_exercises_enforce
  before insert or update on public.session_exercises
  for each row
  execute function private.enforce_session_exercise();

-- Trigger functions: no role needs EXECUTE.
revoke all on function private.enforce_device_row()                 from public, anon, authenticated;
revoke all on function private.prevent_linked_profile_role_change() from public, anon, authenticated;
revoke all on function private.enforce_rehab_session()              from public, anon, authenticated;
revoke all on function private.enforce_session_exercise()           from public, anon, authenticated;

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on table public.devices           from public, anon, authenticated, service_role;
revoke all on table public.rehab_sessions    from public, anon, authenticated, service_role;
revoke all on table public.session_exercises from public, anon, authenticated, service_role;

-- Authenticated clients: column SELECT only. With no RLS policies yet, every
-- client receives zero rows. Phase 1C.6 adds narrowly scoped read policies.
grant select (
  id, profile_id, device_code, name, is_active, last_seen_at, created_at, updated_at
) on table public.devices to authenticated;

grant select (
  id, patient_id, device_id, status, started_at, completed_at, created_at, updated_at
) on table public.rehab_sessions to authenticated;

grant select (
  id, rehab_session_id, exercise_id, assignment_id, sequence_number,
  prescribed_sets, prescribed_repetitions, prescribed_instructions,
  sets_completed, repetitions_completed, status, started_at, completed_at,
  created_at, updated_at
) on table public.session_exercises to authenticated;

-- Trusted backend. No DELETE: no hard deletes of clinical history in the MVP.
grant select, insert, update on table public.devices           to service_role;
grant select, insert, update on table public.rehab_sessions    to service_role;
grant select, insert, update on table public.session_exercises to service_role;

-- =============================================================================
-- Row Level Security
-- RLS is enabled with NO client policies yet (zero rows for every client).
-- Deferred to Phase 1C.6 (with is_patient_fully_onboarded() and device helpers):
--   * kiosk: own device row; sessions bound to its device only
--   * patient: own sessions, gated by onboarding
--   * therapist: sessions of actively linked patients
-- =============================================================================

alter table public.devices           enable row level security;
alter table public.rehab_sessions    enable row level security;
alter table public.session_exercises enable row level security;

-- No INSERT, UPDATE or DELETE policies for clients. No policies for anon.
