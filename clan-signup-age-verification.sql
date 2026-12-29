-- Apply after AgeVerif succeeds with the production callback and the same
-- AGEVERIF_PROOF_SECRET is present in Worker secrets and Supabase Vault
-- under the name hourclan_ageverif_proof_secret.
begin;

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.clan_used_age_proofs (
  nonce text primary key,
  expires_at timestamptz not null
);
alter table public.clan_used_age_proofs enable row level security;
revoke all on public.clan_used_age_proofs from public, anon, authenticated;

create or replace function public.require_clan_age_proof()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  proof text := coalesce(new.raw_user_meta_data->>'age_proof','');
  secret text;
  nonce text;
  expiry_text text;
  expiry timestamptz;
  expected bytea;
  supplied bytea;
begin
  if proof !~ '^[a-f0-9]{32}[.][0-9]{10}[.][a-f0-9]{64}$' then
    raise exception 'Age verification is required for new accounts.' using errcode='22023';
  end if;
  nonce := split_part(proof,'.',1);
  expiry_text := split_part(proof,'.',2);
  expiry := to_timestamp(expiry_text::bigint);
  if expiry <= now() or expiry > now() + interval '15 minutes' then
    raise exception 'Age verification has expired.' using errcode='22023';
  end if;
  select decrypted_secret into secret from vault.decrypted_secrets
    where name='hourclan_ageverif_proof_secret';
  if secret is null or secret !~ '^[a-f0-9]{64}$' then
    raise exception 'Age verification is unavailable.' using errcode='22023';
  end if;
  expected := extensions.hmac(convert_to(nonce||'.'||expiry_text,'UTF8'),convert_to(secret,'UTF8'),'sha256');
  supplied := decode(split_part(proof,'.',3),'hex');
  if sha256(expected) <> sha256(supplied) then
    raise exception 'Age verification is required for new accounts.' using errcode='22023';
  end if;

  delete from public.clan_used_age_proofs where expires_at<=now();
  insert into public.clan_used_age_proofs(nonce,expires_at)
    values(nonce,expiry) on conflict do nothing;
  if not found then
    raise exception 'Age verification has already been used.' using errcode='22023';
  end if;
  new.raw_user_meta_data := new.raw_user_meta_data - 'age_proof';
  new.raw_app_meta_data := coalesce(new.raw_app_meta_data,'{}'::jsonb)
    || jsonb_build_object('age_verified_at',now());
  return new;
end;
$$;

revoke execute on function public.require_clan_age_proof() from public, anon, authenticated;
create or replace trigger require_clan_age_proof before insert on auth.users
  for each row execute function public.require_clan_age_proof();

commit;
