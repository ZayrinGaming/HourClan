-- Apply after clan-announcements.sql.
begin;

alter table public.clan_profiles
  add column share_birthday_events boolean not null default false,
  add column share_birthday_discord_new boolean not null default false;

create function public.my_clan_birthday_sharing()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('events',p.share_birthday_events,'discord',p.share_birthday_discord,
    'discord_new',p.share_birthday_discord_new)
  from public.clan_profiles p where p.user_id=auth.uid();
$$;

create function public.save_clan_profile_with_birthday_sharing(
  display_name text,about text,birthday date,share boolean,share_discord boolean,share_events boolean,share_discord_new boolean
)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.save_clan_profile_with_discord_birthday(display_name,about,birthday,share,share_discord);
  update public.clan_profiles
  set share_birthday_events=coalesce(share_events,share_birthday_events) and birthday is not null,
    share_birthday_discord_new=coalesce(share_discord_new,share_birthday_discord_new) and birthday is not null
  where user_id=auth.uid();
end;
$$;

create function public.list_clan_event_birthdays(calendar_month date)
returns table(account_name text,calendar_date date,birth_day integer)
language sql stable security definer set search_path='' as $$
  with calendar as (
    select date_trunc('month',calendar_month::timestamp)::date as first_day,
      (date_trunc('month',calendar_month::timestamp)+interval '1 month - 1 day')::date as last_day
  )
  select p.account_name,
    c.first_day+least(extract(day from p.birthdate)::integer,extract(day from c.last_day)::integer)-1,
    extract(day from p.birthdate)::integer
  from calendar c
  join public.clan_profiles p on p.share_birthday_events
    and extract(month from p.birthdate)=extract(month from c.first_day)
  join auth.users u on u.id=p.user_id and u.email_confirmed_at is not null
  where exists(select 1 from auth.users viewer where viewer.id=auth.uid() and viewer.email_confirmed_at is not null)
  order by 2,lower(p.account_name),p.user_id;
$$;

create function public.queue_clan_birthday_profile_update()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  member record;
  member_key text := 'new-birthday:'||new.user_id::text||':';
  entry_key text;
begin
  if tg_op='UPDATE' then
    if old.birthdate is not distinct from new.birthdate and old.share_birthday_discord_new=new.share_birthday_discord_new then
      return new;
    end if;
  end if;
  -- Deferred so a profile save uses the member's final sharing settings.
  select p.account_name,p.birthdate into member
  from public.clan_profiles p join auth.users u on u.id=p.user_id
  where p.user_id=new.user_id and p.share_birthday_discord_new and p.birthdate is not null
    and u.email_confirmed_at is not null;
  if found then entry_key:=member_key||to_char(member.birthdate,'MM-DD'); end if;
  delete from public.clan_announcement_queue q
  where q.topic='birthdays' and starts_with(q.delivery_key,member_key)
    and q.request_id is null and q.delivered_at is null and q.delivery_key is distinct from entry_key;
  if entry_key is not null then
    perform public.queue_clan_announcement('birthdays',
      '**HOUR Clan birthday calendar**'||chr(10)||
      public.clean_clan_announcement_name(member.account_name)||' | '||to_char(member.birthdate,'FMMonth FMDD')||
      chr(10)||'https://hourclan.com/Events.html',entry_key);
  end if;
  return new;
end;
$$;

create constraint trigger queue_clan_birthday_profile_update
after insert or update on public.clan_profiles deferrable initially deferred
for each row execute function public.queue_clan_birthday_profile_update();

revoke execute on function public.my_clan_birthday_sharing(), public.list_clan_event_birthdays(date),
  public.save_clan_profile_with_birthday_sharing(text,text,date,boolean,boolean,boolean,boolean),
  public.queue_clan_birthday_profile_update() from public, anon, authenticated;
grant execute on function public.my_clan_birthday_sharing(), public.list_clan_event_birthdays(date),
  public.save_clan_profile_with_birthday_sharing(text,text,date,boolean,boolean,boolean,boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
