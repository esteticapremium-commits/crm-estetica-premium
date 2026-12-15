begin;

-- Personal shortlist. A pick on its own grants no operator access.
create table if not exists public.setting_pipeline_picks (
  lead_id uuid primary key references public.leads(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.setting_pipeline_picks enable row level security;
revoke all on public.setting_pipeline_picks from public,anon,authenticated;

create or replace function public.manage_setting_pipeline(
  p_client uuid, p_pipeline uuid, p_action text, p_ids uuid[], p_operator uuid
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  owner_id_ uuid := auth.uid();
  n int := cardinality(p_ids);
  changed int;
begin
  if owner_id_ is null or not coalesce(public.is_admin(),false)
    or owner_id_ is distinct from public.setter_commercial_owner(p_client)
    or p_pipeline='c5038ac8-5431-47a2-920b-9271dd06593e'
    or not exists(select from public.pipelines where client_id=p_client and id=p_pipeline)
  then raise exception 'Pipeline non accessibile'; end if;
  if p_action is null or p_action not in ('read','add','remove','assign','withdraw')
  then raise exception 'Azione non valida'; end if;

  if p_action <> 'read' then
    if coalesce(n,0)<1 or n<>(select count(distinct id) from unnest(p_ids) id)
    then raise exception 'Selezione non valida'; end if;
    perform pg_advisory_xact_lock(hashtextextended('setting:'||p_client,0));
    perform l.id from public.leads l join public.stages s on s.id=l.stage_id
    where l.client_id=p_client and l.pipeline_id=p_pipeline and l.id=any(p_ids)
      and s.client_id=p_client and s.pipeline_id=p_pipeline
      and (p_action in ('remove','withdraw') or (
        upper(trim(s.name)) in ('SETTING','RECALL','NO ANSWER','NO ANSWER 1-3','NO ANSWER 4-5')
        and l.phone ~ '[0-9]' and not exists(
          select from public.sales_tasks t where t.lead_id=l.id and t.client_id=p_client
          and t.appointment_type in ('discovery','demo') and t.completed_at is null and t.due_at>=now()
          and coalesce(t.appointment_status::text,'') not in ('held','no_show','cancelled')
        )))
    order by l.id for update of l;
    get diagnostics changed = row_count;
    if changed<>n then raise exception 'Alcuni lead non sono più disponibili. Aggiorna la pipeline.'; end if;

    if p_action='add' then
      insert into public.setting_pipeline_picks(lead_id,client_id,owner_id)
      select id,p_client,owner_id_ from unnest(p_ids) id
      where not exists(select from public.setter_assignments a where a.lead_id=id)
      on conflict do nothing;
    elsif p_action='remove' then
      delete from public.setting_pipeline_picks p
      where p.client_id=p_client and p.owner_id=owner_id_ and p.lead_id=any(p_ids)
      and not exists(select from public.setter_assignments a where a.lead_id=p.lead_id);
    elsif p_action='assign' then
      perform 1 from public.profiles s join auth.users u on u.id=s.id
      where s.id=p_operator and s.client_id=p_client and s.role='setter' and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now()) for share of s;
      if not found then raise exception 'Operatore non disponibile'; end if;
      insert into public.setter_assignments(lead_id,client_id,setter_id,seller_id)
      select p.lead_id,p_client,p_operator,owner_id_ from public.setting_pipeline_picks p
      where p.client_id=p_client and p.owner_id=owner_id_ and p.lead_id=any(p_ids)
      on conflict do nothing;
    else
      -- Contact history stays in lead_activities. Never withdraw booked discoveries.
      delete from public.setter_assignments a using public.setting_pipeline_picks p
      where a.lead_id=p.lead_id and a.client_id=p_client and a.seller_id=owner_id_
      and p.owner_id=owner_id_ and p.client_id=p_client and p.lead_id=any(p_ids)
      and a.state<>'booked' and a.discovery_task_id is null;
    end if;
    get diagnostics changed = row_count;
    if changed<>n then raise exception 'La lista è cambiata. Aggiorna e riprova.'; end if;
  end if;

  return jsonb_build_object(
    'entries',coalesce((select jsonb_agg(jsonb_build_object(
      'lead_id',p.lead_id,'setter_id',a.setter_id,'setter_name',s.full_name,
      'state',a.state,'last_outcome',a.last_outcome,'callback_at',a.callback_at) order by p.created_at)
      from public.setting_pipeline_picks p join public.leads l on l.id=p.lead_id and l.client_id=p_client
      left join public.setter_assignments a on a.lead_id=p.lead_id and a.client_id=p_client
      left join public.profiles s on s.id=a.setter_id
      where p.client_id=p_client and p.owner_id=owner_id_ and l.pipeline_id=p_pipeline),'[]'::jsonb),
    'operators',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'name',s.full_name,'email',u.email) order by s.full_name)
      from public.profiles s join auth.users u on u.id=s.id where s.client_id=p_client and s.role='setter'
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())),'[]'::jsonb)
  );
end;
$$;

create or replace function public.setting_operator_workspace(
  p_client_id uuid,p_setter_id uuid,p_from date,p_to date
) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  workspace jsonb;
begin
  if not exists(select from public.profiles where id=auth.uid() and role='setter' and client_id=p_client_id)
    or (p_setter_id is not null and p_setter_id<>auth.uid())
  then raise exception 'Postazione non accessibile'; end if;
  workspace := public.get_setter_workspace(p_client_id,auth.uid(),p_from,p_to);
  return jsonb_set(workspace,'{queue}',coalesce((
    select jsonb_agg(item order by ord) from jsonb_array_elements(workspace->'queue') with ordinality q(item,ord)
    join public.setting_pipeline_picks p on p.lead_id=(item->>'lead_id')::uuid and p.client_id=p_client_id
    join public.setter_assignments a on a.lead_id=p.lead_id and a.client_id=p.client_id
    join public.leads l on l.id=p.lead_id and l.client_id=p.client_id
    where a.setter_id=auth.uid() and a.seller_id=p.owner_id and p.owner_id=public.setter_commercial_owner(p_client_id)
      and l.pipeline_id<>'c5038ac8-5431-47a2-920b-9271dd06593e'
  ),'[]'::jsonb));
end;
$$;
revoke all on function public.manage_setting_pipeline(uuid,uuid,text,uuid[],uuid),
  public.setting_operator_workspace(uuid,uuid,date,date) from public,anon,authenticated;
grant execute on function public.manage_setting_pipeline(uuid,uuid,text,uuid[],uuid),
  public.setting_operator_workspace(uuid,uuid,date,date) to authenticated;
notify pgrst,'reload schema';
commit;
