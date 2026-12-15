-- Only the operator's own calls since selection, independent of the KPI period.
begin;
create or replace function public.setting_board_workspace(
  p_client_id uuid, p_setter_id uuid, p_from date, p_to date
) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  operator_id uuid := coalesce(p_setter_id,auth.uid());
  owner_id uuid := public.setter_commercial_owner(p_client_id);
  workspace jsonb;
begin
  if auth.uid() is null or owner_id is null then raise exception 'Accesso negato'; end if;
  if auth.uid()=owner_id then
    workspace := public.get_setter_workspace(p_client_id,operator_id,p_from,p_to);
  else
    workspace := public.setting_operator_workspace(p_client_id,operator_id,p_from,p_to);
  end if;
  return jsonb_set(workspace,'{queue}',coalesce((
    select jsonb_agg(item || jsonb_build_object('created_at',l.created_at,'calls',coalesce((
      select jsonb_agg(jsonb_build_object('at',e.occurred_at,'outcome',e.outcome) order by e.occurred_at desc)
      from public.lead_activities e
      where e.client_id=p_client_id and e.lead_id=a.lead_id
        and e.details->>'setter_id'=operator_id::text and e.event_type='setting_call'
        and e.occurred_at>=p.created_at and e.event_key like 'setter-contact:%'
    ),'[]'::jsonb)) order by ord)
    from jsonb_array_elements(workspace->'queue') with ordinality q(item,ord)
    join public.setting_pipeline_picks p on p.lead_id=(item->>'lead_id')::uuid and p.client_id=p_client_id
    join public.setter_assignments a on a.lead_id=p.lead_id and a.client_id=p.client_id
    join public.leads l on l.id=p.lead_id and l.client_id=p.client_id
    where a.setter_id=operator_id and a.seller_id=p.owner_id and p.owner_id=public.setter_commercial_owner(p_client_id)
      and l.pipeline_id<>'c5038ac8-5431-47a2-920b-9271dd06593e'
  ),'[]'::jsonb));
end;
$$;
revoke all on function public.setting_board_workspace(uuid,uuid,date,date) from public,anon;
grant execute on function public.setting_board_workspace(uuid,uuid,date,date) to authenticated;
notify pgrst,'reload schema';
commit;
