-- Run once in Supabase: SQL Editor > New query. Adds one new table. Nothing existing is touched.
create table if not exists public.recruit_data (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.recruit_data enable row level security;
create policy "own select" on public.recruit_data for select using (auth.uid() = user_id);
create policy "own insert" on public.recruit_data for insert with check (auth.uid() = user_id);
create policy "own update" on public.recruit_data for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own delete" on public.recruit_data for delete using (auth.uid() = user_id);
-- Table privileges: RLS only filters rows; the signed-in role still needs these grants or every call fails with "permission denied".
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.recruit_data to authenticated;

-- Cache for verified coach lookups (written only by the coach-lookup Edge Function)
create table if not exists public.coach_cache (
  school text primary key,
  data jsonb not null,
  checked_at timestamptz not null default now()
);
alter table public.coach_cache enable row level security;  -- no policies: only the service role can read/write
