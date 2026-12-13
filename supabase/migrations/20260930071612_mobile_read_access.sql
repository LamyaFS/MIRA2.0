-- MIRA Phase 1C.6 — mobile read access (patient + therapist)
-- * Onboarding helper and onboarding-gated patient read policies.
-- * Therapist read policies for rehab sessions and session exercises.
-- * Narrow RPCs for patient-visible therapist identity and the therapist
--   Patients screen.
-- Read-only: no client write access is added. Onboarding state is only READ here.
-- Kiosk/device client access is intentionally deferred to the robot/kiosk phase.
-- EXECUTE on every function below is controlled explicitly with REVOKE/GRANT.

-- =============================================================================
-- Private helpers (used by RLS policies; evaluated as the caller)
-- =============================================================================

-- True only when the CURRENT user is a patient who has verified their email,
-- replaced the temporary password, and completed profile onboarding.
-- SECURITY DEFINER is required to read auth.users.email_confirmed_at (the source
-- of truth). Scoped to auth.uid(); takes no input; returns only a boolean.
create function private.is_patient_fully_onboarded()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles p
    join auth.users u on u.id = p.id
    where p.id = (select auth.uid())
      and p.role = 'patient'
      and p.must_change_password = false
      and p.profile_completed_at is not null
      and u.email_confirmed_at is not null
  );
$$;

-- The CURRENT user's patients.id (NULL if the caller is not a patient).
-- SECURITY DEFINER avoids nested RLS on public.patients inside other policies.
-- Always combined with is_patient_fully_onboarded() in policies. Takes no input;
-- returns only the caller's own identifier.
create function private.current_patient_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select pt.id
  from public.patients pt
  where pt.profile_id = (select auth.uid());
$$;

-- Policies call these as the caller, so authenticated needs EXECUTE.
-- The private schema is not exposed through the Data API (not callable as RPC).
revoke all on function private.is_patient_fully_onboarded() from public, anon;
revoke all on function private.current_patient_id()         from public, anon;
grant execute on function private.is_patient_fully_onboarded() to authenticated;
grant execute on function private.current_patient_id()         to authenticated;

-- =============================================================================
-- Patient read policies (all gated by full onboarding; SELECT only)
-- =============================================================================

create policy patients_select_own_onboarded
  on public.patients
  for select
  to authenticated
  using (
    profile_id = (select auth.uid())
    and (select private.is_patient_fully_onboarded())
  );

-- Current active prescriptions only; inactive history is not shown to patients.
create policy assignments_select_own_active_onboarded
  on public.assignments
  for select
  to authenticated
  using (
    is_active
    and patient_id = (select private.current_patient_id())
    and (select private.is_patient_fully_onboarded())
  );

-- All of the patient's own sessions (pending, active, completed, cancelled).
create policy rehab_sessions_select_own_onboarded
  on public.rehab_sessions
  for select
  to authenticated
  using (
    patient_id = (select private.current_patient_id())
    and (select private.is_patient_fully_onboarded())
  );

create policy session_exercises_select_own_onboarded
  on public.session_exercises
  for select
  to authenticated
  using (
    (select private.is_patient_fully_onboarded())
    and exists (
      select 1
      from public.rehab_sessions rs
      where rs.id = session_exercises.rehab_session_id
        and rs.patient_id = (select private.current_patient_id())
    )
  );

create policy scores_select_own_onboarded
  on public.scores
  for select
  to authenticated
  using (
    (select private.is_patient_fully_onboarded())
    and exists (
      select 1
      from public.session_exercises se
      join public.rehab_sessions rs on rs.id = se.rehab_session_id
      where se.id = scores.session_exercise_id
        and rs.patient_id = (select private.current_patient_id())
    )
  );

create policy feedback_select_own_onboarded
  on public.feedback
  for select
  to authenticated
  using (
    (select private.is_patient_fully_onboarded())
    and exists (
      select 1
      from public.session_exercises se
      join public.rehab_sessions rs on rs.id = se.rehab_session_id
      where se.id = feedback.session_exercise_id
        and rs.patient_id = (select private.current_patient_id())
    )
  );

-- therapist_notes: intentionally NO patient policy. Patients never read notes.

-- =============================================================================
-- Therapist read policies (active relationship only; SELECT only)
-- scores / feedback therapist policies from Phase 1C.5 are already correct and
-- are left unchanged.
-- =============================================================================

create policy rehab_sessions_select_linked_therapist
  on public.rehab_sessions
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.therapist_patients tp
      join public.therapists t on t.id = tp.therapist_id
      where tp.patient_id = rehab_sessions.patient_id
        and tp.is_active
        and t.profile_id = (select auth.uid())
    )
  );

create policy session_exercises_select_linked_therapist
  on public.session_exercises
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.rehab_sessions rs
      join public.therapist_patients tp on tp.patient_id = rs.patient_id and tp.is_active
      join public.therapists t          on t.id = tp.therapist_id
      where rs.id = session_exercises.rehab_session_id
        and t.profile_id = (select auth.uid())
    )
  );

-- Kiosk/device: no client policies on devices, rehab_sessions or
-- session_exercises for kiosks. Intentionally deferred to the robot/kiosk phase.

-- =============================================================================
-- RPC: patient-visible therapist identity
-- A fully onboarded patient sees only their CURRENTLY active therapist(s):
-- therapist id and display name. Identity always comes from auth.uid().
-- SECURITY DEFINER is required: patients have no SELECT on therapists,
-- therapist_patients or other users' profiles.
-- =============================================================================

create function public.get_my_active_therapists()
returns table (therapist_id uuid, full_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select t.id, pr.full_name
  from public.patients pt
  join public.therapist_patients tp on tp.patient_id = pt.id and tp.is_active
  join public.therapists t          on t.id = tp.therapist_id
  join public.profiles pr           on pr.id = t.profile_id
  where pt.profile_id = (select auth.uid())
    and private.is_patient_fully_onboarded()
  order by pr.full_name;
$$;

comment on function public.get_my_active_therapists() is
  'Fully onboarded patient only: returns id and full name of currently active therapists. No input; caller from auth.uid().';

-- =============================================================================
-- RPC: therapist Patients screen
-- A therapist sees only patients with an ACTIVE relationship to them: minimal
-- fields for the mobile app. Identity always comes from auth.uid().
-- SECURITY DEFINER is required: therapists have no SELECT on patients' profiles.
-- =============================================================================

create function public.get_my_active_patients()
returns table (patient_id uuid, patient_code text, full_name text, condition_type text)
language sql
stable
security definer
set search_path = ''
as $$
  select pt.id, pt.patient_code, pr.full_name, pt.condition_type
  from public.therapists t
  join public.therapist_patients tp on tp.therapist_id = t.id and tp.is_active
  join public.patients pt           on pt.id = tp.patient_id
  join public.profiles pr           on pr.id = pt.profile_id
  where t.profile_id = (select auth.uid())
  order by pr.full_name;
$$;

comment on function public.get_my_active_patients() is
  'Therapist only: returns minimal fields of patients with an active relationship to the caller. No input; caller from auth.uid().';

-- Client-callable RPCs: authenticated only. Supabase grants EXECUTE on new
-- public functions to anon/authenticated/service_role by default, so revoke first.
revoke all on function public.get_my_active_therapists() from public, anon, authenticated, service_role;
revoke all on function public.get_my_active_patients()   from public, anon, authenticated, service_role;
grant execute on function public.get_my_active_therapists() to authenticated;
grant execute on function public.get_my_active_patients()   to authenticated;
