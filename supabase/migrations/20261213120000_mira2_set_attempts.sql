-- MIRA 2.0 — set attempts with exercise verification, and provisional bouts
-- (CONTRACT sections 3-4; docs/mira2/database.md).
--
-- * public.set_attempts: one row per attempt at one set of one session
--   exercise. The robot starts it (start_set_attempt) and finalizes it ONCE
--   with the verification outcome (finalize_set_attempt). Unique
--   (session_exercise_id, set_number, attempt_number); at most one attempt in
--   progress per session exercise; at most one verified/unverified_manual
--   attempt per set (a completed set is not attempted again).
-- * public.bout_scores gains set_attempt_id and status:
--     - no attempt (MIRA path, legacy rows): accepted, unchanged behaviour;
--     - with an attempt: provisional while the attempt is in progress; the
--       finalize function moves ALL of that attempt's provisional bouts, in
--       the same transaction, to accepted (outcome verified) or rejected
--       (any other outcome). A bout that arrives after finalize is stored
--       directly with that final status.
--   Only that transition (provisional -> accepted|rejected, once, inside the
--   finalize function or the session-cancel trigger) is ever allowed; every
--   other update and every delete still fails ("rows are immutable").
-- * Uniqueness: per attempt (set_attempt_id, bout_number); legacy rows keep
--   (session_exercise_id, set_number, bout_number); and at most ONE accepted
--   row per (session_exercise_id, set_number, bout_number) overall.
-- * Client reads (patient own / linked therapist) see ACCEPTED bouts only, so
--   every existing average in the apps is "accepted only" without app changes.
--   Rejected and provisional rows stay in the table (audit), invisible to apps.
-- * Cancelling a session abandons its in-progress attempts and rejects their
--   provisional bouts.
-- * Lock order: device -> rehab_session -> session_exercise -> set_attempt ->
--   bout_score.

-- =============================================================================
-- public.set_attempts
-- =============================================================================

create table public.set_attempts (
  id                       uuid        primary key default gen_random_uuid(),
  session_exercise_id      uuid        not null references public.session_exercises (id) on delete restrict,
  set_number               smallint    not null,
  attempt_number           smallint    not null,
  target_reps              smallint    not null,
  actual_reps              smallint,
  outcome                  text        not null default 'in_progress',
  predicted_exercise       text,
  confidence               numeric(5, 4),
  expected_probability     numeric(5, 4),
  margin                   numeric(5, 4),
  camera_source            text,
  assessment_mode          text        not null,
  score_unavailable_reason text,
  started_at               timestamptz not null default now(),
  finalized_at             timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),

  constraint set_attempts_one_per_number unique (session_exercise_id, set_number, attempt_number),
  constraint set_attempts_set_number_range check (set_number between 1 and 20),
  constraint set_attempts_attempt_number_range check (attempt_number between 1 and 10),
  constraint set_attempts_target_reps_range check (target_reps between 1 and 100),
  constraint set_attempts_actual_reps_range check (actual_reps is null or actual_reps between 0 and 200),
  constraint set_attempts_outcome_check check (outcome in (
    'in_progress', 'verified', 'wrong_exercise', 'uncertain', 'insufficient_tracking', 'unverified_manual', 'abandoned')),
  constraint set_attempts_predicted_exercise_check
    check (predicted_exercise is null or predicted_exercise in ('E1', 'E2', 'E3', 'E4', 'E5')),
  constraint set_attempts_probabilities_range check (
        (confidence is null or confidence between 0 and 1)
    and (expected_probability is null or expected_probability between 0 and 1)
    and (margin is null or margin between -1 and 1)),
  constraint set_attempts_camera_source_check check (camera_source in ('kinect_v2', 'webcam')),
  constraint set_attempts_assessment_mode_check check (assessment_mode in ('full', 'limited', 'manual')),
  -- The webcam has no depth: never a full assessment (no recognition, no scoring).
  -- no camera at all (null) only for a manual attempt
  constraint set_attempts_camera_or_manual check (camera_source is not null or assessment_mode = 'manual'),
  constraint set_attempts_webcam_not_full check (camera_source <> 'webcam' or assessment_mode <> 'full'),
  -- Verification needs exercise recognition, i.e. a full assessment.
  constraint set_attempts_verified_needs_full check (outcome <> 'verified' or assessment_mode = 'full'),
  constraint set_attempts_reason_format
    check (score_unavailable_reason is null or score_unavailable_reason ~ '^[a-z][a-z0-9_]{0,63}$'),
  constraint set_attempts_state_consistency check (
       (outcome = 'in_progress' and finalized_at is null and actual_reps is null
        and predicted_exercise is null and confidence is null and expected_probability is null and margin is null)
    or (outcome = 'abandoned' and finalized_at is not null)
    or (outcome not in ('in_progress', 'abandoned') and finalized_at is not null and actual_reps is not null)
  ),
  constraint set_attempts_finalized_after_start check (finalized_at is null or finalized_at >= started_at)
);

comment on table public.set_attempts is
  'MIRA2: one attempt at one set, with the exercise verification outcome. Started and finalized (once) by the robot '
  'through kiosk-session. Read: the patient (own) and linked therapists.';
comment on column public.set_attempts.assessment_mode is
  'full = Kinect with recognition and scoring; limited = webcam (2D reps only); manual = staff-confirmed.';

create unique index set_attempts_one_in_progress_idx
  on public.set_attempts (session_exercise_id) where outcome = 'in_progress';
create unique index set_attempts_one_completed_per_set_idx
  on public.set_attempts (session_exercise_id, set_number) where outcome in ('verified', 'unverified_manual');

create trigger set_attempts_set_updated_at
  before update on public.set_attempts
  for each row execute function private.set_updated_at();

create function private.enforce_set_attempt()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'set_attempts rows cannot be deleted' using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.outcome <> 'in_progress' then
      raise exception 'set attempts must be created in progress' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if old.outcome <> 'in_progress' then
    raise exception 'a finalized set attempt is immutable' using errcode = 'check_violation';
  end if;
  if new.id is distinct from old.id
     or new.session_exercise_id is distinct from old.session_exercise_id
     or new.set_number is distinct from old.set_number
     or new.attempt_number is distinct from old.attempt_number
     or new.target_reps is distinct from old.target_reps
     or new.camera_source is distinct from old.camera_source
     or new.assessment_mode is distinct from old.assessment_mode
     or new.started_at is distinct from old.started_at
     or new.created_at is distinct from old.created_at then
    raise exception 'set attempt identity and context are immutable' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger set_attempts_enforce
  before insert or update or delete on public.set_attempts
  for each row execute function private.enforce_set_attempt();

alter table public.set_attempts enable row level security;
revoke all on table public.set_attempts from public, anon, authenticated, service_role;
grant select (
  id, session_exercise_id, set_number, attempt_number, target_reps, actual_reps, outcome,
  predicted_exercise, confidence, expected_probability, margin, camera_source, assessment_mode,
  score_unavailable_reason, started_at, finalized_at, created_at, updated_at
) on table public.set_attempts to authenticated;
grant select on table public.set_attempts to service_role;

create policy set_attempts_select_linked_therapist
  on public.set_attempts for select to authenticated
  using (private.is_linked_therapist_for_session_exercise(session_exercise_id));

create policy set_attempts_select_own_onboarded
  on public.set_attempts for select to authenticated
  using (
    (select private.is_patient_fully_onboarded())
    and exists (
      select 1 from public.session_exercises se
      join public.rehab_sessions rs on rs.id = se.rehab_session_id
      where se.id = set_attempts.session_exercise_id
        and rs.patient_id = (select private.current_patient_id())
    )
  );

-- =============================================================================
-- public.bout_scores: set_attempt_id + status
-- =============================================================================

alter table public.bout_scores
  add column set_attempt_id uuid references public.set_attempts (id) on delete restrict,
  add column status text not null default 'accepted';

-- Existing rows got the default (accepted) without firing update triggers.
alter table public.bout_scores
  add constraint bout_scores_status_check check (status in ('provisional', 'accepted', 'rejected')),
  add constraint bout_scores_legacy_accepted check (set_attempt_id is not null or status = 'accepted');

comment on column public.bout_scores.set_attempt_id is
  'MIRA2: the set attempt this bout belongs to (NULL for MIRA rows, which are accepted).';
comment on column public.bout_scores.status is
  'provisional until the attempt is finalized; accepted (verified) or rejected (any other outcome). Apps read accepted only.';

alter table public.bout_scores drop constraint bout_scores_one_per_bout;
create unique index bout_scores_one_per_bout_legacy_idx
  on public.bout_scores (session_exercise_id, set_number, bout_number) where set_attempt_id is null;
create unique index bout_scores_one_per_attempt_bout_idx
  on public.bout_scores (set_attempt_id, bout_number) where set_attempt_id is not null;
create unique index bout_scores_one_accepted_per_bout_idx
  on public.bout_scores (session_exercise_id, set_number, bout_number) where status = 'accepted';

-- Insert: the status follows the attempt (provisional while in progress).
create function private.enforce_bout_score_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_attempt  public.set_attempts%rowtype;
  v_expected text;
begin
  if new.set_attempt_id is null then
    if new.status <> 'accepted' then
      raise exception 'a bout without a set attempt is accepted' using errcode = 'check_violation';
    end if;
    return new;
  end if;
  select * into v_attempt from public.set_attempts a where a.id = new.set_attempt_id for share;
  if v_attempt.session_exercise_id is distinct from new.session_exercise_id
     or v_attempt.set_number is distinct from new.set_number then
    raise exception 'a bout must belong to the session exercise and set of its attempt' using errcode = 'check_violation';
  end if;
  v_expected := 'rejected';
  if v_attempt.outcome = 'in_progress' then
    v_expected := 'provisional';
  elsif v_attempt.outcome = 'verified' then
    v_expected := 'accepted';
  end if;
  if new.status is distinct from v_expected then
    raise exception 'bout status must follow its set attempt' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger bout_scores_enforce_insert
  before insert on public.bout_scores
  for each row execute function private.enforce_bout_score_insert();

-- Update/delete: replaces bout_scores_immutable. Same error as before for every
-- change, except provisional -> accepted|rejected inside the finalize step.
create function private.enforce_bout_score_change()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_outcome text;
begin
  if tg_op = 'DELETE' or old.status <> 'provisional'
     or (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception '% rows are immutable and cannot be updated or deleted', tg_table_name
      using errcode = 'check_violation';
  end if;
  if coalesce(current_setting('mira.finalizing_set_attempt', true), '') <> old.set_attempt_id::text then
    raise exception 'only the set attempt finalize step can accept or reject a provisional bout'
      using errcode = 'check_violation';
  end if;
  select a.outcome into v_outcome from public.set_attempts a where a.id = old.set_attempt_id;
  if v_outcome is null or v_outcome = 'in_progress'
     or (v_outcome = 'verified' and new.status <> 'accepted')
     or (v_outcome <> 'verified' and new.status <> 'rejected') then
    raise exception 'bout status must follow its finalized set attempt' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger bout_scores_immutable on public.bout_scores;
create trigger bout_scores_immutable
  before update or delete on public.bout_scores
  for each row execute function private.enforce_bout_score_change();

grant select (set_attempt_id, status) on table public.bout_scores to authenticated;

-- Apps aggregate ACCEPTED bouts only: provisional and rejected rows are not
-- returned to any client (policy names unchanged).
alter policy bout_scores_select_linked_therapist on public.bout_scores
  using (status = 'accepted' and private.is_linked_therapist_for_session_exercise(session_exercise_id));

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
    )
  );

-- Accept or reject the provisional bouts of one finalized attempt.
create function private.settle_attempt_bouts(p_attempt_id uuid, p_outcome text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform set_config('mira.finalizing_set_attempt', p_attempt_id::text, true);
  update public.bout_scores
  set status = case when p_outcome = 'verified' then 'accepted' else 'rejected' end
  where set_attempt_id = p_attempt_id and status = 'provisional';
  get diagnostics v_count = row_count;
  perform set_config('mira.finalizing_set_attempt', '', true);
  return v_count;
end;
$$;

-- A cancelled session abandons its in-progress attempts (bouts rejected).
create function private.abandon_attempts_on_session_cancel()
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
    join public.session_exercises se on se.id = a.session_exercise_id
    where se.rehab_session_id = new.id and a.outcome = 'in_progress'
    order by a.id
    for update of a
  loop
    update public.set_attempts set outcome = 'abandoned', finalized_at = now(),
      score_unavailable_reason = coalesce(score_unavailable_reason, 'session_cancelled')
    where id = r.id;
    perform private.settle_attempt_bouts(r.id, 'abandoned');
  end loop;
  return null;
end;
$$;

create trigger rehab_sessions_abandon_attempts
  after update of status on public.rehab_sessions
  for each row
  when (new.status = 'cancelled' and old.status is distinct from new.status)
  execute function private.abandon_attempts_on_session_cancel();

-- =============================================================================
-- kiosk_record_bout_score with set_attempt_id (service_role only)
-- p_set_attempt_id NULL = the MIRA path, unchanged (accepted at once), except
-- that a set the robot is verifying with attempts takes attempt bouts only.
-- =============================================================================

create function public.kiosk_record_bout_score(
  p_caller_profile_id uuid,
  p_session_id        uuid,
  p_sequence_number   integer,
  p_set_number        integer,
  p_bout_number       integer,
  p_scored            boolean,
  p_model_kind        text,
  p_po                numeric,
  p_cf                numeric,
  p_ts                numeric,
  p_low_confidence    boolean,
  p_model_sha256      text,
  p_reason            text,
  p_detected_exercise text,
  p_set_attempt_id    uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role      text;
  v_device    uuid;
  v_active    boolean;
  v_status    text;
  v_completed timestamptz;
  v_se        uuid;
  v_se_status text;
  v_sets      integer;
  v_reps      integer;
  v_code      text;
  v_total     numeric;
  v_attempt   public.set_attempts%rowtype;
  v_bout      text := 'accepted';
  v_id        uuid;
begin
  select p.role into v_role from public.profiles p where p.id = p_caller_profile_id;
  if v_role is distinct from 'kiosk' then
    return jsonb_build_object('ok', false, 'code', 'not_kiosk');
  end if;
  select d.id, d.is_active into v_device, v_active from public.devices d where d.profile_id = p_caller_profile_id;
  if v_device is null then
    return jsonb_build_object('ok', false, 'code', 'no_device');
  end if;
  if not v_active then
    return jsonb_build_object('ok', false, 'code', 'device_inactive');
  end if;

  -- The robot's OWN session: active, or completed within the last 10 minutes.
  select rs.status, rs.completed_at into v_status, v_completed
  from public.rehab_sessions rs
  where rs.id = p_session_id and rs.device_id = v_device;
  if v_status is null then
    return jsonb_build_object('ok', false, 'code', 'session_not_available');
  end if;
  if not (v_status = 'active' or (v_status = 'completed' and v_completed >= now() - interval '10 minutes')) then
    return jsonb_build_object('ok', false, 'code', 'session_not_active');
  end if;

  select se.id, se.status, se.prescribed_sets, se.prescribed_repetitions, e.code
    into v_se, v_se_status, v_sets, v_reps, v_code
  from public.session_exercises se
  join public.exercises e on e.id = se.exercise_id
  where se.rehab_session_id = p_session_id and se.sequence_number = p_sequence_number;
  if v_se is null then
    return jsonb_build_object('ok', false, 'code', 'exercise_not_found');
  end if;
  -- A bout exists only for whole groups of 5 prescribed repetitions.
  if v_se_status = 'pending'
     or p_set_number is null or p_set_number < 1 or p_set_number > v_sets
     or p_bout_number is null or p_bout_number < 1 or p_bout_number > v_reps / 5 then
    return jsonb_build_object('ok', false, 'code', 'invalid_score');
  end if;

  if p_scored is null or p_low_confidence is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_score');
  end if;

  if p_scored then
    if p_model_sha256 is null or p_model_sha256 !~ '^[0-9a-f]{64}$'
       or p_reason is not null or p_detected_exercise is not null then
      return jsonb_build_object('ok', false, 'code', 'invalid_score');
    end if;
    if p_model_kind = 'kimore' then
      -- TS is computed here (PO + CF), never accepted from the robot.
      if p_po is null or p_po < 0 or p_po > 15 or p_cf is null or p_cf < 0 or p_cf > 35 or p_ts is not null then
        return jsonb_build_object('ok', false, 'code', 'invalid_score');
      end if;
      v_total := round(p_po, 1) + round(p_cf, 1);
    elsif p_model_kind = 'mira15' then
      if p_po is not null or p_cf is not null or p_ts is null or p_ts < 0 or p_ts > 50 then
        return jsonb_build_object('ok', false, 'code', 'invalid_score');
      end if;
      v_total := round(p_ts, 1);
    else
      return jsonb_build_object('ok', false, 'code', 'invalid_score');
    end if;
  elsif p_reason is null
     or p_reason not in ('too_short', 'too_long', 'not_visible', 'two_people', 'different_exercise', 'unavailable')
     or p_model_kind is not null or p_po is not null or p_cf is not null or p_ts is not null
     or p_model_sha256 is not null or p_low_confidence then
    return jsonb_build_object('ok', false, 'code', 'invalid_score');
  elsif p_reason = 'different_exercise' then
    if p_detected_exercise is null or p_detected_exercise not in ('E1', 'E2', 'E3', 'E4', 'E5')
       or p_detected_exercise = v_code then
      return jsonb_build_object('ok', false, 'code', 'invalid_score');
    end if;
  elsif p_detected_exercise is not null then
    return jsonb_build_object('ok', false, 'code', 'invalid_score');
  end if;

  if p_set_attempt_id is not null then
    -- FOR SHARE: waits for a concurrent finalize, then sees its outcome.
    select * into v_attempt from public.set_attempts a
    where a.id = p_set_attempt_id and a.session_exercise_id = v_se
    for share;
    if v_attempt.id is null then
      return jsonb_build_object('ok', false, 'code', 'attempt_not_found');
    end if;
    if v_attempt.set_number <> p_set_number then
      return jsonb_build_object('ok', false, 'code', 'invalid_score');
    end if;
    v_bout := case when v_attempt.outcome = 'in_progress' then 'provisional'
                   when v_attempt.outcome = 'verified' then 'accepted'
                   else 'rejected' end;
  elsif exists (select 1 from public.set_attempts a where a.session_exercise_id = v_se and a.set_number = p_set_number) then
    return jsonb_build_object('ok', false, 'code', 'attempt_required');
  end if;

  insert into public.bout_scores
    (session_exercise_id, set_number, bout_number, scored, model_kind, po_score, cf_score, total_score,
     low_confidence, model_sha256, not_scored_reason, detected_exercise, set_attempt_id, status)
  values
    (v_se, p_set_number, p_bout_number, p_scored,
     case when p_scored then p_model_kind end,
     case when p_scored and p_model_kind = 'kimore' then round(p_po, 1) end,
     case when p_scored and p_model_kind = 'kimore' then round(p_cf, 1) end,
     v_total,
     p_scored and p_low_confidence,
     case when p_scored then p_model_sha256 end,
     case when not p_scored then p_reason end,
     case when not p_scored and p_reason = 'different_exercise' then p_detected_exercise end,
     p_set_attempt_id, v_bout)
  on conflict do nothing
  returning id into v_id;

  -- Retries are safe: the first result for a bout is kept.
  return jsonb_build_object('ok', true, 'already', v_id is null,
                            'status', case when v_id is null then null else v_bout end);
end;
$$;

-- The 14-argument signature (deployed MIRA kiosk-session) becomes a wrapper:
-- the MIRA path with no attempt. (The 11-argument wrapper calls this one.)
create or replace function public.kiosk_record_bout_score(
  p_caller_profile_id uuid,
  p_session_id        uuid,
  p_sequence_number   integer,
  p_set_number        integer,
  p_bout_number       integer,
  p_scored            boolean,
  p_model_kind        text,
  p_po                numeric,
  p_cf                numeric,
  p_ts                numeric,
  p_low_confidence    boolean,
  p_model_sha256      text,
  p_reason            text,
  p_detected_exercise text
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.kiosk_record_bout_score(
    p_caller_profile_id, p_session_id, p_sequence_number, p_set_number, p_bout_number, p_scored,
    p_model_kind, p_po, p_cf, p_ts, p_low_confidence, p_model_sha256, p_reason, p_detected_exercise,
    null::uuid) - 'status';
$$;

-- =============================================================================
-- start_set_attempt (service_role only; kiosk-session)
-- =============================================================================

create function public.start_set_attempt(
  p_caller_profile_id uuid,
  p_session_id        uuid,
  p_sequence_number   integer,
  p_set_number        integer,
  p_camera_source     text,
  p_assessment_mode   text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device  uuid;
  v_code    text;
  v_status  text;
  v_se      public.session_exercises%rowtype;
  v_current public.set_attempts%rowtype;
  v_number  integer;
  v_id      uuid;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_session_id is null or p_sequence_number is null or p_set_number is null
     or (p_camera_source is null and p_assessment_mode is distinct from 'manual')
     or p_camera_source not in ('kinect_v2', 'webcam')
     or p_assessment_mode is null or p_assessment_mode not in ('full', 'limited', 'manual')
     or (p_camera_source = 'webcam' and p_assessment_mode = 'full') then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  -- Lock order: device -> session -> session_exercise -> attempt.
  perform 1 from public.devices d where d.id = v_device for update;
  select rs.status into v_status from public.rehab_sessions rs
  where rs.id = p_session_id and rs.device_id = v_device
  for share;
  if v_status is null then
    return jsonb_build_object('ok', false, 'code', 'session_not_available');
  end if;
  if v_status <> 'active' then
    return jsonb_build_object('ok', false, 'code', 'session_not_active');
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

  insert into public.set_attempts
    (session_exercise_id, set_number, attempt_number, target_reps, camera_source, assessment_mode)
  values
    (v_se.id, p_set_number, v_number, v_se.prescribed_repetitions, p_camera_source, p_assessment_mode)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'already', false, 'attempt_id', v_id, 'attempt_number', v_number,
                            'set_number', p_set_number, 'camera_source', p_camera_source,
                            'assessment_mode', p_assessment_mode);
end;
$$;

-- =============================================================================
-- finalize_set_attempt (service_role only; kiosk-session)
-- Idempotent: a second call (with any values) returns the FIRST result.
-- =============================================================================

create function public.finalize_set_attempt(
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
  if p_outcome = 'verified' and v_attempt.assessment_mode <> 'full' then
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

revoke all on function private.enforce_set_attempt()                    from public, anon, authenticated, service_role;
revoke all on function private.enforce_bout_score_insert()              from public, anon, authenticated, service_role;
revoke all on function private.enforce_bout_score_change()              from public, anon, authenticated, service_role;
revoke all on function private.settle_attempt_bouts(uuid, text)         from public, anon, authenticated, service_role;
revoke all on function private.abandon_attempts_on_session_cancel()     from public, anon, authenticated, service_role;

revoke all on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, text, numeric, numeric, numeric, boolean, text, text, text, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, text, numeric, numeric, numeric, boolean, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.start_set_attempt(uuid, uuid, integer, integer, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.finalize_set_attempt(uuid, uuid, text, integer, text, numeric, numeric, numeric, text)
  from public, anon, authenticated, service_role;

grant execute on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, text, numeric, numeric, numeric, boolean, text, text, text, uuid)
  to service_role;
grant execute on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, text, numeric, numeric, numeric, boolean, text, text, text)
  to service_role;
grant execute on function public.start_set_attempt(uuid, uuid, integer, integer, text, text) to service_role;
grant execute on function public.finalize_set_attempt(uuid, uuid, text, integer, text, numeric, numeric, numeric, text) to service_role;
