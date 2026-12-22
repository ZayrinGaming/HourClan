-- Apply after clan-relic-trading.sql.
begin;

alter table public.clan_relic_catalog add column in_set boolean not null default false;
update public.clan_relic_catalog set in_set=true
where key in ('founders-key','obsidian-hourglass','shadows-seal');

insert into public.clan_relic_catalog(key,title) values
  ('founders-crown','Founder''s Crown'),
  ('timekeepers-medallion','Timekeeper''s Medallion'),
  ('book-of-eternity','Book of Eternity'),
  ('time-crystal','Time Crystal'),
  ('eternal-watch','Eternal Watch'),
  ('shadow-blade','Shadow Blade'),
  ('golden-sand-vial','Golden Sand Hourglass Vial');

create or replace function public.view_clan_trade_hall()
returns jsonb language plpgsql security definer set search_path='' as $$
declare member uuid:=public.lock_clan_relic_member();
begin
  return jsonb_build_object(
    'rules',(select to_jsonb(r)-'singleton' from public.clan_relic_rules r),
    'relics',coalesce((select jsonb_agg(jsonb_build_object('key',r.key,'title',r.title,'in_set',r.in_set,'quantity',coalesce(i.quantity,0)) order by r.title)
      from public.clan_relic_catalog r left join public.clan_relic_inventory i on i.member_id=member and i.relic=r.key),'[]'::jsonb),
    'listings',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'key',r.key,'title',r.title,'seller',coalesce(p.account_name,'Clan member'),
      'price',l.price,'fee',l.fee,'own',l.seller_id=member) order by l.created_at desc,l.id)
      from public.clan_relic_listings l join public.clan_relic_catalog r on r.key=l.relic
      left join public.clan_profiles p on p.user_id=l.seller_id where l.status='active'),'[]'::jsonb));
end;
$$;

create or replace function public.open_clan_relic_chest(request_id uuid,chest_number integer)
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
        offset public.sands_random_below((select count(*)::integer from public.clan_relic_catalog)) limit 1;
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
  return jsonb_build_object('kind',draw.result,'key',draw.relic,'title',(select title from public.clan_relic_catalog where key=draw.relic));
end;
$$;

create or replace function public.trade_clan_relic(action text,request_id uuid,item text default null,asking_price integer default null)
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
      for relic_key in select key from public.clan_relic_catalog where in_set order by key loop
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

notify pgrst, 'reload schema';
commit;
