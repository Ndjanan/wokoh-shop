-- IA-4 · Tableau de bord commerçant — migration ADDITIVE (aucune modification destructive des tables d'IA-1).

-- 1) Bucket privé des photos du catalogue. Le Worker ne sert que des URLs signées ; aucune lecture publique.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('catalog-images', 'catalog-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- 2) « Ignorer » une suggestion de FAQ (questions où le bot a hésité) sans supprimer le journal IA.
alter table if exists public.ai_logs add column if not exists dismissed_at timestamptz;

-- 2 bis) Anonymisation d'un contact à sa demande : on garde la ligne (les commandes y sont rattachées), on efface l'identité.
alter table if exists public.contacts add column if not exists anonymized_at timestamptz;

-- 3) Index des requêtes du tableau de bord (toutes filtrées par business_id).
create index if not exists idx_ai_logs_faq_suggestions
  on public.ai_logs (business_id, created_at desc) where hesitated = true and dismissed_at is null;
create index if not exists idx_conversations_business_last_message on public.conversations (business_id, last_message_at desc);
create index if not exists idx_conversations_business_status on public.conversations (business_id, status);
create index if not exists idx_orders_business_status_created on public.orders (business_id, status, created_at desc) where deleted_at is null;
create index if not exists idx_appointments_business_starts on public.appointments (business_id, starts_at);
create index if not exists idx_catalog_items_business_created on public.catalog_items (business_id, created_at desc) where deleted_at is null;
create index if not exists idx_catalog_images_item on public.catalog_item_images (item_id, position);
create index if not exists idx_messages_conversation_created on public.messages (conversation_id, created_at desc);
