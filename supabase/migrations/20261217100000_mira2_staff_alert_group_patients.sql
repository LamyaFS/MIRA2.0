-- MIRA2 — staff alerts name the patients of a group.
--
-- In a group session the robot cannot tell which patient spoke (one microphone), so
-- a group alert is still recorded for the group, never guessed onto one patient.
-- To identify who may need help, get_my_staff_alerts now also returns the group's
-- patients with their slot letters (members not marked absent), so the therapist's
-- phone shows e.g. "A: Test Patient One, B: Test Patient Two".
--
-- Same access as before: only the group's owner sees group alerts (RLS-equivalent
-- check inside the security-definer function); patients get nothing.
-- The return type changes, so the function is dropped and re-created.

drop function public.get_my_staff_alerts();

create function public.get_my_staff_alerts()
returns table (alert_id uuid, kind text, created_at timestamptz, patient_id uuid, patient_name text,
               group_session_id uuid, group_name text, device_name text, group_patients jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.kind, a.created_at, a.patient_id, pr.full_name, a.group_session_id, g.name, d.name,
         case when a.group_session_id is null then null else coalesce((
           select jsonb_agg(jsonb_build_object('slot', m.slot, 'name', mp.full_name)
                            order by m.slot nulls last, m.position nulls last, mp.full_name)
           from public.group_session_members m
           join public.patients pt on pt.id = m.patient_id
           join public.profiles mp on mp.id = pt.profile_id
           where m.group_session_id = a.group_session_id and m.status <> 'absent'
         ), '[]'::jsonb) end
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

revoke all on function public.get_my_staff_alerts() from public, anon, authenticated, service_role;
grant execute on function public.get_my_staff_alerts() to authenticated;
