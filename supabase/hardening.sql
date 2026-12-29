-- Limits, faster lookups, an error log, daily copies and self-serve account deletion.
-- Run in Supabase: SQL Editor > New query > paste all of this > Run. Run limits.sql and live-link.sql first. Safe to run again. No saved data is changed or removed.

-- 1. Rate limits: one small counter per person and action. Only the server can use it.
create table if not exists public.rate_hits (
  k text not null, win timestamptz not null, n integer not null default 1, primary key (k, win)
);
alter table public.rate_hits enable row level security;
revoke all on public.rate_hits from anon, authenticated;
create index if not exists rate_hits_win on public.rate_hits(win);
create or replace function public.rate_ok(k text, max_n integer, secs integer) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare w timestamptz := to_timestamp(floor(extract(epoch from now()) / secs) * secs); c integer;
begin
  insert into public.rate_hits as h (k, win) values (left(rate_ok.k, 100), w)
    on conflict on constraint rate_hits_pkey do update set n = h.n + 1 returning h.n into c;
  return c <= max_n;
end $$;
revoke all on function public.rate_ok(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_ok(text, integer, integer) to service_role;

-- 2. Error log. Read it in Table Editor > error_log. No names, emails or account ids. Kept 30 days.
create table if not exists public.error_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null, msg text not null, page text not null default '', browser text not null default ''
);
create index if not exists error_log_at on public.error_log(at);
alter table public.error_log enable row level security;
revoke all on public.error_log from anon, authenticated;
create or replace function public.log_error(kind text, msg text, page text default '', browser text default '') returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.rate_ok('err:' || coalesce(auth.uid()::text, 'visitors'), case when auth.uid() is null then 200 else 30 end, 3600) then return; end if;
  if not public.rate_ok('err:all', 2000, 86400) then return; end if;
  insert into public.error_log (kind, msg, page, browser)
    values (left(coalesce(log_error.kind, ''), 40), left(coalesce(log_error.msg, ''), 400), left(coalesce(log_error.page, ''), 40), left(coalesce(log_error.browser, ''), 60));
end $$;
revoke all on function public.log_error(text, text, text, text) from public;
grant execute on function public.log_error(text, text, text, text) to anon, authenticated;

-- Clears out expired counts and error reports. The uptime check calls this every 15 minutes. It can only remove expired rows.
create or replace function public.tidy() returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from public.rate_hits h where h.win < now() - interval '1 day';
  delete from public.error_log e where e.at < now() - interval '30 days';
  delete from public.ai_usage a where a.day < current_date - 60;
  return true;
end $$;
revoke all on function public.tidy() from public;
grant execute on function public.tidy() to anon, authenticated;

-- 3. Daily copies. Before the first change each day, the last saved version is kept. The newest 7 stay.
create table if not exists public.recruit_backup (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default current_date,
  data jsonb not null,
  saved_at timestamptz not null,
  primary key (user_id, day)
);
alter table public.recruit_backup enable row level security;
revoke all on public.recruit_backup from anon, authenticated;
create or replace function public.keep_copy() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    delete from public.recruit_backup b where b.user_id = old.user_id; -- deleting your data deletes the copies too
    return old;
  end if;
  if old.data <> '{}'::jsonb and not exists (select 1 from public.recruit_backup b where b.user_id = old.user_id and b.day = current_date) then
    insert into public.recruit_backup (user_id, data, saved_at) values (old.user_id, old.data, coalesce(old.updated_at, now())) on conflict do nothing;
    delete from public.recruit_backup b where b.user_id = old.user_id
      and b.day not in (select x.day from public.recruit_backup x where x.user_id = old.user_id order by x.day desc limit 7);
  end if;
  return new;
end $$;
revoke all on function public.keep_copy() from public, anon, authenticated;
drop trigger if exists keep_copy_save on public.recruit_data;
create trigger keep_copy_save before update on public.recruit_data for each row execute function public.keep_copy();
drop trigger if exists keep_copy_gone on public.recruit_data;
create trigger keep_copy_gone after delete on public.recruit_data for each row execute function public.keep_copy();
-- An athlete can list and open only their own copies.
create or replace function public.my_backups() returns table(day date, saved_at timestamptz, schools integer)
language sql stable security definer set search_path = '' as $$
  select b.day, b.saved_at, case when jsonb_typeof(b.data->'list') = 'array' then jsonb_array_length(b.data->'list') else 0 end
  from public.recruit_backup b where b.user_id = auth.uid() order by b.day desc
$$;
create or replace function public.get_backup(d date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select b.data from public.recruit_backup b where b.user_id = auth.uid() and b.day = d
$$;
revoke all on function public.my_backups() from public, anon;
revoke all on function public.get_backup(date) from public, anon;
grant execute on function public.my_backups() to authenticated;
grant execute on function public.get_backup(date) to authenticated;

-- 4. "Delete my account". Refuses while a plan would keep charging, so nobody is billed for an account that is gone.
create or replace function public.delete_me() returns text
language plpgsql volatile security definer set search_path = '' as $$
declare u uuid := auth.uid();
begin
  if u is null then return 'signin'; end if;
  if exists (select 1 from public.subscriptions s where s.user_id = u and s.status in ('active','trialing','past_due','unpaid','paused') and not s.cancel_at_period_end) then return 'plan'; end if;
  delete from auth.users where id = u; -- everything else about the account goes with it
  return 'ok';
end $$;
revoke all on function public.delete_me() from public, anon;
grant execute on function public.delete_me() to authenticated;

-- 5. Faster lookups: find a plan by its Stripe customer, and check who is signed in once per request instead of once per row.
create index if not exists subscriptions_customer on public.subscriptions(stripe_customer_id);
alter policy "own select" on public.recruit_data to authenticated using ((select auth.uid()) = user_id);
alter policy "own insert" on public.recruit_data to authenticated with check ((select auth.uid()) = user_id);
alter policy "own update" on public.recruit_data to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "own delete" on public.recruit_data to authenticated using ((select auth.uid()) = user_id);
alter policy "own select" on public.subscriptions to authenticated using ((select auth.uid()) = user_id);
alter policy "own shared profile" on public.shared_profiles using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "own links read" on public.profile_links using ((select auth.uid()) = user_id);
alter policy "own links add" on public.profile_links with check ((select auth.uid()) = user_id);
alter policy "own links edit" on public.profile_links using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter policy "own links remove" on public.profile_links using ((select auth.uid()) = user_id);
notify pgrst, 'reload schema';
