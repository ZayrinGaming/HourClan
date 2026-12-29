begin;

create table if not exists public.clan_point_deductions (
  request_id uuid primary key,
  member_id uuid not null references auth.users(id) on delete cascade,
  removed_by uuid references auth.users(id) on delete set null,
  points integer not null check (points > 0),
  created_at timestamptz not null default now()
);

alter table public.clan_point_deductions enable row level security;
revoke all on public.clan_point_deductions from public, anon, authenticated;
create index if not exists clan_point_deductions_member_idx
  on public.clan_point_deductions (member_id);

create or replace function public.clan_points_balance_for(member uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select (select coalesce(sum(a.points),0) from public.shop_point_awards a where a.member_id=member)
    + (select count(*)*100 from public.war_room_win_awards a where a.user_id=member)
    - (select coalesce(sum(c.points),0) from public.clan_reward_claims c
       where c.member_id=member and c.status in ('pending','fulfilled'))
    + (select coalesce(sum(s.payout-s.stake),0) from public.clan_sands_spins s where s.member_id=member)
    + (select coalesce(sum(h.payout-5),0) from public.clan_hour21_rounds h where h.member_id=member)
    + (select coalesce(sum(e.delta),0) from public.clan_relic_ledger e where e.member_id=member)
    - (select coalesce(sum(f.points),0) from public.clan_player_bounty_funding f
       join public.clan_player_bounties b on b.id=f.bounty_id
       where f.contributor_id=member and (b.target_id is not null or b.match_id is not null))
    + (select coalesce(sum(b.total),0) from public.clan_player_bounties b where b.winner_id=member)
    - (select coalesce(sum(s.points),0) from public.clan_match_prediction_stakes s
       join public.clan_match_prediction_pots b on b.id=s.challenge_id
       where s.contributor_id=member and not b.refunded)
    + (select coalesce(sum(p.payout),0) from public.clan_match_prediction_payouts p where p.contributor_id=member)
    - (select coalesce(sum(f.points),0) from public.clan_match_bet_funding f
       join public.clan_challenges c on c.id=f.challenge_id
       where f.contributor_id=member and f.legacy_paid and c.status<>'cancelled'
       and (c.status<>'closed' or c.outcome is distinct from 'draw'))
    + (select coalesce(sum(b.total/cardinality(w.side) +
       case when w.side[1]=member then b.total%cardinality(w.side) else 0 end),0)
       from public.clan_challenges c
       join (select f.challenge_id,sum(f.points) as total from public.clan_match_bet_funding f
             where f.legacy_paid group by f.challenge_id) b on b.challenge_id=c.id
       cross join lateral (select case c.outcome when 'one' then c.team_one when 'two' then c.team_two end as side) w
       where c.status='closed' and member=any(w.side))
    - (select coalesce(sum(d.points),0) from public.clan_point_deductions d where d.member_id=member);
$$;

create or replace function public.remove_clan_points(target_id uuid, point_amount integer, award_request_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  admin_id uuid := auth.uid();
  prior public.clan_point_deductions;
begin
  if admin_id is null or public.can_admin_site_section('clan-points') is not true then
    raise insufficient_privilege;
  end if;
  if target_id is null or point_amount is null or point_amount <= 0 or award_request_id is null then
    raise exception 'Choose a member and enter a positive points amount.' using errcode='22023';
  end if;
  if not exists (select 1 from auth.users u where u.id=target_id and u.email is not null) then
    raise exception 'Member account was not found.' using errcode='P0002';
  end if;

  -- Use the same member lock as Vault redemptions.
  perform pg_advisory_xact_lock(hashtextextended(target_id::text,6062026));
  select * into prior from public.clan_point_deductions d where d.request_id=award_request_id;
  if found then
    if prior.member_id=target_id and prior.removed_by=admin_id and prior.points=point_amount then return; end if;
    raise exception 'This request ID has already been used.' using errcode='22023';
  end if;
  if public.clan_points_balance_for(target_id) < point_amount then
    raise exception 'Insufficient Clan-Points.' using errcode='P0001';
  end if;

  insert into public.clan_point_deductions (request_id,member_id,removed_by,points)
  values (award_request_id,target_id,admin_id,point_amount);
end;
$$;

revoke execute on function public.remove_clan_points(uuid,integer,uuid) from public, anon, authenticated;
grant execute on function public.remove_clan_points(uuid,integer,uuid) to authenticated;

commit;
