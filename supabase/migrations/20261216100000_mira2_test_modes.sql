-- MIRA 2.0 — testing modes kept apart from genuine assessments (docs/mira2/replay.md).
--
--   * set_attempts.assessment_mode gains 'replay' (recorded Kinect data replayed through
--     the live models: camera_source 'replay' = KIMORE recordings, 'recording' = a
--     recorded MIRA Kinect session) and 'experimental_webcam' (reserved for the
--     experimental webcam model evaluation; webcam only). Both may be 'verified': the
--     verification runs on the real models, but the result is a TEST, never a patient's.
--   * set_attempts.test_label: what was replayed (e.g. 'TESTING/E_ID1/Es3'), shown to the
--     therapist as "Replay — recorded Kinect data (<label>)".
--   * rehab_sessions.test_mode / test_label: set by start_set_attempt on the first
--     test attempt and never cleared. A session is either a test or genuine: a test
--     attempt is refused in a session that already has genuine (camera) attempts and
--     vice versa (manual attempts are neutral).
--   * Patients never see test sets or test bouts (RLS); the apps leave test sessions out
--     of the patient's history and of every average, and therapists see them under a
--     separate "Test / experimental" heading.
--
-- start_set_attempt gains p_test_label (default null); it is recreated with the same
-- privileges (service_role only).

-- =============================================================================
-- set_attempts
-- =============================================================================

alter table public.set_attempts add column test_label text;

alter table public.set_attempts
  drop constraint set_attempts_camera_source_check,
  drop constraint set_attempts_assessment_mode_check,
  drop constraint set_attempts_verified_needs_full;

alter table public.set_attempts
  add constraint set_attempts_camera_source_check
    check (camera_source in ('kinect_v2', 'webcam', 'replay', 'recording')),
  add constraint set_attempts_assessment_mode_check
    check (assessment_mode in ('full', 'limited', 'manual', 'replay', 'experimental_webcam')),
  -- Replayed data is always (and only) a replay assessment.
  add constraint set_attempts_replay_source
    check ((assessment_mode = 'replay') = (coalesce(camera_source, '') in ('replay', 'recording'))),
  add constraint set_attempts_experimental_webcam
    check (assessment_mode <> 'experimental_webcam' or camera_source = 'webcam'),
  -- Verification needs exercise recognition (the Kinect, a replay of Kinect data, or the
  -- experimental webcam model).
  add constraint set_attempts_verified_needs_full
    check (outcome <> 'verified' or assessment_mode in ('full', 'replay', 'experimental_webcam')),
  add constraint set_attempts_test_label
    check ((test_label is null or test_label ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$')
           and (test_label is null or assessment_mode in ('replay', 'experimental_webcam')));

comment on column public.set_attempts.assessment_mode is
  'full = Kinect with recognition and scoring; limited = webcam (2D reps only); manual = staff-confirmed; '
  'replay = recorded Kinect data replayed through the models (TEST, never a patient''s assessment); '
  'experimental_webcam = experimental webcam model (TEST).';
comment on column public.set_attempts.test_label is
  'Test attempts only: what was replayed (recording id), for the therapist''s Test / experimental view.';

create function private.enforce_set_attempt_test_label()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.test_label is distinct from old.test_label then
    raise exception 'set_attempts.test_label is immutable' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger set_attempts_test_label_immutable
  before update on public.set_attempts
  for each row execute function private.enforce_set_attempt_test_label();

grant select (test_label) on table public.set_attempts to authenticated;

-- =============================================================================
-- rehab_sessions
-- =============================================================================

alter table public.rehab_sessions
  add column test_mode text,
  add column test_label text,
  add constraint rehab_sessions_test_mode_check check (test_mode is null or test_mode in ('replay', 'experimental_webcam')),
  add constraint rehab_sessions_test_label_check
    check (test_label is null or (test_mode is not null and test_label ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$'));

comment on column public.rehab_sessions.test_mode is
  'null = a genuine session. replay / experimental_webcam = a TEST session (set by start_set_attempt, never cleared): '
  'excluded from the patient''s history and averages, shown to therapists under Test / experimental.';

create function private.enforce_rehab_session_test_mode()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.test_mode is not null or new.test_label is not null then
      raise exception 'a rehab session becomes a test only through start_set_attempt' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.test_mode is not null and (new.test_mode is distinct from old.test_mode
                                    or new.test_label is distinct from old.test_label) then
    raise exception 'rehab_sessions.test_mode and test_label are immutable once set' using errcode = 'check_violation';
  end if;
  if old.test_mode is null and new.test_mode is null and new.test_label is not null then
    raise exception 'test_label needs test_mode' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger rehab_sessions_test_mode_enforce
  before insert or update on public.rehab_sessions
  for each row execute function private.enforce_rehab_session_test_mode();

grant select (test_mode, test_label) on table public.rehab_sessions to authenticated;

-- =============================================================================
-- Patients never see test sets or test bouts (therapists see everything linked).
-- =============================================================================

alter policy set_attempts_select_own_onboarded on public.set_attempts
  using (
    (select private.is_patient_fully_onboarded())
    and exists (
      select 1 from public.session_exercises se
      join public.rehab_sessions rs on rs.id = se.rehab_session_id
      where se.id = set_attempts.session_exercise_id
        and rs.patient_id = (select private.current_patient_id())
        and rs.test_mode is null
    )
  );

alter policy bout_scores_select_own_onboarded on public.bout_scores
  using (
    status = 'accepted'
    and (select private.is_patient_fully_onboarded())
    and exists (
      select 1
      from public.session_exercises se
      join public.rehab_sessions rs on rs.id = se.rehab_session_id
      where se.id = bout_scores.session_exercise_id
        and rs.patient_id = (select private.current_patient_id())
        and rs.test_mode is null
    )
  );

-- =============================================================================
-- start_set_attempt: the test modes, and a session is either a test or genuine.
-- =============================================================================

drop function public.start_set_attempt(uuid, uuid, integer, integer, text, text);

create function public.start_set_attempt(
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
  v_test      boolean := p_assessment_mode in ('replay', 'experimental_webcam');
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
     or p_camera_source not in ('kinect_v2', 'webcam', 'replay', 'recording')
     or p_assessment_mode is null
     or p_assessment_mode not in ('full', 'limited', 'manual', 'replay', 'experimental_webcam')
     or (p_camera_source = 'webcam' and p_assessment_mode = 'full')
     or ((p_assessment_mode = 'replay') <> (coalesce(p_camera_source, '') in ('replay', 'recording')))
     or (p_assessment_mode = 'experimental_webcam' and p_camera_source <> 'webcam')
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

-- finalize_set_attempt: 'verified' allowed for the test modes too (same function body
-- otherwise; only the invalid_outcome rule changes).
create or replace function public.finalize_set_attempt(
  p_caller_profile_id        uuid,
  p_attempt_id               uuid,
  p_outcome                  text,
  p_actual_reps              integer,
  p_predicted_exercise       text default null,
  p_confidence               numeric default null,
  p_expected_probability     numeric default null,
  p_margin                   numeric default null,
  p_score_unavailable_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device    uuid;
  v_code      text;
  v_session   uuid;
  v_status    text;
  v_completed timestamptz;
  v_attempt   public.set_attempts%rowtype;
  v_settled   integer;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_attempt_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- Unlocked read: the attempt must be in a session bound to THIS robot.
  select se.rehab_session_id into v_session
  from public.set_attempts a
  join public.session_exercises se on se.id = a.session_exercise_id
  join public.rehab_sessions rs on rs.id = se.rehab_session_id
  where a.id = p_attempt_id and rs.device_id = v_device;
  if v_session is null then
    return jsonb_build_object('ok', false, 'code', 'attempt_not_found');
  end if;

  perform 1 from public.devices d where d.id = v_device for update;
  select rs.status, rs.completed_at into v_status, v_completed
  from public.rehab_sessions rs where rs.id = v_session for share;
  select * into v_attempt from public.set_attempts a where a.id = p_attempt_id for update;

  if v_attempt.outcome <> 'in_progress' then
    return jsonb_build_object('ok', true, 'already', true, 'attempt_id', v_attempt.id,
      'outcome', v_attempt.outcome, 'actual_reps', v_attempt.actual_reps,
      'accepted_bouts', (select count(*) from public.bout_scores b where b.set_attempt_id = v_attempt.id and b.status = 'accepted'),
      'rejected_bouts', (select count(*) from public.bout_scores b where b.set_attempt_id = v_attempt.id and b.status = 'rejected'));
  end if;
  if not (v_status = 'active' or (v_status = 'completed' and v_completed >= now() - interval '10 minutes')) then
    return jsonb_build_object('ok', false, 'code', 'session_not_active');
  end if;

  if p_outcome is null or p_outcome not in
       ('verified', 'wrong_exercise', 'uncertain', 'insufficient_tracking', 'unverified_manual', 'abandoned')
     or (p_outcome <> 'abandoned' and p_actual_reps is null)
     or (p_actual_reps is not null and (p_actual_reps < 0 or p_actual_reps > 200))
     or (p_predicted_exercise is not null and p_predicted_exercise not in ('E1', 'E2', 'E3', 'E4', 'E5'))
     or (p_confidence is not null and (p_confidence < 0 or p_confidence > 1))
     or (p_expected_probability is not null and (p_expected_probability < 0 or p_expected_probability > 1))
     or (p_margin is not null and (p_margin < -1 or p_margin > 1))
     or (p_score_unavailable_reason is not null and p_score_unavailable_reason !~ '^[a-z][a-z0-9_]{0,63}$') then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if p_outcome = 'verified' and v_attempt.assessment_mode not in ('full', 'replay', 'experimental_webcam') then
    return jsonb_build_object('ok', false, 'code', 'invalid_outcome');
  end if;

  update public.set_attempts
  set outcome = p_outcome, actual_reps = p_actual_reps, predicted_exercise = p_predicted_exercise,
      confidence = round(p_confidence, 4), expected_probability = round(p_expected_probability, 4),
      margin = round(p_margin, 4), score_unavailable_reason = p_score_unavailable_reason, finalized_at = now()
  where id = v_attempt.id;

  v_settled := private.settle_attempt_bouts(v_attempt.id, p_outcome);

  return jsonb_build_object('ok', true, 'already', false, 'attempt_id', v_attempt.id,
    'outcome', p_outcome, 'actual_reps', p_actual_reps,
    'accepted_bouts', case when p_outcome = 'verified' then v_settled else 0 end,
    'rejected_bouts', case when p_outcome = 'verified' then 0 else v_settled end);
end;
$$;

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on function private.enforce_set_attempt_test_label()  from public, anon, authenticated, service_role;
revoke all on function private.enforce_rehab_session_test_mode() from public, anon, authenticated, service_role;
revoke all on function public.start_set_attempt(uuid, uuid, integer, integer, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.finalize_set_attempt(uuid, uuid, text, integer, text, numeric, numeric, numeric, text)
  from public, anon, authenticated, service_role;
grant execute on function public.start_set_attempt(uuid, uuid, integer, integer, text, text, text) to service_role;
grant execute on function public.finalize_set_attempt(uuid, uuid, text, integer, text, numeric, numeric, numeric, text)
  to service_role;
