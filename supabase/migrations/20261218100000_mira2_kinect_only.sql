-- MIRA 2.0: the Kinect v2 is the only live camera.
--
-- start_set_attempt no longer accepts the laptop camera ('webcam') or its modes
-- ('limited', 'experimental_webcam'). Everything else is unchanged: genuine Kinect
-- attempts, manual attempts, and replay / recording TEST attempts.
--
-- Additive only. The check constraints on set_attempts and rehab_sessions still
-- accept the old values, so rows written before this migration stay valid and
-- readable; no new ones can be created (start_set_attempt is the only writer).

create or replace function public.start_set_attempt(
  p_caller_profile_id uuid,
  p_session_id        uuid,
  p_sequence_number   integer,
  p_set_number        integer,
  p_camera_source     text,
  p_assessment_mode   text,
  p_test_label        text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device    uuid;
  v_code      text;
  v_status    text;
  v_test_mode text;
  v_test      boolean := p_assessment_mode = 'replay';
  v_se        public.session_exercises%rowtype;
  v_current   public.set_attempts%rowtype;
  v_number    integer;
  v_id        uuid;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_session_id is null or p_sequence_number is null or p_set_number is null
     or (p_camera_source is null and p_assessment_mode is distinct from 'manual')
     or p_camera_source not in ('kinect_v2', 'replay', 'recording')
     or p_assessment_mode is null
     or p_assessment_mode not in ('full', 'manual', 'replay')
     or ((p_assessment_mode = 'replay') <> (coalesce(p_camera_source, '') in ('replay', 'recording')))
     or (p_test_label is not null and (not v_test or p_test_label !~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$')) then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- Lock order: device -> session -> session_exercise -> attempt.
  perform 1 from public.devices d where d.id = v_device for update;
  select rs.status, rs.test_mode into v_status, v_test_mode from public.rehab_sessions rs
  where rs.id = p_session_id and rs.device_id = v_device
  for update;
  if v_status is null then
    return jsonb_build_object('ok', false, 'code', 'session_not_available');
  end if;
  if v_status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'session_not_active');
  end if;
  -- Never mix: a test session takes test (or manual) attempts only; a session with
  -- genuine camera attempts never becomes a test.
  if (v_test and v_test_mode is not null and v_test_mode <> p_assessment_mode)
     or (not v_test and p_assessment_mode <> 'manual' and v_test_mode is not null)
     or (v_test and v_test_mode is null and exists (
           select 1 from public.set_attempts a
           join public.session_exercises se on se.id = a.session_exercise_id
           where se.rehab_session_id = p_session_id and a.assessment_mode in ('full', 'limited'))) then
    return jsonb_build_object('ok', false, 'code', 'test_mode_mismatch');
  end if;
  select * into v_se from public.session_exercises se
  where se.rehab_session_id = p_session_id and se.sequence_number = p_sequence_number
  for update;
  if v_se.id is null then
    return jsonb_build_object('ok', false, 'code', 'exercise_not_found');
  end if;
  if v_se.status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'exercise_not_active');
  end if;
  if p_set_number < 1 or p_set_number > v_se.prescribed_sets then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  select * into v_current from public.set_attempts a
  where a.session_exercise_id = v_se.id and a.outcome = 'in_progress';
  if v_current.id is not null then
    if v_current.set_number = p_set_number then
      -- Retry of the same start: the attempt already running.
      return jsonb_build_object('ok', true, 'already', true, 'attempt_id', v_current.id,
                                'attempt_number', v_current.attempt_number, 'set_number', v_current.set_number,
                                'camera_source', v_current.camera_source, 'assessment_mode', v_current.assessment_mode);
    end if;
    return jsonb_build_object('ok', false, 'code', 'attempt_in_progress', 'attempt_id', v_current.id);
  end if;
  if exists (select 1 from public.set_attempts a where a.session_exercise_id = v_se.id
             and a.set_number = p_set_number and a.outcome in ('verified', 'unverified_manual')) then
    return jsonb_build_object('ok', false, 'code', 'set_already_completed');
  end if;
  if exists (select 1 from public.bout_scores b where b.session_exercise_id = v_se.id
             and b.set_number = p_set_number and b.set_attempt_id is null) then
    return jsonb_build_object('ok', false, 'code', 'set_already_scored');
  end if;

  select coalesce(max(a.attempt_number), 0) + 1 into v_number
  from public.set_attempts a where a.session_exercise_id = v_se.id and a.set_number = p_set_number;
  if v_number > 10 then
    return jsonb_build_object('ok', false, 'code', 'too_many_attempts');
  end if;

  if v_test and v_test_mode is null then
    update public.rehab_sessions set test_mode = p_assessment_mode, test_label = p_test_label
    where id = p_session_id;
  end if;

  insert into public.set_attempts
    (session_exercise_id, set_number, attempt_number, target_reps, camera_source, assessment_mode, test_label)
  values
    (v_se.id, p_set_number, v_number, v_se.prescribed_repetitions, p_camera_source, p_assessment_mode, p_test_label)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'already', false, 'attempt_id', v_id, 'attempt_number', v_number,
                            'set_number', p_set_number, 'camera_source', p_camera_source,
                            'assessment_mode', p_assessment_mode);
end;
$$;

revoke all on function public.start_set_attempt(uuid, uuid, integer, integer, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.start_set_attempt(uuid, uuid, integer, integer, text, text, text) to service_role;
