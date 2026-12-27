-- Apply after clan-event-birthdays.sql.
begin;

create function public.list_upcoming_clan_birthdays(from_day date)
returns table(account_name text,calendar_date date)
language sql stable security definer set search_path='' as $$
  select b.account_name,b.calendar_date
  from generate_series(date_trunc('month',from_day::timestamp),
    date_trunc('month',from_day::timestamp)+interval '1 year',interval '1 month') as months(month_start)
  cross join lateral public.list_clan_event_birthdays(months.month_start::date) b
  where b.calendar_date>=from_day and b.calendar_date<from_day+interval '1 year'
  order by b.calendar_date,lower(b.account_name);
$$;

revoke execute on function public.list_upcoming_clan_birthdays(date) from public,anon,authenticated;
grant execute on function public.list_upcoming_clan_birthdays(date) to authenticated;

notify pgrst, 'reload schema';
commit;
