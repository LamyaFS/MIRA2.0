-- MIRA — therapist-set dose per exercise: sets, repetitions per set and rest
-- between sets; the free-text frequency is retired (kept as history only).
--
-- * Ranges (functions AND table constraints): sets 1-5, repetitions per set
--   1-30, rest 0-180 s. The sets/repetitions constraint applies to ACTIVE
--   prescriptions only, so older (inactive) rows keep their values as history.
-- * assignments.rest_seconds: existing rows are backfilled with 0 (= today's
--   behaviour: no rest). New prescriptions always set it explicitly.
-- * session_exercises.prescribed_rest_seconds: copied from the prescription by
--   the database when a session exercise is created (both session-start paths),
--   and immutable afterwards, like the other snapshot values. Changes to a
--   prescription therefore apply from the next session.
-- * frequency: now optional; new prescriptions leave it NULL. Old values stay
--   in the table as history and are no longer shown or compared.
-- * New create_prescription / replace_prescription signatures with
--   p_rest_seconds and without p_frequency. The OLD signatures stay for the
--   hosted rollout (old Edge Function keeps working until the new one is
--   deployed) and now apply the new ranges too; a later migration drops them.
-- * get_my_active_kiosk_session also returns prescribed_rest_seconds.
-- Defaults/presets live in the apps (docs/prescription-dose.md).
-- =============================================================================

-- =============================================================================
-- assignments
-- =============================================================================

alter table public.assignments
  add column rest_seconds integer not null default 0;

comment on column public.assignments.rest_seconds is
  'Rest between sets in seconds (0-180), set by the therapist. 0 = no rest.';
comment on column public.assignments.frequency is
  'RETIRED free-text frequency (history only; NULL for new prescriptions). The session schedule replaces it.';

alter table public.assignments alter column frequency drop not null;
alter table public.assignments drop constraint assignments_frequency_not_blank;
alter table public.assignments
  add constraint assignments_frequency_not_blank check (frequency is null or frequency ~ '[^[:space:]]');

alter table public.assignments
  add constraint assignments_rest_seconds_range check (rest_seconds between 0 and 180);

-- Active prescriptions only: inactive rows are history and keep their values.
alter table public.assignments
  add constraint assignments_active_dose_range
  check (not is_active or (sets between 1 and 5 and repetitions between 1 and 30));

-- rest_seconds is part of the prescription: immutable like sets/repetitions
-- (private.enforce_assignment_integrity covers the other columns).
create function private.enforce_assignment_rest_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.rest_seconds is distinct from old.rest_seconds then
    raise exception 'assignment prescriptions are immutable; deactivate and create a new assignment'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger assignments_enforce_rest_immutable
  before update on public.assignments
  for each row
  execute function private.enforce_assignment_rest_immutable();

revoke all on function private.enforce_assignment_rest_immutable() from public, anon, authenticated;

grant select (rest_seconds) on table public.assignments to authenticated;

-- =============================================================================
-- session_exercises: rest snapshot
-- =============================================================================

alter table public.session_exercises
  add column prescribed_rest_seconds integer not null default 0;

alter table public.session_exercises
  add constraint session_exercises_prescribed_rest_range check (prescribed_rest_seconds between 0 and 180);

comment on column public.session_exercises.prescribed_rest_seconds is
  'Rest between sets (s), copied from the assignment when the session exercise is created; immutable.';

-- INSERT: always copied from the assignment (never from the caller), so every
-- session-start path snapshots the rest that was prescribed at that moment.
-- UPDATE: immutable. Named to run BEFORE session_exercises_enforce_* (triggers
-- fire in name order), so this rule is checked independently of the others.
create function private.snapshot_session_exercise_rest()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_rest integer;
begin
  if tg_op = 'INSERT' then
    select a.rest_seconds into v_rest from public.assignments a where a.id = new.assignment_id;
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

create trigger session_exercises_copy_rest
  before insert or update on public.session_exercises
  for each row
  execute function private.snapshot_session_exercise_rest();

revoke all on function private.snapshot_session_exercise_rest() from public, anon, authenticated;

grant select (prescribed_rest_seconds) on table public.session_exercises to authenticated;

-- =============================================================================
-- Validation
-- =============================================================================

create function private.prescription_dose_error(
  p_sets integer, p_repetitions integer, p_rest_seconds integer, p_instructions text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_sets is null or p_sets < 1 or p_sets > 5 then 'invalid_sets'
    when p_repetitions is null or p_repetitions < 1 or p_repetitions > 30 then 'invalid_repetitions'
    when p_rest_seconds is null or p_rest_seconds < 0 or p_rest_seconds > 180 then 'invalid_rest'
    when p_instructions is not null and char_length(p_instructions) > 1000 then 'invalid_instructions'
    else null
  end;
$$;

revoke all on function private.prescription_dose_error(integer, integer, integer, text)
  from public, anon, authenticated, service_role;

-- Old (transitional) validation: the same sets/repetitions ranges, so the old
-- signatures cannot create a prescription outside them either.
create or replace function private.prescription_values_error(
  p_sets integer, p_repetitions integer, p_frequency text, p_instructions text
)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_sets is null or p_sets < 1 or p_sets > 5 then 'invalid_sets'
    when p_repetitions is null or p_repetitions < 1 or p_repetitions > 30 then 'invalid_repetitions'
    when p_frequency is null or btrim(p_frequency) = '' or char_length(btrim(p_frequency)) > 100 then 'invalid_frequency'
    when p_instructions is not null and char_length(p_instructions) > 1000 then 'invalid_instructions'
    else null
  end;
$$;

-- =============================================================================
-- create_prescription (new signature: rest, no frequency)
-- =============================================================================

create function public.create_prescription(
  p_caller_profile_id uuid,
  p_patient_id        uuid,
  p_exercise_id       uuid,
  p_sets              integer,
  p_repetitions       integer,
  p_rest_seconds      integer,
  p_instructions      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist    uuid := private.caller_therapist_id(p_caller_profile_id);
  v_instructions text := nullif(btrim(coalesce(p_instructions, '')), '');
  v_error        text;
  v_id           uuid;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;

  v_error := private.prescription_dose_error(p_sets, p_repetitions, p_rest_seconds, v_instructions);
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
      (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds, frequency, instructions)
    values
      (p_patient_id, v_therapist, p_exercise_id, p_sets, p_repetitions, p_rest_seconds, null, v_instructions)
    returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'duplicate_active');
  end;

  return jsonb_build_object('ok', true, 'assignment_id', v_id);
end;
$$;

-- =============================================================================
-- replace_prescription (new signature). History-preserving: the old row is
-- deactivated and a new row created, atomically. no_change compares sets,
-- repetitions, rest and instructions (the retired frequency is ignored).
-- =============================================================================

create function public.replace_prescription(
  p_caller_profile_id uuid,
  p_assignment_id     uuid,
  p_sets              integer,
  p_repetitions       integer,
  p_rest_seconds      integer,
  p_instructions      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist    uuid := private.caller_therapist_id(p_caller_profile_id);
  v_instructions text := nullif(btrim(coalesce(p_instructions, '')), '');
  v_error        text;
  v_old          public.assignments%rowtype;
  v_new_id       uuid;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;

  v_error := private.prescription_dose_error(p_sets, p_repetitions, p_rest_seconds, v_instructions);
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
     and v_old.rest_seconds = p_rest_seconds
     and v_old.instructions is not distinct from v_instructions then
    return jsonb_build_object('ok', false, 'code', 'no_change');
  end if;

  if not exists (
    select 1 from public.therapist_patients tp
    where tp.therapist_id = v_therapist and tp.patient_id = v_old.patient_id and tp.is_active
  ) then
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;
  if not exists (select 1 from public.exercises e where e.id = v_old.exercise_id and e.is_active) then
    return jsonb_build_object('ok', false, 'code', 'exercise_unavailable');
  end if;

  update public.assignments set is_active = false where id = v_old.id;

  insert into public.assignments
    (patient_id, therapist_id, exercise_id, sets, repetitions, rest_seconds, frequency, instructions)
  values
    (v_old.patient_id, v_therapist, v_old.exercise_id, p_sets, p_repetitions, p_rest_seconds, null, v_instructions)
  returning id into v_new_id;

  return jsonb_build_object('ok', true, 'assignment_id', v_new_id, 'replaced_assignment_id', v_old.id);
end;
$$;

revoke all on function public.create_prescription(uuid, uuid, uuid, integer, integer, integer, text)
  from public, anon, authenticated, service_role;
revoke all on function public.replace_prescription(uuid, uuid, integer, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.create_prescription(uuid, uuid, uuid, integer, integer, integer, text) to service_role;
grant execute on function public.replace_prescription(uuid, uuid, integer, integer, integer, text) to service_role;

-- =============================================================================
-- get_my_active_kiosk_session: + prescribed_rest_seconds (same signature;
-- CREATE OR REPLACE keeps the grants).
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
  limit 1;
$$;
