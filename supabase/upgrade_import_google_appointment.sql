-- A newly classified visit uses the existing Google event and the normal CRM booking transaction.
-- Existing Google sales (including Calendly and their financial records) keep their identities.
begin;
alter table public.sales_tasks add column if not exists imported_google_key text;
create unique index if not exists sales_tasks_imported_google_unique
  on public.sales_tasks(client_id, imported_google_key) where imported_google_key is not null;
create or replace function public.import_google_appointment(
  p_client_id uuid, p_id uuid, p_sale jsonb, p_minutes integer
) returns uuid language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  target uuid := (p_sale->>'lead_id')::uuid;
  kind text := p_sale->>'appointment_type';
  google_id text := nullif(trim(p_sale->>'google_event_id'),'');
  google_key_ text := nullif(trim(p_sale->>'google_key'),'');
  starts timestamptz := (p_sale->>'starts_at')::timestamptz;
  booked timestamptz := (p_sale->>'booked_at')::timestamptz;
  subject text := nullif(trim(p_sale->>'contact_name'),'');
  memo text := nullif(trim(p_sale->>'note'),'');
  task public.sales_tasks;
begin
  if auth.uid() is null or not coalesce(public.is_admin(),false) and public.my_client_id() is distinct from p_client_id then
    raise exception 'Accesso non autorizzato';
  end if;
  if p_client_id is null or p_id is null or target is null or subject is null or starts is null or google_id is null or google_key_ is null
    or length(google_id)>1024 or length(google_key_)>1500 or p_minutes is null or p_minutes not between 1 and 1440
    or coalesce(kind,'') not in ('discovery','demo') or coalesce(p_sale->>'outcome','') not in ('pending','no_show')
    or p_sale->>'revenue_type' is distinct from 'new' then raise exception 'Appuntamento Google non valido'; end if;
  if not exists(select from public.leads where id=target and client_id=p_client_id
    and (public.is_admin() or assigned_to=public.my_full_name())) then raise exception 'Lead non accessibile'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_client_id::text||':google-sales',0));
  select * into task from public.sales_tasks where id=p_id;
  if found then
    if task.client_id=p_client_id and task.google_event_id=google_id and task.lead_id=target and task.appointment_type=kind
      and task.due_at=starts then return task.id; end if;
    raise exception 'Richiesta già utilizzata. Aggiorna il calendario.';
  end if;
  if exists(select from public.sales_tasks t where t.client_id=p_client_id and
    (t.google_event_id=google_id or (t.lead_id=target and t.appointment_type=kind and t.due_at=starts
      and t.appointment_status is distinct from 'cancelled')))
    or exists(select from public.google_sales_appointments g where g.client_id=p_client_id
      and (g.google_event_id=google_id or g.google_key=google_key_))
    or exists(select from public.lead_activities a where a.client_id=p_client_id
      and a.details->>'google_key'=google_key_ and a.event_type in ('discovery_booked','demo_booked'))
    then raise exception 'Appuntamento già registrato. Aggiorna il calendario e apri la scheda esistente.'; end if;
  -- Keep the Calendly booking as the sole KPI and use the existing sale workflow for its outcome.
  if exists(select from public.lead_activities a where a.client_id=p_client_id and a.lead_id=target
    and a.event_type=kind||'_booked' and a.scheduled_at in (starts, (p_sale->>'original_starts_at')::timestamptz)
    and (a.event_key like 'whatsapp:calendly:%' or a.details->'prenotazione'->>'invitee_uuid' is not null))
    then return null; end if;
  task := public.book_sales_appointment(p_id,p_client_id,target,kind,'lead',
    subject||case when kind='demo' then ' — Closing video' else ' — Discovery' end,starts,p_minutes,
    memo,memo,null,null,public.my_full_name());
  update public.sales_tasks set google_event_id=google_id, imported_google_key=google_key_ where id=task.id and client_id=p_client_id returning * into task;
  if not found then raise exception 'Collegamento Google non autorizzato'; end if;
  update public.lead_activities set occurred_at=coalesce(least(booked,now()),occurred_at),
    details=coalesce(details,'{}'::jsonb)||jsonb_build_object('google_key',google_key_,'google_event_id',google_id)
    where client_id=p_client_id and lead_id=target and event_key='appointment:'||task.id||':booked';
  if not found then raise exception 'Prenotazione KPI non trovata'; end if;
  if p_sale->>'outcome'='no_show' then
    perform public.save_sales_appointment_outcome(task.id,task.updated_at,
      case when kind='discovery' and starts<=now() then 'no_answer' else 'no_show' end,null,memo,null);
  end if;
  return task.id;
end;
$$;
revoke all on function public.import_google_appointment(uuid,uuid,jsonb,integer) from public,anon;
grant execute on function public.import_google_appointment(uuid,uuid,jsonb,integer) to authenticated;
notify pgrst,'reload schema';
commit;
