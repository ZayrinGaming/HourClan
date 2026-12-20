begin;

create or replace function public.claim_discord_challenge_announcements()
returns table(challenge uuid,format text,channel text,team_one jsonb,team_two jsonb,mentions text[])
language sql security definer set search_path='' as $$
  select n.challenge,n.format,n.channel,first_team.players,second_team.players,n.mentions
  from public.claim_discord_challenge_notifications() n
  join public.clan_challenges c on c.id=n.challenge
  cross join lateral (
    select jsonb_agg(jsonb_build_object('discord_id',l.discord_id,
      'name',coalesce(nullif(p.gamertag,''),nullif(p.account_name,''),'Clan member')) order by a.seq) as players
    from unnest(c.team_one) with ordinality a(member,seq)
    left join public.clan_profiles p on p.user_id=a.member
    left join public.clan_discord_links l on l.member_id=a.member
  ) first_team
  cross join lateral (
    select jsonb_agg(jsonb_build_object('discord_id',l.discord_id,
      'name',coalesce(nullif(p.gamertag,''),nullif(p.account_name,''),'Clan member')) order by a.seq) as players
    from unnest(c.team_two) with ordinality a(member,seq)
    left join public.clan_profiles p on p.user_id=a.member
    left join public.clan_discord_links l on l.member_id=a.member
  ) second_team;
$$;

revoke execute on function public.claim_discord_challenge_announcements() from public,anon,authenticated;
grant execute on function public.claim_discord_challenge_announcements() to service_role;
notify pgrst, 'reload schema';

commit;
