-- MIRA Phase 2D — trusted prescription operations and patient session start.
--
-- All four public functions are callable ONLY by service_role, i.e. by the
-- trusted Edge Functions (manage-prescription, start-session), which pass the
-- authenticated caller's profile id. Clients never write assignments,
-- rehab_sessions or session_exercises directly. Existing constraints and
-- triggers (assignment integrity/immutability, relationship rules, session
-- creation rules, prescription snapshot checks, one open session per patient)
-- remain fully in force: these functions only orchestrate, atomically.
--
-- Expected validation failures return {"ok": false, "code": "..."} WITHOUT
-- having changed anything. Unexpected errors raise, rolling back the whole call.
-- SECURITY DEFINER is used so the functions can use private helpers and lock
-- rows; each validates the caller explicitly and has a fixed search_path.
-- EXECUTE on every function below is controlled explicitly with REVOKE/GRANT.

-- =============================================================================
-- Onboarding check by profile id (single source of truth)
-- =============================================================================

-- Same conditions as private.is_patient_fully_onboarded(), for an explicit
-- profile id. Internal only: no role has EXECUTE (definer functions only).
create function private.is_profile_fully_onboarded(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    join auth.users u on u.id = p.id
    where p.id = p_profile_id
      and p.role = 'patient'
      and p.must_change_password = false
      and p.profile_completed_at is not null
      and u.email_confirmed_at is not null
  );
$$;

revoke all on function private.is_profile_fully_onboarded(uuid) from public, anon, authenticated, service_role;

-- Reuse it for the RLS helper so both paths can never drift apart.
-- CREATE OR REPLACE keeps the existing EXECUTE grants (authenticated only).
create or replace function private.is_patient_fully_onboarded()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_profile_fully_onboarded((select auth.uid()));
$$;

-- =============================================================================
-- Prescription helpers (internal)
-- =============================================================================

-- The caller's therapists.id, or NULL if the caller is not a therapist.
create function private.caller_therapist_id(p_profile_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id
  from public.therapists t
  join public.profiles p on p.id = t.profile_id
  where t.profile_id = p_profile_id
    and p.role = 'therapist';
$$;

-- Returns an error code for invalid prescription values, or NULL if valid.
-- Upper bounds are app-level sanity limits (the schema only requires > 0).
create function private.prescription_values_error(
  p_sets integer, p_repetitions integer, p_frequency text, p_instructions text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_sets is null or p_sets < 1 or p_sets > 20 then 'invalid_sets'
    when p_repetitions is null or p_repetitions < 1 or p_repetitions > 100 then 'invalid_repetitions'
    when p_frequency is null or btrim(p_frequency) = '' or char_length(btrim(p_frequency)) > 100 then 'invalid_frequency'
    when p_instructions is not null and char_length(p_instructions) > 1000 then 'invalid_instructions'
    else null
  end;
$$;

revoke all on function private.caller_therapist_id(uuid) from public, anon, authenticated, service_role;
revoke all on function private.prescription_values_error(integer, integer, text, text)
  from public, anon, authenticated, service_role;

-- =============================================================================
-- create_prescription
-- =============================================================================

create function public.create_prescription(
  p_caller_profile_id uuid,
  p_patient_id        uuid,
  p_exercise_id       uuid,
  p_sets              integer,
  p_repetitions       integer,
  p_frequency         text,
  p_instructions      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist    uuid := private.caller_therapist_id(p_caller_profile_id);
  v_frequency    text := btrim(p_frequency);
  v_instructions text := nullif(btrim(coalesce(p_instructions, '')), '');
  v_error        text;
  v_id           uuid;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;

  v_error := private.prescription_values_error(p_sets, p_repetitions, v_frequency, v_instructions);
  if v_error is not null then
    return jsonb_build_object('ok', false, 'code', v_error);
  end if;

  if not exists (
    select 1 from public.therapist_patients tp
    where tp.therapist_id = v_therapist and tp.patient_id = p_patient_id and tp.is_active
  ) then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;

  if not exists (select 1 from public.exercises e where e.id = p_exercise_id and e.is_active) then
    return jsonb_build_object('ok', false, 'code', 'exercise_unavailable');
  end if;

  if exists (
    select 1 from public.assignments a
    where a.patient_id = p_patient_id and a.therapist_id = v_therapist
      and a.exercise_id = p_exercise_id and a.is_active
  ) then
    return jsonb_build_object('ok', false, 'code', 'duplicate_active');
  end if;

  begin
    insert into public.assignments
      (patient_id, therapist_id, exercise_id, sets, repetitions, frequency, instructions)
    values
      (p_patient_id, v_therapist, p_exercise_id, p_sets, p_repetitions, v_frequency, v_instructions)
    returning id into v_id;
  exception when unique_violation then
    -- Concurrent duplicate caught by assignments_one_active_prescription_idx.
    return jsonb_build_object('ok', false, 'code', 'duplicate_active');
  end;

  return jsonb_build_object('ok', true, 'assignment_id', v_id);
end;
$$;

-- =============================================================================
-- replace_prescription
-- History-preserving edit: the old row is deactivated and a new row with the
-- replacement values is created, atomically. Only the prescribing therapist
-- may replace. The exercise itself is kept; to change the exercise, deactivate
-- and create a new prescription.
-- =============================================================================

create function public.replace_prescription(
  p_caller_profile_id uuid,
  p_assignment_id     uuid,
  p_sets              integer,
  p_repetitions       integer,
  p_frequency         text,
  p_instructions      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist    uuid := private.caller_therapist_id(p_caller_profile_id);
  v_frequency    text := btrim(p_frequency);
  v_instructions text := nullif(btrim(coalesce(p_instructions, '')), '');
  v_error        text;
  v_old          public.assignments%rowtype;
  v_new_id       uuid;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;

  v_error := private.prescription_values_error(p_sets, p_repetitions, v_frequency, v_instructions);
  if v_error is not null then
    return jsonb_build_object('ok', false, 'code', v_error);
  end if;

  select * into v_old from public.assignments a where a.id = p_assignment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_old.therapist_id <> v_therapist then
    return jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if not v_old.is_active then
    return jsonb_build_object('ok', false, 'code', 'already_inactive');
  end if;
  if v_old.sets = p_sets and v_old.repetitions = p_repetitions
     and v_old.frequency = v_frequency
     and v_old.instructions is not distinct from v_instructions then
    return jsonb_build_object('ok', false, 'code', 'no_change');
  end if;

  -- All checks happen BEFORE any change, so a returned error changes nothing.
  if not exists (
    select 1 from public.therapist_patients tp
    where tp.therapist_id = v_therapist and tp.patient_id = v_old.patient_id and tp.is_active
  ) then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;
  if not exists (select 1 from public.exercises e where e.id = v_old.exercise_id and e.is_active) then
    return jsonb_build_object('ok', false, 'code', 'exercise_unavailable');
  end if;

  -- Atomic: if the insert fails, the deactivation is rolled back with it.
  update public.assignments set is_active = false where id = v_old.id;

  insert into public.assignments
    (patient_id, therapist_id, exercise_id, sets, repetitions, frequency, instructions)
  values
    (v_old.patient_id, v_therapist, v_old.exercise_id, p_sets, p_repetitions, v_frequency, v_instructions)
  returning id into v_new_id;

  return jsonb_build_object('ok', true, 'assignment_id', v_new_id, 'replaced_assignment_id', v_old.id);
end;
$$;

-- =============================================================================
-- deactivate_prescription
-- Only the prescribing therapist may deactivate. Never deletes; inactive rows
-- can never be reactivated (enforced by the assignment integrity trigger).
-- =============================================================================

create function public.deactivate_prescription(
  p_caller_profile_id uuid,
  p_assignment_id     uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist uuid := private.caller_therapist_id(p_caller_profile_id);
  v_old       public.assignments%rowtype;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;

  select * into v_old from public.assignments a where a.id = p_assignment_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_old.therapist_id <> v_therapist then
    return jsonb_build_object('ok', false, 'code', 'not_owner');
  end if;
  if not v_old.is_active then
    return jsonb_build_object('ok', false, 'code', 'already_inactive');
  end if;

  update public.assignments set is_active = false where id = v_old.id;
  return jsonb_build_object('ok', true, 'assignment_id', v_old.id);
end;
$$;

-- =============================================================================
-- start_patient_session
-- Creates ONE pending, unbound rehab session with one session exercise per
-- valid active assignment, in a single transaction. Stops at status = pending
-- and device_id = NULL (kiosk/device integration is deferred).
-- Valid assignment: own patient, active, exercise active, and the prescribing
-- therapist still has an ACTIVE relationship (checked defensively).
-- If an open (pending/active) session exists, it is returned instead.
-- =============================================================================

create function public.start_patient_session(p_caller_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role        text;
  v_expires_at  timestamptz;
  v_patient     uuid;
  v_open_id     uuid;
  v_open_status text;
  v_valid_count integer;
  v_session     uuid;
  v_sequence    integer := 0;
  r             record;
begin
  select p.role, p.temporary_password_expires_at into v_role, v_expires_at
  from public.profiles p where p.id = p_caller_profile_id;

  if v_role is distinct from 'patient' then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;

  if not private.is_profile_fully_onboarded(p_caller_profile_id) or v_expires_at is not null then
    return jsonb_build_object('ok', false, 'code', 'not_onboarded');
  end if;

  -- Lock the patient row: concurrent starts for the same patient serialize here.
  select pt.id into v_patient
  from public.patients pt where pt.profile_id = p_caller_profile_id
  for update;
  if v_patient is null then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;

  select rs.id, rs.status into v_open_id, v_open_status
  from public.rehab_sessions rs
  where rs.patient_id = v_patient and rs.status in ('pending', 'active')
  order by rs.created_at desc
  limit 1;
  if v_open_id is not null then
    return jsonb_build_object('ok', true, 'created', false, 'reason', 'existing_open_session',
                              'session_id', v_open_id, 'status', v_open_status);
  end if;

  select count(*) into v_valid_count
  from public.assignments a
  join public.exercises e on e.id = a.exercise_id
  where a.patient_id = v_patient and a.is_active and e.is_active
    and exists (
      select 1 from public.therapist_patients tp
      where tp.therapist_id = a.therapist_id and tp.patient_id = a.patient_id and tp.is_active
    );
  if v_valid_count = 0 then
    return jsonb_build_object('ok', false, 'code', 'no_assignments');
  end if;

  insert into public.rehab_sessions (patient_id) values (v_patient) returning id into v_session;

  for r in
    select a.id, a.exercise_id, a.sets, a.repetitions, a.instructions
    from public.assignments a
    join public.exercises e on e.id = a.exercise_id
    where a.patient_id = v_patient and a.is_active and e.is_active
      and exists (
        select 1 from public.therapist_patients tp
        where tp.therapist_id = a.therapist_id and tp.patient_id = a.patient_id and tp.is_active
      )
    order by e.code, a.assigned_at
  loop
    v_sequence := v_sequence + 1;
    -- Snapshot must equal the assignment (also enforced by the trigger).
    insert into public.session_exercises
      (rehab_session_id, exercise_id, assignment_id, sequence_number,
       prescribed_sets, prescribed_repetitions, prescribed_instructions)
    values
      (v_session, r.exercise_id, r.id, v_sequence, r.sets, r.repetitions, r.instructions);
  end loop;

  if v_sequence = 0 then
    -- Never leave an empty session behind (rolls back the session insert).
    raise exception 'no valid assignments while creating the session' using errcode = 'P0001';
  end if;

  return jsonb_build_object('ok', true, 'created', true, 'session_id', v_session,
                            'status', 'pending', 'exercise_count', v_sequence);
end;
$$;

-- =============================================================================
-- Privileges: trusted backend (service_role) only
-- =============================================================================

revoke all on function public.create_prescription(uuid, uuid, uuid, integer, integer, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.replace_prescription(uuid, uuid, integer, integer, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.deactivate_prescription(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.start_patient_session(uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.create_prescription(uuid, uuid, uuid, integer, integer, text, text) to service_role;
grant execute on function public.replace_prescription(uuid, uuid, integer, integer, text, text) to service_role;
grant execute on function public.deactivate_prescription(uuid, uuid) to service_role;
grant execute on function public.start_patient_session(uuid) to service_role;
