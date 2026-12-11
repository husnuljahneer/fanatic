insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'creator-media',
  'creator-media',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Creators can upload their own page images" on storage.objects;
create policy "Creators can upload their own page images"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'creator-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Creators can update their own page images" on storage.objects;
create policy "Creators can update their own page images"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'creator-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'creator-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Creators can delete their own page images" on storage.objects;
create policy "Creators can delete their own page images"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'creator-media'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
