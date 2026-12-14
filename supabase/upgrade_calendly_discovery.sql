begin;

-- Calendly può consegnare la disdetta prima della creazione, anche senza lead.
-- Il registro resta privato. Il calendario legge solo le attività del CRM.
create table if not exists public.calendly_discoveries (
  client_id uuid not null references public.clients on delete cascade,
  invitee text not null,
  lead_id uuid references public.leads on delete set null,
  starts_at timestamptz,
  booking jsonb,
  cancellation jsonb,
  replaced_by text,
  google_sale_id uuid references public.google_sales_appointments on delete set null,
  primary key (client_id, invitee),
  unique (client_id, google_sale_id)
);
alter table public.calendly_discoveries enable row level security;
revoke all on public.calendly_discoveries from public, anon, authenticated;
create index if not exists calendly_discoveries_lead on public.calendly_discoveries(client_id,lead_id,starts_at);

create or replace function public.receive_calendly_discovery(p_details jsonb, p_phone text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  tenant constant uuid := 'fae0d66c-0e93-4e5e-b6f1-82ad0c47674c';
  pipeline constant uuid := 'f8cd3213-dd94-4b45-b02f-3b5316aaa8e7';
  discovery constant uuid := '25118378-205c-427b-af74-453d3c14cfda';
  b jsonb := p_details->'prenotazione';
  inv text := b->>'invitee_uuid';
  predecessor text := substring(b->>'old_invitee' from '/invitees/([^/]+)$');
  successor text := substring(b->>'new_invitee' from '/invitees/([^/]+)$');
  cancelled boolean := p_details->>'evento' = 'prenotazione_annullata';
  at_time timestamptz := (b->>'inizio')::timestamptz;
  current_row public.calendly_discoveries;
  prior public.calendly_discoveries;
  target public.leads;
  matches uuid[];
  created boolean := false;
  active boolean;
  historical boolean := at_time <= now();
  discovery_stage uuid;
  next_time timestamptz;
  item jsonb;
  is_cancel boolean;
  key_prefix text := 'whatsapp:calendly:';
begin
  if inv is null or at_time is null or p_details->>'id_evento' is distinct from
      ('calendly:' || inv || case when cancelled then ':canceled' else '' end)
    then raise exception 'Identità Calendly non valida'; end if;
  -- Stesso ordine dei lock di save_google_sale, anche per consegne contemporanee.
  perform pg_advisory_xact_lock(hashtextextended(tenant::text || ':google-sales', 0));
  select * into current_row from public.calendly_discoveries where client_id=tenant and invitee=inv for update;
  if (cancelled and current_row.cancellation is not null) or (not cancelled and current_row.booking is not null) then
    return jsonb_build_object('ok',true,'duplicato',true,'nuovo',false,'lead_id',current_row.lead_id);
  end if;
  if (coalesce(current_row.booking,current_row.cancellation) #>> '{prenotazione,invitee_uri}') <> (b->>'invitee_uri')
    or current_row.starts_at is not null and current_row.starts_at <> at_time
    or (current_row.replaced_by is not null and successor is not null and current_row.replaced_by <> successor)
    then raise exception 'Consegne Calendly discordanti'; end if;

  if predecessor is not null then
    insert into public.calendly_discoveries(client_id,invitee,replaced_by) values(tenant,predecessor,inv)
      on conflict (client_id,invitee) do update set replaced_by=excluded.replaced_by
      where calendly_discoveries.replaced_by is null or calendly_discoveries.replaced_by=excluded.replaced_by;
    if not found then raise exception 'Spostamento Calendly discordante'; end if;
  end if;

  active := not cancelled and current_row.cancellation is null and current_row.replaced_by is null;
  -- Una disdetta o una riprogrammazione usa prima l'identità già registrata.
  select array_agg(distinct lead_id) into matches from public.calendly_discoveries
    where client_id=tenant and lead_id is not null and (invitee in (inv,predecessor,successor) or replaced_by=inv);
  if matches is null then
    select array_agg(id) into matches from public.leads
      where client_id=tenant
      and regexp_replace(regexp_replace(regexp_replace(coalesce(phone,''),'[^0-9]','','g'),'^00',''),
        '^39([0-9]{9,10})$', '\1') = regexp_replace(substr(p_phone,2),'^39([0-9]{9,10})$', '\1');
    if not active and cardinality(matches)>1 then matches := null; end if;
  end if;
  if cardinality(matches)>1 then raise exception 'Più schede compatibili'; end if;
  select * into target from public.leads where client_id=tenant and id=matches[1] for update;
  if active and not historical then
    perform set_config('app.motivo_stage', 'Discovery prenotata su Calendly', true);
  end if;
  if active and not historical and target.id is null then
    insert into public.leads(client_id,pipeline_id,stage_id,position,assigned_to,tags,source,name,phone,
                             campaign_name,treatment,next_action_at,next_action_date,notes)
    values(tenant,pipeline,discovery,
      (select least(0,coalesce(min(position),0))-1 from public.leads where client_id=tenant and stage_id=discovery),
      'Titolare',null,'WhatsApp a freddo',coalesce(p_details->>'nome',p_phone),p_phone,
      p_details->>'campagna',p_details->>'trattamento',at_time,(at_time at time zone 'Europe/Rome')::date,
      nullif(concat_ws(E'\n','Città: '||(p_details->>'citta'),'Conversazione WhatsApp: '||(p_details->>'link_conversazione')),''))
    returning * into target;
    created := true;
  end if;
  insert into public.calendly_discoveries(client_id,invitee,lead_id,starts_at,booking,cancellation,replaced_by)
    values(tenant,inv,target.id,at_time,case when not cancelled then p_details end,
      case when cancelled then p_details end,successor)
    on conflict(client_id,invitee) do update set
      lead_id=coalesce(calendly_discoveries.lead_id,excluded.lead_id),
      starts_at=excluded.starts_at, booking=coalesce(calendly_discoveries.booking,excluded.booking),
      cancellation=coalesce(calendly_discoveries.cancellation,excluded.cancellation),
      replaced_by=coalesce(calendly_discoveries.replaced_by,excluded.replaced_by)
    returning * into current_row;

  -- Un invito sostituito resta nello storico anche se il webhook canceled tarda.
  for prior in select * from public.calendly_discoveries where client_id=tenant
      and invitee in (inv,predecessor)
      and (cancellation is not null or replaced_by is not null) loop
    update public.lead_activities set details=details || jsonb_build_object(
        'calendly_inactive',true,'replaced_by',prior.replaced_by)
      where client_id=tenant and event_key=key_prefix||prior.invitee and event_type='discovery_booked';
    -- Non alterare esiti registrati né eventi privati. Per le conversioni
    -- manuali senza ID accettare solo una discovery univoca di quel lead.
    -- Il prefisso è lo stesso di persistChoice. Quando il nuovo invito
    -- arriva prima di canceled, replaced_by basta a riconoscere il rinvio.
    update public.google_sales_appointments g set outcome='excluded',version=version+1,updated_at=now(),
        note=case when prior.cancellation is not null and prior.replaced_by is null
                   and not coalesce((prior.cancellation #>> '{prenotazione,rescheduled}')::boolean,false)
             then concat_ws(E'\n','[Calendario · Disdetta]',nullif(g.note,''))
             else g.note end,
        booked_at=coalesce(g.booked_at,(prior.booking->>'quando')::timestamptz),
        request_hash=null
      where g.client_id=tenant and g.lead_id=prior.lead_id and g.starts_at=prior.starts_at
        and g.appointment_type='discovery' and g.outcome='pending' and
        (g.id=prior.google_sale_id or (prior.google_sale_id is null and
          (select count(*) from public.google_sales_appointments s where s.client_id=tenant
            and s.lead_id=prior.lead_id and s.starts_at=prior.starts_at and s.appointment_type='discovery'
            and (s.outcome<>'excluded' or split_part(s.note,E'\n',1) in
              ('[Calendario · Disdetta]','[Calendario · Rimandato · data da definire]')))=1 and not exists (
            select 1 from public.calendly_discoveries d where d.client_id=tenant and d.lead_id=prior.lead_id
              and d.starts_at=prior.starts_at and d.cancellation is null and d.replaced_by is null)));
  end loop;

  if target.id is not null then
    foreach item in array array[current_row.booking,current_row.cancellation] loop
      continue when item is null;
      is_cancel := item->>'evento'='prenotazione_annullata';
      insert into public.lead_activities(client_id,lead_id,pipeline_id,activity_type,channel,event_type,event_key,
        occurred_at,scheduled_at,call_type,created_by,details,note)
      values(tenant,target.id,target.pipeline_id,'meeting','video_call',
        case when is_cancel then 'discovery_cancelled' else 'discovery_booked' end,
        'whatsapp:'||(item->>'id_evento'),(item->>'quando')::timestamptz,at_time,'lead',null,
        item || jsonb_build_object('calendly_inactive',not active,'calendly_historical',historical,
                                   'replaced_by',current_row.replaced_by),
        case when not is_cancel then 'Discovery prenotata su Calendly'
             when current_row.replaced_by is not null then 'Discovery riprogrammata su Calendly'
             else 'Discovery annullata su Calendly' end)
        on conflict (client_id,event_key) do nothing;
    end loop;
    select min(starts_at) into next_time from public.calendly_discoveries
      where client_id=tenant and lead_id=target.id and booking is not null and cancellation is null
        and replaced_by is null and starts_at>now();
    if active and not historical then
      -- Solo Calendly riapre LOST. Mantieni la pipeline del lead e ripulisci
      -- il motivo di perdita corrente senza modificare lo storico.
      if exists (select 1 from public.stages s where s.client_id=tenant and s.pipeline_id=target.pipeline_id
                 and s.id=target.stage_id and upper(trim(s.name))='LOST') then
        select s.id into discovery_stage from public.stages s where s.client_id=tenant
          and s.pipeline_id=target.pipeline_id and upper(trim(s.name))='DISCOVERY'
          order by s.position,s.id limit 1;
        if discovery_stage is null then raise exception 'DISCOVERY mancante nella pipeline del lead'; end if;
        update public.leads set stage_id=discovery_stage,lost_reason=null,
          next_action_at=next_time,next_action_date=(next_time at time zone 'Europe/Rome')::date,
          position=least(0,coalesce((select min(l.position) from public.leads l where l.client_id=tenant
            and l.pipeline_id=target.pipeline_id and l.stage_id=discovery_stage),0))-1
          where id=target.id and client_id=tenant and stage_id=target.stage_id;
      elsif public.sync_calendar_lead_stage(tenant,target.id,'discovery',next_time) is not null then
        update public.leads set next_action_at=next_time where id=target.id;
      end if;
    elsif not historical and not active and exists (
         select 1 from public.calendly_discoveries d where d.client_id=tenant and d.lead_id=target.id
           and d.invitee in (inv,predecessor) and d.booking is not null and d.starts_at=target.next_action_at
           and target.next_action_date=(d.starts_at at time zone 'Europe/Rome')::date)
       and not exists(select 1 from public.google_sales_appointments g where g.client_id=tenant
         and g.lead_id=target.id and g.outcome='pending' and g.starts_at=target.next_action_at)
       and exists(select 1 from public.stages where id=target.stage_id and upper(trim(name))='DISCOVERY')
       and not exists(select 1 from public.sales_tasks where lead_id=target.id and completed_at is null
         and coalesce(appointment_status,'') not in ('cancelled','held','no_show')) then
      -- Conta anche un'altra discovery Google classificata a mano, senza webhook.
      select least(next_time,min(g.starts_at)) into next_time from public.google_sales_appointments g
        where g.client_id=tenant and g.lead_id=target.id and g.outcome='pending'
          and g.appointment_type='discovery' and g.starts_at>now();
      -- Durante uno spostamento il secondo webhook può essere ancora in viaggio.
      -- Solo una disdetta definitiva senza altre call richiede un richiamo ora.
      if next_time is null and current_row.cancellation is not null and current_row.replaced_by is null
         and not coalesce((current_row.cancellation #>> '{prenotazione,rescheduled}')::boolean,false) then
        next_time := now();
      end if;
      if next_time is not null then
        update public.leads set next_action_at=next_time,next_action_date=(next_time at time zone 'Europe/Rome')::date
          where id=target.id;
      end if;
    end if;
  end if;
  return jsonb_build_object('ok',true,'lead_id',target.id,'nuovo',created);
end;
$$;
revoke all on function public.receive_calendly_discovery(jsonb,text) from public,anon,authenticated;
grant execute on function public.receive_calendly_discovery(jsonb,text) to service_role;

-- Solo la sessione del titolare può associare il proprio calendario.
-- Il client non sceglie né il lead né il tipo di vendita o l'esito.
create or replace function public.link_calendly_google(p_client_id uuid, p_invitee text,
  p_google_key text, p_event_id text, p_starts_at timestamptz)
returns public.google_sales_appointments language plpgsql security definer set search_path = public, pg_temp as $$
declare
  entry public.calendly_discoveries;
  sale public.google_sales_appointments;
  contact text;
  due_before date;
begin
  if auth.uid() is distinct from 'cc9de596-9011-4d70-b3f5-4c5e49f6cec3'::uuid
    or not coalesce(public.is_admin(),false)
    or p_client_id is distinct from 'fae0d66c-0e93-4e5e-b6f1-82ad0c47674c'::uuid then
    raise exception 'Non autorizzato';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_client_id::text || ':google-sales', 0));
  select * into entry from public.calendly_discoveries where client_id=p_client_id and invitee=p_invitee
    and booking is not null and cancellation is null and replaced_by is null and starts_at=p_starts_at
    and lead_id is not null for update;
  if not found or entry.booking #>> '{prenotazione,riconosciuto_da}' is distinct from 'telefono' then return null; end if;
  -- save_google_sale attiva la sincronizzazione della fase. Il recupero
  -- storico non deve far avanzare una scheda quando si apre il calendario.
  if not exists (select 1 from public.lead_activities a where a.client_id=p_client_id
      and a.lead_id=entry.lead_id and a.event_key='whatsapp:calendly:'||p_invitee
      and a.details->>'calendly_historical'='false' and a.details->>'calendly_inactive'='false')
    then return null; end if;
  select * into sale from public.google_sales_appointments
    where client_id=p_client_id and (google_key=p_google_key or google_event_id=p_event_id) for update;
  if found then
    if sale.google_key<>p_google_key or sale.google_event_id<>p_event_id or sale.starts_at<>entry.starts_at
       or sale.appointment_type<>'discovery' or sale.revenue_type<>'new' or sale.outcome<>'pending'
       or sale.owner_id<>auth.uid() or (sale.lead_id is not null and sale.lead_id<>entry.lead_id)
       then return null; end if;
  end if;
  if exists (select 1 from public.calendly_discoveries d where d.client_id=p_client_id
      and d.invitee<>p_invitee and (d.google_sale_id=sale.id or (d.lead_id=entry.lead_id
        and d.starts_at=entry.starts_at and d.cancellation is null and d.replaced_by is null)))
    or (entry.google_sale_id is not null and entry.google_sale_id is distinct from sale.id)
    or exists (select 1 from public.google_sales_appointments g where g.client_id=p_client_id
      and g.id is distinct from sale.id and g.lead_id=entry.lead_id and g.starts_at=entry.starts_at
      and g.appointment_type='discovery' and (g.outcome<>'excluded' or split_part(g.note,E'\n',1) in
        ('[Calendario · Disdetta]','[Calendario · Rimandato · data da definire]')))
    or exists (select 1 from public.sales_tasks t where t.client_id=p_client_id and
      (t.google_event_id=p_event_id or (t.lead_id=entry.lead_id and t.due_at=entry.starts_at
       and t.appointment_type='discovery' and t.appointment_status is distinct from 'cancelled')))
    then return null; end if;
  select coalesce(nullif(trim(name),''),phone,'Discovery Calendly'),next_action_date into contact,due_before
    from public.leads where id=entry.lead_id and client_id=p_client_id for update;
  if not found then return null; end if;
  if sale.id is null then
    sale := public.save_google_sale(p_client_id,jsonb_build_object(
      'google_key',p_google_key,'google_event_id',p_event_id,'title','Discovery Calendly',
      'contact_name',contact,'lead_id',entry.lead_id,'appointment_type','discovery',
      'starts_at',entry.starts_at,'booked_at',entry.booking->>'quando','revenue_type','new','outcome','pending'),0);
  elsif sale.lead_id is null then
    update public.google_sales_appointments set lead_id=entry.lead_id,version=version+1,updated_at=now(),
      booked_at=(entry.booking->>'quando')::timestamptz, request_hash=null
      where id=sale.id returning * into sale;
  end if;
  -- Il trigger Google ricalcola la data. Il webhook ha già sincronizzato
  -- la scheda, anche nel caso di più discovery o di una modifica manuale.
  update public.leads set next_action_date=due_before where id=entry.lead_id
    and next_action_date is distinct from due_before;
  update public.calendly_discoveries set google_sale_id=sale.id where client_id=p_client_id and invitee=p_invitee;
  update public.lead_activities set details=details || jsonb_build_object('google_sale_id',sale.id)
    where client_id=p_client_id and event_key='whatsapp:calendly:'||p_invitee and lead_id=entry.lead_id;
  return sale;
end;
$$;
revoke all on function public.link_calendly_google(uuid,text,text,text,timestamptz) from public,anon;
grant execute on function public.link_calendly_google(uuid,text,text,text,timestamptz) to authenticated;
notify pgrst, 'reload schema';
commit;
