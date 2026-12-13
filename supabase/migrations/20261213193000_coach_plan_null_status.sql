-- coach_plan: a stored session with a null status is kept (never replaced); only status = 'planned' rows from p_from on are.
create or replace function public.coach_plan(p_user uuid, p_from date, p_reason text, p_sessions jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_today   date := (current_timestamp at time zone 'Asia/Jerusalem')::date;
  v_in_s    jsonb := case when jsonb_typeof(p_sessions) = 'array' then p_sessions else '[]'::jsonb end;
  v_removed bigint;
  v_n_s     bigint;
  v_n_d     bigint;
  v_col     text;
begin
  if p_from < v_today then
    raise exception 'from must be today or later in Asia/Jerusalem';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 or length(p_reason) > 500 then
    raise exception 'reason must be 3 to 500 characters';
  end if;
  if jsonb_array_length(v_in_s) > 100 then
    raise exception 'at most 100 sessions';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('coach_write:' || p_user::text, 0));

  -- Collision with sessions that will be kept (not removed).
  select string_agg(
           'date=' || (s.v ->> 'date') || ' start=' || coalesce(s.v ->> 'start', '') || ' sport=' || coalesce(s.v ->> 'sport', ''),
           '; ' order by s.v ->> 'date', s.v ->> 'start', s.v ->> 'sport')
    into v_col
    from jsonb_array_elements(v_in_s) s(v)
   where exists (
           select 1 from public.sessions k
            where k.user_id = p_user
              and k.date = (s.v ->> 'date')::date
              and k.start = coalesce(s.v ->> 'start', '')
              and k.sport = coalesce(s.v ->> 'sport', '')
              and not (k.date >= p_from and k.status is not distinct from 'planned'));

  if v_col is not null then
    raise exception 'collision with existing session: %', v_col;
  end if;

  delete from public.sessions
   where user_id = p_user and date >= p_from and status = 'planned';
  get diagnostics v_removed = row_count;

  insert into public.sessions (user_id, date, start, sport, "end", title, status,
                               planned_min, actual_min, km, avg_hr, avg_power, load, item)
  select distinct on (k.d, k.st, k.sp)
         p_user, k.d, k.st, k.sp, s.v ->> 'end', s.v ->> 'title', coalesce(s.v ->> 'status', 'planned'),
         public.coach_num(s.v -> 'planned_min'),
         public.coach_num(s.v #> '{actual,min}'),
         public.coach_num(s.v #> '{actual,km}'),
         public.coach_num(s.v #> '{actual,avg_hr}'),
         public.coach_num(s.v #> '{actual,avg_power}'),
         public.coach_num(s.v #> '{actual,load}'),
         case when coalesce(s.v ->> 'status', '') = '' then s.v || '{"status":"planned"}'::jsonb else s.v end
    from jsonb_array_elements(v_in_s) with ordinality as s(v, n)
   cross join lateral (
         select (s.v ->> 'date')::date as d, coalesce(s.v ->> 'start', '') as st, coalesce(s.v ->> 'sport', '') as sp
         ) k
   where k.d >= p_from
   order by k.d, k.st, k.sp, s.n desc
  on conflict (user_id, date, start, sport) do update
    set "end" = excluded."end", title = excluded.title, status = excluded.status,
        planned_min = excluded.planned_min, actual_min = excluded.actual_min, km = excluded.km,
        avg_hr = excluded.avg_hr, avg_power = excluded.avg_power, load = excluded.load, item = excluded.item;

  select count(*) into v_n_s from public.sessions where user_id = p_user;
  select count(*) into v_n_d from public.daily where user_id = p_user;

  insert into public.updates (user_id, mode, summary)
  values (p_user, 'plan', jsonb_build_object(
    'from', p_from::text, 'reason', p_reason, 'sessions', jsonb_array_length(v_in_s), 'removed', v_removed,
    'updated', coalesce((select data -> 'updated' from public.coach_meta where user_id = p_user), 'null'::jsonb),
    'sessions_total', v_n_s, 'daily', v_n_d));
  delete from public.updates
   where user_id = p_user
     and id not in (select id from public.updates where user_id = p_user order by id desc limit 500);

  return jsonb_build_object(
    'ok', true, 'mode', 'plan', 'from', p_from::text, 'reason', p_reason,
    'sessions', jsonb_array_length(v_in_s), 'removed', v_removed,
    'stored_sessions', v_n_s, 'stored_daily', v_n_d);
end
$$;

revoke execute on function public.coach_plan(uuid, date, text, jsonb) from public, anon, authenticated;
grant  execute on function public.coach_plan(uuid, date, text, jsonb) to service_role;