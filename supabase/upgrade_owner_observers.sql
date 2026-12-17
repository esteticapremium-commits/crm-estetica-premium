-- A viewer never gets a Supabase Auth user, a sales profile or a tenant-wide session.
begin;
create table if not exists public.owner_observers (
  email text primary key check (email=lower(trim(email)) and length(email) between 5 and 254),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  pipeline_id uuid not null references public.pipelines(id) on delete cascade,
  key_digest text not null unique check (key_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.owner_observers enable row level security;
revoke all on public.owner_observers from public, anon, authenticated;
grant select on public.owner_observers to service_role;

create or replace function public.manage_owner_observers(p_revoke text default null)
returns table(email text, created_at timestamptz)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is distinct from 'cc9de596-9011-4d70-b3f5-4c5e49f6cec3'::uuid
    or not coalesce(public.is_admin(),false) then raise exception 'Accesso riservato al titolare'; end if;
  if p_revoke is not null then
    update public.owner_observers o set revoked_at=now()
      where o.owner_id=auth.uid() and o.email=p_revoke and o.revoked_at is null;
  end if;
  return query select o.email,o.created_at from public.owner_observers o
    where o.owner_id=auth.uid() and o.revoked_at is null order by o.created_at;
end;
$$;
revoke all on function public.manage_owner_observers(text) from public, anon;
grant execute on function public.manage_owner_observers(text) to authenticated;
notify pgrst,'reload schema';
commit;
