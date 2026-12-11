-- Coach: tables, row level security and the write/read functions used by the coach-api edge function.
-- The browser only ever SELECTs its own rows. All writes go through coach_write (service_role only).

-- ---------- tables ----------
create table public.coach_meta (
  user_id    uuid primary key references auth.users on delete cascade,
  data       jsonb not null,           -- everything in coach_data.json except sessions and daily
  updated    text,                     -- data.updated as sent (ISO datetime with offset)
  written_at timestamptz not null default now()
);

create table public.sessions (
  user_id     uuid not null references auth.users on delete cascade,
  date        date not null,
  start       text not null default '',
  sport       text not null default '',
  "end"       text,
  title       text,
  status      text,
  planned_min numeric,
  actual_min  numeric,
  km          numeric,
  avg_hr      numeric,
  avg_power   numeric,
  load        numeric,
  item        jsonb not null,          -- the full session object; this is what the app reads
  primary key (user_id, date, start, sport)
);

create table public.daily (
  user_id            uuid not null references auth.users on delete cascade,
  date               date not null,
  sleep_score        numeric,
  sleep_hours        numeric,
  rhr_bpm            numeric,
  hrv_overnight_ms   numeric,
  training_readiness numeric,
  readiness_flag     text,
  item               jsonb not null,   -- the full daily object; this is what the app reads
  primary key (user_id, date)
);

create table public.meta_history (
  id       bigint generated always as identity primary key,
  user_id  uuid not null references auth.users on delete cascade,
  data     jsonb not null,             -- the meta before a full write; the last 30 are kept
  saved_at timestamptz not null default now()
);
create index on public.meta_history (user_id, id desc);

create table public.updates (
  id      bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade,
  at      timestamptz not null default now(),
  mode    text not null,
  summary jsonb not null               -- {updated, sessions, daily, received, bytes}; the last 500 are kept
);
create index on public.updates (user_id, id desc);

-- ---------- access: read own rows, nothing else ----------
alter table public.coach_meta   enable row level security;
alter table public.sessions     enable row level security;
alter table public.daily        enable row level security;
alter table public.meta_history enable row level security;
alter table public.updates      enable row level security;

create policy "own rows" on public.coach_meta   for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows" on public.sessions     for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows" on public.daily        for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows" on public.meta_history for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows" on public.updates      for select to authenticated using ((select auth.uid()) = user_id);

-- Defense in depth: even without a policy, the API roles cannot write.
revoke all on public.coach_meta, public.sessions, public.daily, public.meta_history, public.updates from anon;
revoke all on public.coach_meta, public.sessions, public.daily, public.meta_history, public.updates from authenticated;
grant select on public.coach_meta, public.sessions, public.daily, public.meta_history, public.updates to authenticated;
revoke all on sequence public.meta_history_id_seq, public.updates_id_seq from anon, authenticated;

-- Future objects in public are closed to the API roles until a migration opens them on purpose.
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

-- ---------- helpers ----------
-- A JSON number as numeric; anything else (missing, null, text) as null, so a bad value never fails a write.
create function public.coach_num(j jsonb) returns numeric
language sql immutable set search_path = ''
as $$ select case when jsonb_typeof(j) = 'number' then (j #>> '{}')::numeric end $$;

-- ---------- write ----------
-- Same semantics as the old Apps Script backend, in one transaction, one writer per user at a time.
--   full:  snapshot the old meta, replace the meta, replace sessions from the earliest payload date onward.
--   merge: upsert sessions by date+start+sport, merge tests by test+week, copy `updated`.
--   both:  daily is upserted by date. A session listed twice in the payload keeps the last one.
create function public.coach_write(p_user uuid, p_mode text, p_data jsonb) returns jsonb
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
    'updated', v_meta -> 'updated', 'sessions', v_n_s, 'daily', v_n_d,
    'received', jsonb_build_object('sessions', jsonb_array_length(v_in_s), 'daily', jsonb_array_length(v_in_d)),
    'bytes', length(p_data::text)));
  delete from public.updates
   where user_id = p_user
     and id not in (select id from public.updates where user_id = p_user order by id desc limit 500);

  return jsonb_build_object(
    'ok', true, 'mode', p_mode, 'updated', v_meta -> 'updated', 'sessions', v_n_s, 'daily', v_n_d,
    'received', jsonb_build_object('sessions', jsonb_array_length(v_in_s), 'daily', jsonb_array_length(v_in_d)));
end
$$;

-- ---------- read (for the coach bot) ----------
-- {data: <the whole coach_data.json> or null, updates: [last 10 writes]}
create function public.coach_read(p_user uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'data', (select m.data || jsonb_build_object(
               'sessions', coalesce((select jsonb_agg(s.item order by s.date, s.start, s.sport)
                                       from public.sessions s where s.user_id = p_user), '[]'::jsonb),
               'daily',    coalesce((select jsonb_agg(d.item order by d.date)
                                       from public.daily d where d.user_id = p_user), '[]'::jsonb))
               from public.coach_meta m where m.user_id = p_user),
    'updates', coalesce((select jsonb_agg(jsonb_build_object(
                            'received_at', u.at, 'mode', u.mode, 'updated', u.summary -> 'updated',
                            'sessions', u.summary -> 'sessions', 'daily', u.summary -> 'daily') order by u.id desc)
                           from (select * from public.updates where user_id = p_user order by id desc limit 10) u),
                        '[]'::jsonb))
$$;

-- Only the edge function (service_role) may call these.
revoke execute on function public.coach_num(jsonb)                 from public, anon, authenticated;
revoke execute on function public.coach_write(uuid, text, jsonb)   from public, anon, authenticated;
revoke execute on function public.coach_read(uuid)                 from public, anon, authenticated;
grant  execute on function public.coach_write(uuid, text, jsonb)   to service_role;
grant  execute on function public.coach_read(uuid)                 to service_role;
