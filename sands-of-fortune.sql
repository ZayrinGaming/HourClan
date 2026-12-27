-- Apply after clan-points-shop.sql.
begin;

create extension if not exists pgcrypto with schema extensions;

create table public.clan_sands_spins (
  request_id uuid primary key,
  member_id uuid not null references auth.users(id) on delete cascade,
  stake integer not null check (stake in (10,50,100)),
  reels integer[] not null check (cardinality(reels)=3 and reels <@ array[0,1,2,3]),
  payout integer not null check (payout between 0 and 2500),
  created_at timestamptz not null default now()
);
create index clan_sands_spins_member on public.clan_sands_spins(member_id);
alter table public.clan_sands_spins enable row level security;
revoke all on public.clan_sands_spins from public,anon,authenticated;

create or replace function public.clan_points_balance_for(member uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select (select coalesce(sum(a.points),0) from public.shop_point_awards a where a.member_id=member)
    + (select count(*)*100 from public.war_room_win_awards a where a.user_id=member)
    - (select coalesce(sum(c.points),0) from public.clan_reward_claims c
       where c.member_id=member and c.status in ('pending','fulfilled'))
    + (select coalesce(sum(s.payout-s.stake),0) from public.clan_sands_spins s where s.member_id=member);
$$;

create function public.sands_random_below(upper_bound integer)
returns integer language plpgsql volatile set search_path='' as $$
declare
  bytes bytea;
  draw integer;
begin
  if upper_bound is null or upper_bound not between 1 and 16777216 then raise invalid_parameter_value; end if;
  loop
    bytes:=extensions.gen_random_bytes(3);
    draw:=get_byte(bytes,0)*65536+get_byte(bytes,1)*256+get_byte(bytes,2);
    if draw < 16777216-16777216%upper_bound then return draw%upper_bound; end if;
  end loop;
end;
$$;

create function public.spin_sands_of_fortune(spin_id uuid,bet integer)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  caller uuid:=auth.uid();
  saved public.clan_sands_spins;
  roll integer;
  symbols integer[];
  winnings integer:=0;
begin
  if not exists(select 1 from auth.users u where u.id=caller and u.email_confirmed_at is not null)
    then raise insufficient_privilege; end if;
  if spin_id is null or bet is null or bet not in (10,50,100) then raise invalid_parameter_value; end if;

  -- Use the same per-account lock as reward redemptions.
  perform pg_advisory_xact_lock(hashtextextended(caller::text,6062026));
  select * into saved from public.clan_sands_spins s where s.request_id=spin_id;
  if found then
    if saved.member_id<>caller or saved.stake<>bet then raise invalid_parameter_value; end if;
  else
    if public.clan_points_balance_for(caller)<bet then
      raise exception 'You do not have enough Clan-Points for this spin.' using errcode='P0001';
    end if;

    if public.sands_random_below(500000)=0 then
      symbols:=array[0,0,0];
      winnings:=2500;
    else
      -- Encode all 63 other three-reel outcomes once, excluding the jackpot.
      roll:=public.sands_random_below(63)+1;
      symbols:=array[roll/16,(roll/4)%4,roll%4];
      if symbols[1]=symbols[2] and symbols[2]=symbols[3] then
        winnings:=bet * case bet when 10 then 2 when 50 then 5 when 100 then 10 end;
      end if;
    end if;
    insert into public.clan_sands_spins(request_id,member_id,stake,reels,payout)
    values(spin_id,caller,bet,symbols,winnings) returning * into saved;
  end if;
  return jsonb_build_object('reels',saved.reels,'payout',saved.payout,'stake',saved.stake,
    'jackpot',saved.payout=2500,'balance',public.clan_points_balance_for(caller)::text);
end;
$$;

revoke execute on function public.sands_random_below(integer),public.spin_sands_of_fortune(uuid,integer)
  from public,anon,authenticated;
grant execute on function public.spin_sands_of_fortune(uuid,integer) to authenticated;

notify pgrst, 'reload schema';
commit;
