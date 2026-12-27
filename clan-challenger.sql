begin;

create table public.clan_challenges (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null,
  mode text not null check (mode in ('1v1','2v2')),
  team_one uuid[] not null,
  team_two uuid[] not null,
  accepted_by uuid[] not null,
  status text not null default 'open' check (status in ('open','accepted','closed','cancelled')),
  created_at timestamptz not null default now(),
  result_id uuid unique,
  outcome text check (outcome in ('one','two','draw')),
  finished_at timestamptz,
  check (cardinality(team_one)=cardinality(team_two) and cardinality(team_one)=case mode when '1v1' then 1 else 2 end),
  check (created_by=team_one[1])
);
create index clan_challenges_active on public.clan_challenges(created_at desc,id desc)
  where status in ('open','accepted');
create table public.clan_challenge_art_attempts (
  challenge_id uuid primary key references public.clan_challenges(id),
  member_id uuid not null,
  attempts smallint not null default 1,
  last_attempt timestamptz not null default now()
);
alter table public.clan_challenges enable row level security;
alter table public.clan_challenge_art_attempts enable row level security;
revoke all on public.clan_challenges,public.clan_challenge_art_attempts from public,anon,authenticated;

create function public.create_clan_challenge(request_id uuid, match_mode text, partner uuid, opponent uuid, second_opponent uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  first_team uuid[];
  second_team uuid[];
  players uuid[];
begin
  if caller is null then raise insufficient_privilege; end if;
  if request_id is null or match_mode is null or match_mode not in ('1v1','2v2') or opponent is null
    or (match_mode='2v2' and (partner is null or second_opponent is null))
    or (match_mode='1v1' and (partner is not null or second_opponent is not null)) then
    raise exception 'Choose opponents for the selected match format.' using errcode='22023';
  end if;
  first_team := case match_mode when '1v1' then array[caller] else array[caller,partner] end;
  second_team := case match_mode when '1v1' then array[opponent] else array[opponent,second_opponent] end;
  players := first_team||second_team;
  if (select count(distinct player) from unnest(players) as p(player)) <> cardinality(players) then
    raise exception 'Choose a different member for each slot.' using errcode='22023';
  end if;
  if (select count(*) from public.clan_profiles p join auth.users u on p.user_id=u.id
    where p.user_id=any(players) and u.email_confirmed_at is not null) <> cardinality(players) then
    raise exception 'Each player needs a confirmed member account.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(584792318);
  if exists (select 1 from public.clan_challenges c where c.id=request_id) then
    if exists (select 1 from public.clan_challenges c where c.id=request_id and c.created_by=caller
      and c.mode=match_mode and c.team_one=first_team and c.team_two=second_team) then return request_id; end if;
    raise exception 'Challenge request already used.' using errcode='22023';
  end if;
  if exists(select 1 from public.clan_challenges c where c.mode=match_mode and c.status in ('open','accepted')
    and ((c.team_one @> first_team and c.team_two @> second_team)
      or (c.team_one @> second_team and c.team_two @> first_team))) then
    raise exception 'These teams already have an active challenge.' using errcode='22023';
  end if;
  insert into public.clan_challenges(id,created_by,mode,team_one,team_two,accepted_by)
  values(request_id,caller,match_mode,first_team,second_team,array[caller]);
  return request_id;
end;
$$;

create function public.list_clan_challenges(page_offset integer default 0, chosen_id uuid default null)
returns table(id uuid,mode text,status text,team_one_names text[],team_two_names text[],created_at timestamptz,
  your_action text,can_generate boolean)
language sql stable security definer set search_path='' as $$
  select c.id,c.mode,c.status,
    array(select coalesce(p.gamertag,p.account_name,'Former member')
      from unnest(c.team_one) with ordinality a(member,seq)
      left join public.clan_profiles p on p.user_id=a.member order by a.seq),
    array(select coalesce(p.gamertag,p.account_name,'Former member')
      from unnest(c.team_two) with ordinality a(member,seq)
      left join public.clan_profiles p on p.user_id=a.member order by a.seq),
    c.created_at,
    case when c.created_by=auth.uid() then 'cancel'
      when auth.uid()=any(c.team_one||c.team_two) and not auth.uid()=any(c.accepted_by) then 'respond'
      when auth.uid()=any(c.team_one||c.team_two) then 'withdraw' end,
    c.created_by=auth.uid()
  from public.clan_challenges c
  where auth.uid() is not null and c.status in ('open','accepted') and (chosen_id is null or c.id=chosen_id)
  order by c.created_at desc,c.id desc limit 25 offset greatest(coalesce(page_offset,0),0);
$$;

create function public.respond_to_clan_challenge(challenge_id uuid, decision text)
returns void language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  challenge public.clan_challenges;
begin
  if caller is null or decision is null or decision not in ('accept','decline','cancel') then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(584792318);
  select * into challenge from public.clan_challenges c where c.id=challenge_id and c.status in ('open','accepted') for update;
  if not found or not caller=any(challenge.team_one||challenge.team_two)
    or (decision='cancel' and caller<>challenge.created_by) then raise insufficient_privilege; end if;
  if decision='accept' then
    if caller=any(challenge.accepted_by) then return; end if;
    challenge.accepted_by := array_append(challenge.accepted_by,caller);
    update public.clan_challenges set accepted_by=challenge.accepted_by,
      status=case when cardinality(challenge.accepted_by)=cardinality(team_one||team_two) then 'accepted' else 'open' end
    where id=challenge_id;
  else
    update public.clan_challenges set status='cancelled',finished_at=now() where id=challenge_id;
  end if;
end;
$$;

create function public.clan_challenge_art_visible(challenge_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and exists(
    select 1 from public.clan_challenges c where c.id=challenge_id and c.status in ('open','accepted'));
$$;

create function public.claim_clan_challenge_art(challenge_id uuid)
returns text language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  match_mode text;
  previous public.clan_challenge_art_attempts;
begin
  if caller is null then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(584792319);
  select c.mode into match_mode from public.clan_challenges c where c.id=challenge_id and
    c.created_by=caller and c.status in ('open','accepted');
  if not found then raise insufficient_privilege; end if;
  select a.* into previous from public.clan_challenge_art_attempts a where a.challenge_id=claim_clan_challenge_art.challenge_id;
  if found and (previous.attempts>=3 or previous.last_attempt>now()-interval '1 minute') then return null; end if;
  if (select count(*) from public.clan_challenge_art_attempts a where a.last_attempt>now()-interval '24 hours')>=20
    or (select count(*) from public.clan_challenge_art_attempts a where a.member_id=caller and a.last_attempt>now()-interval '24 hours')>=5 then
    return null;
  end if;
  if previous.challenge_id is null then
    insert into public.clan_challenge_art_attempts(challenge_id,member_id) values(challenge_id,caller);
  else
    update public.clan_challenge_art_attempts a set attempts=a.attempts+1,last_attempt=now()
    where a.challenge_id=claim_clan_challenge_art.challenge_id;
  end if;
  return match_mode;
end;
$$;

create function public.close_challenge_for_war_room_result()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.clan_challenges c
  set status='closed', finished_at=now(),result_id=new.id,
    outcome=case when first_profile.gamertag_key=new.player_one or new.outcome='draw' then new.outcome
      when new.outcome='one' then 'two' else 'one' end
  from public.clan_profiles first_profile,public.clan_profiles second_profile
  where c.mode='1v1' and c.status in ('open','accepted')
    and first_profile.user_id=c.team_one[1] and second_profile.user_id=c.team_two[1]
    and ((first_profile.gamertag_key=new.player_one and second_profile.gamertag_key=new.player_two)
      or (first_profile.gamertag_key=new.player_two and second_profile.gamertag_key=new.player_one));
  return new;
end;
$$;
create trigger close_challenge_for_war_room_result
after insert on public.war_room_matches for each row execute function public.close_challenge_for_war_room_result();

create function public.submit_clan_challenge_result(challenge_id uuid, request_id uuid, result text)
returns text language plpgsql security definer set search_path='' as $$
declare
  challenge public.clan_challenges;
  first_tag text;
  second_tag text;
  disposition text := 'closed';
begin
  if not public.can_admin_site_section('war-room') then raise insufficient_privilege; end if;
  if request_id is null or result is null or result not in ('one','two','draw') then
    raise exception 'Choose a match outcome.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(584792318);
  select * into challenge from public.clan_challenges c where c.id=challenge_id for update;
  if not found then raise exception 'Challenge not found.' using errcode='22023'; end if;
  if challenge.status='closed' and challenge.result_id=request_id and challenge.outcome=result then return 'closed'; end if;
  if challenge.status not in ('open','accepted') then raise exception 'Challenge is no longer active.' using errcode='22023'; end if;
  if challenge.mode='1v1' then
    select p.gamertag into first_tag from public.clan_profiles p where p.user_id=challenge.team_one[1];
    select p.gamertag into second_tag from public.clan_profiles p where p.user_id=challenge.team_two[1];
    if first_tag is not null and second_tag is not null then
      if exists(select 1 from public.war_room_matches m where m.id=request_id) then
        raise exception 'Match request already used.' using errcode='22023';
      end if;
      disposition := public.record_war_room_match(request_id,first_tag,second_tag,result);
    else
      disposition := 'missing-gamertag';
    end if;
  end if;
  update public.clan_challenges set status='closed',finished_at=now(),result_id=request_id,outcome=result where id=challenge_id;
  return disposition;
end;
$$;

revoke execute on function public.create_clan_challenge(uuid,text,uuid,uuid,uuid),
  public.list_clan_challenges(integer,uuid),public.respond_to_clan_challenge(uuid,text),
  public.clan_challenge_art_visible(uuid),public.claim_clan_challenge_art(uuid),
  public.close_challenge_for_war_room_result(),public.submit_clan_challenge_result(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.create_clan_challenge(uuid,text,uuid,uuid,uuid),
  public.list_clan_challenges(integer,uuid),public.respond_to_clan_challenge(uuid,text),
  public.clan_challenge_art_visible(uuid),public.claim_clan_challenge_art(uuid),
  public.submit_clan_challenge_result(uuid,uuid,text) to authenticated;

commit;
