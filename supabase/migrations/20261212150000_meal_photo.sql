-- coach_daily_swap: an atomic compare-and-swap of one daily item, for the meal-photo function.
-- The function reads the day's item, merges the meal in JS, and sends back what it read (p_expect, null = no row)
-- with the new item. If the day changed in between, nothing is written and the answer is {"ok":false,"error":"conflict"}.
-- Otherwise the write goes through coach_write (merge), so the columns and the updates log stay as for the coach.
create function public.coach_daily_swap(p_user uuid, p_date date, p_expect jsonb, p_item jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('coach_write:' || p_user::text, 0)); -- the same lock as coach_write (re-entrant)

  if p_item ->> 'date' is distinct from p_date::text then
    raise exception 'p_item.date must be p_date';
  end if;

  if (select d.item from public.daily d where d.user_id = p_user and d.date = p_date)
     is distinct from nullif(p_expect, 'null'::jsonb) then
    return jsonb_build_object('ok', false, 'error', 'conflict');
  end if;

  return public.coach_write(p_user, 'merge', jsonb_build_object('daily', jsonb_build_array(p_item)));
end
$$;

revoke execute on function public.coach_daily_swap(uuid, date, jsonb, jsonb) from public, anon, authenticated;
grant  execute on function public.coach_daily_swap(uuid, date, jsonb, jsonb) to service_role;
