begin;

create or replace function public.start_discord_1v1(request_id uuid, challenger_id text,
  opponent_id text, proposed_start timestamptz, guild_id text, channel_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  challenger uuid;
  opponent uuid;
  previous_subject text := current_setting('request.jwt.claim.sub',true);
  game uuid;
  problem text;
begin
  if not exists (select 1 from public.clan_discord_settings s where
    rtrim(s.challenger,'/')='https://discord.com/channels/'||guild_id||'/'||channel_id) then
    return jsonb_build_object('status','wrong-channel');
  end if;
  if request_id is null or proposed_start is null or proposed_start<=now() or proposed_start>now()+interval '1 year' then
    return jsonb_build_object('status','invalid-time');
  end if;
  select member_id into challenger from public.clan_discord_links where discord_id=challenger_id;
  select member_id into opponent from public.clan_discord_links where discord_id=opponent_id;
  if challenger is null then return jsonb_build_object('status','link-account'); end if;
  if opponent is null then return jsonb_build_object('status','opponent-unlinked'); end if;
  if challenger=opponent then return jsonb_build_object('status','self-challenge'); end if;

  begin
    perform set_config('request.jwt.claim.sub',challenger::text,true);
    game := public.create_clan_challenge(request_id,'1v1',null,opponent,null);
    perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
  exception when invalid_parameter_value then
    get stacked diagnostics problem = message_text;
    return jsonb_build_object('status','rejected','message',problem);
  end;

  insert into public.clan_challenge_times(challenge_id,starts_at,confirmed_by)
  values(game,proposed_start,array[challenger]) on conflict (challenge_id) do nothing;
  return jsonb_build_object('status','created','id',game);
end;
$$;

-- The existing announcement claim remains available while Workers roll out.
create or replace function public.claim_discord_challenge_command_announcements()
returns table(challenge uuid,format text,channel text,team_one jsonb,team_two jsonb,mentions text[],starts_at timestamptz)
language sql security definer set search_path='' as $$
  select a.challenge,a.format,a.channel,a.team_one,a.team_two,a.mentions,t.starts_at
  from public.claim_discord_challenge_announcements() a
  left join public.clan_challenge_times t on t.challenge_id=a.challenge;
$$;

revoke execute on function public.start_discord_1v1(uuid,text,text,timestamptz,text,text),
  public.claim_discord_challenge_command_announcements() from public,anon,authenticated;
grant execute on function public.start_discord_1v1(uuid,text,text,timestamptz,text,text),
  public.claim_discord_challenge_command_announcements() to service_role;
notify pgrst, 'reload schema';

commit;
