begin;

create table public.clan_discord_links (
  member_id uuid primary key references auth.users(id) on delete cascade,
  discord_id text not null unique check (discord_id ~ '^[0-9]{17,25}$'),
  discord_name text not null
);
create table public.clan_discord_link_attempts (
  state uuid primary key,
  member_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null default now()+interval '10 minutes'
);
create table public.clan_challenge_times (
  challenge_id uuid primary key references public.clan_challenges(id),
  proposal_id uuid not null default gen_random_uuid(),
  starts_at timestamptz not null,
  confirmed_by uuid[] not null
);
create table public.clan_challenge_notifications (
  challenge_id uuid primary key references public.clan_challenges(id),
  attempts integer not null default 0,
  due_at timestamptz not null default now(),
  delivered boolean not null default false
);

alter table public.clan_discord_links enable row level security;
alter table public.clan_discord_link_attempts enable row level security;
alter table public.clan_challenge_times enable row level security;
alter table public.clan_challenge_notifications enable row level security;
revoke all on public.clan_discord_links,public.clan_discord_link_attempts,public.clan_challenge_times,
  public.clan_challenge_notifications from public,anon,authenticated;

create function public.my_clan_discord_link()
returns text language sql stable security definer set search_path='' as $$
  select discord_name from public.clan_discord_links where member_id=auth.uid();
$$;

create function public.unlink_clan_discord()
returns void language sql security definer set search_path='' as $$
  delete from public.clan_discord_link_attempts where member_id=auth.uid();
  delete from public.clan_discord_links where member_id=auth.uid();
$$;

create function public.begin_clan_discord_link(link_state uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists (select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null) then
    raise insufficient_privilege;
  end if;
  delete from public.clan_discord_link_attempts where expires_at<=now() or member_id=auth.uid();
  insert into public.clan_discord_link_attempts(state,member_id) values (link_state,auth.uid());
end;
$$;

create function public.finish_clan_discord_link(link_state uuid, account_id text, account_name text)
returns text language plpgsql security definer set search_path='' as $$
declare member uuid;
begin
  delete from public.clan_discord_link_attempts
  where state=link_state and expires_at>now() returning member_id into member;
  if member is null then return 'expired'; end if;
  begin
    insert into public.clan_discord_links(member_id,discord_id,discord_name)
    values (member,account_id,left(account_name,80))
    on conflict (member_id) do update set discord_id=excluded.discord_id,discord_name=excluded.discord_name;
  exception when unique_violation then return 'already-linked';
  end;
  return 'linked';
end;
$$;

create function public.read_clan_challenge_times(challenge_ids uuid[])
returns table(challenge_id uuid,proposal_id uuid,starts_at timestamptz,confirmed boolean,your_confirmation boolean,can_schedule boolean)
language sql stable security definer set search_path='' as $$
  select c.id,t.proposal_id,t.starts_at,coalesce(t.confirmed_by @> (c.team_one||c.team_two),false),
    coalesce(auth.uid()=any(t.confirmed_by),false),coalesce(auth.uid()=any(c.team_one||c.team_two),false)
  from public.clan_challenges c left join public.clan_challenge_times t on c.id=t.challenge_id
  where auth.uid() is not null and c.id=any(challenge_ids) and c.status='accepted';
$$;

create function public.schedule_clan_challenge(challenge uuid, proposed_start timestamptz, expected_proposal uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  member uuid := auth.uid();
  game public.clan_challenges;
  proposed public.clan_challenge_times;
begin
  select * into game from public.clan_challenges where id=challenge for update;
  if member is null or game.id is null or game.status<>'accepted' or not member=any(game.team_one||game.team_two) then
    raise insufficient_privilege;
  end if;
  select * into proposed from public.clan_challenge_times where challenge_id=challenge;
  if proposed.proposal_id is distinct from expected_proposal then
    raise exception 'The proposal changed. Review the latest time.' using errcode='22023';
  end if;
  if proposed_start is not null then
    if proposed_start<=now() or proposed_start>now()+interval '1 year' then
      raise exception 'Pick a future time within the next year.' using errcode='22023';
    end if;
    insert into public.clan_challenge_times(challenge_id,starts_at,confirmed_by)
    values(challenge,proposed_start,array[member]) on conflict (challenge_id) do update
      set proposal_id=gen_random_uuid(), starts_at=excluded.starts_at, confirmed_by=excluded.confirmed_by;
  elsif proposed.proposal_id is null or proposed.starts_at<=now() then
    raise exception 'Choose a new time for this challenge.' using errcode='22023';
  elsif not member=any(proposed.confirmed_by) then
    update public.clan_challenge_times set confirmed_by=array_append(confirmed_by,member) where challenge_id=challenge;
  end if;
end;
$$;

create function public.queue_discord_challenge()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists (select 1 from public.clan_discord_settings where challenger ~ '^https://discord\.com/channels/[0-9]+/[0-9]+/?$')
    and (select count(*) from public.clan_challenge_notifications n join public.clan_challenges c on c.id=n.challenge_id
         where c.created_by=new.created_by and c.created_at>now()-interval '1 hour')<8 then
    insert into public.clan_challenge_notifications(challenge_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger notify_discord_challenge after insert on public.clan_challenges
for each row execute function public.queue_discord_challenge();

create function public.claim_discord_challenge_notifications()
returns table(challenge uuid,format text,guild text,channel text,mentions text[])
language sql security definer set search_path='' as $$
  with ready as (
    select n.challenge_id from public.clan_challenge_notifications n
    join public.clan_challenges c on c.id=n.challenge_id
    where not n.delivered and n.attempts<6 and n.due_at<=now() and c.status='open'
    order by n.due_at,n.challenge_id limit 5 for update of n skip locked
  ), claims as (
    update public.clan_challenge_notifications n set attempts=n.attempts+1,due_at=now()+interval '5 minutes'
    from ready where n.challenge_id=ready.challenge_id returning n.challenge_id
  )
  select c.id,c.mode,split_part(s.challenger,'/',5),split_part(s.challenger,'/',6),
    array(select l.discord_id from public.clan_discord_links l
      where l.member_id=any(c.team_one||c.team_two) and not l.member_id=any(c.accepted_by))
  from claims x join public.clan_challenges c on c.id=x.challenge_id
  cross join public.clan_discord_settings s
  where s.challenger ~ '^https://discord\.com/channels/[0-9]+/[0-9]+/?$';
$$;

create function public.mark_discord_challenge_delivered(challenge uuid)
returns void language sql security definer set search_path='' as $$
  update public.clan_challenge_notifications set delivered=true where challenge_id=challenge;
$$;

create function public.respond_to_discord_challenge(challenge uuid, account_id text, decision text, guild_id text, channel_id text)
returns text language plpgsql security definer set search_path='' as $$
declare
  actor uuid;
  game public.clan_challenges;
begin
  if decision not in ('accept','decline') or not exists (
    select 1 from public.clan_discord_settings s where rtrim(s.challenger,'/')='https://discord.com/channels/'||guild_id||'/'||channel_id
  ) then return 'unavailable'; end if;
  select l.member_id into actor from public.clan_discord_links l join auth.users u on u.id=l.member_id
  where l.discord_id=account_id and u.email_confirmed_at is not null;
  if actor is null then return 'link-account'; end if;
  select * into game from public.clan_challenges where id=challenge for update;
  if game.id is null or not actor=any(game.team_one||game.team_two) or actor=game.created_by then return 'unavailable'; end if;
  if game.status not in ('open','accepted') then return 'inactive'; end if;
  if decision='decline' then
    update public.clan_challenges set status='cancelled',finished_at=now() where id=challenge;
    return 'declined';
  end if;
  if not actor=any(game.accepted_by) then
    game.accepted_by := array_append(game.accepted_by,actor);
    update public.clan_challenges set accepted_by=game.accepted_by,
      status=case when game.accepted_by @> (game.team_one||game.team_two) then 'accepted' else 'open' end
    where id=challenge;
  end if;
  return case when game.accepted_by @> (game.team_one||game.team_two) then 'accepted' else 'waiting' end;
end;
$$;

revoke execute on function public.my_clan_discord_link(),public.unlink_clan_discord(),public.begin_clan_discord_link(uuid),
  public.read_clan_challenge_times(uuid[]),public.schedule_clan_challenge(uuid,timestamptz,uuid),
  public.finish_clan_discord_link(uuid,text,text),public.queue_discord_challenge(),public.claim_discord_challenge_notifications(),
  public.mark_discord_challenge_delivered(uuid),public.respond_to_discord_challenge(uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.my_clan_discord_link(),public.unlink_clan_discord(),public.begin_clan_discord_link(uuid),
  public.read_clan_challenge_times(uuid[]),public.schedule_clan_challenge(uuid,timestamptz,uuid) to authenticated;
grant execute on function public.finish_clan_discord_link(uuid,text,text),public.claim_discord_challenge_notifications(),
  public.mark_discord_challenge_delivered(uuid),public.respond_to_discord_challenge(uuid,text,text,text,text) to service_role;
notify pgrst, 'reload schema';

commit;
