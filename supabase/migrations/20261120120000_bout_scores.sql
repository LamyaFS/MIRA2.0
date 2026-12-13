-- MIRA — exercise check and movement-quality score per BOUT (AI estimate), from
-- the activity model and the KIMORE scoring models on the robot (docs/scoring.md).
--
-- * A bout is 5 counted repetitions of a set: repetitions 1-5 are bout 1, 6-10
--   bout 2, and so on. Leftover repetitions (fewer than 5) have no row.
-- * public.bout_scores: one row per (session exercise, set, bout): PO 0-15,
--   CF 0-35, TS = PO + CF (computed here, never sent), the model's SHA-256; or
--   "not scored" + reason. A "different_exercise" row names the exercise the
--   activity model saw (detected_exercise, E1-E5, never the assigned one).
-- * Written ONLY by the robot through kiosk-session (record_bout_score) ->
--   public.kiosk_record_bout_score, for a session bound to ITS OWN device: while
--   the session is active, or up to 10 minutes after it completed (the last
--   bout's result arrives after Finish). One row per bout; immutable.
-- * Read ONLY by the patient's actively linked therapists (RLS). Patients and
--   robots cannot read it. The existing public.scores table is untouched.
-- =============================================================================

create table public.bout_scores (
  id                  uuid        primary key default gen_random_uuid(),
  session_exercise_id uuid        not null references public.session_exercises (id) on delete restrict,
  set_number          smallint    not null,
  bout_number         smallint    not null,
  scored              boolean     not null,
  po_score            numeric(4, 1),
  cf_score            numeric(4, 1),
  total_score         numeric(4, 1) generated always as (po_score + cf_score) stored,
  model_sha256        text,
  not_scored_reason   text,
  detected_exercise   text,
  created_at          timestamptz not null default now(),

  constraint bout_scores_one_per_bout unique (session_exercise_id, set_number, bout_number),
  constraint bout_scores_set_number_range check (set_number between 1 and 20),
  constraint bout_scores_bout_number_range check (bout_number between 1 and 20),
  constraint bout_scores_scored_or_reason check (
    (scored
      and po_score between 0 and 15
      and cf_score between 0 and 35
      and model_sha256 ~ '^[0-9a-f]{64}$'
      and not_scored_reason is null
      and detected_exercise is null)
    or
    (not scored
      and po_score is null and cf_score is null and model_sha256 is null
      and not_scored_reason in ('too_short', 'too_long', 'not_visible', 'two_people', 'different_exercise', 'unavailable'))
  ),
  -- The detected exercise belongs to "different_exercise" rows, and only to them.
  constraint bout_scores_detected_exercise check (
    (not_scored_reason = 'different_exercise' and detected_exercise in ('E1', 'E2', 'E3', 'E4', 'E5'))
    or (not_scored_reason is distinct from 'different_exercise' and detected_exercise is null)
  )
);

comment on table public.bout_scores is
  'Exercise check + AI movement-quality estimate per bout of 5 repetitions (KIMORE scoring models): '
  'PO/CF/TS or not-scored reason (with the detected exercise for different_exercise). '
  'Written only by the robot for its own session; read only by linked therapists. Immutable.';

create index bout_scores_session_exercise_idx on public.bout_scores (session_exercise_id);

-- Immutable like the other AI outputs.
create trigger bout_scores_immutable
  before update or delete on public.bout_scores
  for each row
  execute function private.reject_ai_output_change();

alter table public.bout_scores enable row level security;

revoke all on table public.bout_scores from public, anon, authenticated, service_role;
grant select (
  id, session_exercise_id, set_number, bout_number, scored, po_score, cf_score, total_score,
  model_sha256, not_scored_reason, detected_exercise, created_at
) on table public.bout_scores to authenticated;
grant select, insert on table public.bout_scores to service_role;

-- Therapists of the patient (active relationship) only. No patient policy.
create policy bout_scores_select_linked_therapist
  on public.bout_scores
  for select
  to authenticated
  using (private.is_linked_therapist_for_session_exercise(session_exercise_id));

-- =============================================================================
-- kiosk_record_bout_score (service_role only; called by kiosk-session)
-- =============================================================================

create function public.kiosk_record_bout_score(
  p_caller_profile_id uuid,
  p_session_id        uuid,
  p_sequence_number   integer,
  p_set_number        integer,
  p_bout_number       integer,
  p_scored            boolean,
  p_po                numeric,
  p_cf                numeric,
  p_model_sha256      text,
  p_reason            text,
  p_detected_exercise text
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

  if p_scored then
    if p_po is null or p_po < 0 or p_po > 15 or p_cf is null or p_cf < 0 or p_cf > 35
       or p_model_sha256 is null or p_model_sha256 !~ '^[0-9a-f]{64}$'
       or p_reason is not null or p_detected_exercise is not null then
      return jsonb_build_object('ok', false, 'code', 'invalid_score');
    end if;
  elsif p_reason is null
     or p_reason not in ('too_short', 'too_long', 'not_visible', 'two_people', 'different_exercise', 'unavailable')
     or p_po is not null or p_cf is not null or p_model_sha256 is not null then
    return jsonb_build_object('ok', false, 'code', 'invalid_score');
  elsif p_reason = 'different_exercise' then
    if p_detected_exercise is null or p_detected_exercise not in ('E1', 'E2', 'E3', 'E4', 'E5')
       or p_detected_exercise = v_code then
      return jsonb_build_object('ok', false, 'code', 'invalid_score');
    end if;
  elsif p_detected_exercise is not null then
    return jsonb_build_object('ok', false, 'code', 'invalid_score');
  end if;

  insert into public.bout_scores
    (session_exercise_id, set_number, bout_number, scored, po_score, cf_score, model_sha256,
     not_scored_reason, detected_exercise)
  values
    (v_se, p_set_number, p_bout_number, p_scored,
     case when p_scored then round(p_po, 1) end, case when p_scored then round(p_cf, 1) end,
     case when p_scored then p_model_sha256 end, case when not p_scored then p_reason end,
     case when not p_scored and p_reason = 'different_exercise' then p_detected_exercise end)
  on conflict (session_exercise_id, set_number, bout_number) do nothing
  returning id into v_id;

  -- Retries are safe: the first result for a bout is kept.
  return jsonb_build_object('ok', true, 'already', v_id is null);
end;
$$;

revoke all on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, numeric, numeric, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, numeric, numeric, text, text, text)
  to service_role;
