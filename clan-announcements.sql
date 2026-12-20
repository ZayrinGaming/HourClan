begin;

alter table public.clan_profiles add column share_birthday_discord boolean not null default false;

create function public.my_clan_discord_birthday_setting()
returns boolean language sql stable security definer set search_path='' as $$
  select share_birthday_discord from public.clan_profiles where user_id=auth.uid();
$$;

create function public.save_clan_profile_with_discord_birthday(display_name text, about text,birthday date,share boolean,share_discord boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.save_clan_profile(display_name,about,birthday,share);
  update public.clan_profiles set share_birthday_discord=coalesce(share_discord,share_birthday_discord) and birthday is not null
    where user_id=auth.uid();
end;
$$;

create table public.clan_announcement_hooks (
  topic text primary key check (topic in ('birthdays','merch','bounties','challenger')),
  secret_id uuid not null
);

create table public.clan_announcement_queue (
  id bigint generated always as identity primary key,
  topic text not null references public.clan_announcement_hooks(topic),
  delivery_key text,
  message text not null check (length(message) between 1 and 2000),
  due_at timestamptz not null default now(),
  request_id bigint,
  attempts integer not null default 0,
  delivered_at timestamptz,
  unique(topic,delivery_key)
);
create index clan_announcement_queue_due on public.clan_announcement_queue(due_at,id) where delivered_at is null;

create table public.clan_merch_drops (
  id uuid primary key,
  title text not null check (length(title) between 1 and 100),
  body text not null check (length(body) between 1 and 1400),
  published_at timestamptz not null default now(),
  publisher uuid references auth.users(id) on delete set null
);

alter table public.clan_announcement_hooks enable row level security;
alter table public.clan_announcement_queue enable row level security;
alter table public.clan_merch_drops enable row level security;
revoke all on public.clan_announcement_hooks,public.clan_announcement_queue,public.clan_merch_drops from public,anon,authenticated;

create function public.clean_clan_announcement_name(value text)
returns text language sql immutable set search_path='' as $$
  select coalesce(nullif(btrim(regexp_replace(left(coalesce(value,''),48),'[^[:alnum:] .#-]',' ','g')),''),'Clan member');
$$;

create function public.queue_clan_announcement(destination text,body text,dedupe text default null)
returns void language sql security definer set search_path='' as $$
  insert into public.clan_announcement_queue(topic,delivery_key,message)
  select h.topic,dedupe,left(body,2000) from public.clan_announcement_hooks h where h.topic=destination
  on conflict (topic,delivery_key) do nothing;
$$;

create function public.queue_monthly_birthday_announcement()
returns void language plpgsql security definer set search_path='' as $$
declare
  month_start date := date_trunc('month',now() at time zone 'America/New_York')::date;
  part record;
begin
  if not exists(select 1 from public.clan_announcement_hooks where topic='birthdays')
    or exists(select 1 from public.clan_announcement_queue where topic='birthdays' and delivery_key like month_start::text||':%') then return; end if;
  for part in
    select chunk,string_agg(line,chr(10) order by seq) as lines from (
      select public.clean_clan_announcement_name(p.account_name)||' | '||to_char(p.birthdate,'FMMonth FMDD') as line,
        row_number() over (order by extract(day from p.birthdate),lower(p.account_name),p.user_id) as seq,
        (row_number() over (order by extract(day from p.birthdate),lower(p.account_name),p.user_id)-1)/24 as chunk
      from public.clan_profiles p join auth.users u on u.id=p.user_id
      where p.share_birthday_discord and p.birthdate is not null and u.email_confirmed_at is not null
        and extract(month from p.birthdate)=extract(month from month_start)
    ) b group by chunk order by chunk
  loop
    perform public.queue_clan_announcement('birthdays',
      '**HOUR Clan birthdays · '||to_char(month_start,'FMMonth YYYY')||'**'||chr(10)||part.lines,
      month_start::text||':'||part.chunk);
  end loop;
end;
$$;

create function public.clan_challenge_announcement_line(row_id uuid)
returns text language sql stable security definer set search_path='' as $$
  select c.mode||' | '||array_to_string(array(
      select public.clean_clan_announcement_name(coalesce(p.gamertag,p.account_name))
      from unnest(c.team_one) with ordinality x(member,seq)
      left join public.clan_profiles p on p.user_id=x.member order by x.seq), ' & ')
    ||' vs '||array_to_string(array(
      select public.clean_clan_announcement_name(coalesce(p.gamertag,p.account_name))
      from unnest(c.team_two) with ordinality x(member,seq)
      left join public.clan_profiles p on p.user_id=x.member order by x.seq), ' & ')
    ||case when t.starts_at is not null and c.status in ('open','accepted') then
      (case when t.confirmed_by @> (c.team_one||c.team_two) then ' | Scheduled ' else ' | Proposed ' end)
      ||'<t:'||floor(extract(epoch from t.starts_at))::bigint||':F>' else '' end
  from public.clan_challenges c left join public.clan_challenge_times t on t.challenge_id=c.id where c.id=row_id;
$$;

create function public.queue_clan_announcement_snapshot(destination text)
returns void language plpgsql security definer set search_path='' as $$
declare
  item record;
  batch text := '';
  heading text;
  page integer := 0;
begin
  if destination='bounties' then
    heading := '**Active HOUR Clan bounties**';
    for item in select public.clean_clan_announcement_name(gamertag)||' | '||win_streak||' straight wins' as line
      from public.war_room_registered_players where win_streak>=5 order by win_streak desc,gamertag loop
      if length(batch)+length(item.line)>1600 then
        perform public.queue_clan_announcement(destination,heading||batch||chr(10)||'https://hourclan.com/Bounties.html','initial:'||page);
        page:=page+1; batch:='';
      end if;
      batch:=batch||chr(10)||item.line;
    end loop;
    perform public.queue_clan_announcement(destination,heading||coalesce(nullif(batch,''),chr(10)||'No active bounties.')||chr(10)||'https://hourclan.com/Bounties.html','initial:'||page);
  elsif destination='challenger' then
    heading := '**Open and upcoming HOUR Clan challenges**';
    for item in select public.clan_challenge_announcement_line(c.id) as line from public.clan_challenges c
      left join public.clan_challenge_times t on t.challenge_id=c.id where c.status in ('open','accepted')
      and (t.starts_at is null or t.starts_at>=now()) order by t.starts_at nulls last,c.created_at loop
      if length(batch)+length(item.line)>1600 then
        perform public.queue_clan_announcement(destination,heading||batch||chr(10)||'https://hourclan.com/Challenger.html','initial:'||page);
        page:=page+1; batch:='';
      end if;
      batch:=batch||chr(10)||item.line;
    end loop;
    perform public.queue_clan_announcement(destination,heading||coalesce(nullif(batch,''),chr(10)||'No open or upcoming challenges.')||chr(10)||'https://hourclan.com/Challenger.html','initial:'||page);
  end if;
end;
$$;

create function public.read_clan_announcement_hooks()
returns text[] language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_shop_owner() then raise insufficient_privilege; end if;
  return array(select topic from public.clan_announcement_hooks order by topic);
end;
$$;

create function public.save_clan_announcement_hooks(hooks jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  item record;
  secret uuid;
begin
  if not public.is_shop_owner() then raise insufficient_privilege; end if;
  if jsonb_typeof(hooks) is distinct from 'object' then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(202612199);
  for item in select key,btrim(value) as url from jsonb_each_text(hooks) where btrim(value)<>'' loop
    if item.key not in ('birthdays','merch','bounties','challenger') or
      item.url !~ '^https://discord\.com/api/webhooks/[0-9]{17,25}/[A-Za-z0-9_-]{30,150}$' then
      raise exception 'Enter a valid Discord webhook URL.' using errcode='22023';
    end if;
    select h.secret_id into secret from public.clan_announcement_hooks h where h.topic=item.key;
    if secret is null then
      secret:=vault.create_secret(item.url,'hourclan-announcements-'||item.key,'Private Discord announcement webhook');
      insert into public.clan_announcement_hooks(topic,secret_id) values(item.key,secret);
      perform public.queue_clan_announcement_snapshot(item.key);
    else
      perform vault.update_secret(secret,item.url);
      update public.clan_announcement_queue set attempts=0,due_at=now() where topic=item.key and delivered_at is null and attempts>=8;
    end if;
  end loop;
  perform public.queue_monthly_birthday_announcement();
end;
$$;

create function public.publish_clan_merch_drop(post_id uuid,post_title text,post_body text)
returns void language plpgsql security definer set search_path='' as $$
declare
  title_text text:=btrim(coalesce(post_title,''));
  body_text text:=btrim(coalesce(post_body,''));
begin
  if auth.uid() is null or not (public.is_shop_owner() or
    exists(select 1 from public.shop_admins where user_id=auth.uid())) then raise insufficient_privilege; end if;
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

create function public.list_clan_merch_drops()
returns table(title text,body text,published_at timestamptz)
language sql stable security definer set search_path='' as $$
  select d.title,d.body,d.published_at from public.clan_merch_drops d
  where auth.uid() is not null order by d.published_at desc,d.id desc limit 20;
$$;

create function public.log_clan_bounty_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare previous integer:=0;
begin
  if tg_op='UPDATE' then previous:=old.win_streak; end if;
  if not exists(select 1 from public.clan_announcement_hooks where topic='bounties') or
    not exists(select 1 from public.war_room_registered_players where tag_key=new.tag_key) then return new; end if;
  if previous<5 and new.win_streak>=5 then
    perform public.queue_clan_announcement('bounties','**New bounty** | '||public.clean_clan_announcement_name(new.gamertag)
      ||' | '||new.win_streak||' straight wins'||chr(10)||'https://hourclan.com/Bounties.html');
  elsif previous>=5 and new.win_streak<5 then
    perform public.queue_clan_announcement('bounties','**Bounty ended** | '||public.clean_clan_announcement_name(new.gamertag)
      ||chr(10)||'https://hourclan.com/Bounties.html');
  end if;
  return new;
end;
$$;
create trigger log_clan_bounty_change after insert or update of win_streak on public.war_room_players
for each row execute function public.log_clan_bounty_change();

create function public.log_clan_bounty_claim()
returns trigger language plpgsql security definer set search_path='' as $$
declare winner_name text; bounty_name text;
begin
  select w.gamertag,b.gamertag into winner_name,bounty_name
  from public.war_room_registered_players w cross join public.war_room_registered_players b
  where w.tag_key=case new.outcome when 'one' then new.player_one else new.player_two end
    and b.tag_key=case new.outcome when 'one' then new.player_two else new.player_one end;
  if winner_name is not null and bounty_name is not null then
    perform public.queue_clan_announcement('bounties','**Bounty claimed** | '||public.clean_clan_announcement_name(winner_name)
      ||' defeated '||public.clean_clan_announcement_name(bounty_name)||chr(10)||'https://hourclan.com/Bounties.html','claimed:'||new.id);
  end if;
  return new;
end;
$$;
create trigger log_clan_bounty_claim after insert on public.war_room_matches
for each row when (new.claimed_bounty and new.outcome in ('one','two')) execute function public.log_clan_bounty_claim();

create function public.log_clan_challenge_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare label text;
begin
  if not exists(select 1 from public.clan_announcement_hooks where topic='challenger') then return new; end if;
  if tg_op='INSERT' then label:='New challenge';
  elsif old.status is distinct from new.status then
    label:=case new.status when 'accepted' then 'Challenge accepted' when 'cancelled' then 'Challenge declined or cancelled' end;
  end if;
  if label is not null then perform public.queue_clan_announcement('challenger','**'||label||'** | '||
    public.clan_challenge_announcement_line(new.id)||chr(10)||'https://hourclan.com/Challenger.html?challenge='||new.id); end if;
  return new;
end;
$$;
create trigger log_clan_challenge_change after insert or update of status on public.clan_challenges
for each row execute function public.log_clan_challenge_change();

create function public.log_clan_challenge_schedule()
returns trigger language plpgsql security definer set search_path='' as $$
declare participants uuid[];
begin
  if not exists(select 1 from public.clan_announcement_hooks where topic='challenger') then return new; end if;
  select team_one||team_two into participants from public.clan_challenges where id=new.challenge_id and status='accepted';
  if participants is not null and new.confirmed_by @> participants then
    perform public.queue_clan_announcement('challenger','**Challenge scheduled** | '||
      public.clan_challenge_announcement_line(new.challenge_id)||chr(10)||'https://hourclan.com/Challenger.html?challenge='||new.challenge_id,
      'scheduled:'||new.proposal_id);
  end if;
  return new;
end;
$$;
create trigger log_clan_challenge_schedule after insert or update of confirmed_by on public.clan_challenge_times
for each row execute function public.log_clan_challenge_schedule();

create function public.deliver_clan_announcements()
returns void language plpgsql security definer set search_path='' as $$
declare entry record;
begin
  if not pg_try_advisory_xact_lock(202612198) then return; end if;
  perform public.queue_monthly_birthday_announcement();
  update public.clan_announcement_queue q set delivered_at=now()
    from net._http_response r where q.request_id=r.id and r.status_code between 200 and 299 and q.delivered_at is null;
  delete from public.clan_announcement_queue where delivered_at<now()-interval '90 days';
  for entry in
    select q.id,q.message,q.attempts,s.decrypted_secret as url from public.clan_announcement_queue q
    join public.clan_announcement_hooks h on h.topic=q.topic join vault.decrypted_secrets s on s.id=h.secret_id
    where q.delivered_at is null and q.attempts<8 and q.due_at<=now()
    order by q.due_at,q.id limit 4 for update of q skip locked
  loop
    update public.clan_announcement_queue set request_id=net.http_post(url:=entry.url||'?wait=true',timeout_milliseconds:=8000,
      body:=jsonb_build_object('content',entry.message,'allowed_mentions','{"parse":[]}'::jsonb)),
      attempts=entry.attempts+1,due_at=now()+make_interval(mins=>least(30,(2^entry.attempts)::integer)) where id=entry.id;
  end loop;
end;
$$;

revoke execute on function public.clean_clan_announcement_name(text),public.queue_clan_announcement(text,text,text),
  public.queue_monthly_birthday_announcement(),public.clan_challenge_announcement_line(uuid),public.queue_clan_announcement_snapshot(text),
  public.read_clan_announcement_hooks(),public.save_clan_announcement_hooks(jsonb),public.publish_clan_merch_drop(uuid,text,text),
  public.list_clan_merch_drops(),public.log_clan_bounty_change(),public.log_clan_bounty_claim(),public.log_clan_challenge_change(),public.log_clan_challenge_schedule(),
  public.deliver_clan_announcements() from public,anon,authenticated;
revoke execute on function public.my_clan_discord_birthday_setting(),public.save_clan_profile_with_discord_birthday(text,text,date,boolean,boolean) from public,anon,authenticated;
grant execute on function public.my_clan_discord_birthday_setting(),public.save_clan_profile_with_discord_birthday(text,text,date,boolean,boolean) to authenticated;
grant execute on function public.read_clan_announcement_hooks(),public.save_clan_announcement_hooks(jsonb),
  public.publish_clan_merch_drop(uuid,text,text),public.list_clan_merch_drops() to authenticated;
select cron.schedule('hourclan-discord-announcements','* * * * *','select public.deliver_clan_announcements();');
notify pgrst, 'reload schema';

commit;
