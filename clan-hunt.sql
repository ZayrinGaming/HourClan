begin;

create table if not exists public.clan_hunt_progress (
  member_id uuid primary key references auth.users(id) on delete cascade,
  found_dog_tag boolean not null default false,
  found_calendar boolean not null default false,
  found_wallpaper boolean not null default false,
  found_badge boolean not null default false,
  points_awarded integer not null default 0 check (points_awarded in (0,100,250))
);

-- Preserve the first finish even if that member later deletes their account.
create table if not exists public.clan_hunt_first_finish (
  singleton boolean primary key default true check (singleton),
  finished_at timestamptz not null default now()
);

alter table public.clan_hunt_progress enable row level security;
alter table public.clan_hunt_first_finish enable row level security;
revoke all on public.clan_hunt_progress,public.clan_hunt_first_finish from public,anon,authenticated;

create or replace function public.advance_clan_hunt(discovery text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member uuid := auth.uid();
  progress public.clan_hunt_progress%rowtype;
  reward integer := 0;
begin
  if not exists(select 1 from auth.users where id=member and email_confirmed_at is not null) then
    raise insufficient_privilege;
  end if;
  if discovery is null or discovery not in ('status','dog-tag','calendar','crest','engraving','wordmark') then
    raise invalid_parameter_value;
  end if;
  if discovery='status' then
    select * into progress from public.clan_hunt_progress where member_id=member;
  else
    insert into public.clan_hunt_progress(member_id) values(member) on conflict do nothing;
    select * into progress from public.clan_hunt_progress where member_id=member for update;
    case discovery
      when 'dog-tag' then progress.found_dog_tag := true;
      when 'calendar' then progress.found_calendar := progress.found_dog_tag;
      when 'engraving' then progress.found_wallpaper := true;
      when 'wordmark' then progress.found_badge := true;
      when 'crest' then
        if progress.found_calendar and progress.points_awarded=0 then
          insert into public.clan_hunt_first_finish default values on conflict do nothing;
          reward := case when found then 250 else 100 end;
          insert into public.shop_point_awards(request_id,member_id,awarded_by,points)
          values (gen_random_uuid(),member,'00000000-0000-0000-0000-000000000001',reward);
          progress.points_awarded := reward;
        end if;
    end case;
    update public.clan_hunt_progress set
      found_dog_tag=progress.found_dog_tag, found_calendar=progress.found_calendar,
      found_wallpaper=progress.found_wallpaper, found_badge=progress.found_badge,
      points_awarded=progress.points_awarded
    where member_id=member;
  end if;
  return jsonb_build_object(
    'dog_tag',coalesce(progress.found_dog_tag,false),
    'calendar',coalesce(progress.found_calendar,false),
    'wallpaper',coalesce(progress.found_wallpaper,false),
    'badge',coalesce(progress.found_badge,false),
    'points',coalesce(progress.points_awarded,0),'awarded_now',reward
  );
end;
$$;

revoke execute on function public.advance_clan_hunt(text) from public,anon,authenticated;
grant execute on function public.advance_clan_hunt(text) to authenticated;
notify pgrst, 'reload schema';
commit;
