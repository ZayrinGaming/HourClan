begin;

insert into public.site_admin_sections (key,label)
values ('clan-points','Clan-Points')
on conflict (key) do nothing;

create or replace function public.list_clan_point_recipients(page_offset integer default 0)
returns table (member_id uuid, account_name text, gamertag text, email text)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.can_admin_site_section('clan-points') then raise insufficient_privilege; end if;

  return query
  select u.id, coalesce(p.account_name,'Clan member'),
         coalesce(p.gamertag,left(u.raw_user_meta_data->>'gamertag',32)),
         case when (select public.is_shop_owner()) then u.email::text end
  from auth.users u
  left join public.clan_profiles p on p.user_id=u.id
  where u.email is not null
  order by lower(coalesce(p.account_name,'Clan member')),u.id
  limit 101 offset greatest(coalesce(page_offset,0),0);
end;
$$;

create or replace function public.award_clan_points(
  target_id uuid, point_amount integer, award_request_id uuid
)
returns void
language plpgsql security definer set search_path='' as $$
declare
  admin_id uuid := auth.uid();
begin
  if not public.can_admin_site_section('clan-points') then raise insufficient_privilege; end if;
  if target_id is null or point_amount is null or point_amount<=0 or award_request_id is null then
    raise exception 'Choose a member and enter a positive points amount.' using errcode='22023';
  end if;
  if not exists (select 1 from auth.users u where u.id=target_id and u.email is not null) then
    raise exception 'Member account was not found.' using errcode='P0002';
  end if;

  insert into public.shop_point_awards (request_id,member_id,awarded_by,points)
  values (award_request_id,target_id,admin_id,point_amount)
  on conflict (request_id) do nothing;

  if not found and not exists (
    select 1 from public.shop_point_awards a
    where a.request_id=award_request_id and a.member_id=target_id
      and a.awarded_by=admin_id and a.points=point_amount
  ) then
    raise exception 'This request ID has already been used.' using errcode='22023';
  end if;
end;
$$;

create or replace function public.list_site_members_with_points(search_text text default '', page_offset integer default 0)
returns table (member_id uuid, email text, gamertag text, confirmed boolean, sections text[], clan_points bigint)
language sql stable security definer set search_path='' as $$
  select m.member_id,m.email,m.gamertag,m.confirmed,m.sections,
    (select coalesce(sum(a.points),0) from public.shop_point_awards a where a.member_id=m.member_id)
    + (select count(*)*100 from public.war_room_win_awards a where a.user_id=m.member_id)
  from public.list_site_members(search_text,page_offset) m;
$$;

revoke execute on function public.list_clan_point_recipients(integer),
  public.award_clan_points(uuid,integer,uuid), public.list_site_members_with_points(text,integer)
  from public,anon,authenticated;
grant execute on function public.list_clan_point_recipients(integer),
  public.award_clan_points(uuid,integer,uuid), public.list_site_members_with_points(text,integer)
  to authenticated;

commit;
