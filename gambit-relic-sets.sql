-- Apply after gambit-relic-catalog.sql.
begin;

create table public.clan_relic_sets (
  key text primary key,
  title text not null,
  payout integer not null check (payout>0)
);
alter table public.clan_relic_sets enable row level security;
revoke all on public.clan_relic_sets from public,anon,authenticated;

-- Keep the existing Set 1 identifier for safe retry of old sales.
insert into public.clan_relic_sets values ('set','Set 1',40),('set-2','Set 2',80),('set-3','Set 3',150);

alter table public.clan_relic_catalog
  add column set_key text references public.clan_relic_sets(key),
  add column cashout_value integer not null default 10 check (cashout_value>0);
update public.clan_relic_catalog r set set_key=prices.set_key,cashout_value=prices.value
from (values
  ('founders-key','set',10),
  ('obsidian-hourglass','set',15),
  ('shadows-seal','set',7),
  ('shadow-blade','set-2',15),
  ('eternal-watch','set-2',22),
  ('time-crystal','set-2',25),
  ('book-of-eternity','set-3',25),
  ('timekeepers-medallion','set-3',35),
  ('founders-crown','set-3',50),
  ('golden-sand-vial',null,5)
) prices(key,set_key,value) where r.key=prices.key;

create or replace function public.view_clan_trade_hall()
returns jsonb language plpgsql security definer set search_path='' as $$
declare member uuid:=public.lock_clan_relic_member();
begin
  return jsonb_build_object(
    'rules',(select to_jsonb(r)-'singleton' from public.clan_relic_rules r),
    'sets',(select jsonb_agg(to_jsonb(s) order by s.title) from public.clan_relic_sets s),
    'relics',coalesce((select jsonb_agg(jsonb_build_object('key',r.key,'title',r.title,'in_set',r.in_set,'set_key',r.set_key,'value',r.cashout_value,'quantity',coalesce(i.quantity,0)) order by r.title)
      from public.clan_relic_catalog r left join public.clan_relic_inventory i on i.member_id=member and i.relic=r.key),'[]'::jsonb),
    'listings',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'key',r.key,'title',r.title,'seller',coalesce(p.account_name,'Clan member'),
      'price',l.price,'fee',l.fee,'own',l.seller_id=member) order by l.created_at desc,l.id)
      from public.clan_relic_listings l join public.clan_relic_catalog r on r.key=l.relic
      left join public.clan_profiles p on p.user_id=l.seller_id where l.status='active'),'[]'::jsonb));
end;
$$;

create or replace function public.trade_clan_relic(action text,request_id uuid,item text default null,asking_price integer default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member uuid:=public.lock_clan_relic_member();
  set_payout integer;
  listing public.clan_relic_listings;
  sale public.clan_relic_ledger;
  relic_key text;
  credited integer;
begin
  if request_id is null or action is null or action not in ('sell','list','buy','cancel') then raise invalid_parameter_value; end if;
  if action='sell' then
    select s.payout into set_payout from public.clan_relic_sets s where s.key=item;
    select r.cashout_value into credited from public.clan_relic_catalog r where r.key=item;
    if set_payout is null and credited is null then raise invalid_parameter_value; end if;
    select * into sale from public.clan_relic_ledger e where e.event_id=request_id and e.member_id=member and e.kind='cashout';
    if found then
      if sale.item is distinct from item then raise invalid_parameter_value; end if;
      return jsonb_build_object('credited',sale.delta);
    end if;
    if set_payout is not null then
      for relic_key in select key from public.clan_relic_catalog where set_key=item order by key loop
        perform public.change_clan_relic_stock(member,relic_key,-1);
      end loop;
      credited:=set_payout;
    else
      perform public.change_clan_relic_stock(member,item,-1);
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

notify pgrst, 'reload schema';
commit;
