-- MIRA — therapist "Remove Patient": end the CALLER's active relationship with a
-- patient. This is relationship removal, not account deletion.
--
-- Callable ONLY by service_role (the trusted remove-patient Edge Function), which
-- passes the authenticated caller's profile id. The client sends only a patient
-- id; the therapist is always derived from the caller.
--
-- Nothing is deleted. The relationship row is UPDATEd (is_active = false,
-- unassigned_at = now()); existing rules do the rest:
--   * therapist_patients_active_state_check  — inactive rows need unassigned_at
--   * therapist_patients_enforce_update      — ended rows can never be reactivated
--   * therapist_patients_deactivate_assignments (AFTER UPDATE trigger) —
--       deactivates only THIS therapist's active assignments for THIS patient;
--       other therapists' relationships and prescriptions are untouched.
-- Patient account, profile, Auth user, sessions, session exercises, scores,
-- feedback, notes and historical assignments are all preserved.
--
-- Open sessions: a patient with a pending or active rehab session cannot be
-- removed (returns open_session; the session is NOT cancelled automatically).
--
-- Locking: the patients row is locked first (same order as
-- start_patient_session / cancel_patient_session), so no session can be
-- started between the open-session check and the update. A concurrent new
-- prescription is serialized by the assignment trigger's FOR SHARE lock on the
-- relationship row. The patient row is only locked after the caller has been
-- shown to have (had) a relationship with that patient.
--
-- SECURITY DEFINER: needed for the private helper and the writes; the caller is
-- validated explicitly; fixed search_path; EXECUTE controlled with REVOKE/GRANT.

create function public.remove_patient_relationship(
  p_caller_profile_id uuid,
  p_patient_id        uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_therapist     uuid := private.caller_therapist_id(p_caller_profile_id);
  v_relationship  uuid;
  v_deactivated   integer;
begin
  if v_therapist is null then
    return jsonb_build_object('ok', false, 'code', 'not_therapist');
  end if;

  if p_patient_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  if not exists (
    select 1 from public.therapist_patients tp
    where tp.therapist_id = v_therapist and tp.patient_id = p_patient_id and tp.is_active
  ) then
    -- Idempotent: the caller's own relationship already ended -> no change.
    if exists (
      select 1 from public.therapist_patients tp
      where tp.therapist_id = v_therapist and tp.patient_id = p_patient_id and not tp.is_active
    ) then
      return jsonb_build_object('ok', true, 'removed', false, 'reason', 'already_removed');
    end if;
    -- Never linked to the caller: indistinguishable from an unknown patient.
    return jsonb_build_object('ok', false, 'code', 'not_linked');
  end if;

  -- Serialize with session start/cancel for this patient.
  perform 1 from public.patients pt where pt.id = p_patient_id for update;

  -- Re-check and lock the relationship row (a concurrent removal may have won).
  select tp.id into v_relationship
  from public.therapist_patients tp
  where tp.therapist_id = v_therapist and tp.patient_id = p_patient_id and tp.is_active
  for update;
  if v_relationship is null then
    return jsonb_build_object('ok', true, 'removed', false, 'reason', 'already_removed');
  end if;

  if exists (
    select 1 from public.rehab_sessions rs
    where rs.patient_id = p_patient_id and rs.status in ('pending', 'active')
  ) then
    return jsonb_build_object('ok', false, 'code', 'open_session');
  end if;

  select count(*) into v_deactivated
  from public.assignments a
  where a.therapist_id = v_therapist and a.patient_id = p_patient_id and a.is_active;

  -- The AFTER UPDATE trigger deactivates this therapist's active assignments.
  update public.therapist_patients
  set is_active = false, unassigned_at = now()
  where id = v_relationship;

  return jsonb_build_object('ok', true, 'removed', true, 'assignments_deactivated', v_deactivated);
end;
$$;

comment on function public.remove_patient_relationship(uuid, uuid) is
  'Trusted backend only (service_role). Ends the caller therapist''s active relationship with a patient '
  '(update, never delete); refuses while the patient has an open session; idempotent.';

revoke all on function public.remove_patient_relationship(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_patient_relationship(uuid, uuid) to service_role;
