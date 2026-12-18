begin;

create extension if not exists pg_net;
create extension if not exists pg_cron;

revoke select on net.http_request_queue,net._http_response from public,anon,authenticated;

create table if not exists public.clan_profile_pictures (
  user_id uuid primary key references auth.users(id) on delete cascade,
  photo text not null check (
    length(photo) between 24 and 90000 and photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'
  )
);
alter table public.clan_profile_pictures enable row level security;
revoke all on public.clan_profile_pictures from public,anon,authenticated;
grant select,insert,update,delete on public.clan_profile_pictures to authenticated;
drop policy if exists clan_picture_read on public.clan_profile_pictures;
drop policy if exists clan_picture_owner on public.clan_profile_pictures;
create policy clan_picture_read on public.clan_profile_pictures for select to authenticated using (true);
create policy clan_picture_owner on public.clan_profile_pictures for all to authenticated
  using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));

create table if not exists public.clan_discord_settings (
  singleton boolean primary key default true check (singleton),
  webhook_id uuid,
  events text not null default '',
  bounties text not null default '',
  challenger text not null default ''
);
create table if not exists public.clan_points_discord_outbox (
  source text not null,
  action_id uuid not null,
  member_label text not null,
  delta integer not null,
  reason text not null,
  created_at timestamptz not null default now(),
  due_at timestamptz not null default now(),
  request_id bigint,
  attempts integer not null default 0,
  delivered_at timestamptz,
  primary key (source,action_id)
);
create index if not exists clan_points_discord_pending on public.clan_points_discord_outbox(due_at,created_at)
  where delivered_at is null and attempts<8;
alter table public.clan_discord_settings enable row level security;
alter table public.clan_points_discord_outbox enable row level security;
revoke all on public.clan_discord_settings,public.clan_points_discord_outbox from public,anon,authenticated;

create or replace function public.read_clan_discord_settings()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare config public.clan_discord_settings;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  select * into config from public.clan_discord_settings where singleton;
  return jsonb_build_object('events',coalesce(config.events,''),'bounties',coalesce(config.bounties,''),
    'challenger',coalesce(config.challenger,''),'log_connected',public.is_shop_owner() and config.webhook_id is not null);
end;
$$;

create or replace function public.save_clan_discord_settings(webhook_url text,events_url text,bounties_url text,challenger_url text)
returns void language plpgsql security definer set search_path='' as $$
declare
  webhook text := btrim(coalesce(webhook_url,''));
  secret_id uuid;
  link text;
begin
  if not public.is_shop_owner() then raise insufficient_privilege; end if;
  events_url := btrim(coalesce(events_url,''));
  bounties_url := btrim(coalesce(bounties_url,''));
  challenger_url := btrim(coalesce(challenger_url,''));
  foreach link in array array[events_url,bounties_url,challenger_url] loop
    if link<>'' and link !~ '^https://discord\.com/(channels/[0-9]{17,25}/[0-9]{17,25}(/[0-9]{17,25})?|events/[0-9]{17,25}/[0-9]{17,25})/?$' then
      raise exception 'Enter a Discord channel or event link.' using errcode='22023';
    end if;
  end loop;
  if webhook<>'' and webhook !~ '^https://discord\.com/api/webhooks/[0-9]{17,25}/[A-Za-z0-9_-]{30,150}$' then
    raise exception 'Enter a Discord webhook URL.' using errcode='22023';
  end if;
  insert into public.clan_discord_settings(singleton) values (true) on conflict do nothing;
  select webhook_id into secret_id from public.clan_discord_settings where singleton for update;
  if webhook<>'' then
    if secret_id is null then
      secret_id := vault.create_secret(webhook,'hourclan-points-discord','Private Clan-Points Discord log');
    else
      perform vault.update_secret(secret_id,webhook);
    end if;
  end if;
  update public.clan_discord_settings set webhook_id=secret_id,events=events_url,bounties=bounties_url,challenger=challenger_url
  where singleton;
end;
$$;

create or replace function public.queue_clan_points_discord()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  member uuid;
  operation uuid;
  amount integer;
  event_source text;
  event_reason text;
  label text;
begin
  if not exists (select 1 from public.clan_discord_settings where webhook_id is not null) then return new; end if;
  case tg_table_name
    when 'shop_point_awards' then
      member := new.member_id; operation := new.request_id; amount := new.points;
      event_source := 'award'; event_reason := 'Admin award';
    when 'war_room_win_awards' then
      member := new.user_id; operation := new.match_id; amount := 100;
      event_source := 'win'; event_reason := 'War Room win';
    when 'clan_reward_claims' then
      member := new.member_id; operation := new.id;
      if tg_op='INSERT' then
        amount := -new.points; event_source := 'redeem'; event_reason := 'Reward redeemed';
      elsif new.status='refunded' and old.status<>'refunded' then
        amount := new.points; event_source := 'refund'; event_reason := 'Reward refunded';
      else return new;
      end if;
  end case;
  select coalesce(nullif(p.account_name,''),nullif(left(u.raw_user_meta_data->>'gamertag',40),''),'Clan member')
    into label from auth.users u left join public.clan_profiles p on p.user_id=u.id where u.id=member;
  insert into public.clan_points_discord_outbox(source,action_id,member_label,delta,reason)
  values (event_source,operation,coalesce(label,'Clan member'),amount,event_reason) on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists discord_log_shop_awards on public.shop_point_awards;
create trigger discord_log_shop_awards after insert on public.shop_point_awards
  for each row execute function public.queue_clan_points_discord();
drop trigger if exists discord_log_war_room_wins on public.war_room_win_awards;
create trigger discord_log_war_room_wins after insert on public.war_room_win_awards
  for each row execute function public.queue_clan_points_discord();
drop trigger if exists discord_log_reward_claims on public.clan_reward_claims;
create trigger discord_log_reward_claims after insert or update of status on public.clan_reward_claims
  for each row execute function public.queue_clan_points_discord();

create or replace function public.deliver_clan_points_discord()
returns void language plpgsql security definer set search_path='' as $$
declare
  entry public.clan_points_discord_outbox;
  destination text;
  response integer;
  queued_id bigint;
begin
  if not pg_try_advisory_xact_lock(202612182) then return; end if;
  update public.clan_points_discord_outbox q set delivered_at=now()
    from net._http_response r where q.request_id=r.id and r.status_code between 200 and 299 and q.delivered_at is null;
  delete from public.clan_points_discord_outbox where delivered_at < now()-interval '30 days';
  select v.decrypted_secret into destination from public.clan_discord_settings s
    join vault.decrypted_secrets v on v.id=s.webhook_id where s.singleton;
  if destination is null then return; end if;
  select * into entry from public.clan_points_discord_outbox
    where delivered_at is null and due_at <= now() and attempts < 8 order by due_at,created_at limit 1 for update skip locked;
  if not found then return; end if;
  if entry.request_id is not null then
    select status_code into response from net._http_response where id=entry.request_id;
    if response between 400 and 499 and response not in (408,429) then
      update public.clan_points_discord_outbox set due_at=now()+interval '15 minutes',request_id=null
        where source=entry.source and action_id=entry.action_id;
      return;
    end if;
  end if;
  select net.http_post(url:=destination||'?wait=true',timeout_milliseconds:=8000,
    body:=jsonb_build_object('content',format('**%s%s Clan-Points** | %s | %s%shttps://hourclan.com/Shop.html#clan-points-shop',
      case when entry.delta>0 then '+' else '' end,entry.delta,
      regexp_replace(entry.member_label,'[^[:alnum:] .#_-]','','g'),entry.reason,chr(10)),
      'allowed_mentions','{"parse":[]}'::jsonb)) into queued_id;
  update public.clan_points_discord_outbox set request_id=queued_id,attempts=entry.attempts+1,
    due_at=now()+make_interval(mins=>least(30,(2^entry.attempts)::integer))
    where source=entry.source and action_id=entry.action_id;
end;
$$;

revoke execute on function public.read_clan_discord_settings(),public.save_clan_discord_settings(text,text,text,text),
  public.queue_clan_points_discord(),public.deliver_clan_points_discord() from public,anon,authenticated;
grant execute on function public.read_clan_discord_settings(),public.save_clan_discord_settings(text,text,text,text) to authenticated;
select cron.schedule('hourclan-points-discord','* * * * *','select public.deliver_clan_points_discord();');
notify pgrst, 'reload schema';

commit;
