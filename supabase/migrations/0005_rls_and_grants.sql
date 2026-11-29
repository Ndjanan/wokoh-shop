-- =============================================================================
-- 0005 — Row Level Security + droits (défense en profondeur)
--
-- Deux barrières indépendantes :
--   1. GRANTs : ce que chaque rôle PEUT toucher (le rôle `anon` n'a rien).
--   2. RLS    : quelles LIGNES il voit (un commerçant = ses données uniquement).
-- L'API Workers utilise `service_role` (contourne la RLS) et filtre toujours par
-- le business_id issu du JWT. La RLS protège donc tout accès direct avec un JWT
-- utilisateur (Supabase Realtime, Storage, client supabase-js).
-- =============================================================================

-- ---------------------------------------------------------------- RLS partout --
alter table public.profiles             enable row level security;
alter table public.app_settings         enable row level security;
alter table public.partners             enable row level security;
alter table public.businesses            enable row level security;
alter table public.bots                 enable row level security;
alter table public.whatsapp_accounts    enable row level security;
alter table public.catalog_items        enable row level security;
alter table public.catalog_item_images  enable row level security;
alter table public.catalog_embeddings   enable row level security;
alter table public.services             enable row level security;
alter table public.opening_hours        enable row level security;
alter table public.faqs                 enable row level security;
alter table public.contacts             enable row level security;
alter table public.conversations        enable row level security;
alter table public.messages             enable row level security;
alter table public.orders               enable row level security;
alter table public.order_items          enable row level security;
alter table public.appointments         enable row level security;
alter table public.subscriptions        enable row level security;
alter table public.payments             enable row level security;
alter table public.referrals            enable row level security;
alter table public.usage_counters       enable row level security;
alter table public.ai_logs              enable row level security;
-- Tables techniques : RLS activée, AUCUNE policy => inaccessibles aux clients.
alter table public.webhook_events       enable row level security;
alter table public.audit_logs           enable row level security;

-- ---------------------------------------------------------------- GRANTs -------
-- Base : on retire tout, puis on accorde au cas par cas.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- Refus par défaut pour les FUTURES tables (migrations des autres IA) : sans GRANT
-- explicite, un client n'y a pas accès. (Supabase accorde tout par défaut sinon.)
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- Lecture (filtrée par RLS) pour les utilisateurs connectés.
grant select on
  public.profiles, public.app_settings, public.partners, public.businesses, public.bots,
  public.whatsapp_accounts, public.catalog_items, public.catalog_item_images,
  public.catalog_embeddings, public.services, public.opening_hours, public.faqs,
  public.contacts, public.conversations, public.messages, public.orders,
  public.order_items, public.appointments, public.subscriptions, public.payments,
  public.referrals, public.usage_counters, public.ai_logs
to authenticated;

-- Écriture directe autorisée UNIQUEMENT sur la configuration du commerçant.
grant insert, update, delete on
  public.catalog_items, public.catalog_item_images, public.services,
  public.opening_hours, public.faqs
to authenticated;

-- Colonnes modifiables par le commerçant (pas owner_user_id, partenaire, compteur).
grant update (business_name, business_type, phone, city, address, tone,
              momo_number, payment_link, payment_instructions, levels_enabled)
  on public.businesses to authenticated;
grant update (name, welcome_message, is_enabled) on public.bots to authenticated;

-- service_role : accès total (il contourne déjà la RLS ; ceci couvre les GRANTs).
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- ---------------------------------------------------------------- policies -----
-- `(select ...)` : la fonction est évaluée UNE fois par requête (initPlan), pas par ligne.

-- profiles : chacun lit le sien ; l'admin lit tous. Aucune écriture client (rôle protégé).
create policy profiles_select_own   on public.profiles for select to authenticated
  using (id = auth.uid());
create policy profiles_select_admin on public.profiles for select to authenticated
  using ((select public.is_admin()));

-- businesses : son propre commerce ; mise à jour limitée aux colonnes accordées plus haut.
create policy businesses_select_own on public.businesses for select to authenticated
  using (id = (select public.current_business_id()));
create policy businesses_update_own on public.businesses for update to authenticated
  using (id = (select public.current_business_id()))
  with check (id = (select public.current_business_id()));
create policy businesses_select_admin on public.businesses for select to authenticated
  using ((select public.is_admin()));

-- bots : lecture + mise à jour des champs accordés.
create policy bots_select_own on public.bots for select to authenticated
  using (business_id = (select public.current_business_id()));
create policy bots_update_own on public.bots for update to authenticated
  using (business_id = (select public.current_business_id()))
  with check (business_id = (select public.current_business_id()));

-- Tables en lecture seule pour le commerçant (écritures par le serveur).
do $$
declare
  t text;
begin
  foreach t in array array[
    'whatsapp_accounts', 'catalog_embeddings', 'contacts', 'conversations', 'messages',
    'orders', 'order_items', 'appointments',
    'subscriptions', 'payments', 'referrals', 'usage_counters', 'ai_logs'
  ] loop
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (business_id = (select public.current_business_id()))',
      t || '_select_own', t);
  end loop;
end $$;

-- Tables que le commerçant gère lui-même (CRUD limité à ses lignes).
do $$
declare
  t text;
begin
  foreach t in array array[
    'catalog_items', 'catalog_item_images', 'services', 'opening_hours', 'faqs'
  ] loop
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (business_id = (select public.current_business_id()))', t || '_select_own', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated
         with check (business_id = (select public.current_business_id()))', t || '_insert_own', t);
    execute format(
      'create policy %I on public.%I for update to authenticated
         using (business_id = (select public.current_business_id()))
         with check (business_id = (select public.current_business_id()))', t || '_update_own', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated
         using (business_id = (select public.current_business_id()))', t || '_delete_own', t);
  end loop;
end $$;

-- Lecture admin sur toutes les tables métier (jamais d'écriture : elle passe par l'API).
-- webhook_events et audit_logs : volontairement SANS policy (serveur uniquement).
do $$
declare
  t text;
begin
  foreach t in array array[
    'app_settings', 'partners', 'whatsapp_accounts', 'bots', 'catalog_items',
    'catalog_item_images', 'catalog_embeddings', 'services', 'opening_hours', 'faqs',
    'contacts', 'conversations', 'messages', 'orders', 'order_items', 'appointments',
    'subscriptions', 'payments', 'referrals', 'usage_counters', 'ai_logs'
  ] loop
    execute format(
      'create policy %I on public.%I for select to authenticated
         using ((select public.is_admin()))', t || '_select_admin', t);
  end loop;
end $$;
-- app_settings et partners : lecture admin uniquement (aucune policy commerçant).
