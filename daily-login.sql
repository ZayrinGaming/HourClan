begin;

create table if not exists public.clan_daily_login (
  member_id uuid primary key references auth.users(id) on delete cascade,
  last_claim_date date not null,
  cycle_day integer not null check (cycle_day between 1 and 7)
);

alter table public.clan_daily_login enable row level security;
revoke all on public.clan_daily_login from public,anon,authenticated;

create or replace function public.clan_daily_check_in(claim_today boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member uuid := auth.uid();
  today date := (clock_timestamp() at time zone 'America/New_York')::date;
  entry public.clan_daily_login%rowtype;
  claimed_now boolean := false;
  claimed_count integer := 0;
  payouts constant integer[] := array[200,500,1000,1500,2000,2500,5000];
begin
  if not exists(select 1 from auth.users where id=member and email_confirmed_at is not null) then
    raise insufficient_privilege;
  end if;

  if claim_today then
    insert into public.clan_daily_login as streak(member_id,last_claim_date,cycle_day)
    values (member,today,1)
    on conflict (member_id) do update set
      last_claim_date=excluded.last_claim_date,
      cycle_day=case when streak.last_claim_date=excluded.last_claim_date-1 and streak.cycle_day<7
        then streak.cycle_day+1 else 1 end
    where streak.last_claim_date<excluded.last_claim_date
    returning * into entry;
    claimed_now := found;
    if claimed_now then
      insert into public.shop_point_awards(request_id,member_id,awarded_by,points)
      values(gen_random_uuid(),member,'00000000-0000-0000-0000-000000000002',payouts[entry.cycle_day]);
    end if;
  end if;

  if not claimed_now then
    select * into entry from public.clan_daily_login where member_id=member;
  end if;
  if entry.last_claim_date>=today or (entry.last_claim_date=today-1 and entry.cycle_day<7) then
    claimed_count := entry.cycle_day;
  end if;

  return jsonb_build_object(
    'claimed_days',claimed_count,
    'claimed_today',coalesce(entry.last_claim_date>=today,false),
    'claimed_now',claimed_now,
    'points_today',case when entry.last_claim_date>=today then payouts[entry.cycle_day] else 0 end,
    'payouts',payouts
  );
end;
$$;

revoke execute on function public.clan_daily_check_in(boolean) from public,anon,authenticated;
grant execute on function public.clan_daily_check_in(boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
