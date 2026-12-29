begin;

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.clan_used_age_proofs (
  nonce text primary key,
  expires_at timestamptz not null
);
alter table public.clan_used_age_proofs enable row level security;
revoke all on public.clan_used_age_proofs from public, anon, authenticated;

create or replace function public.consume_clan_age_proof(proof text)
returns void language plpgsql security definer set search_path='' as $$
declare
  secret text;
  proof_nonce text;
  expiry_text text;
  expiry timestamptz;
  expected bytea;
  supplied bytea;
begin
  if proof is null or proof !~ '^[a-f0-9]{32}[.][0-9]{10}[.][a-f0-9]{64}$' then
    raise exception 'Age verification is required.' using errcode='22023';
  end if;
  proof_nonce := split_part(proof,'.',1);
  expiry_text := split_part(proof,'.',2);
  expiry := to_timestamp(expiry_text::bigint);
  if expiry <= now() or expiry > now() + interval '16 minutes' then
    raise exception 'Age verification has expired.' using errcode='22023';
  end if;
  select decrypted_secret into secret from vault.decrypted_secrets
    where name='hourclan_ageverif_proof_secret';
  if secret is null or secret !~ '^[a-f0-9]{64}$' then
    raise exception 'Age verification is unavailable.' using errcode='22023';
  end if;
  expected := extensions.hmac(convert_to(proof_nonce||'.'||expiry_text,'UTF8'),convert_to(secret,'UTF8'),'sha256');
  supplied := decode(split_part(proof,'.',3),'hex');
  if sha256(expected) <> sha256(supplied) then
    raise exception 'Age verification is required.' using errcode='22023';
  end if;

  delete from public.clan_used_age_proofs where expires_at<=now();
  insert into public.clan_used_age_proofs(nonce,expires_at)
    values(proof_nonce,expiry) on conflict do nothing;
  if not found then
    raise exception 'Age verification has already been used.' using errcode='22023';
  end if;
end;
$$;

create or replace function public.claim_clan_age_verification(proof text)
returns void language plpgsql security definer set search_path='' as $$
declare
  member uuid := auth.uid();
  verified boolean;
begin
  select raw_app_meta_data->>'age_verified_at' is not null into verified
    from auth.users where id=member and email_confirmed_at is not null for update;
  if not found then raise insufficient_privilege; end if;
  if verified then return; end if;
  perform public.consume_clan_age_proof(proof);
  update auth.users
    set raw_app_meta_data = coalesce(raw_app_meta_data,'{}'::jsonb)
      || jsonb_build_object('age_verified_at',now())
    where id=member;
end;
$$;

create or replace function public.is_clan_age_verified(member uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and exists (
    select 1 from auth.users where id=member and raw_app_meta_data->>'age_verified_at' is not null
  );
$$;

-- Register this Auth hook only after the live callback is tested.
-- Members can sign in to verify, then refresh their session to gain member access.
create or replace function public.clan_age_access_token_hook(event jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if event #>> '{claims,role}' = 'authenticated' and not exists (
    select 1 from auth.users
      where id=(event->>'user_id')::uuid and raw_app_meta_data->>'age_verified_at' is not null
  ) then
    return jsonb_set(event,'{claims,role}','"anon"'::jsonb);
  end if;
  return event;
end;
$$;

revoke execute on function public.consume_clan_age_proof(text),
  public.claim_clan_age_verification(text),public.is_clan_age_verified(uuid),
  public.clan_age_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function public.claim_clan_age_verification(text) to anon,authenticated;
grant execute on function public.is_clan_age_verified(uuid) to authenticated;
grant execute on function public.clan_age_access_token_hook(jsonb) to supabase_auth_admin;

notify pgrst, 'reload schema';
commit;
