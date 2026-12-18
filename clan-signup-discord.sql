begin;

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.clan_signup_discord (
  singleton boolean primary key default true check (singleton),
  webhook_id uuid not null,
  delivered_until timestamptz,
  request_id bigint,
  queued_at timestamptz
);
alter table public.clan_signup_discord enable row level security;
revoke all on public.clan_signup_discord from public,anon,authenticated;

create or replace function public.deliver_clan_signup_discord()
returns void language plpgsql security definer set search_path='' as $$
declare
  config public.clan_signup_discord;
  current_code text;
  expires timestamptz;
  destination text;
  delivery_status integer;
  pending_id bigint;
begin
  select * into config from public.clan_signup_discord where singleton for update;
  if not found then return; end if;
  select c.code,c.expires_at into current_code,expires from public.clan_signup_code_for_month() c;
  if current_code is null or config.delivered_until=expires then return; end if;

  if config.request_id is not null and config.queued_at >= (date_trunc('month',now() at time zone 'America/New_York') at time zone 'America/New_York') then
    select status_code into delivery_status from net._http_response where id=config.request_id;
    if delivery_status between 200 and 299 then
      update public.clan_signup_discord set delivered_until=expires,request_id=null,queued_at=null where singleton;
      return;
    end if;
    if delivery_status is null and config.queued_at > now()-interval '1 hour' then return; end if;
  end if;

  select decrypted_secret into destination from vault.decrypted_secrets where id=config.webhook_id;
  if destination is null then return; end if;
  select net.http_post(
    url := destination || '?wait=true',
    body := jsonb_build_object(
      'content',format('**H.O.U.R. Clan monthly signup code**%s`%s`%sExpires %s Eastern Time. Share privately with approved new members.%shttps://hourclan.com/Account.html',
        chr(10),current_code,chr(10),to_char(expires at time zone 'America/New_York','FMMonth FMDD, YYYY at HH12:MI AM'),chr(10)),
      'allowed_mentions',jsonb_build_object('parse','[]'::jsonb)
    ),
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 8000
  ) into pending_id;
  update public.clan_signup_discord set request_id=pending_id,queued_at=now() where singleton;
end;
$$;

create or replace function public.set_clan_signup_discord(webhook_url text)
returns void language plpgsql security definer set search_path='' as $$
declare
  url text := btrim(coalesce(webhook_url,''));
  secret_id uuid;
begin
  if not public.is_shop_owner() then raise insufficient_privilege; end if;
  if length(url)>240 or url !~ '^https://discord\.com/api/webhooks/[0-9]{17,25}/[A-Za-z0-9_-]{30,150}$' then
    raise exception 'Enter a Discord incoming webhook URL.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(202612181);
  select webhook_id into secret_id from public.clan_signup_discord where singleton for update;
  if secret_id is null then
    secret_id := vault.create_secret(url,'hourclan-signup-discord','Private Discord signup code delivery');
    insert into public.clan_signup_discord(singleton,webhook_id) values(true,secret_id);
  else
    perform vault.update_secret(secret_id,url);
    update public.clan_signup_discord set delivered_until=null,request_id=null,queued_at=null where singleton;
  end if;
  perform public.deliver_clan_signup_discord();
end;
$$;

revoke execute on function public.deliver_clan_signup_discord(),public.set_clan_signup_discord(text) from public,anon,authenticated;
grant execute on function public.set_clan_signup_discord(text) to authenticated;
select cron.schedule('hourclan-monthly-signup-code','5 * * * *','select public.deliver_clan_signup_discord();');

commit;
