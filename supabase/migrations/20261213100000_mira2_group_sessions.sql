-- MIRA 2.0 — group sessions (docs/mira2/CONTRACT.md section 3).
--
-- A therapist plans a group of 2-3 of their actively linked patients for one
-- day with ONE shared exercise plan. At MIRA, each member joins through the
-- robot lobby (20261213110000) and gets an individual rehab_session built
-- from the group plan, bound to the robot, with group_session_id set.
--
-- * public.group_sessions, group_session_members, group_session_exercises.
-- * rehab_sessions.group_session_id (set once, at insert).
-- * session_exercises.group_session_exercise_id: a session exercise is built
--   EITHER from an assignment (individual) OR from the group plan (group);
--   assignment_id becomes nullable, exactly one of the two is set. The existing
--   snapshot/immutability rules apply to both.
-- * "One open session per device" now allows several open sessions on one
--   device only when they all belong to the same group session (exclusion
--   constraint; individual sessions keep the unique index and its 23505).
-- * A group in progress completes automatically when its last member session
--   is completed or cancelled.
-- * Reads: therapists read their own groups; patients their own membership,
--   their groups and the group plan (onboarded only). Kiosks nothing directly.
-- * Mutations: service_role-only functions called by the group-session Edge
--   Function; the caller's profile id is passed in and validated here.
-- * Lock order (all MIRA2 functions): patient -> device -> robot_lobby ->
--   group_session -> group_session_member -> rehab_session -> session_exercise
--   -> set_attempt -> bout_score. Therapist paths that touch a group bound to
--   a device lock that device first.
-- EXECUTE on every function below is controlled explicitly with REVOKE/GRANT.

create extension if not exists btree_gist with schema extensions;

-- =============================================================================
-- Helpers
-- =============================================================================

-- "Today" as a date in the configured session-day time zone (Asia/Dubai).
create function private.session_today_date()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone s.value)::date
  from private.app_settings s
  where s.key = 'session_day_time_zone';
$$;

revoke all on function private.session_today_date() from public, anon, authenticated, service_role;

-- =============================================================================
-- public.group_sessions
-- =============================================================================

create table public.group_sessions (
  id            uuid        primary key default gen_random_uuid(),
  therapist_id  uuid        not null references public.therapists (id) on delete restrict,
  name          text        not null,
  scheduled_for date        not null,
  status        text        not null default 'scheduled',
  device_id     uuid        references public.devices (id) on delete restrict,
  started_at    timestamptz,
  completed_at  timestamptz,
  cancelled_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  constraint group_sessions_status_check
    check (status in ('scheduled', 'lobby', 'in_progress', 'completed', 'cancelled')),
  constraint group_sessions_name_check
    check (name ~ '[^[:space:]]' and char_length(name) <= 80),
  -- A robot holds the group from the lobby on; a scheduled group has none.
  constraint group_sessions_state_consistency check (
       (status = 'scheduled'   and device_id is null and started_at is null and completed_at is null and cancelled_at is null)
    or (status = 'lobby'       and device_id is not null and started_at is null and completed_at is null and cancelled_at is null)
    or (status = 'in_progress' and device_id is not null and started_at is not null and completed_at is null and cancelled_at is null)
    or (status = 'completed'   and device_id is not null and started_at is not null and completed_at is not null and cancelled_at is null)
    or (status = 'cancelled'   and completed_at is null and cancelled_at is not null)
  )
);

comment on table public.group_sessions is
  'MIRA2 group session: 2-3 patients of one therapist, one shared plan, one day. Written only by trusted functions.';
comment on column public.group_sessions.device_id is
  'The robot that opened the lobby for this group (set by robot-lobby join, cleared if the lobby closes unstarted).';

create index group_sessions_therapist_idx on public.group_sessions (therapist_id, scheduled_for);
create index group_sessions_device_idx on public.group_sessions (device_id) where device_id is not null;

create trigger group_sessions_set_updated_at
  before update on public.group_sessions
  for each row execute function private.set_updated_at();

create function private.enforce_group_session()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'scheduled' then
      raise exception 'group sessions must be created scheduled' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if old.status in ('completed', 'cancelled') then
    raise exception 'completed or cancelled group sessions cannot be modified' using errcode = 'check_violation';
  end if;
  if new.id is distinct from old.id
     or new.therapist_id is distinct from old.therapist_id
     or new.name is distinct from old.name
     or new.scheduled_for is distinct from old.scheduled_for
     or new.created_at is distinct from old.created_at then
    raise exception 'group session identity, therapist, name and date are immutable' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'scheduled'   and new.status in ('lobby', 'cancelled'))
    or (old.status = 'lobby'       and new.status in ('scheduled', 'in_progress', 'cancelled'))
    or (old.status = 'in_progress' and new.status in ('completed', 'cancelled'))
  ) then
    raise exception 'invalid group session status transition: % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  -- The robot cannot change while the group is held (lobby / in progress).
  if old.device_id is not null and new.device_id is distinct from old.device_id
     and not (old.status = 'lobby' and new.status in ('scheduled', 'cancelled')) then
    raise exception 'the robot of a group session cannot change while it is held' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger group_sessions_enforce
  before insert or update on public.group_sessions
  for each row execute function private.enforce_group_session();

create trigger group_sessions_no_delete
  before delete on public.group_sessions
  for each row execute function private.reject_ai_output_change();

-- =============================================================================
-- public.group_session_members
-- =============================================================================

create table public.group_session_members (
  id               uuid        primary key default gen_random_uuid(),
  group_session_id uuid        not null references public.group_sessions (id) on delete restrict,
  patient_id       uuid        not null references public.patients (id) on delete restrict,
  status           text        not null default 'expected',
  linked_at        timestamptz,
  rehab_session_id uuid        references public.rehab_sessions (id) on delete restrict,
  slot             text,
  -- order in the therapist's list (1..3): decides the slot shown before joining
  position         smallint,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint group_session_members_one_per_patient unique (group_session_id, patient_id),
  constraint group_session_members_status_check check (status in ('expected', 'linked', 'absent')),
  constraint group_session_members_slot_check check (slot is null or slot in ('A', 'B', 'C')),
  constraint group_session_members_position_check check (position is null or position between 1 and 3),
  -- A linked member has a slot, a time and its own session; others have none.
  constraint group_session_members_state_consistency check (
       (status = 'linked' and linked_at is not null and rehab_session_id is not null and slot is not null)
    or (status <> 'linked' and linked_at is null and rehab_session_id is null and slot is null)
  )
);

comment on table public.group_session_members is
  'Patients of a group session (2-3, unique). linked = joined at MIRA with their own rehab_session and a slot (A/B/C).';

create unique index group_session_members_one_slot_idx
  on public.group_session_members (group_session_id, slot) where slot is not null;
create unique index group_session_members_session_idx
  on public.group_session_members (rehab_session_id) where rehab_session_id is not null;
create index group_session_members_patient_idx on public.group_session_members (patient_id);

create trigger group_session_members_set_updated_at
  before update on public.group_session_members
  for each row execute function private.set_updated_at();

create function private.enforce_group_session_member()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_group public.group_sessions%rowtype;
begin
  if tg_op = 'INSERT' then
    select * into v_group from public.group_sessions g where g.id = new.group_session_id for share;
    if v_group.status is distinct from 'scheduled' then
      raise exception 'members can only be added to a scheduled group session' using errcode = 'check_violation';
    end if;
    if new.status <> 'expected' then
      raise exception 'group members must be added as expected' using errcode = 'check_violation';
    end if;
    -- The therapist must have an ACTIVE relationship with every member.
    perform 1 from public.therapist_patients tp
    where tp.therapist_id = v_group.therapist_id and tp.patient_id = new.patient_id and tp.is_active
    for share;
    if not found then
      raise exception 'group members require an active relationship with the group therapist'
        using errcode = 'check_violation';
    end if;
    if (select count(*) from public.group_session_members m where m.group_session_id = new.group_session_id) >= 3 then
      raise exception 'a group session has at most 3 members' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id
     or new.group_session_id is distinct from old.group_session_id
     or new.patient_id is distinct from old.patient_id
     or new.created_at is distinct from old.created_at then
    raise exception 'group member identity is immutable' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status and not (
       (old.status = 'expected' and new.status in ('linked', 'absent'))
    or (old.status = 'linked'   and new.status in ('expected', 'absent'))
    or (old.status = 'absent'   and new.status = 'expected')
  ) then
    raise exception 'invalid group member status transition: % -> %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger group_session_members_enforce
  before insert or update on public.group_session_members
  for each row execute function private.enforce_group_session_member();

create trigger group_session_members_no_delete
  before delete on public.group_session_members
  for each row execute function private.reject_ai_output_change();

-- =============================================================================
-- public.group_session_exercises (the shared plan)
-- =============================================================================

create table public.group_session_exercises (
  id               uuid        primary key default gen_random_uuid(),
  group_session_id uuid        not null references public.group_sessions (id) on delete restrict,
  exercise_id      uuid        not null references public.exercises (id) on delete restrict,
  sequence_number  integer     not null,
  sets             integer     not null,
  repetitions      integer     not null,
  rest_seconds     integer     not null,
  instructions     text,
  created_at       timestamptz not null default now(),

  constraint group_session_exercises_sequence_unique unique (group_session_id, sequence_number),
  constraint group_session_exercises_exercise_unique unique (group_session_id, exercise_id),
  constraint group_session_exercises_sequence_range check (sequence_number between 1 and 10),
  -- Same ranges as an active prescription (20261117120000_prescription_dose).
  constraint group_session_exercises_dose_range check (
    sets between 1 and 5 and repetitions between 1 and 30 and rest_seconds between 0 and 180),
  constraint group_session_exercises_instructions_check check (
    instructions is null or (instructions ~ '[^[:space:]]' and char_length(instructions) <= 1000))
);

comment on table public.group_session_exercises is
  'Shared plan of a group session, copied into each member''s session_exercises. Immutable.';

create index group_session_exercises_exercise_idx on public.group_session_exercises (exercise_id);

create function private.enforce_group_session_exercise()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'the plan of a group session is immutable' using errcode = 'check_violation';
  end if;
  perform 1 from public.group_sessions g where g.id = new.group_session_id and g.status = 'scheduled' for share;
  if not found then
    raise exception 'the plan can only be set while the group session is scheduled' using errcode = 'check_violation';
  end if;
  perform 1 from public.exercises e where e.id = new.exercise_id and e.is_active;
  if not found then
    raise exception 'group plans can only use active exercises' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.rehab_sessions rs where rs.group_session_id = new.group_session_id) then
    raise exception 'the plan cannot change once a member session exists' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger group_session_exercises_enforce
  before insert or update or delete on public.group_session_exercises
  for each row execute function private.enforce_group_session_exercise();

-- At commit: every group has 2-3 members and at least one exercise.
create function private.check_group_session_shape()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_group   uuid;
  v_members integer;
begin
  -- Constraint triggers on both tables pass either a group row or a child row.
  if tg_table_name = 'group_sessions' then
    v_group := new.id;
  else
    v_group := new.group_session_id;
  end if;
  select count(*) into v_members from public.group_session_members m where m.group_session_id = v_group;
  if v_members not between 2 and 3 then
    raise exception 'a group session needs 2 or 3 members (has %)', v_members using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.group_session_exercises x where x.group_session_id = v_group) then
    raise exception 'a group session needs at least one exercise' using errcode = 'check_violation';
  end if;
  return null;
end;
$$;

create constraint trigger group_sessions_shape
  after insert on public.group_sessions
  deferrable initially deferred
  for each row execute function private.check_group_session_shape();

create constraint trigger group_session_members_shape
  after insert on public.group_session_members
  deferrable initially deferred
  for each row execute function private.check_group_session_shape();

-- =============================================================================
-- rehab_sessions.group_session_id and the device rule
-- =============================================================================

alter table public.rehab_sessions
  add column group_session_id uuid references public.group_sessions (id) on delete restrict;

comment on column public.rehab_sessions.group_session_id is
  'Set (once, at creation) for a member''s session of a group session; NULL for individual sessions.';

create index rehab_sessions_group_session_idx on public.rehab_sessions (group_session_id)
  where group_session_id is not null;

-- Individual sessions: still at most one open session per device (same name,
-- same 23505 as before).
drop index public.rehab_sessions_one_open_per_device_idx;
create unique index rehab_sessions_one_open_per_device_idx
  on public.rehab_sessions (device_id)
  where device_id is not null and status in ('pending', 'active') and group_session_id is null;

-- Several open sessions on one device only when they belong to the SAME group:
-- two open rows on a device must share coalesce(group_session_id, id). An
-- individual session (key = its own id) therefore excludes everything else.
alter table public.rehab_sessions
  add constraint rehab_sessions_device_single_group
  exclude using gist (device_id with =, (coalesce(group_session_id, id)) with <>)
  where (device_id is not null and status in ('pending', 'active'));

create function private.enforce_rehab_session_group()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.group_session_id is distinct from old.group_session_id then
      raise exception 'rehab_sessions.group_session_id is immutable' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if new.group_session_id is not null then
    perform 1
    from public.group_session_members m
    join public.group_sessions g on g.id = m.group_session_id
    where m.group_session_id = new.group_session_id and m.patient_id = new.patient_id
      and m.status <> 'absent' and g.status in ('scheduled', 'lobby');
    if not found then
      raise exception 'a group rehab session requires an expected member of a scheduled or lobby group'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

create trigger rehab_sessions_enforce_group
  before insert or update on public.rehab_sessions
  for each row execute function private.enforce_rehab_session_group();

-- When the last open member session of a running group ends, the group ends:
-- completed if any member completed, otherwise cancelled.
create function private.finish_group_on_session_end()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.rehab_sessions rs
    where rs.group_session_id = new.group_session_id and rs.status in ('pending', 'active')
  ) then
    return null;
  end if;
  update public.group_sessions g
  set status = case when exists (
                 select 1 from public.rehab_sessions rs
                 where rs.group_session_id = g.id and rs.status = 'completed') then 'completed' else 'cancelled' end,
      completed_at = case when exists (
                 select 1 from public.rehab_sessions rs
                 where rs.group_session_id = g.id and rs.status = 'completed') then now() end,
      cancelled_at = case when not exists (
                 select 1 from public.rehab_sessions rs
                 where rs.group_session_id = g.id and rs.status = 'completed') then now() end
  where g.id = new.group_session_id and g.status = 'in_progress';
  return null;
end;
$$;

create trigger rehab_sessions_finish_group
  after update of status on public.rehab_sessions
  for each row
  when (new.group_session_id is not null and new.status in ('completed', 'cancelled')
        and old.status is distinct from new.status)
  execute function private.finish_group_on_session_end();

-- =============================================================================
-- session_exercises built from the group plan
-- =============================================================================

alter table public.session_exercises
  add column group_session_exercise_id uuid references public.group_session_exercises (id) on delete restrict;

alter table public.session_exercises alter column assignment_id drop not null;

alter table public.session_exercises
  add constraint session_exercises_one_source
  check ((assignment_id is null) <> (group_session_exercise_id is null));

alter table public.session_exercises
  add constraint session_exercises_session_group_exercise_unique
  unique (rehab_session_id, group_session_exercise_id);

create index session_exercises_group_session_exercise_idx
  on public.session_exercises (group_session_exercise_id) where group_session_exercise_id is not null;

comment on column public.session_exercises.group_session_exercise_id is
  'Set when the exercise comes from a group plan (then assignment_id is NULL); exactly one source.';

-- Same function as 20260930055824 with the group-plan path added (marked
-- "MIRA2"); every individual-session rule is unchanged.
create or replace function private.enforce_session_exercise()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_session    public.rehab_sessions%rowtype;
  v_assignment public.assignments%rowtype;
  v_plan       public.group_session_exercises%rowtype;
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

    if new.group_session_exercise_id is not null then
      -- MIRA2: snapshot of the group plan, for a session of that group only.
      select * into v_plan
      from public.group_session_exercises x
      where x.id = new.group_session_exercise_id;

      if v_plan.id is null or v_session.group_session_id is distinct from v_plan.group_session_id then
        raise exception 'a group plan exercise can only be used in a session of that group'
          using errcode = 'check_violation';
      end if;
      if new.assignment_id is not null then
        raise exception 'a session exercise has exactly one source' using errcode = 'check_violation';
      end if;
      if v_plan.exercise_id is distinct from new.exercise_id then
        raise exception 'session exercise must match the group plan exercise' using errcode = 'check_violation';
      end if;
      if new.prescribed_sets            is distinct from v_plan.sets
         or new.prescribed_repetitions  is distinct from v_plan.repetitions
         or new.prescribed_instructions is distinct from v_plan.instructions then
        raise exception 'prescription snapshot must equal the group plan values' using errcode = 'check_violation';
      end if;
    else
      if v_session.group_session_id is not null then
        raise exception 'a group session is built from its group plan only' using errcode = 'check_violation';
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

      if new.prescribed_sets            is distinct from v_assignment.sets
         or new.prescribed_repetitions  is distinct from v_assignment.repetitions
         or new.prescribed_instructions is distinct from v_assignment.instructions then
        raise exception 'prescription snapshot must equal the assignment values'
          using errcode = 'check_violation';
      end if;
    end if;

    perform 1 from public.exercises e where e.id = new.exercise_id and e.is_active;
    if not found then
      raise exception 'session exercises can only be created for an active exercise'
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

  if new.id                           is distinct from old.id
     or new.rehab_session_id          is distinct from old.rehab_session_id
     or new.exercise_id               is distinct from old.exercise_id
     or new.assignment_id             is distinct from old.assignment_id
     or new.group_session_exercise_id is distinct from old.group_session_exercise_id
     or new.sequence_number           is distinct from old.sequence_number
     or new.prescribed_sets           is distinct from old.prescribed_sets
     or new.prescribed_repetitions    is distinct from old.prescribed_repetitions
     or new.prescribed_instructions   is distinct from old.prescribed_instructions
     or new.created_at                is distinct from old.created_at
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

-- Same as 20261117120000 with the rest copied from the group plan when the
-- exercise comes from one.
create or replace function private.snapshot_session_exercise_rest()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_rest integer;
begin
  if tg_op = 'INSERT' then
    if new.group_session_exercise_id is not null then
      select x.rest_seconds into v_rest from public.group_session_exercises x where x.id = new.group_session_exercise_id;
    else
      select a.rest_seconds into v_rest from public.assignments a where a.id = new.assignment_id;
    end if;
    new.prescribed_rest_seconds := coalesce(v_rest, 0);
    return new;
  end if;
  if new.prescribed_rest_seconds is distinct from old.prescribed_rest_seconds then
    raise exception 'the prescribed rest of a session exercise is immutable'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

-- Snapshot the group plan into a new PENDING member session. Returns the count.
create function private.snapshot_group_session_exercises(p_session_id uuid, p_group_session_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  r       record;
begin
  for r in
    select x.id, x.exercise_id, x.sequence_number, x.sets, x.repetitions, x.instructions
    from public.group_session_exercises x
    where x.group_session_id = p_group_session_id
    order by x.sequence_number
  loop
    v_count := v_count + 1;
    insert into public.session_exercises
      (rehab_session_id, exercise_id, assignment_id, group_session_exercise_id, sequence_number,
       prescribed_sets, prescribed_repetitions, prescribed_instructions)
    values
      (p_session_id, r.exercise_id, null, r.id, v_count, r.sets, r.repetitions, r.instructions);
  end loop;
  return v_count;
end;
$$;

-- =============================================================================
-- RLS helpers (SECURITY DEFINER; caller from auth.uid(); boolean only)
-- =============================================================================

-- The caller's therapists.id, or NULL.
create function private.current_therapist_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.therapists t where t.profile_id = (select auth.uid());
$$;

-- Caller is the therapist who owns the group.
create function private.is_own_group_session(p_group_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.group_sessions g
    join public.therapists t on t.id = g.therapist_id
    where g.id = p_group_session_id and t.profile_id = (select auth.uid())
  );
$$;

-- Caller is a fully onboarded patient who is a member of the group.
create function private.is_member_of_group_session(p_group_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_patient_fully_onboarded() and exists (
    select 1 from public.group_session_members m
    join public.patients pt on pt.id = m.patient_id
    where m.group_session_id = p_group_session_id and pt.profile_id = (select auth.uid())
  );
$$;

-- Caller is a therapist with an ACTIVE relationship to the patient.
create function private.is_linked_therapist_for_patient(p_patient_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.therapist_patients tp
    join public.therapists t on t.id = tp.therapist_id
    where tp.patient_id = p_patient_id and tp.is_active and t.profile_id = (select auth.uid())
  );
$$;

revoke all on function private.current_therapist_id()                  from public, anon, authenticated, service_role;
revoke all on function private.is_own_group_session(uuid)              from public, anon, authenticated, service_role;
revoke all on function private.is_member_of_group_session(uuid)        from public, anon, authenticated, service_role;
revoke all on function private.is_linked_therapist_for_patient(uuid)   from public, anon, authenticated, service_role;
grant execute on function private.current_therapist_id()                to authenticated;
grant execute on function private.is_own_group_session(uuid)            to authenticated;
grant execute on function private.is_member_of_group_session(uuid)      to authenticated;
grant execute on function private.is_linked_therapist_for_patient(uuid) to authenticated;

-- =============================================================================
-- Privileges and RLS
-- =============================================================================

revoke all on table public.group_sessions          from public, anon, authenticated, service_role;
revoke all on table public.group_session_members   from public, anon, authenticated, service_role;
revoke all on table public.group_session_exercises from public, anon, authenticated, service_role;

grant select (id, therapist_id, name, scheduled_for, status, device_id, started_at, completed_at,
              cancelled_at, created_at, updated_at)
  on table public.group_sessions to authenticated;
grant select (id, group_session_id, patient_id, status, linked_at, rehab_session_id, slot, created_at, updated_at)
  on table public.group_session_members to authenticated;
grant select (id, group_session_id, exercise_id, sequence_number, sets, repetitions, rest_seconds,
              instructions, created_at)
  on table public.group_session_exercises to authenticated;
grant select (group_session_id) on table public.rehab_sessions to authenticated;
grant select (group_session_exercise_id) on table public.session_exercises to authenticated;

-- Trusted backend: read only; writes go through the functions below.
grant select on table public.group_sessions          to service_role;
grant select on table public.group_session_members   to service_role;
grant select on table public.group_session_exercises to service_role;

alter table public.group_sessions          enable row level security;
alter table public.group_session_members   enable row level security;
alter table public.group_session_exercises enable row level security;

create policy group_sessions_select_own_therapist
  on public.group_sessions for select to authenticated
  using (therapist_id = (select private.current_therapist_id()));

create policy group_sessions_select_member
  on public.group_sessions for select to authenticated
  using (private.is_member_of_group_session(id));

-- Therapist: members of their own groups who are still actively linked.
create policy group_session_members_select_own_therapist
  on public.group_session_members for select to authenticated
  using (private.is_own_group_session(group_session_id)
         and private.is_linked_therapist_for_patient(patient_id));

-- Patient: only their OWN membership row (never the other members).
create policy group_session_members_select_own_patient
  on public.group_session_members for select to authenticated
  using ((select private.is_patient_fully_onboarded())
         and patient_id = (select private.current_patient_id()));

create policy group_session_exercises_select_own_therapist
  on public.group_session_exercises for select to authenticated
  using (private.is_own_group_session(group_session_id));

create policy group_session_exercises_select_member
  on public.group_session_exercises for select to authenticated
  using (private.is_member_of_group_session(group_session_id));

-- =============================================================================
-- Trigger functions: no role needs EXECUTE
-- =============================================================================

revoke all on function private.enforce_group_session()             from public, anon, authenticated, service_role;
revoke all on function private.enforce_group_session_member()      from public, anon, authenticated, service_role;
revoke all on function private.enforce_group_session_exercise()    from public, anon, authenticated, service_role;
revoke all on function private.check_group_session_shape()         from public, anon, authenticated, service_role;
revoke all on function private.enforce_rehab_session_group()       from public, anon, authenticated, service_role;
revoke all on function private.finish_group_on_session_end()       from public, anon, authenticated, service_role;
revoke all on function private.snapshot_group_session_exercises(uuid, uuid) from public, anon, authenticated, service_role;

-- =============================================================================
-- Therapist: create_group_session (service_role only)
-- p_exercises: [{exercise_id, sets, repetitions, rest_seconds, instructions?}],
-- 1-10 items, in plan order. Dose ranges = prescriptions.
-- =============================================================================

create function public.create_group_session(
  p_caller_profile_id uuid,
  p_name              text,
  p_patient_ids       uuid[],
  p_scheduled_for     date,
  p_exercises         jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist uuid := private.caller_therapist_id(p_caller_profile_id);
  v_name      text := btrim(coalesce(p_name, ''));
  v_today     date := private.session_today_date();
  v_group     uuid;
  v_item      jsonb;
  v_seq       integer := 0;
  v_ex        uuid;
  v_sets      integer;
  v_reps      integer;
  v_rest      integer;
  v_instr     text;
  v_error     text;
  v_patient   uuid;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;
  if v_name = '' or char_length(v_name) > 80 then
    return jsonb_build_object('ok', false, 'code', 'invalid_name');
  end if;
  if v_today is null then
    raise exception 'session_day_time_zone is not configured' using errcode = 'P0001';
  end if;
  if p_scheduled_for is null or p_scheduled_for < v_today or p_scheduled_for > v_today + 90 then
    return jsonb_build_object('ok', false, 'code', 'invalid_date');
  end if;
  if p_patient_ids is null or array_position(p_patient_ids, null) is not null
     or cardinality(p_patient_ids) not between 2 and 3
     or (select count(distinct x) from unnest(p_patient_ids) x) <> cardinality(p_patient_ids) then
    return jsonb_build_object('ok', false, 'code', 'invalid_patients');
  end if;
  if p_exercises is null or jsonb_typeof(p_exercises) <> 'array'
     or jsonb_array_length(p_exercises) not between 1 and 10 then
    return jsonb_build_object('ok', false, 'code', 'invalid_exercises');
  end if;

  -- Validate the whole plan before any change.
  for v_item in select value from jsonb_array_elements(p_exercises)
  loop
    if jsonb_typeof(v_item) <> 'object'
       or jsonb_typeof(v_item -> 'exercise_id') is distinct from 'string'
       or (v_item ->> 'exercise_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_item -> 'sets') is distinct from 'number'
       or jsonb_typeof(v_item -> 'repetitions') is distinct from 'number'
       or jsonb_typeof(v_item -> 'rest_seconds') is distinct from 'number'
       or (v_item ? 'instructions' and jsonb_typeof(v_item -> 'instructions') not in ('string', 'null'))
       or exists (select 1 from jsonb_object_keys(v_item) k
                  where k not in ('exercise_id', 'sets', 'repetitions', 'rest_seconds', 'instructions')) then
      return jsonb_build_object('ok', false, 'code', 'invalid_exercises');
    end if;
    if (v_item ->> 'sets') !~ '^[0-9]+$' or (v_item ->> 'repetitions') !~ '^[0-9]+$'
       or (v_item ->> 'rest_seconds') !~ '^[0-9]+$' then
      return jsonb_build_object('ok', false, 'code', 'invalid_exercises');
    end if;
    v_error := private.prescription_dose_error(
      least((v_item ->> 'sets')::numeric, 1000)::integer,
      least((v_item ->> 'repetitions')::numeric, 1000)::integer,
      least((v_item ->> 'rest_seconds')::numeric, 1000)::integer,
      nullif(btrim(coalesce(v_item ->> 'instructions', '')), ''));
    if v_error is not null then
      return jsonb_build_object('ok', false, 'code', v_error);
    end if;
    if not exists (select 1 from public.exercises e where e.id = (v_item ->> 'exercise_id')::uuid and e.is_active) then
      return jsonb_build_object('ok', false, 'code', 'exercise_unavailable');
    end if;
  end loop;
  if (select count(distinct value ->> 'exercise_id') from jsonb_array_elements(p_exercises))
     <> jsonb_array_length(p_exercises) then
    return jsonb_build_object('ok', false, 'code', 'duplicate_exercise');
  end if;

  -- Every member must be actively linked to the caller (rows locked FOR SHARE
  -- by the member trigger; checked here first for a clean error).
  foreach v_patient in array p_patient_ids loop
    if not exists (
      select 1 from public.therapist_patients tp
      where tp.therapist_id = v_therapist and tp.patient_id = v_patient and tp.is_active
    ) then
      return jsonb_build_object('ok', false, 'code', 'not_linked');
    end if;
  end loop;

  insert into public.group_sessions (therapist_id, name, scheduled_for)
  values (v_therapist, v_name, p_scheduled_for)
  returning id into v_group;

  insert into public.group_session_members (group_session_id, patient_id, position)
  select v_group, x, n from unnest(p_patient_ids) with ordinality u(x, n);

  for v_item in select value from jsonb_array_elements(p_exercises)
  loop
    v_seq := v_seq + 1;
    insert into public.group_session_exercises
      (group_session_id, exercise_id, sequence_number, sets, repetitions, rest_seconds, instructions)
    values
      (v_group, (v_item ->> 'exercise_id')::uuid, v_seq, (v_item ->> 'sets')::integer,
       (v_item ->> 'repetitions')::integer, (v_item ->> 'rest_seconds')::integer,
       nullif(btrim(coalesce(v_item ->> 'instructions', '')), ''));
  end loop;

  return jsonb_build_object('ok', true, 'group_session_id', v_group, 'status', 'scheduled');
end;
$$;

-- =============================================================================
-- Therapist / patient reads (service_role only; JSON for the Edge Function)
-- =============================================================================

-- One group as the therapist sees it: plan, members with names, session states.
create function private.group_session_json(p_group_session_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', g.id, 'name', g.name, 'scheduled_for', g.scheduled_for, 'status', g.status,
    'started_at', g.started_at, 'completed_at', g.completed_at, 'cancelled_at', g.cancelled_at,
    'created_at', g.created_at,
    'device_name', (select d.name from public.devices d where d.id = g.device_id),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'patient_id', m.patient_id, 'full_name', pr.full_name, 'status', m.status, 'slot', m.slot,
        'linked_at', m.linked_at, 'rehab_session_id', m.rehab_session_id,
        'session_status', (select rs.status from public.rehab_sessions rs where rs.id = m.rehab_session_id)
      ) order by pr.full_name)
      from public.group_session_members m
      join public.patients pt on pt.id = m.patient_id
      join public.profiles pr on pr.id = pt.profile_id
      where m.group_session_id = g.id), '[]'::jsonb),
    'exercises', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sequence_number', x.sequence_number, 'exercise_id', x.exercise_id, 'code', e.code, 'name', e.name,
        'sets', x.sets, 'repetitions', x.repetitions, 'rest_seconds', x.rest_seconds,
        'instructions', x.instructions) order by x.sequence_number)
      from public.group_session_exercises x
      join public.exercises e on e.id = x.exercise_id
      where x.group_session_id = g.id), '[]'::jsonb))
  from public.group_sessions g
  where g.id = p_group_session_id;
$$;

revoke all on function private.group_session_json(uuid) from public, anon, authenticated, service_role;

-- Therapist: own groups from 7 days ago on (p_group_session_id NULL), or one.
create function public.get_therapist_group_sessions(
  p_caller_profile_id uuid,
  p_group_session_id  uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_therapist uuid := private.caller_therapist_id(p_caller_profile_id);
  v_result    jsonb;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;
  if p_group_session_id is not null then
    select private.group_session_json(g.id) into v_result
    from public.group_sessions g where g.id = p_group_session_id and g.therapist_id = v_therapist;
    if v_result is null then
      return jsonb_build_object('ok', false, 'code', 'group_not_found');
    end if;
    return jsonb_build_object('ok', true, 'group_session', v_result);
  end if;
  select coalesce(jsonb_agg(private.group_session_json(g.id) order by g.scheduled_for, g.created_at), '[]'::jsonb)
    into v_result
  from public.group_sessions g
  where g.therapist_id = v_therapist and g.scheduled_for >= private.session_today_date() - 7;
  return jsonb_build_object('ok', true, 'group_sessions', v_result);
end;
$$;

-- Patient: own memberships of today's and upcoming groups. Never the other
-- members' names: only how many members there are.
create function public.list_my_group_sessions(p_caller_profile_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role       text;
  v_expires_at timestamptz;
  v_patient    uuid;
  v_result     jsonb;
begin
  select p.role, p.temporary_password_expires_at into v_role, v_expires_at
  from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'patient' then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;
  if not private.is_profile_fully_onboarded(p_caller_profile_id) or v_expires_at is not null then
    return jsonb_build_object('ok', false, 'code', 'not_onboarded');
  end if;
  select pt.id into v_patient from public.patients pt where pt.profile_id = p_caller_profile_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', g.id, 'name', g.name, 'scheduled_for', g.scheduled_for, 'status', g.status,
      'therapist_name', tpr.full_name,
      'member_count', (select count(*) from public.group_session_members m2 where m2.group_session_id = g.id),
      'my_status', m.status, 'my_slot', m.slot, 'my_session_id', m.rehab_session_id,
      'exercises', coalesce((
        select jsonb_agg(jsonb_build_object(
          'sequence_number', x.sequence_number, 'code', e.code, 'name', e.name,
          'sets', x.sets, 'repetitions', x.repetitions, 'rest_seconds', x.rest_seconds,
          'instructions', x.instructions) order by x.sequence_number)
        from public.group_session_exercises x
        join public.exercises e on e.id = x.exercise_id
        where x.group_session_id = g.id), '[]'::jsonb)
    ) order by g.scheduled_for, g.created_at), '[]'::jsonb)
    into v_result
  from public.group_session_members m
  join public.group_sessions g on g.id = m.group_session_id
  join public.therapists t on t.id = g.therapist_id
  join public.profiles tpr on tpr.id = t.profile_id
  where m.patient_id = v_patient
    and g.scheduled_for >= private.session_today_date()
    and g.status in ('scheduled', 'lobby', 'in_progress');

  return jsonb_build_object('ok', true, 'group_sessions', v_result);
end;
$$;

-- =============================================================================
-- Lobby release (shared with robot-lobby close/expiry and therapist actions)
-- Cancels the PENDING member sessions of a not-yet-started group, frees the
-- slots and returns the group to scheduled. Caller holds device -> group locks.
-- =============================================================================

create function private.release_group_from_lobby(p_group_session_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select m.id, m.rehab_session_id
    from public.group_session_members m
    where m.group_session_id = p_group_session_id and m.status = 'linked'
    order by m.id
    for update
  loop
    update public.rehab_sessions set status = 'cancelled'
    where id = r.rehab_session_id and status = 'pending';
    update public.group_session_members
    set status = 'expected', linked_at = null, rehab_session_id = null, slot = null
    where id = r.id;
  end loop;
  update public.group_sessions set status = 'scheduled', device_id = null
  where id = p_group_session_id and status = 'lobby';
end;
$$;

revoke all on function private.release_group_from_lobby(uuid) from public, anon, authenticated, service_role;

-- =============================================================================
-- Therapist: cancel_group_session / set_group_member_absent (service_role only)
-- =============================================================================

create function public.cancel_group_session(p_caller_profile_id uuid, p_group_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist uuid := private.caller_therapist_id(p_caller_profile_id);
  v_device    uuid;
  v_group     public.group_sessions%rowtype;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;
  -- Unlocked read to learn the robot, so it can be locked first.
  select g.device_id into v_device from public.group_sessions g
  where g.id = p_group_session_id and g.therapist_id = v_therapist;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'group_not_found');
  end if;
  if v_device is not null then
    perform 1 from public.devices d where d.id = v_device for update;
    -- A lobby holding this group (locked before the group, per lock order).
    perform 1 from public.robot_lobbies l
    where l.group_session_id = p_group_session_id and l.status in ('open', 'full', 'started') for update;
  end if;
  select * into v_group from public.group_sessions g where g.id = p_group_session_id for update;
  if v_group.device_id is distinct from v_device then
    return jsonb_build_object('ok', false, 'code', 'conflict_retry');
  end if;

  if v_group.status = 'cancelled' then
    return jsonb_build_object('ok', true, 'already', true, 'status', 'cancelled');
  end if;
  if v_group.status in ('in_progress', 'completed') then
    return jsonb_build_object('ok', false, 'code', 'group_started');
  end if;
  if v_group.status = 'lobby' then
    perform private.release_group_from_lobby(v_group.id);
    update public.robot_lobbies
    set status = 'closed', closed_at = now()
    where group_session_id = v_group.id and status in ('open', 'full');
  end if;
  update public.group_sessions set status = 'cancelled', cancelled_at = now(), device_id = null
  where id = v_group.id;
  return jsonb_build_object('ok', true, 'already', false, 'status', 'cancelled');
end;
$$;

create function public.set_group_member_absent(
  p_caller_profile_id uuid,
  p_group_session_id  uuid,
  p_patient_id        uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist uuid := private.caller_therapist_id(p_caller_profile_id);
  v_device    uuid;
  v_lobby     uuid;
  v_group     public.group_sessions%rowtype;
  v_member    public.group_session_members%rowtype;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;
  select g.device_id into v_device from public.group_sessions g
  where g.id = p_group_session_id and g.therapist_id = v_therapist;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'group_not_found');
  end if;
  if v_device is not null then
    perform 1 from public.devices d where d.id = v_device for update;
    select l.id into v_lobby from public.robot_lobbies l
    where l.group_session_id = p_group_session_id and l.status in ('open', 'full', 'started') for update;
  end if;
  select * into v_group from public.group_sessions g where g.id = p_group_session_id for update;
  if v_group.device_id is distinct from v_device then
    return jsonb_build_object('ok', false, 'code', 'conflict_retry');
  end if;
  select * into v_member from public.group_session_members m
  where m.group_session_id = p_group_session_id and m.patient_id = p_patient_id for update;
  if v_member.id is null then
    return jsonb_build_object('ok', false, 'code', 'member_not_found');
  end if;
  if v_member.status = 'absent' then
    return jsonb_build_object('ok', true, 'already', true, 'status', 'absent');
  end if;
  if v_group.status not in ('scheduled', 'lobby') then
    return jsonb_build_object('ok', false, 'code', 'group_started');
  end if;
  if v_member.status = 'linked' then
    update public.rehab_sessions set status = 'cancelled'
    where id = v_member.rehab_session_id and status = 'pending';
  end if;
  update public.group_session_members
  set status = 'absent', linked_at = null, rehab_session_id = null, slot = null
  where id = v_member.id;
  if v_lobby is not null then
    perform private.refresh_lobby_fill(v_lobby);
  end if;
  return jsonb_build_object('ok', true, 'already', false, 'status', 'absent');
end;
$$;

comment on function public.create_group_session(uuid, text, uuid[], date, jsonb) is
  'Trusted backend only (service_role). Therapist creates a 2-3 member group of actively linked patients with a shared plan.';
comment on function public.cancel_group_session(uuid, uuid) is
  'Trusted backend only (service_role). Therapist cancels own scheduled/lobby group; releases its lobby; idempotent.';
comment on function public.set_group_member_absent(uuid, uuid, uuid) is
  'Trusted backend only (service_role). Therapist marks a member absent before the group starts; idempotent.';

-- Privileges: group-session Edge Function only (service_role).
revoke all on function public.create_group_session(uuid, text, uuid[], date, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.get_therapist_group_sessions(uuid, uuid)       from public, anon, authenticated, service_role;
revoke all on function public.list_my_group_sessions(uuid)                   from public, anon, authenticated, service_role;
revoke all on function public.cancel_group_session(uuid, uuid)               from public, anon, authenticated, service_role;
revoke all on function public.set_group_member_absent(uuid, uuid, uuid)      from public, anon, authenticated, service_role;
grant execute on function public.create_group_session(uuid, text, uuid[], date, jsonb) to service_role;
grant execute on function public.get_therapist_group_sessions(uuid, uuid)       to service_role;
grant execute on function public.list_my_group_sessions(uuid)                   to service_role;
grant execute on function public.cancel_group_session(uuid, uuid)               to service_role;
grant execute on function public.set_group_member_absent(uuid, uuid, uuid)      to service_role;

-- =============================================================================
-- get_my_active_kiosk_session: + group_session_id (null for individual sessions).
-- Same signature and grants. With a group several sessions are active on one
-- robot: this returns one of them (deterministic: earliest started); the
-- dashboard uses robot-lobby state/start for all member sessions.
-- =============================================================================

create or replace function public.get_my_active_kiosk_session()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'session_id', rs.id,
    'group_session_id', rs.group_session_id,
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
        'prescribed_rest_seconds', se.prescribed_rest_seconds,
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
  order by rs.started_at nulls last, rs.id
  limit 1;
$$;
