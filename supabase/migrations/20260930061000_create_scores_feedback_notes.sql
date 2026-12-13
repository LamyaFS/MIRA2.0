-- MIRA Phase 1C.5 — scores, feedback, therapist_notes
-- * scores / feedback: AI output, written only by the future trusted scoring Edge
--   Function (service_role). Immutable once written. Therapists read them only for
--   actively linked patients; patient reads are deferred to Phase 1C.6.
-- * therapist_notes: private clinician notes. Therapists read/write only while
--   actively linked to the patient. Patients and kiosks have no access.
--
-- Scoring orchestration is NOT implemented in SQL. The future trusted scoring
-- Edge Function performs atomically (one transaction):
--   1. validate active device / rehab session / session exercise
--   2. insert score
--   3. insert AI feedback
--   4. update session_exercise status to 'completed'
--   5. set session_exercise completed_at
--
-- EXECUTE on every function below is controlled explicitly with REVOKE/GRANT.

-- =============================================================================
-- public.scores
-- =============================================================================

create table public.scores (
  id                  uuid        primary key default gen_random_uuid(),
  session_exercise_id uuid        not null unique
                                  references public.session_exercises (id) on delete restrict,
  po_score            numeric     not null,
  cf_score            numeric     not null,
  total_score         numeric     not null,
  model_version       text        not null,
  created_at          timestamptz not null default now(),

  -- KIMORE-based ranges. numeric allows decimal model outputs.
  constraint scores_po_score_range    check (po_score    between 3  and 15),
  constraint scores_cf_score_range    check (cf_score    between 7  and 35),
  constraint scores_total_score_range check (total_score between 10 and 50),
  constraint scores_total_is_sum      check (total_score = po_score + cf_score),
  constraint scores_model_version_not_blank check (model_version ~ '[^[:space:]]')
);

comment on table public.scores is
  'AI-generated quality score for one performed exercise (one per session exercise). '
  'Written only via the trusted scoring path; immutable.';

-- =============================================================================
-- public.feedback
-- =============================================================================

create table public.feedback (
  id                  uuid        primary key default gen_random_uuid(),
  session_exercise_id uuid        not null
                                  references public.session_exercises (id) on delete restrict,
  source              text        not null,
  severity            text        not null,
  message             text        not null,
  created_at          timestamptz not null default now(),

  constraint feedback_source_check   check (source in ('ai')),
  constraint feedback_severity_check check (severity in ('positive', 'info', 'warning')),
  constraint feedback_message_not_blank check (message ~ '[^[:space:]]')
);

comment on table public.feedback is
  'Automated AI movement observations. NOT a clinician statement, diagnosis or clinical judgement. Immutable.';
comment on column public.feedback.severity is
  'Tone of the observation only; unrelated to disease severity.';

create index feedback_session_exercise_id_idx
  on public.feedback (session_exercise_id);

-- =============================================================================
-- public.therapist_notes
-- =============================================================================

create table public.therapist_notes (
  id           uuid        primary key default gen_random_uuid(),
  patient_id   uuid        not null
                           references public.patients (id) on delete restrict,
  therapist_id uuid        not null
                           references public.therapists (id) on delete restrict,
  session_id   uuid
                           references public.rehab_sessions (id) on delete restrict,
  note         text        not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  constraint therapist_notes_note_not_blank check (note ~ '[^[:space:]]')
);

comment on table public.therapist_notes is
  'Private clinician notes. Never visible to patients or kiosks. Readable only by therapists '
  'currently in an active relationship with the patient; stored separately from AI feedback.';

create index therapist_notes_patient_id_idx
  on public.therapist_notes (patient_id);

create index therapist_notes_therapist_id_idx
  on public.therapist_notes (therapist_id);

create index therapist_notes_session_id_idx
  on public.therapist_notes (session_id);

create trigger therapist_notes_set_updated_at
  before update on public.therapist_notes
  for each row
  execute function private.set_updated_at();

-- =============================================================================
-- Integrity triggers
-- =============================================================================

-- scores / feedback: AI output is append-only (no UPDATE, no DELETE for anyone).
create function private.reject_ai_output_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% rows are immutable and cannot be updated or deleted', tg_table_name
    using errcode = 'check_violation';
end;
$$;

create trigger scores_immutable
  before update or delete on public.scores
  for each row
  execute function private.reject_ai_output_change();

create trigger feedback_immutable
  before update or delete on public.feedback
  for each row
  execute function private.reject_ai_output_change();

-- scores: insert only for an active session exercise in an active rehab session
-- bound to an active device. SECURITY INVOKER: only service_role can insert.
-- FOR SHARE serializes with concurrent status changes and device deactivation.
create function private.enforce_score_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_session_id uuid;
  v_device_id  uuid;
begin
  select se.rehab_session_id into v_session_id
  from public.session_exercises se
  where se.id = new.session_exercise_id
    and se.status = 'active'
  for share;

  if not found then
    raise exception 'a score requires an active session exercise'
      using errcode = 'check_violation';
  end if;

  select rs.device_id into v_device_id
  from public.rehab_sessions rs
  where rs.id = v_session_id
    and rs.status = 'active'
  for share;

  if not found or v_device_id is null then
    raise exception 'a score requires an active rehab session bound to a device'
      using errcode = 'check_violation';
  end if;

  perform 1 from public.devices d where d.id = v_device_id and d.is_active for share;
  if not found then
    raise exception 'a score requires an active device'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger scores_enforce_insert
  before insert on public.scores
  for each row
  execute function private.enforce_score_insert();

-- feedback: insert only for an active session exercise in an active rehab session.
-- SECURITY INVOKER: only service_role can insert.
create function private.enforce_feedback_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform 1
  from public.session_exercises se
  join public.rehab_sessions rs on rs.id = se.rehab_session_id
  where se.id = new.session_exercise_id
    and se.status = 'active'
    and rs.status = 'active'
  for share;

  if not found then
    raise exception 'AI feedback requires an active session exercise in an active rehab session'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger feedback_enforce_insert
  before insert on public.feedback
  for each row
  execute function private.enforce_feedback_insert();

-- therapist_notes: active relationship required on insert and update; a linked
-- session must belong to the same patient; author, patient and session immutable.
-- SECURITY DEFINER is required: therapists (the invoker) have no read access to
-- rehab_sessions, so the same-patient session check must bypass RLS. The function
-- checks only NEW/OLD values, uses a fixed search_path, and is not client-callable.
create function private.enforce_therapist_note()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (
       new.id           is distinct from old.id
    or new.patient_id   is distinct from old.patient_id
    or new.therapist_id is distinct from old.therapist_id
    or new.session_id   is distinct from old.session_id
    or new.created_at   is distinct from old.created_at
  ) then
    raise exception 'therapist_notes.patient_id, therapist_id, session_id and created_at are immutable'
      using errcode = 'check_violation';
  end if;

  perform 1
  from public.therapist_patients tp
  where tp.therapist_id = new.therapist_id
    and tp.patient_id   = new.patient_id
    and tp.is_active
  for share;

  if not found then
    raise exception 'therapist notes require an active therapist_patients relationship'
      using errcode = 'check_violation';
  end if;

  if tg_op = 'INSERT' and new.session_id is not null then
    perform 1
    from public.rehab_sessions rs
    where rs.id = new.session_id
      and rs.patient_id = new.patient_id;

    if not found then
      raise exception 'therapist note session must belong to the same patient'
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

create trigger therapist_notes_enforce
  before insert or update on public.therapist_notes
  for each row
  execute function private.enforce_therapist_note();

-- Trigger functions: no role needs EXECUTE.
revoke all on function private.reject_ai_output_change()   from public, anon, authenticated;
revoke all on function private.enforce_score_insert()      from public, anon, authenticated;
revoke all on function private.enforce_feedback_insert()   from public, anon, authenticated;
revoke all on function private.enforce_therapist_note()    from public, anon, authenticated;

-- =============================================================================
-- RLS helper: therapist access to a session exercise
-- SECURITY DEFINER is required because therapists have no read access to
-- session_exercises / rehab_sessions yet. It answers one question for the
-- CURRENT user only (auth.uid()) and returns a boolean: is the caller a
-- therapist with an ACTIVE relationship to the patient of this session exercise?
-- The private schema is not exposed through the Data API, so this is not an RPC.
-- =============================================================================

create function private.is_linked_therapist_for_session_exercise(p_session_exercise_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.session_exercises se
    join public.rehab_sessions rs     on rs.id = se.rehab_session_id
    join public.therapist_patients tp on tp.patient_id = rs.patient_id and tp.is_active
    join public.therapists t          on t.id = tp.therapist_id
    where se.id = p_session_exercise_id
      and t.profile_id = (select auth.uid())
  );
$$;

revoke all on function private.is_linked_therapist_for_session_exercise(uuid) from public, anon;
grant execute on function private.is_linked_therapist_for_session_exercise(uuid) to authenticated;

-- RLS policies evaluate this helper as the caller, so authenticated needs USAGE on
-- the (non-API-exposed) private schema. Every other private function has EXECUTE
-- explicitly revoked; every future private function must do the same.
grant usage on schema private to authenticated;

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on table public.scores          from public, anon, authenticated, service_role;
revoke all on table public.feedback        from public, anon, authenticated, service_role;
revoke all on table public.therapist_notes from public, anon, authenticated, service_role;

-- Authenticated: read-only AI output (rows restricted by RLS).
grant select (
  id, session_exercise_id, po_score, cf_score, total_score, model_version, created_at
) on table public.scores to authenticated;

grant select (
  id, session_exercise_id, source, severity, message, created_at
) on table public.feedback to authenticated;

-- Authenticated: therapist notes (rows restricted by RLS). Only the note text is
-- updatable; author, patient and session can never be changed by a client.
grant select (
  id, patient_id, therapist_id, session_id, note, created_at, updated_at
) on table public.therapist_notes to authenticated;
grant insert (patient_id, therapist_id, session_id, note)
  on table public.therapist_notes to authenticated;
grant update (note)
  on table public.therapist_notes to authenticated;

-- Trusted backend. AI output is append-only; no DELETE anywhere.
grant select, insert         on table public.scores          to service_role;
grant select, insert         on table public.feedback        to service_role;
grant select, insert, update on table public.therapist_notes to service_role;

-- =============================================================================
-- Row Level Security
-- Dependency chains (no recursion):
--   therapist_notes -> therapist_patients -> therapists
--   scores / feedback -> SECURITY DEFINER helper (bypasses RLS internally)
-- Patient reads of scores/feedback: deferred to Phase 1C.6 (onboarding-gated).
-- Kiosks: no read policies. Patients: never any therapist_notes access.
-- =============================================================================

alter table public.scores          enable row level security;
alter table public.feedback        enable row level security;
alter table public.therapist_notes enable row level security;

-- scores: therapist reads only for actively linked patients.
create policy scores_select_linked_therapist
  on public.scores
  for select
  to authenticated
  using (private.is_linked_therapist_for_session_exercise(session_exercise_id));

-- feedback: therapist reads only for actively linked patients.
create policy feedback_select_linked_therapist
  on public.feedback
  for select
  to authenticated
  using (private.is_linked_therapist_for_session_exercise(session_exercise_id));

-- therapist_notes: read only while CURRENTLY actively linked to the patient
-- (authors lose access after unassignment).
create policy therapist_notes_select_linked_therapist
  on public.therapist_notes
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.therapist_patients tp
      join public.therapists t on t.id = tp.therapist_id
      where tp.patient_id = therapist_notes.patient_id
        and tp.is_active
        and t.profile_id = (select auth.uid())
    )
  );

-- therapist_notes: insert only as themselves, for an actively linked patient.
create policy therapist_notes_insert_own_linked
  on public.therapist_notes
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.therapist_patients tp
      join public.therapists t on t.id = tp.therapist_id
      where tp.therapist_id = therapist_notes.therapist_id
        and tp.patient_id   = therapist_notes.patient_id
        and tp.is_active
        and t.profile_id = (select auth.uid())
    )
  );

-- therapist_notes: update only own notes, only while still actively linked.
create policy therapist_notes_update_own_linked
  on public.therapist_notes
  for update
  to authenticated
  using (
    exists (
      select 1
      from public.therapist_patients tp
      join public.therapists t on t.id = tp.therapist_id
      where tp.therapist_id = therapist_notes.therapist_id
        and tp.patient_id   = therapist_notes.patient_id
        and tp.is_active
        and t.profile_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.therapist_patients tp
      join public.therapists t on t.id = tp.therapist_id
      where tp.therapist_id = therapist_notes.therapist_id
        and tp.patient_id   = therapist_notes.patient_id
        and tp.is_active
        and t.profile_id = (select auth.uid())
    )
  );

-- No DELETE policies. No policies for anon.
