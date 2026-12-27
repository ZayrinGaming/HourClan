begin;

alter table public.clan_rewards drop constraint if exists clan_rewards_kind_check;
alter table public.clan_rewards add constraint clan_rewards_kind_check check (kind in ('gear','coupon','badge'));
alter table public.clan_reward_claims drop constraint if exists clan_reward_claims_kind_check;
alter table public.clan_reward_claims add constraint clan_reward_claims_kind_check check (kind in ('gear','coupon','badge'));

create unique index if not exists clan_reward_claims_one_badge_per_member
  on public.clan_reward_claims (member_id,reward_id)
  where kind='badge' and status in ('pending','fulfilled');

create or replace function public.fulfill_profile_badge_claim()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists (select 1 from public.clan_reward_claims c
    where c.member_id=new.member_id and c.reward_id=new.reward_id
      and c.kind='badge' and c.status in ('pending','fulfilled')) then
    raise exception 'You already own this badge.' using errcode='22023';
  end if;
  new.status := 'fulfilled';
  new.resolved_at := now();
  new.reply := 'Added to your Player HQ profile.';
  return new;
end;
$$;
revoke execute on function public.fulfill_profile_badge_claim() from public,anon,authenticated;

drop trigger if exists fulfill_profile_badge_claim on public.clan_reward_claims;
create trigger fulfill_profile_badge_claim before insert on public.clan_reward_claims
  for each row when (new.kind='badge') execute function public.fulfill_profile_badge_claim();

create or replace function public.read_clan_profile_badges(member uuid)
returns table (title text,photo_url text)
language sql stable security definer set search_path='' as $$
  select c.title,r.photo_url
  from public.clan_reward_claims c
  join public.clan_rewards r on r.id=c.reward_id
  where auth.uid() is not null and c.member_id=member
    and c.kind='badge' and c.status='fulfilled'
  order by c.created_at desc,c.id desc
  limit 100;
$$;
revoke execute on function public.read_clan_profile_badges(uuid) from public,anon,authenticated;
grant execute on function public.read_clan_profile_badges(uuid) to authenticated;

insert into public.clan_rewards (id,title,kind,description,points,stock,active)
values ('3a4b1b7b-7af9-477a-9d29-72c39ebd568a','Timekeeper Badge','badge',
  'A gold hourglass badge for your Player HQ profile. Appears as soon as you redeem it.',500,1000000,true)
on conflict (id) do nothing;

notify pgrst, 'reload schema';
commit;
