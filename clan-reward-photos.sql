begin;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('clan-reward-photos','clan-reward-photos',true,5000000,array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname='storage' and tablename='objects' and policyname='Owner uploads clan reward photos'
  ) then
    create policy "Owner uploads clan reward photos" on storage.objects
      for insert to authenticated with check (
        bucket_id='clan-reward-photos'
        and (select public.is_shop_owner())
        and name ~ '^[0-9a-f-]{36}\.(jpg|png|webp)$'
      );
  end if;
end; $$;

commit;
