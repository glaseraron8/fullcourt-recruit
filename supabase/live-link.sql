-- Live profile links. Run in Supabase: SQL Editor > New query > paste all of this > Run.
-- Adds two tables and one function, or updates them if you ran an earlier version. Safe to run again. Saved links and athlete data are kept.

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
-- The note an athlete writes for one school, and the times of the last 10 opens.
alter table public.profile_links add column if not exists note jsonb not null default '{}'::jsonb check (length(note::text) < 6000);
alter table public.profile_links add column if not exists recent timestamptz[] not null default '{}';
create index if not exists profile_links_user on public.profile_links(user_id);
alter table public.profile_links enable row level security;
drop policy if exists "own links read" on public.profile_links;
drop policy if exists "own links add" on public.profile_links;
drop policy if exists "own links edit" on public.profile_links;
drop policy if exists "own links remove" on public.profile_links;
create policy "own links read" on public.profile_links for select to authenticated using (auth.uid() = user_id);
create policy "own links add" on public.profile_links for insert to authenticated with check (auth.uid() = user_id);
create policy "own links edit" on public.profile_links for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own links remove" on public.profile_links for delete to authenticated using (auth.uid() = user_id);

-- Visitors who are not signed in get no access to the tables at all.
revoke all on public.shared_profiles, public.profile_links from anon, authenticated;
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.shared_profiles to authenticated;
grant select, delete on public.profile_links to authenticated;
grant insert (slug, user_id, school, note), update (note) on public.profile_links to authenticated;

-- The only public door: give it one exact link and it returns that athlete's chosen fields, if sharing is on,
-- with the school and note for that link only. It counts an open, except the athlete's own, repeats within
-- 10 minutes, and "peek" checks from a page that is already open. It never records who opened it.
drop function if exists public.open_profile(text);
create or replace function public.open_profile(k text, peek boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r record; mine boolean;
begin
  select l.slug, l.user_id, l.school, l.note, p.data, p.updated_at into r
    from public.profile_links l join public.shared_profiles p on p.user_id = l.user_id
    where l.slug = k and p.is_on;
  if not found then return null; end if;
  mine := coalesce(auth.uid() = r.user_id, false);
  if not mine and not coalesce(peek, false) then
    update public.profile_links set opens = opens + 1, last_open = now(), recent = (array_prepend(now(), recent))[1:10]
      where slug = r.slug and (last_open is null or last_open < now() - interval '10 minutes');
  end if;
  return jsonb_build_object('data', r.data, 'updated_at', r.updated_at, 'school', r.school, 'note', r.note, 'own', mine);
end $$;
revoke all on function public.open_profile(text, boolean) from public;
grant execute on function public.open_profile(text, boolean) to anon, authenticated;
notify pgrst, 'reload schema';
