begin;

create table public.clan_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  gamertag text,
  gamertag_key text generated always as (lower(gamertag)) stored unique,
  account_name text not null check (char_length(btrim(account_name)) between 1 and 40),
  bio text not null default '' check (char_length(bio) <= 600),
  birthdate date,
  share_birthday boolean not null default false
);
alter table public.clan_profiles enable row level security;
revoke all on public.clan_profiles from public, anon, authenticated;

with accounts as (
  select id, nullif(left(btrim(raw_user_meta_data->>'gamertag'),32),'') as tag
  from auth.users
), tags as (
  select *, count(*) over (partition by lower(tag)) as matches from accounts
)
insert into public.clan_profiles (user_id, gamertag, account_name)
select id, case when matches = 1 then tag end, coalesce(tag,'Clan member') from tags;

create function public.initialize_clan_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  tag text := nullif(left(btrim(new.raw_user_meta_data->>'gamertag'),32),'');
begin
  insert into public.clan_profiles (user_id, gamertag, account_name)
  values (new.id, tag, coalesce(tag,'Clan member'))
  on conflict (gamertag_key) do nothing;
  if not found then
    insert into public.clan_profiles (user_id, account_name) values (new.id, coalesce(tag,'Clan member'));
  end if;
  return new;
end;
$$;
revoke execute on function public.initialize_clan_profile() from public, anon, authenticated;
create trigger initialize_hourclan_profile
after insert on auth.users for each row execute function public.initialize_clan_profile();

create function public.read_clan_profile(member uuid)
returns table (user_id uuid, account_name text, gamertag text, bio text, birthdate date, share_birthday boolean)
language sql stable security definer set search_path = '' as $$
  select p.user_id,p.account_name,p.gamertag,p.bio,
    case when p.user_id = auth.uid() then p.birthdate end,
    p.user_id = auth.uid() and p.share_birthday
  from public.clan_profiles p join auth.users u on u.id=p.user_id
  where auth.uid() is not null and p.user_id=member and u.email_confirmed_at is not null;
$$;

create function public.save_clan_profile(display_name text, about text, birthday date, share boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  if birthday is not null and (birthday > current_date or birthday < date '1900-01-01') then
    raise exception 'Enter a birthdate between 1900 and today.' using errcode='22023';
  end if;
  update public.clan_profiles
  set account_name=btrim(display_name), bio=btrim(coalesce(about,'')), birthdate=birthday,
    share_birthday=coalesce(share,false) and birthday is not null
  where user_id=auth.uid();
  if not found then raise exception 'Profile unavailable'; end if;
end;
$$;

create function public.find_clan_profiles(search_text text default '', page_offset integer default 0)
returns table (user_id uuid, account_name text, gamertag text)
language sql stable security definer set search_path = '' as $$
  select p.user_id,p.account_name,p.gamertag
  from public.clan_profiles p join auth.users u on u.id=p.user_id
  where auth.uid() is not null and u.email_confirmed_at is not null
    and (strpos(lower(p.account_name),lower(btrim(left(coalesce(search_text,''),40))))>0
      or strpos(lower(p.gamertag),lower(btrim(left(coalesce(search_text,''),40))))>0
      or btrim(coalesce(search_text,''))='')
  order by lower(p.account_name),p.user_id limit 21 offset greatest(coalesce(page_offset,0),0);
$$;

create function public.list_clan_birthdays()
returns table (account_name text, birthday date)
language sql stable security definer set search_path = '' as $$
  select p.account_name, days.day::date
  from generate_series(
    (now() at time zone 'America/New_York')::date::timestamp,
    ((now() at time zone 'America/New_York')::date+30)::timestamp, interval '1 day'
  ) as days(day)
  join public.clan_profiles p on p.share_birthday and p.birthdate is not null
    and extract(month from p.birthdate)=extract(month from days.day)
    and (extract(day from p.birthdate)=extract(day from days.day) or
      (extract(day from p.birthdate)=29 and extract(month from p.birthdate)=2
        and extract(day from days.day)=28 and extract(month from days.day+interval '1 day')=3))
  join auth.users u on u.id=p.user_id and u.email_confirmed_at is not null
  order by days.day,p.account_name limit 100;
$$;

create table public.clan_wall_posts (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.clan_profiles(user_id) on delete cascade,
  author_id uuid not null references public.clan_profiles(user_id) on delete cascade default auth.uid(),
  message text not null default '' check (char_length(message)<=600),
  reaction text not null default '' check (reaction in ('','⏳','🏆','🔥','👏','💜','🎉','🎂')),
  photo text not null default '' check (photo='' or
    (char_length(photo)<=240000 and photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$')),
  created_at timestamptz not null default now(),
  check (btrim(message)<>'' or reaction<>'' or photo<>'')
);
create index clan_wall_profile_recent on public.clan_wall_posts(profile_id,created_at desc,id desc);
alter table public.clan_wall_posts enable row level security;
revoke all on public.clan_wall_posts from public,anon,authenticated;
grant select,delete on public.clan_wall_posts to authenticated;
grant insert (profile_id,message,reaction,photo) on public.clan_wall_posts to authenticated;
create policy read_member_walls on public.clan_wall_posts for select to authenticated using (true);
create policy write_member_walls on public.clan_wall_posts for insert to authenticated
  with check (author_id=(select auth.uid()));
create policy remove_wall_posts on public.clan_wall_posts for delete to authenticated
  using ((select auth.uid()) in (author_id,profile_id) or (select public.is_shop_owner()));

create function public.read_clan_wall(member uuid, page_offset integer default 0)
returns table (id uuid, author_id uuid, author_name text, message text, reaction text, has_photo boolean, created_at timestamptz)
language sql stable security invoker set search_path='' as $$
  select w.id,w.author_id,p.account_name,w.message,w.reaction,w.photo<>'',w.created_at
  from public.clan_wall_posts w
  join lateral public.read_clan_profile(w.author_id) p on true
  where w.profile_id=member order by w.created_at desc,w.id desc
  limit 16 offset greatest(coalesce(page_offset,0),0);
$$;

create table public.clan_event_rsvps (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  event_id uuid not null references public.site_events(id) on delete cascade,
  primary key (user_id,event_id)
);
alter table public.clan_event_rsvps enable row level security;
revoke all on public.clan_event_rsvps from public,anon,authenticated;
grant select,delete on public.clan_event_rsvps to authenticated;
grant insert (event_id) on public.clan_event_rsvps to authenticated;
create policy own_event_rsvps on public.clan_event_rsvps for all to authenticated
  using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));

create function public.upcoming_clan_rsvps()
returns table (id uuid,title text,event_date date,event_time time)
language sql stable security invoker set search_path='' as $$
  select e.id,e.title,e.date,e.time from public.clan_event_rsvps r
  join public.site_events e on e.id=r.event_id
  where r.user_id=auth.uid() and e.date+e.time >= now() at time zone 'America/New_York'
  order by e.date,e.time,e.id;
$$;

revoke execute on function public.read_clan_profile(uuid), public.save_clan_profile(text,text,date,boolean),
  public.find_clan_profiles(text,integer),public.read_clan_wall(uuid,integer),
  public.upcoming_clan_rsvps(),public.list_clan_birthdays() from public,anon,authenticated;
grant execute on function public.read_clan_profile(uuid),public.save_clan_profile(text,text,date,boolean),
  public.find_clan_profiles(text,integer),public.read_clan_wall(uuid,integer),public.upcoming_clan_rsvps() to authenticated;
grant execute on function public.list_clan_birthdays() to anon,authenticated;

insert into public.site_admin_sections (key,label) values ('war-room','War Room') on conflict (key) do nothing;

create table public.war_room_players (
  gamertag text not null check (char_length(btrim(gamertag)) between 1 and 32),
  tag_key text generated always as (lower(gamertag)) stored primary key,
  win_streak integer not null default 0,
  loss_streak integer not null default 0,
  wins integer not null default 0,
  losses integer not null default 0,
  draws integer not null default 0,
  dog_tags integer not null default 0
);
create table public.war_room_matches (
  id uuid primary key,
  player_one text not null references public.war_room_players(tag_key),
  player_two text not null references public.war_room_players(tag_key),
  outcome text not null check (outcome in ('one','two','draw')),
  recorded_at timestamptz not null default now(),
  claimed_bounty boolean not null default false,
  check (player_one<>player_two)
);
create index war_room_matches_recent on public.war_room_matches(recorded_at desc,id desc);
create table public.war_room_win_awards (
  match_id uuid primary key references public.war_room_matches(id),
  user_id uuid not null references auth.users(id) on delete cascade
);
create index war_room_awards_by_member on public.war_room_win_awards(user_id);
alter table public.war_room_players enable row level security;
alter table public.war_room_matches enable row level security;
alter table public.war_room_win_awards enable row level security;
revoke all on public.war_room_players,public.war_room_matches,public.war_room_win_awards from public,anon,authenticated;
grant select on public.war_room_players,public.war_room_matches to anon,authenticated;
create policy read_war_room_players on public.war_room_players for select to anon,authenticated using (true);
create policy read_war_room_matches on public.war_room_matches for select to anon,authenticated using (true);

create or replace function public.get_shop_clan_points()
returns bigint language sql stable security definer set search_path='' as $$
  select (select coalesce(sum(points),0) from public.shop_point_awards where member_id=auth.uid())
    + (select count(*)*100 from public.war_room_win_awards where user_id=auth.uid());
$$;

create function public.record_war_room_match(request_id uuid, first_tag text, second_tag text, result text)
returns text language plpgsql security definer set search_path='' as $$
declare
  first_name text := btrim(first_tag);
  second_name text := btrim(second_tag);
  first_key text := lower(first_name);
  second_key text := lower(second_name);
  winner text;
  loser text;
  is_bounty boolean;
  recipient uuid;
begin
  if not public.can_admin_site_section('war-room') then raise insufficient_privilege; end if;
  if request_id is null or first_key is null or second_key is null or first_key=second_key
    or char_length(first_name) not between 1 and 32 or char_length(second_name) not between 1 and 32
    or result is null or result not in ('one','two','draw') then
    raise exception 'Choose two different gamertags and a result.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(584792318);
  if exists(select 1 from public.war_room_matches where id=request_id) then
    if not exists(select 1 from public.war_room_matches
      where id=request_id and player_one=first_key and player_two=second_key and outcome=result) then
      raise exception 'Match request already used.' using errcode='22023';
    end if;
    return case when result='draw' then 'draw' when exists (
      select 1 from public.war_room_win_awards where match_id=request_id
    ) then 'awarded' else 'unlinked' end;
  end if;
  insert into public.war_room_players(gamertag) values(first_name),(second_name) on conflict(tag_key) do nothing;
  if result='draw' then
    insert into public.war_room_matches(id,player_one,player_two,outcome) values(request_id,first_key,second_key,result);
    update public.war_room_players set draws=draws+1 where tag_key in (first_key,second_key);
    return 'draw';
  end if;
  winner := case when result='one' then first_key else second_key end;
  loser := case when result='one' then second_key else first_key end;
  select win_streak>=5 into strict is_bounty from public.war_room_players where tag_key=loser;
  insert into public.war_room_matches(id,player_one,player_two,outcome,claimed_bounty)
  values(request_id,first_key,second_key,result,is_bounty);
  update public.war_room_players set wins=wins+1,win_streak=win_streak+1,loss_streak=0,
    dog_tags=dog_tags+is_bounty::integer where tag_key=winner;
  update public.war_room_players set losses=losses+1,loss_streak=loss_streak+1,win_streak=0 where tag_key=loser;
  select p.user_id into recipient from public.clan_profiles p
  join auth.users u on u.id=p.user_id and u.email_confirmed_at is not null
  where p.gamertag_key=winner for key share of u;
  if recipient is null then return 'unlinked'; end if;
  insert into public.war_room_win_awards (match_id,user_id) values(request_id,recipient);
  return 'awarded';
end;
$$;
revoke execute on function public.record_war_room_match(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.record_war_room_match(uuid,text,text,text) to authenticated;

insert into public.war_room_players (gamertag,win_streak,loss_streak,wins,losses,draws,dog_tags) values
  ('5ick3st1',0,0,0,0,0,0),
  ('Akios Demise',0,2,1,4,0,0),
  ('allthat',0,1,0,1,0,0),
  ('Assault',1,0,7,4,0,0),
  ('AUNBISXGOD',0,5,0,5,0,0),
  ('BIG Daddy Savage',3,0,13,2,1,0),
  ('BigFootTiger',0,0,0,0,0,0),
  ('Bruser89',0,0,0,0,0,0),
  ('CaptnGreybush',0,0,0,0,0,0),
  ('Chris P Sok',0,1,0,1,0,0),
  ('DaddyDucki',0,1,0,1,0,0),
  ('Death Squid',0,1,0,1,0,0),
  ('DogWaterDave',0,0,0,0,0,0),
  ('DrJekyllMrHigh',0,0,0,0,0,0),
  ('EpicMike',0,3,0,3,0,0),
  ('ForgotMyPants',1,0,2,1,0,0),
  ('Franklin902',0,0,0,0,0,0),
  ('GasPack-Goon',0,0,0,0,0,0),
  ('GoðDäMMit_Dønüt',0,0,0,0,0,0),
  ('h_dub',0,0,0,0,0,0),
  ('IntrusivThoughts',0,0,0,0,0,0),
  ('KING',0,1,0,1,0,0),
  ('LvlyWolf',0,0,0,0,0,0),
  ('MrMcSwifty',0,0,0,0,0,0),
  ('MrsSquirter420',0,0,0,0,0,0),
  ('MrsTakeYoLife317',0,0,0,0,0,0),
  ('My-Boy-Blue',0,0,0,0,0,0),
  ('Okirita Niwatori',1,0,4,2,0,1),
  ('PeGGaTron',1,0,2,2,1,0),
  ('Permaban',0,0,0,0,0,0),
  ('PinkTunnel',0,0,0,0,0,0),
  ('PropaPanda',0,3,0,3,0,0),
  ('Psamathe_IWKYM',0,0,0,0,0,0),
  ('Pure Reasonz',0,0,0,0,0,0),
  ('QueenSockSniffer',0,0,0,0,0,0),
  ('Rooster',0,1,3,3,0,0),
  ('Rustbucket7',0,1,0,1,0,0),
  ('SSKR Iceman',0,0,0,0,0,0),
  ('SweetCream036',0,0,0,0,0,0),
  ('TattedQueen',0,2,0,2,0,0),
  ('TheBufordClan',0,0,0,0,0,0),
  ('TLR',0,0,0,0,0,0),
  ('TOMMYD',0,0,0,0,0,0),
  ('Trap W BandGang',0,0,0,0,0,0),
  ('Trexkiller101',0,0,0,0,0,0),
  ('Tyranni',0,0,0,0,0,0),
  ('wreckitpo',0,0,0,0,0,0),
  ('xGlitzx',2,0,5,1,0,0),
  ('xUglyDucklingx',0,0,0,0,0,0),
  ('Zayrin',1,0,1,0,0,0);

commit;
