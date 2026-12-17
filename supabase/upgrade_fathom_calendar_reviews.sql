begin;
create table if not exists public.fathom_calendar_reviews (
  owner_id uuid not null references auth.users(id) on delete cascade,
  call_id text not null check (call_id ~ '^[0-9]+$'),
  call_at timestamptz not null,
  event_key text,
  event_at timestamptz,
  label text,
  primary key (owner_id,call_id),
  unique (owner_id,event_key),
  check ((event_key is null and event_at is null and label is not null)
    or (event_key is not null and event_at is not null and label is null))
);
alter table public.fathom_calendar_reviews enable row level security;
revoke all on public.fathom_calendar_reviews from public, anon, authenticated;
grant select on public.fathom_calendar_reviews to authenticated;
drop policy if exists fathom_reviews_owner on public.fathom_calendar_reviews;
create policy fathom_reviews_owner on public.fathom_calendar_reviews for select to authenticated
using (owner_id = (select auth.uid()) and owner_id = 'cc9de596-9011-4d70-b3f5-4c5e49f6cec3'
  and exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'admin'));
notify pgrst, 'reload schema';
commit;
