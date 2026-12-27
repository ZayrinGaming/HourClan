-- Apply after shop-post-permissions.sql.
begin;

alter table public.clan_merch_drops add column item_key text;

create function public.list_clan_merch_items()
returns table(item_key text,title text,fragment text)
language sql stable set search_path='' as $$
  select 'tactical-tee','Tactical Edition Tee','product-tactical-tee'
  union all
  select 'clan-shop',coalesce((select product_title from public.shop_settings where id='clan-shop'),'Birthday Tee'),'product-clan-shop'
  union all
  select 'reward:'||r.id,r.title||' (Clan-Points reward)','reward-'||r.id
  from public.clan_rewards r where r.active
  order by 2,1;
$$;

create function public.publish_clan_merch_drop_with_item(post_id uuid,post_title text,post_body text,shop_item text)
returns void language plpgsql security definer set search_path='' as $$
declare
  title_text text := btrim(coalesce(post_title,''));
  body_text text := btrim(coalesce(post_body,''));
  target_fragment text;
begin
  if not public.can_publish_clan_merch_drops() then raise insufficient_privilege; end if;
  if post_id is null or length(title_text) not between 1 and 100 or length(body_text) not between 1 and 1400 then
    raise invalid_parameter_value;
  end if;
  if exists(select 1 from public.clan_merch_drops d where d.id=post_id and d.publisher=auth.uid()
    and d.title=title_text and d.body=body_text and d.item_key is not distinct from shop_item) then
    return;
  end if;
  if shop_item is not null then
    select i.fragment into target_fragment from public.list_clan_merch_items() i where i.item_key=shop_item;
    if not found then raise no_data_found; end if;
  end if;
  insert into public.clan_merch_drops(id,title,body,publisher,item_key)
  values(post_id,title_text,body_text,auth.uid(),shop_item) on conflict (id) do nothing;
  if found then
    perform public.queue_clan_announcement('merch','**HOUR Clan merch drop '||chr(183)||' '||
      to_char(now() at time zone 'America/New_York','FMMonth YYYY')||'**'||chr(10)||title_text||chr(10)||body_text||chr(10)||
      'https://hourclan.com/Shop.html#merch-drops'||
      coalesce(chr(10)||'View shop item: https://hourclan.com/Shop.html#'||target_fragment,''),post_id::text);
  elsif not exists(select 1 from public.clan_merch_drops d where d.id=post_id and d.publisher=auth.uid()
    and d.title=title_text and d.body=body_text and d.item_key is not distinct from shop_item) then
    raise invalid_parameter_value;
  end if;
end;
$$;

create or replace function public.publish_clan_merch_drop(post_id uuid,post_title text,post_body text)
returns void language sql security definer set search_path='' as $$
  select public.publish_clan_merch_drop_with_item(post_id,post_title,post_body,null);
$$;

create function public.list_clan_merch_drops_with_items()
returns table(title text,body text,published_at timestamptz,item_title text,item_fragment text)
language sql stable security definer set search_path='' as $$
  select d.title,d.body,d.published_at,i.title,i.fragment
  from public.clan_merch_drops d left join public.list_clan_merch_items() i using (item_key)
  where auth.uid() is not null order by d.published_at desc,d.id desc limit 20;
$$;

revoke execute on function public.list_clan_merch_items(),public.publish_clan_merch_drop_with_item(uuid,text,text,text),
  public.list_clan_merch_drops_with_items() from public,anon,authenticated;
grant execute on function public.list_clan_merch_items(),public.publish_clan_merch_drop_with_item(uuid,text,text,text),
  public.list_clan_merch_drops_with_items() to authenticated;

notify pgrst, 'reload schema';
commit;
