begin;

-- Old posts have a display name only. Leave their ownership unset.
alter table public.site_forum_threads add column owner_id uuid references auth.users(id) on delete set null;
alter table public.site_forum_replies add column owner_id uuid references auth.users(id) on delete set null;
alter table public.site_forum_threads alter column owner_id set default auth.uid();
alter table public.site_forum_replies alter column owner_id set default auth.uid();

-- Keep Auth IDs private while preserving the public forum reads.
revoke select on public.site_forum_threads,public.site_forum_replies from public,anon,authenticated;
grant select (id,category,title,message,author,created_at) on public.site_forum_threads to anon,authenticated;
grant select (id,thread_id,message,author,created_at) on public.site_forum_replies to anon,authenticated;

alter policy publish_forum_thread on public.site_forum_threads with check (
  owner_id = (select auth.uid()) and (category <> 'Clan update' or (select public.can_admin_site_section('forums')))
);
alter policy publish_forum_reply on public.site_forum_replies with check (owner_id = (select auth.uid()));
alter policy moderate_forum_replies on public.site_forum_replies using (
  owner_id = (select auth.uid()) or (select public.can_admin_site_section('forums'))
);

-- Route thread removal through the function so members preserve other authors' replies.
revoke delete on public.site_forum_threads from public,anon,authenticated;

create function public.forum_owned_entries(thread_ids uuid[],reply_ids uuid[])
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'threads', coalesce((select jsonb_agg(t.id) from public.site_forum_threads t
      where t.owner_id=auth.uid() and t.id=any(thread_ids)), '[]'::jsonb),
    'replies', coalesce((select jsonb_agg(r.id) from public.site_forum_replies r
      where r.owner_id=auth.uid() and r.id=any(reply_ids)), '[]'::jsonb)
  );
$$;

create function public.remove_forum_thread(thread_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  moderator boolean;
  original_owner uuid;
begin
  if caller is null then raise insufficient_privilege; end if;
  moderator := public.can_admin_site_section('forums');
  select t.owner_id into original_owner from public.site_forum_threads t where t.id=thread_id for update;
  if not found or (not moderator and original_owner is distinct from caller) then
    raise insufficient_privilege;
  end if;

  if not moderator and exists (
    select 1 from public.site_forum_replies r
    where r.thread_id=remove_forum_thread.thread_id and r.owner_id is distinct from caller
  ) then
    update public.site_forum_threads
    set title='Removed thread',message='The author removed the original post. The discussion remains below.',
        author='Removed by author',owner_id=null
    where id=thread_id;
    return false;
  end if;

  delete from public.site_forum_threads where id=thread_id;
  return true;
end;
$$;

revoke execute on function public.forum_owned_entries(uuid[],uuid[]),public.remove_forum_thread(uuid)
  from public,anon,authenticated;
grant execute on function public.forum_owned_entries(uuid[],uuid[]),public.remove_forum_thread(uuid) to authenticated;
commit;
