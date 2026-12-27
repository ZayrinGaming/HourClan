-- Apply after clan-announcements.sql.
begin;

insert into public.site_admin_sections (key, label)
values ('shop-posts', 'Shop Posts') on conflict (key) do nothing;

create or replace function public.can_publish_clan_merch_drops()
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (
    public.can_admin_site_section('shop-posts') or
    exists(select 1 from public.shop_admins where user_id=auth.uid())
  );
$$;

revoke execute on function public.can_publish_clan_merch_drops() from public, anon, authenticated;
grant execute on function public.can_publish_clan_merch_drops() to authenticated;

create or replace function public.publish_clan_merch_drop(post_id uuid,post_title text,post_body text)
returns void language plpgsql security definer set search_path='' as $$
declare
  title_text text:=btrim(coalesce(post_title,''));
  body_text text:=btrim(coalesce(post_body,''));
begin
  if not public.can_publish_clan_merch_drops() then raise insufficient_privilege; end if;
  if post_id is null or length(title_text) not between 1 and 100 or length(body_text) not between 1 and 1400 then
    raise invalid_parameter_value;
  end if;
  insert into public.clan_merch_drops(id,title,body,publisher) values(post_id,title_text,body_text,auth.uid())
  on conflict (id) do nothing;
  if found then
    perform public.queue_clan_announcement('merch','**HOUR Clan merch drop · '||
      to_char(now() at time zone 'America/New_York','FMMonth YYYY')||'**'||chr(10)||title_text||chr(10)||body_text||chr(10)||
      'https://hourclan.com/Shop.html#merch-drops',post_id::text);
  elsif not exists(select 1 from public.clan_merch_drops where id=post_id and publisher=auth.uid() and title=title_text and body=body_text) then
    raise invalid_parameter_value;
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
