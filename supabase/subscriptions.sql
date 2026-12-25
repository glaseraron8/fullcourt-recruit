-- Subscription status, one row per account. Written only by the Stripe Edge Functions
-- (they use the service role on the server). Signed-in users can read only their own row.
create table if not exists public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text,
  status text not null default 'none',
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
drop policy if exists "own select" on public.subscriptions;
create policy "own select" on public.subscriptions for select using (auth.uid() = user_id);
grant usage on schema public to authenticated;
grant select on public.subscriptions to authenticated;
-- No insert, update or delete policies or grants for clients: only the server can change status.

-- The Edge Functions run as service_role and need access to this table.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.subscriptions to service_role;
