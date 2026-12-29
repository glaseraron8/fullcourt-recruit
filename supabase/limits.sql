-- Daily limits. Run in Supabase: SQL Editor > New query > paste all of this > Run.
-- Adds one table and one function, and caps how much one account can store. Safe to run again. No saved data is changed or removed.

-- How many AI drafts each account used today. Nobody can read or change it from the website.
create table if not exists public.ai_usage (
  day date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  n integer not null default 0,
  primary key (day, user_id)
);
alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;

-- The AI writer asks this first and stops on anything but true. Change the two numbers to change the limits.
create or replace function public.take_ai() returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  per_person constant integer := 20;   -- AI drafts one account can make in a day
  whole_site constant integer := 150;  -- AI drafts for everyone together in a day
  u uuid := auth.uid();
  d date := (now() at time zone 'utc')::date;
begin
  if u is null then return false; end if;
  if not exists (select 1 from public.subscriptions where user_id = u and status in ('active','trialing','comped')) then return false; end if;
  perform pg_advisory_xact_lock(727274);  -- one at a time, so two requests can't both take the last one
  if coalesce((select sum(n) from public.ai_usage where day = d), 0) >= whole_site then return false; end if;
  if coalesce((select n from public.ai_usage where day = d and user_id = u), 0) >= per_person then return false; end if;
  insert into public.ai_usage as a (day, user_id, n) values (d, u, 1)
    on conflict (day, user_id) do update set n = a.n + 1;
  delete from public.ai_usage where day < d - 60;
  return true;
end $$;
revoke all on function public.take_ai() from public, anon;
grant execute on function public.take_ai() to authenticated;

-- One account's saved work can't pass about 1 MB (it is all text). Rows already saved are left alone.
alter table public.recruit_data drop constraint if exists recruit_data_size;
alter table public.recruit_data add constraint recruit_data_size check (octet_length(data::text) < 1000000) not valid;

-- One athlete can have up to 300 live links.
create or replace function public.link_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.profile_links where user_id = new.user_id) >= 300 then
    raise exception 'You have reached the limit of 300 links. Remove one first.';
  end if;
  return new;
end $$;
revoke all on function public.link_cap() from public, anon, authenticated;
drop trigger if exists link_cap on public.profile_links;
create trigger link_cap before insert on public.profile_links for each row execute function public.link_cap();
notify pgrst, 'reload schema';
