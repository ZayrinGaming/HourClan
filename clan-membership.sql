begin;

create table if not exists public.clan_signup_settings (
  singleton boolean primary key default true check (singleton),
  seed text not null default (gen_random_uuid()::text || gen_random_uuid()::text)
);
alter table public.clan_signup_settings enable row level security;
revoke all on public.clan_signup_settings from public,anon,authenticated;
insert into public.clan_signup_settings (singleton) values (true) on conflict do nothing;

create or replace function public.clan_signup_code_for_month()
returns table (code text, expires_at timestamptz)
language sql stable security definer set search_path='' as $$
  select upper(left(encode(sha256(convert_to(s.seed || to_char(local_month,'YYYY-MM'),'UTF8')),'hex'),16)),
    (local_month + interval '1 month') at time zone 'America/New_York'
  from public.clan_signup_settings s
  cross join lateral (select date_trunc('month', now() at time zone 'America/New_York') as local_month) m
  where s.singleton;
$$;

create or replace function public.get_clan_signup_code()
returns table (code text, expires_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_shop_owner() then raise insufficient_privilege; end if;
  return query select c.code,c.expires_at from public.clan_signup_code_for_month() c;
end;
$$;

create or replace function public.require_clan_signup_code()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  supplied text := upper(btrim(coalesce(new.raw_user_meta_data->>'signup_code','')));
begin
  if supplied !~ '^[0-9A-F]{16}$' or not exists (
    select 1 from public.clan_signup_code_for_month() c where c.code=supplied
  ) then
    raise exception 'A valid monthly signup code is required.' using errcode='22023';
  end if;
  new.raw_user_meta_data := new.raw_user_meta_data - 'signup_code';
  return new;
end;
$$;

do $$ begin
  if not exists (select 1 from pg_trigger where tgrelid='auth.users'::regclass
      and tgname='require_clan_signup_code' and not tgisinternal) then
    create trigger require_clan_signup_code before insert on auth.users
      for each row execute function public.require_clan_signup_code();
  end if;
end; $$;

revoke execute on function public.clan_signup_code_for_month(), public.get_clan_signup_code(),
  public.require_clan_signup_code() from public,anon,authenticated;
grant execute on function public.get_clan_signup_code() to authenticated;

revoke select (id,category,title,message,author,created_at) on public.site_forum_threads from anon;
revoke select (id,thread_id,message,author,created_at) on public.site_forum_replies from anon;
revoke select on public.site_events, public.war_room_players, public.war_room_matches, public.shop_settings, public.clan_rewards from anon;
revoke execute on function public.list_clan_birthdays() from anon;

commit;
