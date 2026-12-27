begin;

alter policy read_forum_threads on public.site_forum_threads to authenticated;
alter policy read_forum_replies on public.site_forum_replies to authenticated;
alter policy read_site_events on public.site_events to authenticated;
alter policy read_clan_rewards on public.clan_rewards to authenticated;

revoke select on public.site_forum_threads,public.site_forum_replies,public.site_events,public.clan_rewards from public,anon;
revoke select (id,category,title,message,author,created_at) on public.site_forum_threads from public,anon;
revoke select (id,thread_id,message,author,created_at) on public.site_forum_replies from public,anon;
revoke execute on function public.get_shop_clan_points() from public,anon;

notify pgrst, 'reload schema';
commit;
