begin;

create table if not exists public.clan_arcade_plays (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references auth.users(id) on delete cascade,
  play_day date not null,
  game text not null check (game in ('scratch','wheel')),
  slot integer not null check (slot between 0 and 7),
  points integer not null check (points in (5,10,15,25,50)),
  unique (member_id,play_day,game)
);

alter table public.clan_arcade_plays enable row level security;
revoke all on public.clan_arcade_plays from public, anon, authenticated;

create or replace function public.read_clan_arcade()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  today date := (statement_timestamp() at time zone 'America/New_York')::date;
begin
  if caller is null or public.is_clan_age_verified(caller) is not true then raise insufficient_privilege; end if;
  return jsonb_build_object('today',today,'plays',coalesce((
    select jsonb_agg(jsonb_build_object('day',a.play_day,'game',a.game,'points',a.points)
                     order by a.play_day desc,a.game)
    from (
      select p.play_day,p.game,p.points from public.clan_arcade_plays p
      where p.member_id=caller order by p.play_day desc,p.game limit 14
    ) a
  ),'[]'::jsonb));
end;
$$;

create or replace function public.play_clan_arcade(game_name text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  today date := (statement_timestamp() at time zone 'America/New_York')::date;
  prizes integer[] := array[5,10,15,25,5,10,15,50];
  chosen integer := floor(random()*8)::integer;
  play public.clan_arcade_plays;
begin
  if caller is null or public.is_clan_age_verified(caller) is not true then raise insufficient_privilege; end if;
  if game_name is null or game_name not in ('scratch','wheel') then
    raise exception 'Choose a valid arcade game.' using errcode='22023';
  end if;

  insert into public.clan_arcade_plays (member_id,play_day,game,slot,points)
  values (caller,today,game_name,chosen,prizes[chosen+1])
  on conflict (member_id,play_day,game) do nothing returning * into play;
  if found then
    insert into public.shop_point_awards (request_id,member_id,awarded_by,points)
    values (play.id,caller,caller,play.points);
    update public.clan_points_discord_outbox
    set reason = case game_name when 'scratch' then 'Golden Scratch reward' else 'Timekeeper’s Wheel reward' end
    where source='award' and action_id=play.id;
  else
    select * into strict play from public.clan_arcade_plays p
    where p.member_id=caller and p.play_day=today and p.game=game_name;
  end if;
  return public.read_clan_arcade() || jsonb_build_object('slot',play.slot);
end;
$$;

revoke execute on function public.read_clan_arcade(),public.play_clan_arcade(text) from public,anon,authenticated;
grant execute on function public.read_clan_arcade(),public.play_clan_arcade(text) to authenticated;
notify pgrst, 'reload schema';
commit;
