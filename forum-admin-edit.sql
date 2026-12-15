begin;

grant update (title,message,category) on public.site_forum_threads to authenticated;
grant update (message) on public.site_forum_replies to authenticated;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname='public'
      and tablename='site_forum_threads' and policyname='edit_forum_threads') then
    create policy edit_forum_threads on public.site_forum_threads for update to authenticated
      using ((select public.can_admin_site_section('forums')))
      with check ((select public.can_admin_site_section('forums')));
  end if;
  if not exists (select 1 from pg_policies where schemaname='public'
      and tablename='site_forum_replies' and policyname='edit_forum_replies') then
    create policy edit_forum_replies on public.site_forum_replies for update to authenticated
      using ((select public.can_admin_site_section('forums')))
      with check ((select public.can_admin_site_section('forums')));
  end if;
end; $$;

commit;
