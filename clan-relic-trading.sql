-- Apply after hour21-wagers.sql.
begin;

create table public.clan_relic_catalog (
  key text primary key,
  title text not null
);
insert into public.clan_relic_catalog values
  ('founders-key','Founder''s Key'),
  ('obsidian-hourglass','Obsidian Hourglass'),
  ('shadows-seal','Shadow''s Seal');

create table public.clan_relic_rules (
  singleton boolean primary key default true check (singleton),
  chest_cost integer not null check (chest_cost>0),
  relic_price integer not null check (relic_price>0),
  set_price integer not null check (set_price>3*relic_price)
);

create table public.clan_relic_inventory (
  member_id uuid not null references auth.users(id) on delete cascade,
  relic text not null references public.clan_relic_catalog(key),
  quantity integer not null check (quantity>=0),
  primary key (member_id,relic)
);

create table public.clan_relic_listings (
  id uuid primary key,
  seller_id uuid not null references auth.users(id) on delete cascade,
  relic text not null references public.clan_relic_catalog(key),
  price integer not null check (price>0),
  fee integer generated always as (((price::bigint+19)/20)::integer) stored,
  status text not null default 'active' check (status in ('active','sold','cancelled')),
  buyer_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index clan_relic_listings_active on public.clan_relic_listings(created_at desc) where status='active';

create table public.clan_relic_draws (
  id uuid primary key,
  member_id uuid not null references auth.users(id) on delete cascade,
  chest integer not null check (chest between 1 and 5),
  result text not null check (result in ('relic','treasure','trap')),
  relic text references public.clan_relic_catalog(key),
  drawn_on date not null default (now() at time zone 'America/New_York')::date
);
create index clan_relic_draws_member on public.clan_relic_draws(member_id,drawn_on) where relic is not null;

create table public.clan_relic_ledger (
  event_id uuid not null,
  member_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('chest','cashout','buy','sale')),
  delta integer not null,
  item text,
  created_at timestamptz not null default now(),
  primary key (event_id,member_id,kind)
);
create index clan_relic_ledger_member on public.clan_relic_ledger(member_id);

alter table public.clan_relic_catalog enable row level security;
alter table public.clan_relic_rules enable row level security;
alter table public.clan_relic_inventory enable row level security;
alter table public.clan_relic_listings enable row level security;
alter table public.clan_relic_draws enable row level security;
alter table public.clan_relic_ledger enable row level security;
revoke all on public.clan_relic_catalog,public.clan_relic_rules,public.clan_relic_inventory,
  public.clan_relic_listings,public.clan_relic_draws,public.clan_relic_ledger from public,anon,authenticated;

create or replace function public.clan_points_balance_for(member uuid)
returns bigint language sql stable security definer set search_path='' as $$
  select (select coalesce(sum(a.points),0) from public.shop_point_awards a where a.member_id=member)
    + (select count(*)*100 from public.war_room_win_awards a where a.user_id=member)
    - (select coalesce(sum(c.points),0) from public.clan_reward_claims c
       where c.member_id=member and c.status in ('pending','fulfilled'))
    + (select coalesce(sum(s.payout-s.stake),0) from public.clan_sands_spins s where s.member_id=member)
    + (select coalesce(sum(h.payout-5),0) from public.clan_hour21_rounds h where h.member_id=member)
    + (select coalesce(sum(e.delta),0) from public.clan_relic_ledger e where e.member_id=member);
$$;

create function public.lock_clan_relic_member()
returns uuid language plpgsql volatile set search_path='' as $$
declare member uuid:=auth.uid();
begin
  if not exists(select 1 from auth.users u where u.id=member and u.email_confirmed_at is not null)
    then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(member::text,6062026));
  return member;
end;
$$;

create function public.change_clan_relic_stock(member uuid,item text,change integer)
returns void language plpgsql volatile set search_path='' as $$
begin
  if change=1 then
    insert into public.clan_relic_inventory as inventory(member_id,relic,quantity) values(member,item,1)
    on conflict(member_id,relic) do update set quantity=inventory.quantity+1;
  elsif change=-1 then
    update public.clan_relic_inventory i set quantity=i.quantity-1
    where i.member_id=member and i.relic=item and i.quantity>0;
    if not found then raise exception 'You do not own that relic.' using errcode='P0002'; end if;
  else raise invalid_parameter_value;
  end if;
end;
$$;

create function public.view_clan_trade_hall()
returns jsonb language plpgsql security definer set search_path='' as $$
declare member uuid:=public.lock_clan_relic_member();
begin
  return jsonb_build_object(
    'rules',(select to_jsonb(r)-'singleton' from public.clan_relic_rules r),
    'relics',coalesce((select jsonb_agg(jsonb_build_object('key',r.key,'title',r.title,'quantity',coalesce(i.quantity,0)) order by r.title)
      from public.clan_relic_catalog r left join public.clan_relic_inventory i on i.member_id=member and i.relic=r.key),'[]'::jsonb),
    'listings',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'title',r.title,'seller',coalesce(p.account_name,'Clan member'),
      'price',l.price,'fee',l.fee,'own',l.seller_id=member) order by l.created_at desc,l.id)
      from public.clan_relic_listings l join public.clan_relic_catalog r on r.key=l.relic
      left join public.clan_profiles p on p.user_id=l.seller_id where l.status='active'),'[]'::jsonb));
end;
$$;

create function public.open_clan_relic_chest(request_id uuid,chest_number integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member uuid:=public.lock_clan_relic_member();
  rules public.clan_relic_rules;
  draw public.clan_relic_draws;
  relic_key text;
  outcome text;
begin
  if request_id is null or chest_number is null or chest_number not between 1 and 5 then raise invalid_parameter_value; end if;
  select * into strict rules from public.clan_relic_rules;
  select * into draw from public.clan_relic_draws d where d.id=request_id;
  if found then
    if draw.member_id<>member or draw.chest<>chest_number then raise invalid_parameter_value; end if;
  else
    if public.clan_points_balance_for(member)<rules.chest_cost then
      raise exception 'Not enough Clan-Points for this chest.' using errcode='P0001';
    end if;

    if public.sands_random_below(25)=0 then
      select r.key into strict relic_key from public.clan_relic_catalog r order by r.key
        offset public.sands_random_below(3) limit 1;
      outcome:='relic';
    else
      outcome:=case when public.sands_random_below(3)=0 then 'trap' else 'treasure' end;
    end if;
    insert into public.clan_relic_draws(id,member_id,chest,result,relic)
      values(request_id,member,chest_number,outcome,relic_key) returning * into draw;
    if relic_key is not null then perform public.change_clan_relic_stock(member,relic_key,1); end if;
    if rules.chest_cost>0 then
      insert into public.clan_relic_ledger(event_id,member_id,kind,delta) values(request_id,member,'chest',-rules.chest_cost);
    end if;
  end if;
  return jsonb_build_object('kind',draw.result,'title',(select title from public.clan_relic_catalog where key=draw.relic));
end;
$$;

create function public.trade_clan_relic(action text,request_id uuid,item text default null,asking_price integer default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member uuid:=public.lock_clan_relic_member();
  rules public.clan_relic_rules;
  listing public.clan_relic_listings;
  sale public.clan_relic_ledger;
  relic_key text;
  credited integer;
begin
  if request_id is null or action is null or action not in ('sell','list','buy','cancel') then raise invalid_parameter_value; end if;
  select * into strict rules from public.clan_relic_rules;
  if action='sell' then
    if item is distinct from 'set' and not exists(select 1 from public.clan_relic_catalog r where r.key=item)
      then raise invalid_parameter_value; end if;
    select * into sale from public.clan_relic_ledger e where e.event_id=request_id and e.member_id=member and e.kind='cashout';
    if found then
      if sale.item is distinct from item then raise invalid_parameter_value; end if;
      return jsonb_build_object('credited',sale.delta);
    end if;
    if item='set' then
      for relic_key in select key from public.clan_relic_catalog order by key loop
        perform public.change_clan_relic_stock(member,relic_key,-1);
      end loop;
      credited:=rules.set_price;
    else
      perform public.change_clan_relic_stock(member,item,-1);
      credited:=rules.relic_price;
    end if;
    insert into public.clan_relic_ledger(event_id,member_id,kind,delta,item)
      values(request_id,member,'cashout',credited,item);
    return jsonb_build_object('credited',credited);
  end if;

  select * into listing from public.clan_relic_listings l where l.id=request_id for update;
  if action='list' then
    if asking_price is null or asking_price<1 or not exists(select 1 from public.clan_relic_catalog r where r.key=item)
      then raise invalid_parameter_value; end if;
    if found then
      if listing.seller_id<>member or listing.price<>asking_price or listing.relic is distinct from item
        then raise invalid_parameter_value; end if;
      return jsonb_build_object('listed',true);
    end if;
    perform public.change_clan_relic_stock(member,item,-1);
    insert into public.clan_relic_listings(id,seller_id,relic,price) values(request_id,member,item,asking_price);
    return jsonb_build_object('listed',true);
  end if;

  if not found then raise exception 'This listing is no longer available.' using errcode='P0004'; end if;
  if action='cancel' then
    if listing.seller_id<>member then raise insufficient_privilege; end if;
    if listing.status='cancelled' then return jsonb_build_object('cancelled',true); end if;
    if listing.status<>'active' then raise exception 'This relic has already sold.' using errcode='P0004'; end if;
    update public.clan_relic_listings set status='cancelled' where id=listing.id;
    perform public.change_clan_relic_stock(member,listing.relic,1);
    return jsonb_build_object('cancelled',true);
  end if;

  if listing.seller_id=member then raise invalid_parameter_value; end if;
  if listing.status='sold' and listing.buyer_id=member then return jsonb_build_object('bought',true); end if;
  if listing.status<>'active' then raise exception 'This listing is no longer available.' using errcode='P0004'; end if;
  if public.clan_points_balance_for(member)<listing.price then
    raise exception 'You do not have enough Clan-Points.' using errcode='P0001'; end if;
  update public.clan_relic_listings set status='sold',buyer_id=member where id=listing.id;
  insert into public.clan_relic_ledger(event_id,member_id,kind,delta)
    values(listing.id,member,'buy',-listing.price),(listing.id,listing.seller_id,'sale',listing.price-listing.fee);
  perform public.change_clan_relic_stock(member,listing.relic,1);
  return jsonb_build_object('bought',true);
end;
$$;

revoke execute on function public.lock_clan_relic_member(),public.change_clan_relic_stock(uuid,text,integer),
  public.view_clan_trade_hall(),public.open_clan_relic_chest(uuid,integer),public.trade_clan_relic(text,uuid,text,integer)
  from public,anon,authenticated;
grant execute on function public.view_clan_trade_hall(),public.open_clan_relic_chest(uuid,integer),
  public.trade_clan_relic(text,uuid,text,integer) to authenticated;
insert into public.clan_relic_rules(chest_cost,relic_price,set_price) values(5,10,40);
notify pgrst, 'reload schema';
commit;
