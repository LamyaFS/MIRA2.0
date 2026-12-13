-- MIRA — bout scores from either scoring model (docs/scoring.md).
--
-- * KIMORE models (PO 0-15 + CF 0-35, TS = PO + CF): the original shape.
-- * MIRA15 (Sara's ensemble): a total score only (TS 0-50), PO and CF empty.
-- * Either can be a LOW-CONFIDENCE estimate (for example the body was only
--   partly visible); the therapist app shows a "low confidence" tag.
--
-- Changes to public.bout_scores (20261120120000_bout_scores is already on the
-- hosted project and is not edited):
-- * total_score becomes a stored column (it was generated as PO + CF); existing
--   values are kept. For KIMORE rows the database still computes it.
-- * model_kind ('kimore' | 'mira15', scored rows only) and low_confidence.
-- * One constraint: a scored row is KIMORE (PO + CF + TS = PO + CF) or MIRA15
--   (TS only); a not-scored row has no score at all.
-- * New public.kiosk_record_bout_score signature with the model, TS and the
--   low-confidence flag. The old signature stays as a KIMORE wrapper, so the
--   deployed kiosk-session keeps working until the new one is deployed.
-- Reading stays therapist-only (RLS unchanged); rows stay immutable.
-- =============================================================================

alter table public.bout_scores
  add column model_kind     text,
  add column low_confidence boolean not null default false;

-- TS is no longer derived from PO + CF (MIRA15 has no PO/CF). Keeps the values.
alter table public.bout_scores alter column total_score drop expression;

-- One-off backfill: every scored row so far came from the KIMORE models.
-- (Rows are immutable; the trigger is disabled for this statement only.)
alter table public.bout_scores disable trigger bout_scores_immutable;
update public.bout_scores set model_kind = 'kimore' where scored;
alter table public.bout_scores enable trigger bout_scores_immutable;

-- Null-safe: a CHECK that evaluates to NULL would pass, so the whole
-- expression is wrapped in coalesce(..., false).
alter table public.bout_scores drop constraint bout_scores_scored_or_reason;
alter table public.bout_scores add constraint bout_scores_scored_or_reason check (coalesce(
  (scored
    and model_sha256 ~ '^[0-9a-f]{64}$'
    and total_score between 0 and 50
    and not_scored_reason is null
    and detected_exercise is null
    and (
      (model_kind = 'kimore'
        and po_score between 0 and 15
        and cf_score between 0 and 35
        and total_score = po_score + cf_score)
      or
      (model_kind = 'mira15' and po_score is null and cf_score is null)
    ))
  or
  (not scored
    and po_score is null and cf_score is null and total_score is null and model_sha256 is null
    and model_kind is null and not low_confidence
    and not_scored_reason in ('too_short', 'too_long', 'not_visible', 'two_people', 'different_exercise', 'unavailable')),
  false));

comment on table public.bout_scores is
  'Exercise check + AI movement-quality estimate per bout of 5 repetitions: KIMORE models (PO/CF/TS) or '
  'MIRA15 (TS only), optionally low confidence; or a not-scored reason (with the detected exercise for '
  'different_exercise). Written only by the robot for its own session; read only by linked therapists. Immutable.';
comment on column public.bout_scores.model_kind is 'Scoring model of a scored bout: kimore (PO + CF) or mira15 (TS only).';
comment on column public.bout_scores.low_confidence is 'A rough estimate (for example the body was only partly visible).';

-- Therapists read the new columns too (column-level grants, RLS unchanged).
grant select (model_kind, low_confidence) on table public.bout_scores to authenticated;

-- =============================================================================
-- kiosk_record_bout_score, new signature (service_role only; kiosk-session)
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
  v_total     numeric;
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

  insert into public.bout_scores
    (session_exercise_id, set_number, bout_number, scored, model_kind, po_score, cf_score, total_score,
     low_confidence, model_sha256, not_scored_reason, detected_exercise)
  values
    (v_se, p_set_number, p_bout_number, p_scored,
     case when p_scored then p_model_kind end,
     case when p_scored and p_model_kind = 'kimore' then round(p_po, 1) end,
     case when p_scored and p_model_kind = 'kimore' then round(p_cf, 1) end,
     v_total,
     p_scored and p_low_confidence,
     case when p_scored then p_model_sha256 end,
     case when not p_scored then p_reason end,
     case when not p_scored and p_reason = 'different_exercise' then p_detected_exercise end)
  on conflict (session_exercise_id, set_number, bout_number) do nothing
  returning id into v_id;

  -- Retries are safe: the first result for a bout is kept.
  return jsonb_build_object('ok', true, 'already', v_id is null);
end;
$$;

revoke all on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, text, numeric, numeric, numeric, boolean, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.kiosk_record_bout_score(uuid, uuid, integer, integer, integer, boolean, text, numeric, numeric, numeric, boolean, text, text, text)
  to service_role;

-- =============================================================================
-- The old signature (deployed kiosk-session v5): KIMORE PO/CF only, now a
-- wrapper around the new one. Dropped in a later clean-up migration.
-- =============================================================================

create or replace function public.kiosk_record_bout_score(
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
language sql
security definer
set search_path = ''
as $$
  select public.kiosk_record_bout_score(
    p_caller_profile_id, p_session_id, p_sequence_number, p_set_number, p_bout_number, p_scored,
    case when p_scored then 'kimore' end, p_po, p_cf, null::numeric, false,
    p_model_sha256, p_reason, p_detected_exercise);
$$;
