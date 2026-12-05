begin;

create or replace function public.move_lead_after_setting_refusal()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  target public.leads;
  destination uuid;
begin
  -- The contact action handles its own move. This trigger is for booked settings.
  if new.event_type is distinct from 'setting_call' or new.call_type is distinct from 'outbound'
    or nullif(new.details->>'task_id', '') is null
    or new.event_key is distinct from ('appointment:' || (new.details->>'task_id') || ':outcome')
    or coalesce(new.details ? 'setter_id', false) then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.outcome is not distinct from new.outcome then return new; end if;

  select l.* into target from public.leads l
    join public.stages s on s.id=l.stage_id and s.pipeline_id=l.pipeline_id and s.client_id=l.client_id
  where l.id=new.lead_id and l.client_id=new.client_id and l.pipeline_id=new.pipeline_id
    and upper(trim(s.name)) not in ('CLOSED', 'LOST', 'NON IN TARGET')
  for no key update of l;
  if not found then return new; end if;

  -- Correcting an old setting must not close a lead who has since progressed.
  if exists (
    select 1 from public.lead_activities a
    where a.lead_id=target.id and a.client_id=target.client_id and a.pipeline_id=target.pipeline_id
      and a.event_type in ('setting_call', 'discovery_call', 'demo_call')
      and (coalesce(a.occurred_at,a.created_at), a.created_at, a.id) >
          (coalesce(new.occurred_at,new.created_at), new.created_at, new.id)
  ) then return new; end if;

  select s.id into destination from public.stages s
  where s.client_id=target.client_id and s.pipeline_id=target.pipeline_id and upper(trim(s.name))='LOST'
  order by s.position,s.id limit 1;
  if not found then return new; end if;

  update public.leads l set stage_id=destination,
    position=least(0,coalesce((select min(other.position) from public.leads other
      where other.client_id=target.client_id and other.pipeline_id=target.pipeline_id and other.stage_id=destination),0))-1,
    lost_reason='Non interessato più', next_action_date=null
  where l.id=target.id;
  return new;
end;
$$;

revoke all on function public.move_lead_after_setting_refusal() from public, anon, authenticated;
drop trigger if exists move_lead_after_setting_refusal on public.lead_activities;
create trigger move_lead_after_setting_refusal after insert or update of outcome on public.lead_activities
  for each row when (new.outcome='not_interested') execute function public.move_lead_after_setting_refusal();

commit;
