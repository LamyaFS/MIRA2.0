-- MIRA Phase 2D.1 — patient cancellation of their own PENDING, unbound session.
--
-- Callable ONLY by service_role (the trusted cancel-session Edge Function), which
-- passes the authenticated caller's profile id. The client sends only a session
-- id. Existing rules stay in force: the session trigger allows pending ->
-- cancelled, freezes cancelled sessions, and the state check keeps completed_at
-- NULL. Nothing is deleted; session_exercises remain as historical snapshots.
-- A cancelled session no longer counts as open (the one-open-session index
-- covers only pending/active), so the patient can start a new session.
--
-- SECURITY DEFINER: needed for private.is_profile_fully_onboarded (auth.users)
-- and row locks; the caller is validated explicitly; fixed search_path.
-- EXECUTE is controlled explicitly with REVOKE/GRANT.

create function public.cancel_patient_session(
  p_caller_profile_id uuid,
  p_session_id        uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role       text;
  v_expires_at timestamptz;
  v_patient    uuid;
  v_status     text;
  v_device_id  uuid;
begin
  select p.role, p.temporary_password_expires_at into v_role, v_expires_at
  from public.profiles p where p.id = p_caller_profile_id;

  if v_role is distinct from 'patient' then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;

  if not private.is_profile_fully_onboarded(p_caller_profile_id) or v_expires_at is not null then
    return jsonb_build_object('ok', false, 'code', 'not_onboarded');
  end if;

  -- Lock the patient row first (same lock order as start_patient_session), so a
  -- cancel and a start for the same patient cannot interleave.
  select pt.id into v_patient
  from public.patients pt where pt.profile_id = p_caller_profile_id
  for update;
  if v_patient is null then
    return jsonb_build_object('ok', false, 'code', 'not_patient');
  end if;

  -- Lock the session row before checking its state (protects against future
  -- kiosk/device operations). Filtering by the caller's patient means a foreign
  -- session is never locked and is indistinguishable from an unknown one.
  select rs.status, rs.device_id into v_status, v_device_id
  from public.rehab_sessions rs
  where rs.id = p_session_id and rs.patient_id = v_patient
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'session_not_available');
  end if;

  -- Idempotent: repeating a cancellation is not an error and changes nothing.
  if v_status = 'cancelled' then
    return jsonb_build_object('ok', true, 'cancelled', false, 'session_id', p_session_id,
                              'status', 'cancelled', 'reason', 'already_cancelled');
  end if;

  -- Only pending and NOT device-bound. Active/completed sessions, and any session
  -- a device has claimed, can never be cancelled from the phone.
  if v_status <> 'pending' or v_device_id is not null then
    return jsonb_build_object('ok', false, 'code', 'session_not_cancellable');
  end if;

  update public.rehab_sessions set status = 'cancelled' where id = p_session_id;

  return jsonb_build_object('ok', true, 'cancelled', true, 'session_id', p_session_id,
                            'status', 'cancelled');
end;
$$;

comment on function public.cancel_patient_session(uuid, uuid) is
  'Trusted backend only (service_role). Cancels the caller''s own pending, unbound rehab session; idempotent; never deletes.';

revoke all on function public.cancel_patient_session(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.cancel_patient_session(uuid, uuid) to service_role;
