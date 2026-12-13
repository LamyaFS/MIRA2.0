-- MIRA Phase 1C.2 — patients, therapists, therapist_patients
-- Rows in these tables are created only by trusted provisioning / Edge Functions.
-- Clients have read-only access, restricted by RLS. No client INSERT/UPDATE/DELETE.

-- =============================================================================
-- public.therapists
-- =============================================================================

create table public.therapists (
  id         uuid        primary key default gen_random_uuid(),
  profile_id uuid        not null unique
                         references public.profiles (id) on delete restrict,
  created_at timestamptz not null default now()
);

comment on table public.therapists is
  'Marks a profile (role = therapist) as a therapist. Created only by trusted admin provisioning.';

-- =============================================================================
-- public.patients
-- =============================================================================

create table public.patients (
  id                      uuid        primary key default gen_random_uuid(),
  profile_id              uuid        not null unique
                                      references public.profiles (id) on delete restrict,
  patient_code            text        not null unique,
  condition_type          text        not null,
  created_by_therapist_id uuid        not null
                                      references public.therapists (id) on delete restrict,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint patients_condition_type_check
    check (condition_type in ('lower_back_pain', 'stroke', 'parkinsons')),

  -- Opaque backend-generated code (e.g. P-7K4Q2M): uppercase letters, digits, hyphens.
  constraint patients_patient_code_format
    check (
      char_length(patient_code) between 1 and 32
      and patient_code ~ '^[A-Z0-9][A-Z0-9-]*$'
    )
);

comment on table public.patients is
  'Minimal patient record. Created only by the trusted therapist-led patient-creation flow.';
comment on column public.patients.patient_code is
  'Opaque backend-generated identifier. Must contain no personal or clinical information. Immutable.';
comment on column public.patients.condition_type is
  'Changed only through a trusted clinical operation. Never determines exercise assignment automatically.';
comment on column public.patients.created_by_therapist_id is
  'Therapist who created the account. Governs onboarding credential management only, not clinical access. Immutable.';

create index patients_created_by_therapist_id_idx
  on public.patients (created_by_therapist_id);

create trigger patients_set_updated_at
  before update on public.patients
  for each row
  execute function private.set_updated_at();

-- =============================================================================
-- public.therapist_patients
-- =============================================================================

create table public.therapist_patients (
  id            uuid        primary key default gen_random_uuid(),
  therapist_id  uuid        not null
                            references public.therapists (id) on delete restrict,
  patient_id    uuid        not null
                            references public.patients (id) on delete restrict,
  assigned_at   timestamptz not null default now(),
  unassigned_at timestamptz,
  is_active     boolean     not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  -- Active rows have no end time; ended rows always record one.
  constraint therapist_patients_active_state_check
    check (
      (is_active and unassigned_at is null)
      or (not is_active and unassigned_at is not null)
    ),

  constraint therapist_patients_unassigned_after_assigned
    check (unassigned_at is null or unassigned_at >= assigned_at)
);

comment on table public.therapist_patients is
  'Authorization source of truth for therapist access. Only active rows grant access; ended rows are kept as history.';

-- At most one ACTIVE relationship per therapist/patient pair; history rows allowed.
create unique index therapist_patients_one_active_pair_idx
  on public.therapist_patients (therapist_id, patient_id)
  where is_active;

-- Full-table lookups and FK checks (the partial index covers active rows only).
create index therapist_patients_therapist_id_idx
  on public.therapist_patients (therapist_id);

create index therapist_patients_patient_id_idx
  on public.therapist_patients (patient_id);

create trigger therapist_patients_set_updated_at
  before update on public.therapist_patients
  for each row
  execute function private.set_updated_at();

-- =============================================================================
-- Cross-table consistency triggers (SECURITY INVOKER, fixed search_path)
-- Only trusted roles can write these tables, so the invoker is always trusted.
-- =============================================================================

-- patients: profile must have role = 'patient'; identity columns are immutable.
create function private.enforce_patient_row()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_role text;
begin
  if tg_op = 'UPDATE' and (
       new.profile_id              is distinct from old.profile_id
    or new.patient_code            is distinct from old.patient_code
    or new.created_by_therapist_id is distinct from old.created_by_therapist_id
  ) then
    raise exception 'patients.profile_id, patient_code and created_by_therapist_id are immutable'
      using errcode = 'check_violation';
  end if;

  select p.role into v_role
  from public.profiles p
  where p.id = new.profile_id
  for share;

  if v_role is distinct from 'patient' then
    raise exception 'patients.profile_id must reference a profile with role = patient'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger patients_enforce_row
  before insert or update on public.patients
  for each row
  execute function private.enforce_patient_row();

-- therapists: profile must have role = 'therapist'; profile_id is immutable.
create function private.enforce_therapist_row()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_role text;
begin
  if tg_op = 'UPDATE' and new.profile_id is distinct from old.profile_id then
    raise exception 'therapists.profile_id is immutable'
      using errcode = 'check_violation';
  end if;

  select p.role into v_role
  from public.profiles p
  where p.id = new.profile_id
  for share;

  if v_role is distinct from 'therapist' then
    raise exception 'therapists.profile_id must reference a profile with role = therapist'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger therapists_enforce_row
  before insert or update on public.therapists
  for each row
  execute function private.enforce_therapist_row();

-- therapist_patients: pair and start time are immutable; ended rows are never
-- reactivated (re-assignment creates a new row).
create function private.enforce_therapist_patient_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.therapist_id is distinct from old.therapist_id
     or new.patient_id is distinct from old.patient_id
     or new.assigned_at is distinct from old.assigned_at then
    raise exception 'therapist_patients.therapist_id, patient_id and assigned_at are immutable'
      using errcode = 'check_violation';
  end if;

  if not old.is_active and new.is_active then
    raise exception 'ended therapist_patients relationships cannot be reactivated; create a new row'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger therapist_patients_enforce_update
  before update on public.therapist_patients
  for each row
  execute function private.enforce_therapist_patient_update();

-- profiles: a role cannot change once the profile is linked to a patients/therapists row.
create function private.prevent_linked_profile_role_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.role is distinct from old.role and (
       exists (select 1 from public.patients   where profile_id = old.id)
    or exists (select 1 from public.therapists where profile_id = old.id)
  ) then
    raise exception 'profiles.role cannot change while the profile is linked to a patients or therapists row'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create trigger profiles_prevent_linked_role_change
  before update of role on public.profiles
  for each row
  execute function private.prevent_linked_profile_role_change();

-- Trigger functions: no role needs EXECUTE.
revoke all on function private.enforce_patient_row() from public, anon, authenticated;
revoke all on function private.enforce_therapist_row() from public, anon, authenticated;
revoke all on function private.enforce_therapist_patient_update() from public, anon, authenticated;
revoke all on function private.prevent_linked_profile_role_change() from public, anon, authenticated;

-- =============================================================================
-- Privileges
-- =============================================================================

revoke all on table public.therapists         from public, anon, authenticated, service_role;
revoke all on table public.patients           from public, anon, authenticated, service_role;
revoke all on table public.therapist_patients from public, anon, authenticated, service_role;

-- Authenticated clients: read-only, rows restricted by RLS below.
grant select (id, profile_id, created_at)
  on table public.therapists to authenticated;

grant select (
  id,
  profile_id,
  patient_code,
  condition_type,
  created_by_therapist_id,
  created_at,
  updated_at
) on table public.patients to authenticated;

grant select (
  id,
  therapist_id,
  patient_id,
  assigned_at,
  unassigned_at,
  is_active,
  created_at,
  updated_at
) on table public.therapist_patients to authenticated;

-- Trusted backend (Edge Functions / provisioning). No DELETE: no hard deletes in the MVP.
grant select, insert, update on table public.therapists         to service_role;
grant select, insert, update on table public.patients           to service_role;
grant select, insert, update on table public.therapist_patients to service_role;

-- =============================================================================
-- Row Level Security
-- Policy dependency chain is one-directional (no recursion):
--   patients -> therapist_patients -> therapists
-- =============================================================================

alter table public.therapists         enable row level security;
alter table public.patients           enable row level security;
alter table public.therapist_patients enable row level security;

-- therapists: a therapist reads only their own row.
create policy therapists_select_own
  on public.therapists
  for select
  to authenticated
  using (profile_id = (select auth.uid()));

-- therapist_patients: a therapist reads only their own ACTIVE relationships.
create policy therapist_patients_select_own_active
  on public.therapist_patients
  for select
  to authenticated
  using (
    is_active
    and therapist_id in (
      select t.id
      from public.therapists t
      where t.profile_id = (select auth.uid())
    )
  );

-- patients: direct patient self-read is intentionally deferred. Phase 1C.6 will add
-- it only after is_patient_fully_onboarded() exists, so patients in the
-- temporary-password / incomplete-onboarding state cannot read clinical patient data.

-- patients: a therapist reads only patients with an ACTIVE relationship to them.
create policy patients_select_linked_therapist
  on public.patients
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.therapist_patients tp
      join public.therapists t on t.id = tp.therapist_id
      where tp.patient_id = patients.id
        and tp.is_active
        and t.profile_id = (select auth.uid())
    )
  );

-- No INSERT, UPDATE or DELETE policies for clients. No policies for anon.
