-- =============================================================================
-- 0006 — Supabase Storage : 3 buckets PRIVÉS, isolés par préfixe `<business_id>/`
--
--   catalog-images           photos du catalogue (le commerçant peut envoyer/supprimer les siennes)
--   catalog-images-enhanced  versions retouchées par l'IA (écrites par le serveur seulement)
--   incoming-media           photos/vocaux reçus des clients (écrits par le serveur seulement)
--
-- Convention de chemin : <business_id>/<nom_de_fichier>. La policy compare le 1er
-- segment du chemin au commerçant du JWT. Le serveur (service_role) contourne ces policies.
-- Les URL de lecture sont des URL signées à durée courte (jamais de bucket public).
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('catalog-images',          'catalog-images',          false,  5242880,
     array['image/jpeg', 'image/png', 'image/webp']),
  ('catalog-images-enhanced', 'catalog-images-enhanced', false,  5242880,
     array['image/jpeg', 'image/png', 'image/webp']),
  ('incoming-media',          'incoming-media',          false, 16777216,
     array['image/jpeg', 'image/png', 'image/webp',
           'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/webm'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- catalog-images : CRUD sur son propre préfixe -------------------------------------
create policy catalog_images_select_own on storage.objects for select to authenticated
  using (bucket_id = 'catalog-images'
         and split_part(name, '/', 1) = (select public.current_business_id())::text);

create policy catalog_images_insert_own on storage.objects for insert to authenticated
  with check (bucket_id = 'catalog-images'
              and split_part(name, '/', 1) = (select public.current_business_id())::text);

create policy catalog_images_update_own on storage.objects for update to authenticated
  using (bucket_id = 'catalog-images'
         and split_part(name, '/', 1) = (select public.current_business_id())::text)
  with check (bucket_id = 'catalog-images'
              and split_part(name, '/', 1) = (select public.current_business_id())::text);

create policy catalog_images_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'catalog-images'
         and split_part(name, '/', 1) = (select public.current_business_id())::text);

-- Buckets écrits par le serveur : lecture seule pour le commerçant -------------------
create policy catalog_images_enhanced_select_own on storage.objects for select to authenticated
  using (bucket_id = 'catalog-images-enhanced'
         and split_part(name, '/', 1) = (select public.current_business_id())::text);

create policy incoming_media_select_own on storage.objects for select to authenticated
  using (bucket_id = 'incoming-media'
         and split_part(name, '/', 1) = (select public.current_business_id())::text);

-- Lecture admin (support) sur les 3 buckets ------------------------------------------
create policy media_select_admin on storage.objects for select to authenticated
  using (bucket_id in ('catalog-images', 'catalog-images-enhanced', 'incoming-media')
         and (select public.is_admin()));
