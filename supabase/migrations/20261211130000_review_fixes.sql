-- Review fixes.
-- Future functions in public are closed to everyone but their owner (PUBLIC has EXECUTE by default).
alter default privileges in schema public revoke execute on functions from public;

-- coach_write: always return "updated" (JSON null when missing), as the old backend did.
create or replace function public.coach_write(p_user uuid, p_mode text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_in_s   jsonb := case when jsonb_typeof(p_data -> 'sessions') = 'array' then p_data -> 'sessions' else '[]'::jsonb end;
  v_in_d   jsonb := case when jsonb_typeof(p_data -> 'daily') = 'array' then p_data -> 'daily' else '[]'::jsonb end;
  v_old    jsonb;
  v_meta   jsonb;
  v_tests  jsonb;
  v_lo     date;
  v_n_s    bigint;
  v_n_d    bigint;
begin
  if p_mode not in ('full', 'merge') then
    raise exception 'mode must be full or merge';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('coach_write:' || p_user::text, 0));

  select data into v_old from public.coach_meta where user_id = p_user;

  if p_mode = 'full' then
    if v_old is not null then
      insert into public.meta_history (user_id, data) values (p_user, v_old);
      delete from public.meta_history
       where user_id = p_user
         and id not in (select id from public.meta_history where user_id = p_user order by id desc limit 30);
    end if;
    v_meta := p_data - 'sessions' - 'daily';
    if jsonb_array_length(v_in_s) > 0 then
      select min((s ->> 'date')::date) into v_lo from jsonb_array_elements(v_in_s) s;
      delete from public.sessions where user_id = p_user and date >= v_lo;
    end if;
  else
    v_meta := coalesce(v_old, '{}'::jsonb);
    if jsonb_typeof(p_data -> 'tests') = 'array' then
      -- Merge by test + week: keep first-seen order, the later entry wins.
      select coalesce(jsonb_agg(t.v order by t.first_n), '[]'::jsonb) into v_tests
        from (
          select distinct on (e.k) e.v, min(e.n) over (partition by e.k) as first_n
            from (
              select x.v, x.n, coalesce(x.v ->> 'test', '') || '|' || coalesce(x.v ->> 'week', '') as k
                from jsonb_array_elements(
                       (case when jsonb_typeof(v_meta -> 'tests') = 'array' then v_meta -> 'tests' else '[]'::jsonb end)
                       || (p_data -> 'tests')
                     ) with ordinality as x(v, n)
            ) e
           order by e.k, e.n desc
        ) t;
      v_meta := v_meta || jsonb_build_object('tests', v_tests);
    end if;
    if coalesce(p_data ->> 'updated', '') <> '' then
      v_meta := v_meta || jsonb_build_object('updated', p_data -> 'updated');
    end if;
  end if;

  insert into public.coach_meta (user_id, data, updated, written_at)
  values (p_user, v_meta, v_meta ->> 'updated', now())
  on conflict (user_id) do update
    set data = excluded.data, updated = excluded.updated, written_at = excluded.written_at;

  insert into public.sessions (user_id, date, start, sport, "end", title, status,
                               planned_min, actual_min, km, avg_hr, avg_power, load, item)
  select distinct on (k.d, k.st, k.sp)
         p_user, k.d, k.st, k.sp, s.v ->> 'end', s.v ->> 'title', s.v ->> 'status',
         public.coach_num(s.v -> 'planned_min'),
         public.coach_num(s.v #> '{actual,min}'),
         public.coach_num(s.v #> '{actual,km}'),
         public.coach_num(s.v #> '{actual,avg_hr}'),
         public.coach_num(s.v #> '{actual,avg_power}'),
         public.coach_num(s.v #> '{actual,load}'),
         s.v
    from jsonb_array_elements(v_in_s) with ordinality as s(v, n)
   cross join lateral (
         select (s.v ->> 'date')::date as d, coalesce(s.v ->> 'start', '') as st, coalesce(s.v ->> 'sport', '') as sp
         ) k
   order by k.d, k.st, k.sp, s.n desc
  on conflict (user_id, date, start, sport) do update
    set "end" = excluded."end", title = excluded.title, status = excluded.status,
        planned_min = excluded.planned_min, actual_min = excluded.actual_min, km = excluded.km,
        avg_hr = excluded.avg_hr, avg_power = excluded.avg_power, load = excluded.load, item = excluded.item;

  insert into public.daily (user_id, date, sleep_score, sleep_hours, rhr_bpm, hrv_overnight_ms,
                            training_readiness, readiness_flag, item)
  select distinct on (k.d)
         p_user, k.d,
         public.coach_num(x.v -> 'sleep_score'),
         public.coach_num(x.v -> 'sleep_hours'),
         public.coach_num(x.v -> 'rhr_bpm'),
         public.coach_num(x.v -> 'hrv_overnight_ms'),
         public.coach_num(x.v -> 'training_readiness'),
         x.v ->> 'readiness_flag',
         x.v
    from jsonb_array_elements(v_in_d) with ordinality as x(v, n)
   cross join lateral (select (x.v ->> 'date')::date as d) k
   order by k.d, x.n desc
  on conflict (user_id, date) do update
    set sleep_score = excluded.sleep_score, sleep_hours = excluded.sleep_hours, rhr_bpm = excluded.rhr_bpm,
        hrv_overnight_ms = excluded.hrv_overnight_ms, training_readiness = excluded.training_readiness,
        readiness_flag = excluded.readiness_flag, item = excluded.item;

  select count(*) into v_n_s from public.sessions where user_id = p_user;
  select count(*) into v_n_d from public.daily where user_id = p_user;

  insert into public.updates (user_id, mode, summary)
  values (p_user, p_mode, jsonb_build_object(
    'updated', coalesce(v_meta -> 'updated', 'null'::jsonb), 'sessions', v_n_s, 'daily', v_n_d,
    'received', jsonb_build_object('sessions', jsonb_array_length(v_in_s), 'daily', jsonb_array_length(v_in_d)),
    'bytes', length(p_data::text)));
  delete from public.updates
   where user_id = p_user
     and id not in (select id from public.updates where user_id = p_user order by id desc limit 500);

  return jsonb_build_object(
    'ok', true, 'mode', p_mode, 'updated', coalesce(v_meta -> 'updated', 'null'::jsonb), 'sessions', v_n_s, 'daily', v_n_d,
    'received', jsonb_build_object('sessions', jsonb_array_length(v_in_s), 'daily', jsonb_array_length(v_in_d)));
end
$$;

revoke execute on function public.coach_write(uuid, text, jsonb) from public, anon, authenticated;
grant  execute on function public.coach_write(uuid, text, jsonb) to service_role;
