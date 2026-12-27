begin;

create table public.founders_puzzle_pieces (
  spot text primary key,
  piece text not null unique,
  position integer not null unique check(position between 1 and 12),
  riddle text not null,
  answers text[] not null check(cardinality(answers)>0)
);
create table public.founders_puzzle_progress (
  member_id uuid primary key references auth.users(id) on delete cascade,
  collected text[] not null default '{}',
  started boolean not null default false,
  retry_after timestamptz,
  completed_at timestamptz
);
alter table public.founders_puzzle_pieces enable row level security;
alter table public.founders_puzzle_progress enable row level security;
revoke all on public.founders_puzzle_pieces,public.founders_puzzle_progress from public,anon,authenticated;

create function public.play_founders_puzzle(action text,location_code text default null,
  guess text default null, layout text[] default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  member uuid:=auth.uid();
  progress public.founders_puzzle_progress%rowtype;
  clue public.founders_puzzle_pieces%rowtype;
  result text:='ready';
  message text;
  reward integer:=0;
  expected text[];
begin
  if not exists(select 1 from auth.users where id=member and email_confirmed_at is not null) then
    raise insufficient_privilege;
  end if;
  if action is null or action not in ('status','start','inspect','collect','solve')
     or length(coalesce(guess,''))>100 or cardinality(layout)>12 then
    raise invalid_parameter_value;
  end if;
  if action='status' then
    select * into progress from public.founders_puzzle_progress where member_id=member;
  else
    insert into public.founders_puzzle_progress(member_id) values(member) on conflict do nothing;
    select * into progress from public.founders_puzzle_progress where member_id=member for update;
    if progress.completed_at is not null then
      result:='completed';
    elsif action='start' then
      update public.founders_puzzle_progress set started=true where member_id=member;
      progress.started:=true;
    elsif not progress.started then
      result:='not-started';
    elsif action in ('inspect','collect') then
      select * into clue from public.founders_puzzle_pieces where spot=location_code;
      if not found then raise no_data_found; end if;
      if clue.piece=any(progress.collected) then
        result:='already-found';
      elsif action='inspect' then
        result:='riddle';
        message:=clue.riddle;
      elsif progress.retry_after>clock_timestamp() then
        result:='wait';
      elsif regexp_replace(lower(btrim(coalesce(guess,''))),'[^a-z0-9]+','','g')=any(clue.answers) then
        progress.collected:=array_append(progress.collected,clue.piece);
        update public.founders_puzzle_progress set collected=progress.collected where member_id=member;
        result:='found';
      else
        result:='incorrect';
        update public.founders_puzzle_progress set retry_after=clock_timestamp()+interval '12 seconds' where member_id=member;
      end if;
    elsif cardinality(progress.collected)<>12 then
      result:='missing';
    elsif progress.retry_after>clock_timestamp() then
      result:='wait';
    else
      select array_agg(p.piece order by p.position) into expected from public.founders_puzzle_pieces p;
      if cardinality(expected)=12 and expected=layout and expected <@ progress.collected then
        insert into public.shop_point_awards(request_id,member_id,awarded_by,points)
          values(gen_random_uuid(),member,'00000000-0000-0000-0000-000000000003',5000);
        update public.founders_puzzle_progress set completed_at=now() where member_id=member
        returning completed_at into progress.completed_at;
        result:='completed';
        reward:=5000;
      else
        result:='wrong-layout';
        update public.founders_puzzle_progress set retry_after=clock_timestamp()+interval '12 seconds' where member_id=member;
      end if;
    end if;
  end if;
  return jsonb_build_object('result',result,'started',coalesce(progress.started,false),
    'pieces',coalesce(progress.collected,'{}'::text[]),'completed',progress.completed_at is not null,
    'riddle',message,'piece',case when result in ('found','already-found') then clue.piece end,'awarded_now',reward);
end;
$$;
revoke execute on function public.play_founders_puzzle(text,text,text,text[]) from public,anon,authenticated;
grant execute on function public.play_founders_puzzle(text,text,text,text[]) to authenticated;
notify pgrst, 'reload schema';
commit;
