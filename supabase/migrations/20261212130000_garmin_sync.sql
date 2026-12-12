-- Garmin sync: one row per user with the last dispatch and the last finished sync.
-- The browser may read its own row (to show "Garmin synced N min ago"); only the garmin-sync function writes it.

create table public.garmin_sync (
  user_id          uuid primary key references auth.users on delete cascade,
  last_dispatch_at timestamptz,          -- last time the workflow was started
  last_sync_at     timestamptz,          -- last run that finished with result "ok"
  last_result      text                  -- "ok", "auth_error", "error" or "dispatch_error <status>"
);

alter table public.garmin_sync enable row level security;
create policy "own rows" on public.garmin_sync for select to authenticated using ((select auth.uid()) = user_id);
revoke all on public.garmin_sync from anon;
revoke all on public.garmin_sync from authenticated;
grant select on public.garmin_sync to authenticated;

-- Claims the right to start a sync: at most one per p_gap_min minutes per user.
-- Returns {claimed, last_dispatch_at, last_sync_at}. Concurrent calls wait for each other.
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
     set last_dispatch_at = now()
   where user_id = p_user
     and (last_dispatch_at is null or last_dispatch_at <= now() - make_interval(mins => p_gap_min));
  v_claimed := found;
  select * into v_row from public.garmin_sync where user_id = p_user;
  return jsonb_build_object('claimed', v_claimed, 'last_dispatch_at', v_row.last_dispatch_at, 'last_sync_at', v_row.last_sync_at);
end
$$;

-- Records how a run ended. Only "ok" moves last_sync_at, so a failed run keeps showing the previous sync time.
create function public.garmin_sync_done(p_user uuid, p_result text) returns void
language sql security definer set search_path = ''
as $$
  insert into public.garmin_sync as g (user_id, last_sync_at, last_result)
  values (p_user, case when p_result = 'ok' then now() end, p_result)
  on conflict (user_id) do update
    set last_result  = excluded.last_result,
        last_sync_at = case when p_result = 'ok' then now() else g.last_sync_at end;
$$;

-- Only the edge function (service_role) may call these.
revoke execute on function public.garmin_sync_claim(uuid, int) from public, anon, authenticated;
revoke execute on function public.garmin_sync_done(uuid, text) from public, anon, authenticated;
grant  execute on function public.garmin_sync_claim(uuid, int) to service_role;
grant  execute on function public.garmin_sync_done(uuid, text) to service_role;
