begin;

create table public.clan_player_bounties (
  id uuid primary key default gen_random_uuid(),
  target_id uuid references auth.users(id) on delete set null,
  target_name text not null,
  total bigint not null check(total>0),
  match_id uuid unique references public.war_room_matches(id),
  winner_id uuid references auth.users(id) on delete set null,
  winner_name text,
  paid_at timestamptz
);
create unique index clan_player_bounties_active on public.clan_player_bounties(target_id)
  where match_id is null;
create index clan_player_bounties_winner on public.clan_player_bounties(winner_id);

create table public.clan_player_bounty_funding (
  id uuid primary key,
  bounty_id uuid not null references public.clan_player_bounties(id),
  contributor_id uuid references auth.users(id) on delete set null,
  target_key text not null,
  points integer not null check(points>0)
);
create index clan_player_bounty_funding_member on public.clan_player_bounty_funding(contributor_id);
alter table public.clan_player_bounties enable row level security;
alter table public.clan_player_bounty_funding enable row level security;
revoke all on public.clan_player_bounties,public.clan_player_bounty_funding from public,anon,authenticated;

create or replace function public.clan_points_balance_for(member uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select (select coalesce(sum(a.points),0) from public.shop_point_awards a where a.member_id=member)
    + (select count(*)*100 from public.war_room_win_awards a where a.user_id=member)
    - (select coalesce(sum(c.points),0) from public.clan_reward_claims c where c.member_id=member and c.status in ('pending','fulfilled'))
    + (select coalesce(sum(s.payout-s.stake),0) from public.clan_sands_spins s where s.member_id=member)
    + (select coalesce(sum(h.payout-5),0) from public.clan_hour21_rounds h where h.member_id=member)
    + (select coalesce(sum(e.delta),0) from public.clan_relic_ledger e where e.member_id=member)
    - (select coalesce(sum(f.points),0) from public.clan_player_bounty_funding f join public.clan_player_bounties b on b.id=f.bounty_id
       where f.contributor_id=member and (b.target_id is not null or b.match_id is not null))
    + (select coalesce(sum(b.total),0) from public.clan_player_bounties b where b.winner_id=member);
$$;

create function public.fund_clan_player_bounty(request_id uuid,target_tag text,amount integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  member uuid:=auth.uid();
  tag text:=lower(btrim(target_tag));
  target uuid;
  display_name text;
  pot uuid;
  prior public.clan_player_bounty_funding%rowtype;
begin
  if request_id is null or tag is null or length(tag) not between 1 and 32 or amount is null or amount<1 then
    raise invalid_parameter_value;
  end if;
  -- Serialize funding with the War Room transaction that can close a pot.
  perform pg_advisory_xact_lock(584792318);
  member := public.lock_clan_relic_member();
  select * into prior from public.clan_player_bounty_funding f where f.id=request_id;
  if found then
    if prior.contributor_id is distinct from member or prior.target_key<>tag or prior.points<>amount then
      raise invalid_parameter_value;
    end if;
    return prior.bounty_id;
  end if;
  select p.user_id,p.gamertag into target,display_name
  from public.clan_profiles p join auth.users u on u.id=p.user_id
  where p.gamertag_key=tag and u.email_confirmed_at is not null for key share of u;
  if target is null then raise no_data_found; end if;
  if target=member then raise invalid_parameter_value; end if;
  if public.clan_points_balance_for(member)<amount then
    raise exception 'Insufficient Clan-Points' using errcode='P0001';
  end if;
  insert into public.clan_player_bounties as b(target_id,target_name,total)
  values(target,display_name,amount)
  on conflict(target_id) where match_id is null
  do update set total=b.total+excluded.total,target_name=excluded.target_name
  returning id into pot;
  insert into public.clan_player_bounty_funding values(request_id,pot,member,tag,amount);
  return pot;
end;
$$;

create function public.pay_clan_player_bounty()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  recorded public.war_room_matches%rowtype;
  target uuid;
  winning_name text;
begin
  select * into recorded from public.war_room_matches where id=new.match_id;
  if recorded.outcome not in ('one','two') then return new; end if;
  select p.user_id into target from public.clan_profiles p
  where p.gamertag_key=case recorded.outcome when 'one' then recorded.player_two else recorded.player_one end;
  if target is null or target=new.user_id then return new; end if;
  select p.gamertag into winning_name from public.clan_profiles p where p.user_id=new.user_id;
  update public.clan_player_bounties b
  set match_id=new.match_id,winner_id=new.user_id,winner_name=winning_name,paid_at=now()
  where b.target_id=target and b.match_id is null;
  return new;
end;
$$;
create trigger pay_clan_player_bounty after insert on public.war_room_win_awards
  for each row execute function public.pay_clan_player_bounty();

create function public.list_clan_player_bounties()
returns table (gamertag text,tag_key text,points bigint,winner text,paid_at timestamptz)
language sql stable security definer set search_path='' as $$
  select coalesce(p.gamertag,b.target_name),p.gamertag_key,b.total,b.winner_name,b.paid_at
  from public.clan_player_bounties b left join public.clan_profiles p on p.user_id=b.target_id
  where (b.target_id is not null and b.match_id is null) or b.paid_at>=now()-interval '14 days'
  order by b.paid_at desc nulls first,b.total desc,b.id;
$$;
revoke execute on function public.fund_clan_player_bounty(uuid,text,integer),public.pay_clan_player_bounty(),
  public.list_clan_player_bounties() from public,anon,authenticated;
grant execute on function public.fund_clan_player_bounty(uuid,text,integer),public.list_clan_player_bounties() to authenticated;
notify pgrst, 'reload schema';
commit;
