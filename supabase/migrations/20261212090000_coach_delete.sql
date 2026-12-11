-- coach_delete: lets the coach remove stray daily rows and sessions by key. Called by the coach-api function only.
-- Deleting a row that does not exist is not an error; its count is 0. Each call is logged in updates.
create function public.coach_delete(p_user uuid, p_daily jsonb, p_sessions jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_d   bigint;
  v_s   bigint;
  v_n_s bigint;
  v_n_d bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('coach_write:' || p_user::text, 0)); -- the same lock as coach_write

  delete from public.daily d
   where d.user_id = p_user
     and d.date in (select (x #>> '{}')::date from jsonb_array_elements(coalesce(p_daily, '[]'::jsonb)) x);
  get diagnostics v_d = row_count;

  delete from public.sessions s
   using jsonb_array_elements(coalesce(p_sessions, '[]'::jsonb)) x
   where s.user_id = p_user and s.date = (x ->> 'date')::date
     and s.start = coalesce(x ->> 'start', '') and s.sport = coalesce(x ->> 'sport', '');
  get diagnostics v_s = row_count;

  select count(*) into v_n_s from public.sessions where user_id = p_user;
  select count(*) into v_n_d from public.daily where user_id = p_user;

  insert into public.updates (user_id, mode, summary)
  values (p_user, 'delete', jsonb_build_object(
    'updated', coalesce((select data -> 'updated' from public.coach_meta where user_id = p_user), 'null'::jsonb),
    'sessions', v_n_s, 'daily', v_n_d,
    'deleted', jsonb_build_object('daily', v_d, 'sessions', v_s),
    'bytes', length(coalesce(p_daily, '[]'::jsonb)::text) + length(coalesce(p_sessions, '[]'::jsonb)::text)));
  delete from public.updates
   where user_id = p_user
     and id not in (select id from public.updates where user_id = p_user order by id desc limit 500);

  return jsonb_build_object(
    'ok', true, 'mode', 'delete', 'deleted', jsonb_build_object('daily', v_d, 'sessions', v_s),
    'sessions', v_n_s, 'daily', v_n_d);
end
$$;

revoke execute on function public.coach_delete(uuid, jsonb, jsonb) from public, anon, authenticated;
grant  execute on function public.coach_delete(uuid, jsonb, jsonb) to service_role;
