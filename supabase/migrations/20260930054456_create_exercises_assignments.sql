-- MIRA Phase 1C.3 — exercises library and therapist assignments
-- Clients have read-only access, restricted by RLS. No client INSERT/UPDATE/DELETE.
-- Creating, replacing or deactivating assignments will later happen only through
-- a trusted prescription Edge Function; this migration enforces integrity in the
-- database regardless of caller.

-- =============================================================================
-- public.exercises
-- =============================================================================

create table public.exercises (
  id                  uuid        primary key default gen_random_uuid(),
  code                text        not null unique,
  name                text        not null,
  description         text        not null,
  instructions        text        not null,
  category            text        not null,
  default_sets        integer     not null,
  default_repetitions integer     not null,
  is_active           boolean     not null default true,
  created_at          timestamptz not null default now(),

  constraint exercises_code_not_blank         check (code ~ '[^[:space:]]'),
  constraint exercises_name_not_blank         check (name ~ '[^[:space:]]'),
  constraint exercises_description_not_blank  check (description ~ '[^[:space:]]'),
  constraint exercises_instructions_not_blank check (instructions ~ '[^[:space:]]'),
  constraint exercises_category_not_blank     check (category ~ '[^[:space:]]'),
  constraint exercises_default_sets_positive        check (default_sets > 0),
  constraint exercises_default_repetitions_positive check (default_repetitions > 0)
);

comment on table public.exercises is
  'Shared exercise library. Available to all condition groups; assignment is always therapist-controlled.';

-- Initial MVP exercise library (KIMORE-based). Idempotent on code.
-- Default sets/repetitions are starting values only; therapists set each prescription.
insert into public.exercises
  (code, name, description, instructions, category, default_sets, default_repetitions)
values
  ('E1', 'Arm Lift',
   'Raising both arms forward and upward, then lowering them with control.',
   'Stand upright with your arms relaxed at your sides. Slowly raise both arms forward and up as far as is comfortable, then lower them slowly. Keep your trunk still. Stop and tell your therapist if you feel pain.',
   'upper_body', 1, 5),
  ('E2', 'Lateral Trunk Tilt',
   'Bending the trunk sideways to the left and right with the arms raised.',
   'Stand upright with your arms raised above your head. Slowly lean your upper body to one side, return to the centre, then lean to the other side. Keep your hips and feet still. Stop and tell your therapist if you feel pain.',
   'trunk', 1, 5),
  ('E3', 'Trunk Rotation',
   'Rotating the upper body to the left and right while the hips stay still.',
   'Stand upright with your feet apart. Slowly turn your upper body to one side, return to the centre, then turn to the other side. Keep your hips facing forward. Stop and tell your therapist if you feel pain.',
   'trunk', 1, 5),
  ('E4', 'Pelvic Rotation',
   'Rotating the pelvis in the horizontal plane while the upper body stays still.',
   'Stand upright with your hands on your hips. Slowly turn your pelvis to one side, return to the centre, then turn to the other side. Keep your shoulders facing forward. Stop and tell your therapist if you feel pain.',
   'pelvis', 1, 5),
  ('E5', 'Squat',
   'Bending the knees and hips to lower the body, then standing back up.',
   'Stand with your feet shoulder-width apart. Slowly bend your knees and hips to lower your body as far as is comfortable, keeping your back straight, then stand back up. Stop and tell your therapist if you feel pain.',
   'lower_body', 1, 5)
on conflict (code) do nothing;

-- =============================================================================
-- public.assignments
-- =============================================================================

create table public.assignments (
  id           uuid        primary key default gen_random_uuid(),
  patient_id   uuid        not null
                           references public.patients (id) on delete restrict,
  therapist_id uuid        not null
                           references public.therapists (id) on delete restrict,
  exercise_id  uuid        not null
                           references public.exercises (id) on delete restrict,
  sets         integer     not null,
  repetitions  integer     not null,
  frequency    text        not null,
  instructions text,
  is_active    boolean     not null default true,
  assigned_at  timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  constraint assignments_sets_positive        check (sets > 0),
  constraint assignments_repetitions_positive check (repetitions > 0),
  constraint assignments_frequency_not_blank  check (frequency ~ '[^[:space:]]'),
  constraint assignments_instructions_not_blank
    check (instructions is null or instructions ~ '[^[:space:]]')
);

comment on table public.assignments is
  'Therapist exercise prescriptions. Rows are immutable except is_active true -> false; '
  'a changed prescription is a new row. Written only by the trusted prescription flow.';

-- One ACTIVE prescription per patient/therapist/exercise; inactive history allowed.
-- Also serves "active assignments for a patient" lookups (leading patient_id).
create unique index assignments_one_active_prescription_idx
  on public.assignments (patient_id, therapist_id, exercise_id)
  where is_active;

-- Relationship-end deactivation lookups (therapist + patient) and therapist_id FK
-- checks, including history.
create index assignments_therapist_patient_idx
  on public.assignments (therapist_id, patient_id);

-- patient_id / exercise_id FK checks and history lookups.
create index assignments_patient_id_idx
  on public.assignments (patient_id);

create index assignments_exercise_id_idx
  on public.assignments (exercise_id);

create trigger assignments_set_updated_at
  before update on public.assignments
  for each row
  execute function private.set_updated_at();

-- =============================================================================
-- Assignment integrity (SECURITY INVOKER, fixed search_path)
-- =============================================================================

-- INSERT: requires an ACTIVE therapist_patients relationship and an active exercise.
-- UPDATE: prescription fields are immutable; only is_active true -> false is allowed.
create function private.enforce_assignment_integrity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- FOR SHARE blocks the relationship from being ended concurrently.
    perform 1
    from public.therapist_patients tp
    where tp.therapist_id = new.therapist_id
      and tp.patient_id   = new.patient_id
      and tp.is_active
    for share;

    if not found then
      raise exception 'assignment requires an active therapist_patients relationship'
        using errcode = 'check_violation';
    end if;

    perform 1
    from public.exercises e
    where e.id = new.exercise_id
      and e.is_active;

    if not found then
      raise exception 'assignment requires an active exercise'
        using errcode = 'check_violation';
    end if;

    if not new.is_active then
      raise exception 'new assignments must be active'
        using errcode = 'check_violation';
    end if;

    return new;
  end if;

  -- UPDATE
  if new.id           is distinct from old.id
     or new.patient_id   is distinct from old.patient_id
     or new.therapist_id is distinct from old.therapist_id
     or new.exercise_id  is distinct from old.exercise_id
     or new.sets         is distinct from old.sets
     or new.repetitions  is distinct from old.repetitions
     or new.frequency    is distinct from old.frequency
     or new.instructions is distinct from old.instructions
     or new.assigned_at  is distinct from old.assigned_at then
    raise exception 'assignment prescriptions are immutable; deactivate and create a new assignment'
      using errcode = 'check_violation';
  end if;

  if not old.is_active and new.is_active then
    raise exception 'inactive assignments cannot be reactivated; create a new assignment'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger assignments_enforce_integrity
  before insert or update on public.assignments
  for each row
  execute function private.enforce_assignment_integrity();

revoke all on function private.enforce_assignment_integrity() from public, anon, authenticated;

-- Ending a therapist_patients relationship (is_active true -> false) deactivates that
-- therapist's active assignments for that patient. Rows are updated, never deleted.
-- Each updated assignment still passes through assignments_enforce_integrity
-- (true -> false is permitted) and assignments_set_updated_at.
create function private.deactivate_assignments_on_relationship_end()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.assignments a
  set is_active = false
  where a.therapist_id = old.therapist_id
    and a.patient_id   = old.patient_id
    and a.is_active;

  return null;
end;
$$;

create trigger therapist_patients_deactivate_assignments
  after update of is_active on public.therapist_patients
  for each row
  when (old.is_active and not new.is_active)
  execute function private.deactivate_assignments_on_relationship_end();

revoke all on function private.deactivate_assignments_on_relationship_end() from public, anon, authenticated;

-- Inactive exercises (review note; no trigger yet):
-- * Session creation must use only assignments with assignments.is_active = true
--   whose exercise also has exercises.is_active = true.
-- * A session must never be created from a deactivated exercise; an inactive
--   exercise must never be used silently.
-- * Any future change to the exercise library must review/deactivate active
--   prescriptions that refer to a retired exercise as part of that controlled change.

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on table public.exercises   from public, anon, authenticated, service_role;
revoke all on table public.assignments from public, anon, authenticated, service_role;

-- Authenticated clients: read-only, rows restricted by RLS below.
grant select (
  id,
  code,
  name,
  description,
  instructions,
  category,
  default_sets,
  default_repetitions,
  is_active,
  created_at
) on table public.exercises to authenticated;

grant select (
  id,
  patient_id,
  therapist_id,
  exercise_id,
  sets,
  repetitions,
  frequency,
  instructions,
  is_active,
  assigned_at,
  updated_at
) on table public.assignments to authenticated;

-- Trusted backend. The exercise library is managed by migrations, so read-only.
-- Assignments: no DELETE, preserving clinical history.
grant select                 on table public.exercises   to service_role;
grant select, insert, update on table public.assignments to service_role;

-- =============================================================================
-- Row Level Security
-- Policy dependency chain is one-directional (no recursion):
--   assignments -> therapist_patients -> therapists
-- =============================================================================

alter table public.exercises   enable row level security;
alter table public.assignments enable row level security;

-- exercises: any authenticated user reads the active library.
create policy exercises_select_active
  on public.exercises
  for select
  to authenticated
  using (is_active);

-- assignments: patient self-read is intentionally deferred. Phase 1C.6 will add it
-- gated by is_patient_fully_onboarded(); until then patients receive zero rows.

-- assignments: a therapist reads ALL assignments of a patient (by any therapist)
-- while they have an ACTIVE relationship to that patient. Access ends immediately
-- when the relationship ends. Read-only: writes go through the trusted prescription flow.
create policy assignments_select_linked_therapist
  on public.assignments
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.therapist_patients tp
      join public.therapists t on t.id = tp.therapist_id
      where tp.patient_id = assignments.patient_id
        and tp.is_active
        and t.profile_id = (select auth.uid())
    )
  );

-- No INSERT, UPDATE or DELETE policies for clients. No policies for anon.
