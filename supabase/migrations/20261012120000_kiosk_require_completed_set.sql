-- MIRA Phase 3A correction — completing a kiosk exercise requires at least one
-- completed set.
--
-- 20261005120000_kiosk_session_execution.sql accepted complete_exercise with
-- sets_completed = 0, which would record an exercise as "completed" with no
-- progress. An exercise with no completed set must be SKIPPED instead.
--
-- This migration replaces public.kiosk_update_session with the identical
-- function except for ONE line in the complete_exercise validation:
--     p_sets_completed < 0   ->   p_sets_completed < 1
-- Signature, SECURITY DEFINER, search_path = '', authorization, locking,
-- ordering, idempotency and all other behavior are unchanged.
--
-- Safe whether 20261005120000 was applied before or together with this file.
-- Guard: it only replaces a function whose body is one of the two reviewed
-- versions (original 20261005120000, or this corrected one). Any other body —
-- e.g. an unreviewed manual change on a hosted project — makes the migration
-- FAIL instead of silently overwriting it.

do $$
declare
  v_body text;
begin
  select replace(p.prosrc, E'\r', '') into v_body
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'kiosk_update_session'
    and pg_get_function_identity_arguments(p.oid) =
        'p_caller_profile_id uuid, p_action text, p_session_id uuid, p_sequence_number integer, '
        'p_sets_completed integer, p_repetitions_completed integer';

  if v_body is null then
    raise exception 'public.kiosk_update_session(uuid, text, uuid, integer, integer, integer) not found; '
                    'apply 20261005120000_kiosk_session_execution.sql first';
  end if;

  if md5(v_body) not in (
    'bc5d9d3f2ff5198b902275804aed4784',  -- 20261005120000 (original, reviewed)
    'c685c50edb29856ec4c857028485c968'   -- this migration (already corrected)
  ) then
    raise exception 'public.kiosk_update_session differs from the reviewed versions (body md5 %); '
                    'refusing to overwrite it. Inspect the hosted function before continuing.', md5(v_body);
  end if;
end;
$$;

create or replace function public.kiosk_update_session(
  p_caller_profile_id     uuid,
  p_action                text,
  p_session_id            uuid,
  p_sequence_number       integer default null,
  p_sets_completed        integer default null,
  p_repetitions_completed integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role          text;
  v_device        uuid;
  v_device_active boolean;
  v_status        text;
  v_ex            public.session_exercises%rowtype;
  v_current       integer;
  v_remaining     integer;
  v_completed     integer;
  v_skipped       integer;
  v_total         integer;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'kiosk' then
    return jsonb_build_object('ok', false, 'code', 'not_kiosk');
  end if;

  select d.id, d.is_active into v_device, v_device_active
  from public.devices d where d.profile_id = p_caller_profile_id
  for update;
  if v_device is null then
    return jsonb_build_object('ok', false, 'code', 'no_device');
  end if;
  if not v_device_active then
    return jsonb_build_object('ok', false, 'code', 'device_inactive');
  end if;

  if p_session_id is null or p_action is null or p_action not in
     ('start_exercise', 'complete_exercise', 'skip_exercise', 'complete_session', 'end_session') then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  select rs.status into v_status
  from public.rehab_sessions rs
  where rs.id = p_session_id and rs.device_id = v_device
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'session_not_available');
  end if;

  -- ---------------------------------------------------------------- session
  if p_action in ('complete_session', 'end_session') then
    if (p_action = 'complete_session' and v_status = 'completed')
       or (p_action = 'end_session' and v_status = 'cancelled') then
      return jsonb_build_object('ok', true, 'already', true, 'status', v_status);
    end if;
    if v_status <> 'active' then
      return jsonb_build_object('ok', false, 'code', 'session_not_active');
    end if;

    select count(*) filter (where se.status = 'completed'),
           count(*) filter (where se.status = 'skipped'),
           count(*) filter (where se.status in ('pending', 'active')),
           count(*)
      into v_completed, v_skipped, v_remaining, v_total
    from public.session_exercises se
    where se.rehab_session_id = p_session_id;

    if p_action = 'complete_session' then
      if v_remaining > 0 then
        return jsonb_build_object('ok', false, 'code', 'exercises_remaining');
      end if;
      update public.rehab_sessions set status = 'completed', completed_at = now() where id = p_session_id;
      return jsonb_build_object('ok', true, 'already', false, 'status', 'completed',
                                'completed_exercises', v_completed, 'skipped_exercises', v_skipped,
                                'total_exercises', v_total);
    end if;

    update public.rehab_sessions set status = 'cancelled' where id = p_session_id;
    return jsonb_build_object('ok', true, 'already', false, 'status', 'cancelled');
  end if;

  -- --------------------------------------------------------------- exercises
  if v_status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'session_not_active');
  end if;
  if p_sequence_number is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  select * into v_ex
  from public.session_exercises se
  where se.rehab_session_id = p_session_id and se.sequence_number = p_sequence_number
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'exercise_not_found');
  end if;

  select min(se.sequence_number) into v_current
  from public.session_exercises se
  where se.rehab_session_id = p_session_id and se.status in ('pending', 'active');

  if p_action = 'start_exercise' then
    if v_ex.status = 'active' then
      return jsonb_build_object('ok', true, 'already', true, 'sequence_number', v_ex.sequence_number, 'status', 'active');
    end if;
    if v_ex.status <> 'pending' then
      return jsonb_build_object('ok', false, 'code', 'invalid_transition');
    end if;
    if v_ex.sequence_number <> v_current then
      return jsonb_build_object('ok', false, 'code', 'out_of_order');
    end if;
    update public.session_exercises set status = 'active', started_at = now() where id = v_ex.id;

  elsif p_action = 'complete_exercise' then
    if v_ex.status = 'completed' then
      return jsonb_build_object('ok', true, 'already', true, 'sequence_number', v_ex.sequence_number, 'status', 'completed');
    end if;
    if v_ex.status <> 'active' then
      return jsonb_build_object('ok', false, 'code', 'invalid_transition');
    end if;
    if p_sets_completed is null or p_repetitions_completed is null
       or p_sets_completed < 1 or p_sets_completed > v_ex.prescribed_sets
       or p_repetitions_completed < 0
       or p_repetitions_completed > p_sets_completed * v_ex.prescribed_repetitions then
      return jsonb_build_object('ok', false, 'code', 'invalid_progress');
    end if;
    update public.session_exercises
    set status = 'completed', completed_at = now(),
        sets_completed = p_sets_completed, repetitions_completed = p_repetitions_completed
    where id = v_ex.id;

  else -- skip_exercise
    if v_ex.status = 'skipped' then
      return jsonb_build_object('ok', true, 'already', true, 'sequence_number', v_ex.sequence_number, 'status', 'skipped');
    end if;
    if v_ex.status not in ('pending', 'active') then
      return jsonb_build_object('ok', false, 'code', 'invalid_transition');
    end if;
    if v_ex.sequence_number <> v_current then
      return jsonb_build_object('ok', false, 'code', 'out_of_order');
    end if;
    update public.session_exercises set status = 'skipped' where id = v_ex.id;
  end if;

  select count(*) into v_remaining
  from public.session_exercises se
  where se.rehab_session_id = p_session_id and se.status in ('pending', 'active');

  return jsonb_build_object('ok', true, 'already', false, 'sequence_number', v_ex.sequence_number,
                            'status', (select se.status from public.session_exercises se where se.id = v_ex.id),
                            'remaining_exercises', v_remaining);
end;
$$;

comment on function public.kiosk_update_session(uuid, text, uuid, integer, integer, integer) is
  'Trusted backend only (service_role). Kiosk exercise/session progress for the caller''s own device''s '
  'active session, using the existing lifecycle transitions; idempotent retries; never writes scores or feedback. '
  'Completing an exercise requires at least one completed set.';

-- CREATE OR REPLACE keeps the existing ACL; restated explicitly anyway.
revoke all on function public.kiosk_update_session(uuid, text, uuid, integer, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.kiosk_update_session(uuid, text, uuid, integer, integer, integer) to service_role;
