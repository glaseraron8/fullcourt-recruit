-- Live profile links. Run once in Supabase: SQL Editor > New query > paste all of this > Run.
-- Adds two new tables and one function. Nothing existing is changed.

-- One row per athlete: only the fields that athlete chose to show, and whether sharing is on (off by default).
create table if not exists public.shared_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  is_on boolean not null default false,
  data jsonb not null default '{}'::jsonb check (length(data::text) < 30000),
  updated_at timestamptz not null default now()
);
alter table public.shared_profiles enable row level security;
drop policy if exists "own shared profile" on public.shared_profiles;
create policy "own shared profile" on public.shared_profiles for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- One row per link. The slug is long and random. Opens can only be changed by the function below.
create table if not exists public.profile_links (
  slug text primary key check (slug ~ '^[a-z0-9]{20,40}$'),
  user_id uuid not null references public.shared_profiles(user_id) on delete cascade,
  school text not null default '' check (length(school) <= 120),
  opens integer not null default 0,
  last_open timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists profile_links_user on public.profile_links(user_id);
alter table public.profile_links enable row level security;
drop policy if exists "own links read" on public.profile_links;
drop policy if exists "own links add" on public.profile_links;
drop policy if exists "own links remove" on public.profile_links;
create policy "own links read" on public.profile_links for select to authenticated using (auth.uid() = user_id);
create policy "own links add" on public.profile_links for insert to authenticated with check (auth.uid() = user_id);
create policy "own links remove" on public.profile_links for delete to authenticated using (auth.uid() = user_id);

-- Visitors who are not signed in get no access to the tables at all.
revoke all on public.shared_profiles, public.profile_links from anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.shared_profiles to authenticated;
grant select, delete on public.profile_links to authenticated;
grant insert (slug, user_id, school) on public.profile_links to authenticated;

-- The only public door: give it one exact link and it returns that athlete's chosen fields, if sharing is on.
-- It counts an open, except the athlete's own and repeats within 10 minutes. It never records who opened it.
create or replace function public.open_profile(k text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r record;
begin
  select l.slug, l.user_id, p.data, p.updated_at into r
    from public.profile_links l join public.shared_profiles p on p.user_id = l.user_id
    where l.slug = k and p.is_on;
  if not found then return null; end if;
  if auth.uid() is distinct from r.user_id then
    update public.profile_links set opens = opens + 1, last_open = now()
      where slug = r.slug and (last_open is null or last_open < now() - interval '10 minutes');
  end if;
  return jsonb_build_object('data', r.data, 'updated_at', r.updated_at);
end $$;
revoke all on function public.open_profile(text) from public;
grant execute on function public.open_profile(text) to anon, authenticated;
