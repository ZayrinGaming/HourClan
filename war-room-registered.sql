begin;

-- Keep the recorded results and balances while limiting the site board to confirmed members.
create or replace view public.war_room_registered_players
with (security_barrier = true) as
select p.gamertag, p.gamertag_key as tag_key,
  coalesce(r.win_streak,0) as win_streak,
  coalesce(r.loss_streak,0) as loss_streak,
  coalesce(r.wins,0) as wins,
  coalesce(r.losses,0) as losses,
  coalesce(r.draws,0) as draws,
  coalesce(r.dog_tags,0) as dog_tags
from public.clan_profiles p
join auth.users u on u.id=p.user_id
left join public.war_room_players r on r.tag_key=p.gamertag_key
where p.gamertag_key is not null and u.email_confirmed_at is not null;

create or replace view public.war_room_registered_matches
with (security_barrier = true) as
select m.id, m.player_one, m.player_two, m.outcome, m.recorded_at, m.claimed_bounty
from public.war_room_matches m
where exists (select 1 from public.war_room_registered_players p where p.tag_key=m.player_one)
  and exists (select 1 from public.war_room_registered_players p where p.tag_key=m.player_two);

revoke all on public.war_room_registered_players,public.war_room_registered_matches from public,anon,authenticated;
grant select on public.war_room_registered_players,public.war_room_registered_matches to authenticated;
notify pgrst, 'reload schema';

commit;
