begin;

create table if not exists public.clan_rewards (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 90),
  kind text not null check (kind in ('gear','coupon')),
  description text not null default '' check (char_length(description)<=500),
  photo_url text not null default '' check (photo_url='' or (char_length(photo_url)<=500 and photo_url ~ '^https://[^[:space:]]+$')),
  points integer not null check (points between 1 and 1000000),
  stock integer not null check (stock between 0 and 1000000),
  active boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.clan_reward_claims (
  id uuid primary key,
  reward_id uuid not null references public.clan_rewards(id),
  member_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  kind text not null check (kind in ('gear','coupon')),
  points integer not null check (points>0),
  member_note text not null check (char_length(member_note)<=160),
  status text not null default 'pending' check (status in ('pending','fulfilled','refunded')),
  reply text not null default '' check (char_length(reply)<=600),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists clan_reward_claims_member_date on public.clan_reward_claims(member_id,created_at desc);
create index if not exists clan_reward_claims_pending on public.clan_reward_claims(created_at,id) where status='pending';

alter table public.clan_rewards enable row level security;
alter table public.clan_reward_claims enable row level security;
revoke all on public.clan_rewards,public.clan_reward_claims from public,anon,authenticated;
grant select on public.clan_rewards to anon,authenticated;
grant insert(title,kind,description,photo_url,points,stock,active),
  update(title,kind,description,photo_url,points,stock,active) on public.clan_rewards to authenticated;
grant select on public.clan_reward_claims to authenticated;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='clan_rewards' and policyname='read_clan_rewards') then
    create policy read_clan_rewards on public.clan_rewards for select to anon,authenticated using (active);
  end if;
end; $$;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='clan_rewards' and policyname='manage_clan_rewards') then
    create policy manage_clan_rewards on public.clan_rewards for all to authenticated
    using ((select public.is_shop_owner())) with check ((select public.is_shop_owner()));
  end if;
end; $$;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='clan_reward_claims' and policyname='read_own_clan_reward_claims') then
    create policy read_own_clan_reward_claims on public.clan_reward_claims for select to authenticated
    using (member_id=(select auth.uid()));
  end if;
end; $$;

create or replace function public.clan_points_balance_for(member uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select (select coalesce(sum(a.points),0) from public.shop_point_awards a where a.member_id=member)
    + (select count(*)*100 from public.war_room_win_awards a where a.user_id=member)
    - (select coalesce(sum(c.points),0) from public.clan_reward_claims c
       where c.member_id=member and c.status in ('pending','fulfilled'));
$$;

create or replace function public.get_shop_clan_points()
returns bigint language sql stable security definer set search_path='' as $$
  select public.clan_points_balance_for(auth.uid());
$$;

create or replace function public.list_site_members_with_points(search_text text default '', page_offset integer default 0)
returns table (member_id uuid,email text,gamertag text,confirmed boolean,sections text[],clan_points bigint)
language sql stable security definer set search_path='' as $$
  select m.member_id,m.email,m.gamertag,m.confirmed,m.sections,public.clan_points_balance_for(m.member_id)
  from public.list_site_members(search_text,page_offset) m;
$$;

create or replace function public.redeem_clan_reward(
  reward uuid, expected_points integer, request_id uuid, note text default ''
)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  item public.clan_rewards;
  existing public.clan_reward_claims;
  clean_note text := btrim(coalesce(note,''));
begin
  if caller is null then raise insufficient_privilege; end if;
  if reward is null or request_id is null or expected_points is null or char_length(clean_note)>160 then
    raise exception 'Choose a reward and check your request.' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(caller::text,6062026));
  select * into existing from public.clan_reward_claims c where c.id=request_id;
  if found then
    if existing.member_id=caller and existing.reward_id=reward and existing.points=expected_points
      and existing.member_note=clean_note then return existing.id; end if;
    raise exception 'This request has already been used.' using errcode='22023';
  end if;

  select * into item from public.clan_rewards r where r.id=reward for update;
  if not found or not item.active or item.stock<1 then
    raise exception 'This reward is unavailable.' using errcode='22023';
  end if;
  if item.points<>expected_points then
    raise exception 'The points price changed. Review the new price before redeeming.' using errcode='22023';
  end if;
  if public.clan_points_balance_for(caller)<item.points then
    raise exception 'You do not have enough Clan-Points for this reward.' using errcode='22023';
  end if;

  insert into public.clan_reward_claims (id,reward_id,member_id,title,kind,points,member_note)
  values (request_id,item.id,caller,item.title,item.kind,item.points,clean_note);
  update public.clan_rewards set stock=stock-1 where id=item.id;
  return request_id;
end;
$$;

create or replace function public.list_pending_clan_rewards()
returns table(id uuid,title text,kind text,points integer,member_note text,email text,member_name text,created_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_shop_owner() then raise insufficient_privilege; end if;
  return query
  select c.id,c.title,c.kind,c.points,c.member_note,u.email::text,
    coalesce(p.account_name,'Clan member'),c.created_at
  from public.clan_reward_claims c join auth.users u on u.id=c.member_id
  left join public.clan_profiles p on p.user_id=c.member_id
  where c.status='pending' order by c.created_at,c.id limit 50;
end;
$$;

create or replace function public.resolve_clan_reward(claim uuid, decision text, message text default '')
returns void language plpgsql security definer set search_path='' as $$
declare
  redemption public.clan_reward_claims;
  clean_message text := btrim(coalesce(message,''));
begin
  if not public.is_shop_owner() then raise insufficient_privilege; end if;
  if claim is null or decision is null or decision not in ('fulfilled','refunded')
     or char_length(clean_message)>600 or (decision='fulfilled' and clean_message='') then
    raise exception 'Enter fulfillment instructions or choose to refund the points.' using errcode='22023';
  end if;

  select * into redemption from public.clan_reward_claims c where c.id=claim for update;
  if not found then raise exception 'Redemption was not found.' using errcode='22023'; end if;
  if redemption.status=decision and redemption.reply=clean_message then return; end if;
  if redemption.status<>'pending' then
    raise exception 'This redemption has already been resolved.' using errcode='22023';
  end if;

  update public.clan_reward_claims set status=decision,reply=clean_message,resolved_at=now() where id=claim;
  if decision='refunded' then
    update public.clan_rewards set stock=least(stock+1,1000000) where id=redemption.reward_id;
  end if;
end;
$$;

revoke execute on function public.clan_points_balance_for(uuid),public.redeem_clan_reward(uuid,integer,uuid,text),
  public.list_pending_clan_rewards(),public.resolve_clan_reward(uuid,text,text) from public,anon,authenticated;
grant execute on function public.redeem_clan_reward(uuid,integer,uuid,text),
  public.list_pending_clan_rewards(),public.resolve_clan_reward(uuid,text,text) to authenticated;

commit;
