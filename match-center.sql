begin;

create table if not exists public.clan_profile_characters (
  member_id uuid primary key references auth.users(id) on delete cascade,
  style text not null check (style in ('neutral','male','female'))
);
alter table public.clan_profile_characters enable row level security;
revoke all on public.clan_profile_characters from public,anon,authenticated;
grant select on public.clan_profile_characters to authenticated;
drop policy if exists read_clan_profile_characters on public.clan_profile_characters;
create policy read_clan_profile_characters on public.clan_profile_characters for select to authenticated using (true);

create or replace function public.set_clan_profile_character(new_style text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if new_style is null or new_style not in ('neutral','male','female') then raise invalid_parameter_value; end if;
  insert into public.clan_profile_characters(member_id,style) values(auth.uid(),new_style)
  on conflict (member_id) do update set style=excluded.style;
end;
$$;
revoke execute on function public.set_clan_profile_character(text) from public,anon,authenticated;
grant execute on function public.set_clan_profile_character(text) to authenticated;

create or replace function public.read_match_center_characters(challenge_ids uuid[])
returns table(challenge_id uuid,one text,two text)
language sql stable security definer set search_path='' as $$
  select c.id,coalesce(a.style,'neutral'),coalesce(b.style,'neutral')
  from public.clan_challenges c
  left join public.clan_profile_characters a on a.member_id=c.team_one[1]
  left join public.clan_profile_characters b on b.member_id=c.team_two[1]
  where auth.uid() is not null and c.mode='1v1' and c.status='accepted'
    and c.id=any(challenge_ids)
  limit 25;
$$;
revoke execute on function public.read_match_center_characters(uuid[]) from public,anon,authenticated;
grant execute on function public.read_match_center_characters(uuid[]) to authenticated;

create table if not exists public.clan_free_picks (
  challenge_id uuid not null references public.clan_challenges(id) on delete cascade,
  member_id uuid not null references auth.users(id) on delete cascade,
  side text not null check (side in ('one','two')),
  award_id uuid not null unique default gen_random_uuid(),
  primary key (challenge_id,member_id)
);
create table if not exists public.clan_match_center_completions (
  challenge_id uuid primary key references public.clan_challenges(id),
  eastern_day date not null
);
create table if not exists public.clan_match_center_pick_locks (
  challenge_id uuid primary key references public.clan_challenges(id) on delete cascade
);
create table if not exists public.clan_match_center_daily_awards (
  member_id uuid not null references auth.users(id) on delete cascade,
  eastern_day date not null,
  award_id uuid not null unique default gen_random_uuid(),
  primary key (member_id,eastern_day)
);
alter table public.clan_free_picks enable row level security;
alter table public.clan_match_center_completions enable row level security;
alter table public.clan_match_center_pick_locks enable row level security;
alter table public.clan_match_center_daily_awards enable row level security;
revoke all on public.clan_free_picks,public.clan_match_center_completions,public.clan_match_center_pick_locks,public.clan_match_center_daily_awards
  from public,anon,authenticated;

create or replace function public.place_clan_free_pick(match_id uuid,pick text)
returns text language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  match_row public.clan_challenges;
  scheduled public.clan_challenge_times;
  saved text;
begin
  if caller is null then raise insufficient_privilege; end if;
  if pick is null or pick not in ('one','two') then raise invalid_parameter_value; end if;
  select * into match_row from public.clan_challenges where id=match_id for update;
  if not found or match_row.mode<>'1v1' then raise no_data_found; end if;
  select side into saved from public.clan_free_picks where challenge_id=match_id and member_id=caller;
  if found then
    if saved=pick then return saved; end if;
    raise exception 'You already made a pick for this match.' using errcode='22023';
  end if;
  select * into scheduled from public.clan_challenge_times where challenge_id=match_id for share;
  if not found or match_row.status<>'accepted' or scheduled.starts_at<=clock_timestamp()
     or not (scheduled.confirmed_by @> (match_row.team_one||match_row.team_two))
     or exists (select 1 from public.clan_match_center_pick_locks locks where locks.challenge_id=match_id)
     or caller=any(match_row.team_one||match_row.team_two) then
    raise exception 'Spectator picks close at the confirmed match time.' using errcode='22023';
  end if;
  insert into public.clan_free_picks(challenge_id,member_id,side) values(match_id,caller,pick);
  return pick;
end;
$$;

create or replace function public.read_clan_free_picks()
returns table(challenge_id uuid,side text)
language sql stable security definer set search_path='' as $$
  select p.challenge_id,p.side from public.clan_free_picks p
  join public.clan_challenges c on c.id=p.challenge_id
  where p.member_id=auth.uid() and c.status='accepted';
$$;

create or replace function public.clan_match_center_mission()
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.clan_match_center_daily_awards d
    where d.member_id=auth.uid() and d.eastern_day=(now() at time zone 'America/New_York')::date);
$$;

create or replace function public.settle_clan_match_center()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  previous_day date;
  match_day date;
  active_day date;
  participant uuid;
  reward_id uuid;
  reward_source constant uuid := '00000000-0000-0000-0000-000000000003';
begin
  if new.mode<>'1v1' or
     (old.status,old.outcome,old.result_id,old.finished_at) is not distinct from
     (new.status,new.outcome,new.result_id,new.finished_at) then return new; end if;

  if new.status='closed' then
    insert into public.clan_match_center_pick_locks(challenge_id) values(new.id) on conflict do nothing;
  end if;
  delete from public.shop_point_awards a using public.clan_free_picks p
  where p.challenge_id=new.id and a.request_id=p.award_id
    and (new.status<>'closed' or new.result_id is null or p.side is distinct from new.outcome);
  if new.status='closed' and new.result_id is not null and new.outcome in ('one','two') then
    insert into public.shop_point_awards (request_id,member_id,awarded_by,points)
    select p.award_id,p.member_id,reward_source,50 from public.clan_free_picks p
    where p.challenge_id=new.id and p.side=new.outcome
    on conflict (request_id) do nothing;
  end if;

  delete from public.clan_match_center_completions c where c.challenge_id=new.id returning c.eastern_day into previous_day;
  if new.status='closed' and new.result_id is not null and new.finished_at is not null then
    match_day := (new.finished_at at time zone 'America/New_York')::date;
    insert into public.clan_match_center_completions(challenge_id,eastern_day) values(new.id,match_day);
  end if;
  for participant in select id from auth.users where id=any(new.team_one||new.team_two) order by id loop
    for active_day in select distinct d from unnest(array[previous_day,match_day]) as days(d) where d is not null order by d loop
      if exists (select 1 from public.clan_match_center_completions m
        join public.clan_challenges c on c.id=m.challenge_id
        where m.eastern_day=active_day and participant=any(c.team_one||c.team_two)) then
        insert into public.clan_match_center_daily_awards(member_id,eastern_day) values(participant,active_day)
        on conflict (member_id,eastern_day) do nothing;
        select d.award_id into reward_id from public.clan_match_center_daily_awards d
          where d.member_id=participant and d.eastern_day=active_day;
        insert into public.shop_point_awards(request_id,member_id,awarded_by,points)
        values(reward_id,participant,reward_source,100) on conflict (request_id) do nothing;
      else
        delete from public.clan_match_center_daily_awards d
          where d.member_id=participant and d.eastern_day=active_day returning d.award_id into reward_id;
        if found then delete from public.shop_point_awards a where a.request_id=reward_id; end if;
      end if;
    end loop;
  end loop;
  return new;
end;
$$;

drop trigger if exists settle_clan_match_center on public.clan_challenges;
create trigger settle_clan_match_center after update of status,outcome,result_id,finished_at on public.clan_challenges
  for each row execute function public.settle_clan_match_center();

revoke execute on function public.place_clan_free_pick(uuid,text),public.read_clan_free_picks(),
  public.clan_match_center_mission(),public.settle_clan_match_center() from public,anon,authenticated;
grant execute on function public.place_clan_free_pick(uuid,text),public.read_clan_free_picks(),
  public.clan_match_center_mission() to authenticated;
notify pgrst, 'reload schema';
commit;
