-- MIRA 2.0 — an exercise ends only with every set attempt in a terminal state.
--
-- * complete_exercise is refused with `attempts_not_final` while the exercise
--   has an attempt in progress (kiosk_update_session; same body as
--   20261012120000 plus that check). It does NOT abandon the attempt: the
--   robot's finalize call for a verified last set may still be on its way, and
--   its bouts must become accepted, not rejected.
-- * Backstop for any other path: a session exercise cannot become `completed`
--   while it has an attempt in progress (trigger, check_violation).
-- * skip_exercise: its in-progress attempts are abandoned in the same
--   transaction and their provisional bouts rejected (same as a cancelled
--   session). Finalized attempts and accepted bouts are never touched.
-- * Lock order unchanged: device -> rehab_session -> session_exercise ->
--   set_attempt -> bout_score.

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
    -- MIRA2: every set attempt of this exercise must be finalized first (the
    -- robot waits for its finalize calls); never auto-abandoned here, so a
    -- verified set whose finalize is still on its way keeps its accepted bouts.
    if exists (select 1 from public.set_attempts a
               where a.session_exercise_id = v_ex.id and a.outcome = 'in_progress') then
      return jsonb_build_object('ok', false, 'code', 'attempts_not_final');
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
  'Completing an exercise requires at least one completed set and no set attempt in progress (MIRA2).';

revoke all on function public.kiosk_update_session(uuid, text, uuid, integer, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.kiosk_update_session(uuid, text, uuid, integer, integer, integer) to service_role;

-- -----------------------------------------------------------------------------
-- Backstop + skip abandonment on session_exercises.status
-- -----------------------------------------------------------------------------

create function private.enforce_exercise_attempts_final()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.set_attempts a
             where a.session_exercise_id = new.id and a.outcome = 'in_progress') then
    raise exception 'an exercise cannot be completed while a set attempt is in progress'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger session_exercises_attempts_final
  before update of status on public.session_exercises
  for each row
  when (new.status = 'completed' and old.status is distinct from new.status)
  execute function private.enforce_exercise_attempts_final();

create function private.abandon_attempts_on_exercise_skip()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in
    select a.id from public.set_attempts a
    where a.session_exercise_id = new.id and a.outcome = 'in_progress'
    order by a.id
    for update of a
  loop
    update public.set_attempts set outcome = 'abandoned', finalized_at = now(),
      score_unavailable_reason = coalesce(score_unavailable_reason, 'exercise_skipped')
    where id = r.id;
    perform private.settle_attempt_bouts(r.id, 'abandoned');
  end loop;
  return null;
end;
$$;

create trigger session_exercises_abandon_attempts
  after update of status on public.session_exercises
  for each row
  when (new.status = 'skipped' and old.status is distinct from new.status)
  execute function private.abandon_attempts_on_exercise_skip();

revoke all on function private.enforce_exercise_attempts_final()   from public, anon, authenticated, service_role;
revoke all on function private.abandon_attempts_on_exercise_skip() from public, anon, authenticated, service_role;
