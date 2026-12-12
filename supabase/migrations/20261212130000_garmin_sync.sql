-- Garmin sync: the app records a sync request; a scheduled GitHub Actions run (every 10 min) picks it up.
-- garmin_sync: one row per user. The browser may read its own row, but only the columns
-- requested_at, last_sync_at and last_result (to show "Syncing…" and "Garmin synced N min ago").
-- garmin_tokens: the garminconnect token JSON. RLS on and no policy at all: the browser can never read it.
-- Only the garmin-sync function (service_role) writes either table, through the functions below.

create table public.garmin_sync (
  user_id          uuid primary key references auth.users on delete cascade,
  requested_at     timestamptz,          -- last sync request from the app (at most one per 15 min)
  started_at       timestamptz,          -- when the last run that picked up a request started
  finished_at      timestamptz,          -- start time of the last finished run: requests after it are still pending
  last_sync_at     timestamptz,          -- last run that finished with result "ok"
  last_result      text                  -- "ok", "auth_error", "error", ...
);

alter table public.garmin_sync enable row level security;
create policy "own rows" on public.garmin_sync for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.garmin_sync from anon;
revoke all on public.garmin_sync from authenticated;
grant select (user_id, requested_at, last_sync_at, last_result) on public.garmin_sync to authenticated;

create table public.garmin_tokens (
  user_id    uuid primary key references auth.users on delete cascade,
  tokens     text not null,
  updated_at timestamptz not null default now()
);

alter table public.garmin_tokens enable row level security;
-- No policy on purpose: anon and authenticated get no rows and no privileges.
revoke all on public.garmin_tokens from anon;
revoke all on public.garmin_tokens from authenticated;

-- Records a sync request: at most one per p_gap_min minutes per user.
-- Returns {claimed, requested_at, last_sync_at}. Concurrent calls wait for each other.
create function public.garmin_sync_claim(p_user uuid, p_gap_min int) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_claimed boolean;
  v_row     public.garmin_sync;
begin
  perform pg_advisory_xact_lock(hashtextextended('garmin_sync:' || p_user::text, 0));
  insert into public.garmin_sync (user_id) values (p_user) on conflict (user_id) do nothing;
  update public.garmin_sync
     set requested_at = now()
   where user_id = p_user
     and (requested_at is null or requested_at <= now() - make_interval(mins => p_gap_min));
  v_claimed := found;
  select * into v_row from public.garmin_sync where user_id = p_user;
  return jsonb_build_object('claimed', v_claimed, 'requested_at', v_row.requested_at, 'last_sync_at', v_row.last_sync_at);
end
$$;

-- Called at the start of a run. A request is pending when it is newer than the last finished run.
-- When it is pending (or p_force, for a manual run) the run is marked as started. Returns {pending}.
create function public.garmin_sync_start(p_user uuid, p_force boolean) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_pending boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('garmin_sync:' || p_user::text, 0));
  insert into public.garmin_sync (user_id) values (p_user) on conflict (user_id) do nothing;
  select requested_at is not null and requested_at > coalesce(finished_at, '-infinity')
    into v_pending from public.garmin_sync where user_id = p_user;
  if v_pending or p_force then
    update public.garmin_sync set started_at = now() where user_id = p_user;
  end if;
  return jsonb_build_object('pending', v_pending);
end
$$;

-- Records how a run ended. finished_at becomes the run's start time, so a request made during the run stays pending.
-- Only "ok" moves last_sync_at, so a failed run keeps showing the previous sync time.
create function public.garmin_sync_done(p_user uuid, p_result text) returns void
language sql security definer set search_path = ''
as $$
  insert into public.garmin_sync as g (user_id, finished_at, last_sync_at, last_result)
  values (p_user, now(), case when p_result = 'ok' then now() end, p_result)
  on conflict (user_id) do update
    set last_result  = excluded.last_result,
        finished_at  = coalesce(g.started_at, now()),
        last_sync_at = case when p_result = 'ok' then now() else g.last_sync_at end;
$$;

-- The stored Garmin token JSON, or null.
create function public.garmin_tokens_get(p_user uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select tokens from public.garmin_tokens where user_id = p_user;
$$;

create function public.garmin_tokens_put(p_user uuid, p_tokens text) returns void
language sql security definer set search_path = ''
as $$
  insert into public.garmin_tokens (user_id, tokens, updated_at) values (p_user, p_tokens, now())
  on conflict (user_id) do update set tokens = excluded.tokens, updated_at = now();
$$;

-- Only the edge function (service_role) may call these.
revoke execute on function public.garmin_sync_claim(uuid, int) from public, anon, authenticated;
revoke execute on function public.garmin_sync_start(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.garmin_sync_done(uuid, text) from public, anon, authenticated;
revoke execute on function public.garmin_tokens_get(uuid) from public, anon, authenticated;
revoke execute on function public.garmin_tokens_put(uuid, text) from public, anon, authenticated;
grant  execute on function public.garmin_sync_claim(uuid, int) to service_role;
grant  execute on function public.garmin_sync_start(uuid, boolean) to service_role;
grant  execute on function public.garmin_sync_done(uuid, text) to service_role;
grant  execute on function public.garmin_tokens_get(uuid) to service_role;
grant  execute on function public.garmin_tokens_put(uuid, text) to service_role;
