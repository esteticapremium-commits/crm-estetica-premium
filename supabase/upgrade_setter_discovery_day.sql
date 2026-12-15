begin;
-- Only the calendar function may read the occupied intervals. The browser receives free times only.
create or replace function public.setter_discovery_day(
  p_setter uuid, p_lead uuid, p_day date, p_lease uuid default null
) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  owner_uid uuid;
  owner_name text;
  tenant uuid;
  opens timestamptz := (p_day + time '08:00') at time zone 'Europe/Rome';
  closes timestamptz := (p_day + time '20:00') at time zone 'Europe/Rome';
begin
  select a.seller_id,lower(trim(o.full_name)),a.client_id into owner_uid,owner_name,tenant
  from public.setter_assignments a
    join public.profiles s on s.id=a.setter_id and s.client_id=a.client_id and s.role='setter'
    join public.profiles o on o.id=a.seller_id
    join public.setting_pipeline_picks p on p.lead_id=a.lead_id and p.client_id=a.client_id and p.owner_id=a.seller_id
    join public.leads l on l.id=a.lead_id and l.client_id=a.client_id
  where a.lead_id=p_lead and a.setter_id=p_setter and a.state in ('new','follow_up')
    and a.discovery_task_id is null and a.seller_id=public.setter_commercial_owner(a.client_id)
    and l.pipeline_id<>'c5038ac8-5431-47a2-920b-9271dd06593e';
  if not found then raise exception 'Lead non disponibile per la prenotazione'; end if;
  if p_day is null or p_day < (now() at time zone 'Europe/Rome')::date then
    raise exception 'Scegli oggi o una data futura';
  end if;
  return jsonb_build_object('owner_id',owner_uid,'opens',opens,'closes',closes,
    'busy',coalesce((
      select jsonb_agg(jsonb_build_object('start',b.lo,'end',b.hi)) from (
        select t.due_at lo,t.due_at+make_interval(mins=>coalesce(nullif(t.duration_minutes,0),
          case t.appointment_type when 'setting' then 15 when 'discovery' then 30 else 60 end)) hi
        from public.sales_tasks t
        where t.client_id=tenant and t.completed_at is null and t.due_at<closes
          and coalesce(t.appointment_status::text,'') not in ('held','cancelled','no_show')
          and (t.appointment_type is not null or t.confirmation_for is not null)
          and (t.setter_id is not null or lower(coalesce(nullif(trim(t.appointment_host),''),trim(t.assigned_to)))
            in (owner_name,'ettore','ettore androsoni','ettoreandrosoni@estetica-premium.it'))
        union all
        select r.starts_at,r.starts_at+interval '30 minutes'
        from public.setter_calendar_reservations r
        where not r.finished and r.lease_until>now() and r.starts_at<closes and r.id is distinct from p_lease
      ) b where b.hi>opens
    ),'[]'::jsonb));
end;
$$;
revoke all on function public.setter_discovery_day(uuid,uuid,date,uuid) from public,anon,authenticated;
grant execute on function public.setter_discovery_day(uuid,uuid,date,uuid) to service_role;
notify pgrst,'reload schema';
commit;
