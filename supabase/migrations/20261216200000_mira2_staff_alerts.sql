-- MIRA2 — remote staff alerts.
--
-- When the robot's assistant raises the red-flag "please get a staff member" banner
-- (pain / dizziness / discomfort), the kiosk also records a staff_alerts row so the
-- therapist's phone shows it. Privacy: only a fixed kind is stored — never a transcript
-- or any free text.
--
--   * In a group session the alert is a group alert (no patient: the robot cannot tell
--     who spoke).
--   * The robot (kiosk-session Edge Function, service_role) inserts through
--     raise_staff_alert for ITS OWN device, and only for an active session / group
--     session bound to that device.
--   * The therapist of the patient (active link) or the owner of the group session
--     reads (RLS) and acknowledges (acknowledge_staff_alert / get_my_staff_alerts).
--   * The robot acknowledges its own alerts when staff press "Staff checked"
--     (acknowledge_staff_alert_robot).
--   * Patients have no access.

create table public.staff_alerts (
  id                 uuid primary key default gen_random_uuid(),
  device_id          uuid not null references public.devices (id) on delete cascade,
  patient_id         uuid references public.patients (id) on delete cascade,
  rehab_session_id   uuid references public.rehab_sessions (id) on delete set null,
  group_session_id   uuid references public.group_sessions (id) on delete set null,
  kind               text not null check (kind in ('pain', 'dizziness', 'discomfort', 'other')),
  created_at         timestamptz not null default now(),
  acknowledged_at    timestamptz,
  acknowledged_by    uuid references public.profiles (id) on delete set null,
  constraint staff_alerts_has_context check (patient_id is not null or group_session_id is not null),
  constraint staff_alerts_ack_pair check (acknowledged_by is null or acknowledged_at is not null)
);

comment on table public.staff_alerts is
  'Red-flag staff alerts raised by the robot assistant (fixed kind only, never a transcript). '
  'Read by the patient''s linked therapist or the group-session owner; patients have no access.';

create index staff_alerts_open_idx on public.staff_alerts (created_at desc) where acknowledged_at is null;
create index staff_alerts_patient_idx on public.staff_alerts (patient_id);
create index staff_alerts_group_idx on public.staff_alerts (group_session_id);

alter table public.staff_alerts enable row level security;
revoke all on table public.staff_alerts from public, anon, authenticated, service_role;
grant select on table public.staff_alerts to authenticated;
grant select on table public.staff_alerts to service_role;

create policy staff_alerts_select_therapist
  on public.staff_alerts for select to authenticated
  using ((patient_id is not null and private.is_linked_therapist_for_patient(patient_id))
         or (group_session_id is not null and private.is_own_group_session(group_session_id)));

-- -----------------------------------------------------------------------------
-- Robot: raise (service_role via kiosk-session)
-- -----------------------------------------------------------------------------
create function public.raise_staff_alert(
  p_caller_profile_id uuid,
  p_session_id        uuid,
  p_group_session_id  uuid,
  p_kind              text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device  uuid;
  v_code    text;
  v_patient uuid;
  v_group   uuid := p_group_session_id;
  v_id      uuid;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_kind is null or p_kind not in ('pain', 'dizziness', 'discomfort', 'other')
     or (p_session_id is null and p_group_session_id is null) then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  if p_session_id is not null then
    select rs.patient_id, rs.group_session_id into v_patient, v_group
    from public.rehab_sessions rs
    where rs.id = p_session_id and rs.device_id = v_device and rs.status = 'active';
    if not found or (p_group_session_id is not null and v_group is distinct from p_group_session_id) then
      return jsonb_build_object('ok', false, 'code', 'session_not_available');
    end if;
    -- In a group session the robot cannot tell which member spoke: a GROUP alert
    -- (no patient), seen by the group's therapist.
    if v_group is not null then
      v_patient := null;
    end if;
  end if;

  if v_group is not null and not exists (
       select 1 from public.group_sessions g
       where g.id = v_group and g.device_id = v_device and g.status not in ('completed', 'cancelled')) then
    return jsonb_build_object('ok', false, 'code', 'session_not_available');
  end if;

  insert into public.staff_alerts (device_id, patient_id, rehab_session_id, group_session_id, kind)
  values (v_device, v_patient, p_session_id, v_group, p_kind)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'alert_id', v_id);
end;
$$;

-- -----------------------------------------------------------------------------
-- Robot: acknowledge its own alert ("Staff checked" on the dashboard)
-- -----------------------------------------------------------------------------
create function public.acknowledge_staff_alert_robot(p_caller_profile_id uuid, p_alert_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device uuid;
  v_code   text;
begin
  select o_device, o_code into v_device, v_code from private.kiosk_device(p_caller_profile_id);
  if v_code is not null then
    return jsonb_build_object('ok', false, 'code', v_code);
  end if;
  if p_alert_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if not exists (select 1 from public.staff_alerts a where a.id = p_alert_id and a.device_id = v_device) then
    return jsonb_build_object('ok', false, 'code', 'alert_not_found');
  end if;
  update public.staff_alerts
  set acknowledged_at = now(), acknowledged_by = p_caller_profile_id
  where id = p_alert_id and acknowledged_at is null;
  return jsonb_build_object('ok', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Therapist: list open alerts (with names) and acknowledge
-- -----------------------------------------------------------------------------
create function public.get_my_staff_alerts()
returns table (alert_id uuid, kind text, created_at timestamptz, patient_id uuid, patient_name text,
               group_session_id uuid, group_name text, device_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.kind, a.created_at, a.patient_id, pr.full_name, a.group_session_id, g.name, d.name
  from public.staff_alerts a
  left join public.patients p on p.id = a.patient_id
  left join public.profiles pr on pr.id = p.profile_id
  left join public.group_sessions g on g.id = a.group_session_id
  left join public.devices d on d.id = a.device_id
  where a.acknowledged_at is null
    and ((a.patient_id is not null and private.is_linked_therapist_for_patient(a.patient_id))
         or (a.group_session_id is not null and private.is_own_group_session(a.group_session_id)))
  order by a.created_at desc
  limit 50;
$$;

create function public.acknowledge_staff_alert(p_alert_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_patient uuid;
  v_group   uuid;
begin
  select a.patient_id, a.group_session_id into v_patient, v_group
  from public.staff_alerts a where a.id = p_alert_id;
  if not found or not ((v_patient is not null and private.is_linked_therapist_for_patient(v_patient))
                       or (v_group is not null and private.is_own_group_session(v_group))) then
    return jsonb_build_object('ok', false, 'code', 'alert_not_found');
  end if;
  update public.staff_alerts
  set acknowledged_at = now(), acknowledged_by = (select auth.uid())
  where id = p_alert_id and acknowledged_at is null;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.raise_staff_alert(uuid, uuid, uuid, text)       from public, anon, authenticated, service_role;
revoke all on function public.acknowledge_staff_alert_robot(uuid, uuid)       from public, anon, authenticated, service_role;
revoke all on function public.get_my_staff_alerts()                           from public, anon, authenticated, service_role;
revoke all on function public.acknowledge_staff_alert(uuid)                   from public, anon, authenticated, service_role;
grant execute on function public.raise_staff_alert(uuid, uuid, uuid, text)    to service_role;
grant execute on function public.acknowledge_staff_alert_robot(uuid, uuid)    to service_role;
grant execute on function public.get_my_staff_alerts()                        to authenticated;
grant execute on function public.acknowledge_staff_alert(uuid)                to authenticated;
