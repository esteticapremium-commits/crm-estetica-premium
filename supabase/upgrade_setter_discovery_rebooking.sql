begin;
set local lock_timeout='3s';

-- Only the current, assigned discovery can be retried. Called by definer RPCs.
create or replace function public.setter_can_rebook(p_operator uuid,p_contact uuid)
returns boolean language sql stable set search_path=pg_catalog,public,pg_temp as $$
  select exists(
    select 1 from public.setter_assignments a
    join public.setting_pipeline_picks p on p.lead_id=a.lead_id and p.client_id=a.client_id and p.owner_id=a.seller_id
    join public.leads l on l.id=a.lead_id and l.client_id=a.client_id
    join public.stages s on s.id=l.stage_id and s.pipeline_id=l.pipeline_id
    join public.sales_tasks t on t.id=a.discovery_task_id and t.client_id=a.client_id and t.lead_id=a.lead_id and t.setter_id=a.setter_id
    where a.setter_id=p_operator and a.lead_id=p_contact and a.state='booked'
      and a.seller_id=public.setter_commercial_owner(a.client_id) and not l.do_not_contact
      and l.pipeline_id<>'c5038ac8-5431-47a2-920b-9271dd06593e'
      and upper(trim(s.name)) in ('SETTING','RECALL','NO ANSWER','NO ANSWER 1-3','NO ANSWER 4-5','DISCOVERY','NO SHOW')
      and t.appointment_type='discovery' and t.appointment_status='no_show'
      and exists(select from public.lead_activities e where e.client_id=a.client_id and e.lead_id=a.lead_id
        and e.event_key='appointment:'||t.id||':outcome' and e.event_type='discovery_call' and e.outcome in ('no_answer','no_show'))
      and not exists(select from public.sales_tasks b where b.client_id=a.client_id and b.lead_id=a.lead_id
        and b.id<>t.id and b.appointment_type in ('discovery','demo')
        and (b.appointment_status in ('scheduled','rescheduled') or (b.appointment_status='held' and b.due_at>=t.due_at)))
  );
$$;
revoke all on function public.setter_can_rebook(uuid,uuid) from public,anon,authenticated;

-- Keep the existing RPCs, their permissions and the Calendar reservation protocol.
do $migration$
declare
  patch record;
  body text;
begin
  for patch in select * from (values
    ('setting_board_workspace(uuid,uuid,date,date)',
      $a$'created_at',l.created_at,'calls'$a$,
      $b$'created_at',l.created_at,'can_rebook',case when a.state='booked' then public.setter_can_rebook(a.setter_id,a.lead_id) else false end,'calls'$b$),
    ('setter_discovery_day(uuid,uuid,date,uuid)',
      $a$and a.state in ('new','follow_up')$a$,
      $b$and ((a.state in ('new','follow_up') and a.discovery_task_id is null) or public.setter_can_rebook(p_setter,p_lead))$b$),
    ('setter_discovery_day(uuid,uuid,date,uuid)',
      $a$and a.discovery_task_id is null and a.seller_id=$a$,
      $b$and a.seller_id=$b$),
    ('prepare_setter_calendar_booking(uuid,uuid,boolean,timestamptz,uuid)',
      $a$if contact_state in ('booked','not_interested') then$a$,
      $b$if contact_state='not_interested' or (contact_state='booked' and (p_database_contact or not public.setter_can_rebook(p_setter_id,p_contact_id))) then$b$),
    ('book_setter_discovery(uuid,uuid,timestamptz,text)',
      $a$if assignment.discovery_task_id is not null or assignment.state='not_interested' then$a$,
      $b$if assignment.state='not_interested' or (assignment.discovery_task_id is not null and not (
        public.setter_can_rebook(caller.id,p_lead_id) and exists(
          select from public.setter_calendar_reservations r where r.id=p_request_id and r.setter_id=caller.id
            and r.contact_id=p_lead_id and not r.database_contact and r.starts_at=p_due_at
            and r.event_pending and not r.finished and r.lease_until>clock_timestamp()
        )
      )) then$b$),
    ('book_setter_discovery(uuid,uuid,timestamptz,text)',
      $a$or upper(trim(coalesce(current_stage,''))) not in ('SETTING','RECALL','NO ANSWER','NO ANSWER 1-3','NO ANSWER 4-5','DISCOVERY') then$a$,
      $b$or (assignment.discovery_task_id is null and upper(trim(coalesce(current_stage,''))) not in ('SETTING','RECALL','NO ANSWER','NO ANSWER 1-3','NO ANSWER 4-5','DISCOVERY')) then$b$),
    ('book_setter_discovery(uuid,uuid,timestamptz,text)',
      $a$'appointment_host',seller_name),'appointment:'||booking.id$a$,
      $b$'appointment_host',seller_name) || case when assignment.discovery_task_id is null then '{}'::jsonb
        else jsonb_build_object('source_outcome_key','appointment:'||assignment.discovery_task_id||':outcome') end,'appointment:'||booking.id$b$)
  ) changes(signature,old_text,new_text)
  loop
    body:=pg_get_functiondef(('public.'||patch.signature)::regprocedure);
    if strpos(body,patch.old_text)=0 and strpos(body,patch.new_text)>0 then continue; end if;
    if length(body)-length(replace(body,patch.old_text,''))<>length(patch.old_text) then
      raise exception 'Definizione inattesa: %',patch.signature;
    end if;
    execute replace(body,patch.old_text,patch.new_text);
  end loop;
end;
$migration$;
commit;
