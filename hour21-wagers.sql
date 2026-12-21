-- Apply after sands-of-fortune.sql.
begin;

create table public.clan_hour21_rounds (
  id uuid primary key,
  member_id uuid not null references auth.users(id) on delete cascade,
  deck integer[] not null check (cardinality(deck)=52),
  player_cards integer[] not null,
  dealer_cards integer[] not null,
  outcome text not null check (outcome in ('playing','win','loss','push')),
  payout integer generated always as (case outcome when 'win' then 8 when 'push' then 5 else 0 end) stored,
  created_at timestamptz not null default now()
);
create unique index clan_hour21_one_active on public.clan_hour21_rounds(member_id) where outcome='playing';
create index clan_hour21_member on public.clan_hour21_rounds(member_id,created_at desc);
alter table public.clan_hour21_rounds enable row level security;
revoke all on public.clan_hour21_rounds from public,anon,authenticated;

create or replace function public.clan_points_balance_for(member uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select (select coalesce(sum(a.points),0) from public.shop_point_awards a where a.member_id=member)
    + (select count(*)*100 from public.war_room_win_awards a where a.user_id=member)
    - (select coalesce(sum(c.points),0) from public.clan_reward_claims c
       where c.member_id=member and c.status in ('pending','fulfilled'))
    + (select coalesce(sum(s.payout-s.stake),0) from public.clan_sands_spins s where s.member_id=member)
    + (select coalesce(sum(h.payout-5),0) from public.clan_hour21_rounds h where h.member_id=member);
$$;

create function public.hour21_total(cards integer[])
returns integer language sql immutable set search_path='' as $$
  with totals as (
    select coalesce(sum(least(card%13+1,10)),0)::integer as low,
      bool_or(card%13=0) as has_ace from unnest(cards) as codes(card) where card is not null
  )
  select low+case when has_ace and low<=11 then 10 else 0 end from totals;
$$;

create function public.play_clan_hour21(action text,hand_id uuid default null,expected_count integer default null,previous_hand_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  caller uuid:=auth.uid();
  round public.clan_hour21_rounds;
  cards integer[];
  swap integer;
  hold integer;
  player_total integer;
  dealer_total integer;
  dealer_visible integer[];
begin
  if not exists(select 1 from auth.users u where u.id=caller and u.email_confirmed_at is not null)
    then raise insufficient_privilege; end if;
  if action is null or action not in ('status','deal','hit','stand') or (action<>'status' and hand_id is null)
     or (action in ('hit','stand') and expected_count is null) then raise invalid_parameter_value; end if;

  perform pg_advisory_xact_lock(hashtextextended(caller::text,6062026));
  if action='status' then
    select * into round from public.clan_hour21_rounds h where h.member_id=caller
    order by (h.outcome='playing') desc,h.created_at desc,h.id desc limit 1;
    if not found then return jsonb_build_object('balance',public.clan_points_balance_for(caller)::text); end if;
  elsif action='deal' then
    select * into round from public.clan_hour21_rounds h where h.id=hand_id and h.member_id=caller;
    if not found then
      select * into round from public.clan_hour21_rounds h where h.member_id=caller
      order by (h.outcome='playing') desc,h.created_at desc,h.id desc limit 1;
      if round.outcome is distinct from 'playing' and round.id is not distinct from previous_hand_id then
        if public.clan_points_balance_for(caller)<5 then
          raise exception 'You need 5 Clan-Points to deal a hand.' using errcode='P0001';
        end if;
        cards:=array(select generate_series(0,51));
        for slot in reverse 52..2 loop
          swap:=public.sands_random_below(slot)+1;
          hold:=cards[slot]; cards[slot]:=cards[swap]; cards[swap]:=hold;
        end loop;
        player_total:=public.hour21_total(array[cards[1],cards[3]]);
        dealer_total:=public.hour21_total(array[cards[2],cards[4]]);
        insert into public.clan_hour21_rounds(id,member_id,deck,player_cards,dealer_cards,outcome)
        values(hand_id,caller,cards,array[cards[1],cards[3]],array[cards[2],cards[4]],
          case when player_total=21 and dealer_total=21 then 'push'
            when player_total=21 then 'win' when dealer_total=21 then 'loss' else 'playing' end)
        returning * into round;
      end if;
    end if;
  else
    select * into round from public.clan_hour21_rounds h where h.id=hand_id and h.member_id=caller;
    if not found then raise invalid_parameter_value; end if;
    if round.outcome='playing' and expected_count=cardinality(round.player_cards) then
      if action='hit' then
        round.player_cards:=array_append(round.player_cards,
          round.deck[cardinality(round.player_cards)+cardinality(round.dealer_cards)+1]);
      end if;
      player_total:=public.hour21_total(round.player_cards);
      if player_total>21 then
        round.outcome:='loss';
      elsif action='stand' or player_total=21 then
        dealer_total:=public.hour21_total(round.dealer_cards);
        while dealer_total<17 loop
          round.dealer_cards:=array_append(round.dealer_cards,
            round.deck[cardinality(round.player_cards)+cardinality(round.dealer_cards)+1]);
          dealer_total:=public.hour21_total(round.dealer_cards);
        end loop;
        round.outcome:=case when dealer_total>21 or player_total>dealer_total then 'win'
          when dealer_total=player_total then 'push' else 'loss' end;
      end if;
      update public.clan_hour21_rounds h set player_cards=round.player_cards,
        dealer_cards=round.dealer_cards,outcome=round.outcome where h.id=round.id returning * into round;
    end if;
  end if;

  dealer_visible:=case when round.outcome='playing' then array[round.dealer_cards[1],null::integer] else round.dealer_cards end;
  return jsonb_build_object('id',round.id,'player',round.player_cards,'dealer',dealer_visible,
    'player_total',public.hour21_total(round.player_cards),'dealer_total',public.hour21_total(dealer_visible),
    'outcome',round.outcome,'payout',round.payout,'balance',public.clan_points_balance_for(caller)::text);
end;
$$;

revoke execute on function public.hour21_total(integer[]),public.play_clan_hour21(text,uuid,integer,uuid) from public,anon,authenticated;
grant execute on function public.play_clan_hour21(text,uuid,integer,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
