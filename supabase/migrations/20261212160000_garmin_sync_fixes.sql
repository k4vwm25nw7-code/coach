-- Garmin sync fixes (review 2). 20261212130000_garmin_sync.sql is applied: this file only replaces a function.
--
-- garmin_sync_done: finished_at moves only for a confirmed pickup, i.e. a run that garmin_sync_start marked started
-- (started_at newer than the last finished_at). Before, a "done" from a run whose "pending" call failed (never
-- started) set finished_at = coalesce(started_at, now()), which could clear a request that nobody processed.
-- A "done" without a started run still records last_result, but moves neither finished_at nor last_sync_at, and on a
-- missing row it inserts only last_result.

create or replace function public.garmin_sync_done(p_user uuid, p_result text) returns void
language sql security definer set search_path = ''
as $$
  insert into public.garmin_sync as g (user_id, last_result)
  values (p_user, p_result)
  on conflict (user_id) do update
    set last_result  = excluded.last_result,
        finished_at  = case when g.started_at > coalesce(g.finished_at, '-infinity'::timestamptz)
                            then g.started_at else g.finished_at end,
        last_sync_at = case when p_result = 'ok' and g.started_at > coalesce(g.finished_at, '-infinity'::timestamptz)
                            then now() else g.last_sync_at end;
$$;

-- create or replace keeps the existing privileges; stated again so this file is complete on its own.
revoke execute on function public.garmin_sync_done(uuid, text) from public, anon, authenticated;
grant  execute on function public.garmin_sync_done(uuid, text) to service_role;
