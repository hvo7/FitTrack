-- FitTrack — database schema.
-- Paste this whole file into the Supabase SQL Editor and run it once.
--
-- The app stores five JSON blobs (profile, days, food library, weight logs,
-- sleep logs). Rather than model each one as its own table, they live in a
-- single key/value table. That keeps the client trivially simple and means
-- adding a new tracked field later is a client-side change only.
--
-- `env` separates the live app from the dev build so testing can never touch
-- real data.

create table if not exists public.fittrack_state (
  user_id    uuid        not null references auth.users (id) on delete cascade,
  env        text        not null check (env in ('live', 'dev')),
  key        text        not null,
  value      jsonb       not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, env, key)
);

-- Row Level Security is what makes it safe to ship the anon key in a public
-- repo: every statement is scoped to the signed-in user's own rows.
alter table public.fittrack_state enable row level security;

drop policy if exists "users manage their own state" on public.fittrack_state;
create policy "users manage their own state"
  on public.fittrack_state
  for all
  to authenticated
  using      (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Push changes to other signed-in devices instead of making them poll.
-- Guarded so the whole file stays safe to re-run.
do $$
begin
  alter publication supabase_realtime add table public.fittrack_state;
exception
  when duplicate_object then null;
end
$$;

-- Default replica identity: realtime UPDATEs carry only the new row. `full`
-- also sent the entire previous value with every change, doubling realtime
-- egress for the large ft_days blob, and nothing used it: the app never
-- deletes rows and its realtime handler reads only payload.new.
alter table public.fittrack_state replica identity default;

-- Skip writes that change nothing. jsonb equality ignores key order, so a
-- client re-uploading the same data (the 3.0.1 sync loop did this about once a
-- second, and any old build still installed somewhere would keep doing it)
-- writes nothing and triggers no realtime broadcast, which is what costs
-- egress. Safe to re-run.
create or replace function public.fittrack_skip_noop_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.value = old.value and new.user_id = old.user_id
     and new.env = old.env and new.key = old.key then
    return null;
  end if;
  return new;
end
$$;

drop trigger if exists fittrack_skip_noop_update on public.fittrack_state;
create trigger fittrack_skip_noop_update
  before update on public.fittrack_state
  for each row execute function public.fittrack_skip_noop_update();
