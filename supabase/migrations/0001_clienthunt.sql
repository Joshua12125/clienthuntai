-- ClientHunt AI schema. Applied by `node dist/db/migrate.js` (npm run db:migrate).
-- All tables live in the private `clienthunt` schema, which Supabase's public REST API
-- does not expose. The server switches to the `clienthunt_app` role inside every
-- transaction, so Row Level Security applies to it: each request can only touch rows
-- of the user it was authenticated as (app.user_id), unless it runs as the system
-- (billing webhooks, maintenance) with app.system = 'on'.

create schema if not exists clienthunt;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'clienthunt_app') then
    create role clienthunt_app nologin;
  end if;
end $$;
grant clienthunt_app to current_user;
grant usage on schema clienthunt to clienthunt_app;

create or replace function clienthunt.can_access(row_user text) returns boolean
language sql stable as $$
  select coalesce(current_setting('app.system', true), '') = 'on'
      or (row_user is not null and row_user = nullif(current_setting('app.user_id', true), ''))
$$;
grant execute on function clienthunt.can_access(text) to clienthunt_app;

create table clienthunt.subscriptions (
  user_id text primary key,
  plan_id text not null check (plan_id in ('free', 'pro', 'premium')),
  status text not null,
  billing_interval text not null default 'month' check (billing_interval in ('month', 'year')),
  current_period_start timestamptz not null,
  current_period_end timestamptz not null,
  cancel_at_period_end boolean not null default false,
  canceled_at timestamptz,
  pending_plan_id text,
  pending_interval text,
  billing_provider text,
  billing_customer_id text,
  billing_subscription_id text unique,
  billing_product_id text,
  last_billing_event_at timestamptz,
  updated_at timestamptz not null default now()
);

create table clienthunt.usage_counters (
  user_id text not null,
  meter text not null,
  period_key text not null,
  used integer not null default 0 check (used >= 0),
  primary key (user_id, meter, period_key)
);

create table clienthunt.usage_reservations (
  id uuid primary key,
  user_id text not null,
  meter text not null,
  period_key text not null,
  units integer not null check (units > 0),
  created_at timestamptz not null default now()
);
create index usage_reservations_lookup on clienthunt.usage_reservations (user_id, meter, period_key);

create table clienthunt.usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  meter text not null,
  period_key text not null,
  units integer not null,
  tool_name text not null,
  created_at timestamptz not null default now()
);
create index usage_events_user on clienthunt.usage_events (user_id, created_at desc);

create table clienthunt.prospects (
  id uuid primary key,
  user_id text not null,
  domain_key text,
  name_key text not null,
  status text not null,
  score integer,
  tags text[] not null default '{}',
  data jsonb not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create unique index prospects_user_domain on clienthunt.prospects (user_id, domain_key) where domain_key is not null;
create index prospects_user_updated on clienthunt.prospects (user_id, updated_at desc);

create table clienthunt.searches (
  id uuid primary key,
  user_id text not null,
  data jsonb not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index searches_user_created on clienthunt.searches (user_id, created_at);

create table clienthunt.outreach_drafts (
  id uuid primary key,
  user_id text not null,
  prospect_id uuid not null references clienthunt.prospects (id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null
);
create index outreach_drafts_prospect on clienthunt.outreach_drafts (user_id, prospect_id);

create table clienthunt.outreach_events (
  id uuid primary key,
  user_id text not null,
  prospect_id uuid not null references clienthunt.prospects (id) on delete cascade,
  data jsonb not null,
  created_at timestamptz not null
);
create index outreach_events_prospect on clienthunt.outreach_events (user_id, prospect_id);

create table clienthunt.audit_log (
  id uuid primary key,
  at timestamptz not null,
  user_id text,
  action text not null,
  outcome text not null,
  error_code text,
  meta jsonb
);
create index audit_log_at on clienthunt.audit_log (at);

create table clienthunt.processed_billing_events (
  id text primary key,
  processed_at timestamptz not null default now()
);

-- Row Level Security on every table, enforced for the table owner too.
do $$
declare t text;
begin
  foreach t in array array['subscriptions','usage_counters','usage_reservations','usage_events','prospects','searches','outreach_drafts','outreach_events'] loop
    execute format('alter table clienthunt.%I enable row level security', t);
    execute format('alter table clienthunt.%I force row level security', t);
    execute format('create policy owner_only on clienthunt.%I using (clienthunt.can_access(user_id)) with check (clienthunt.can_access(user_id))', t);
    execute format('grant select, insert, update, delete on clienthunt.%I to clienthunt_app', t);
  end loop;
end $$;

alter table clienthunt.audit_log enable row level security;
alter table clienthunt.audit_log force row level security;
create policy audit_insert on clienthunt.audit_log for insert with check (user_id is null or clienthunt.can_access(user_id));
create policy audit_read on clienthunt.audit_log for select using (coalesce(current_setting('app.system', true), '') = 'on');
create policy audit_prune on clienthunt.audit_log for delete using (coalesce(current_setting('app.system', true), '') = 'on');
grant select, insert, delete on clienthunt.audit_log to clienthunt_app;

alter table clienthunt.processed_billing_events enable row level security;
alter table clienthunt.processed_billing_events force row level security;
create policy system_only on clienthunt.processed_billing_events using (coalesce(current_setting('app.system', true), '') = 'on') with check (coalesce(current_setting('app.system', true), '') = 'on');
grant select, insert, delete on clienthunt.processed_billing_events to clienthunt_app;

-- Nothing here is reachable through Supabase's anon/authenticated API roles.
revoke all on schema clienthunt from public;
