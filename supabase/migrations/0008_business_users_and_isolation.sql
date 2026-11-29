-- =============================================================================
-- 0008 — Modèle « entreprises » (addendum architecture : Supabase mutualisé)
--
-- Un seul projet Supabase sert les N entreprises d'une promotion. L'isolation est
-- garantie PAR POSTGRESQL, indépendamment du frontend ou de l'API :
--   1. business_users : appartenance utilisateur ↔ entreprise ↔ rôle (source de vérité).
--   2. RLS par rôle (owner / admin / manager / support) sur toutes les tables.
--   3. Clés étrangères COMPOSITES (business_id, parent_id) : une ligne ne peut pas
--      référencer le parent d'une autre entreprise, même avec la clé service_role.
--   4. Triggers enforce_business_id (0004) conservés : 2e barrière + remplissage auto.
-- Le business_id n'est JAMAIS une preuve d'autorisation : il se déduit de auth.uid()
-- (RLS) ou du déploiement (variable BUSINESS_ID côté serveur) + appartenance vérifiée.
-- =============================================================================

-- ------------------------------------------------------------ businesses : évolutions
alter table public.businesses add column if not exists slug text;
alter table public.businesses add column if not exists owner_email text;
-- owner_user_id devient « créé par » : facultatif (l'entreprise est créée par le script
-- de provisionnement AVANT que le client ne se connecte) et non unique (un utilisateur
-- peut appartenir à plusieurs entreprises via business_users).
alter table public.businesses alter column owner_user_id drop not null;
drop index if exists public.businesses_owner_active_uidx;
create unique index if not exists businesses_slug_uidx on public.businesses (lower(slug)) where deleted_at is null;
create index if not exists businesses_owner_email_idx on public.businesses (lower(owner_email)) where deleted_at is null;

-- ------------------------------------------------------------ business_users
create table public.business_users (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         text not null check (role in ('owner', 'admin', 'manager', 'support')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (business_id, user_id)
);
create index business_users_user_idx on public.business_users (user_id);
select public.attach_updated_at('public.business_users'::regclass);

-- Reprise de l'existant : le créateur devient owner.
insert into public.business_users (business_id, user_id, role)
select b.id, b.owner_user_id, 'owner'
from public.businesses b
where b.owner_user_id is not null
on conflict do nothing;

-- Une entreprise ne perd jamais son dernier owner (sauf suppression de l'entreprise).
create or replace function public.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner' or new.business_id <> old.business_id)
     and exists (select 1 from public.businesses b where b.id = old.business_id)
     and not exists (
       select 1 from public.business_users u
       where u.business_id = old.business_id and u.role = 'owner' and u.id <> old.id
     ) then
    raise exception 'Une entreprise doit toujours avoir au moins un owner' using errcode = '23514';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.protect_last_owner() from public, anon, authenticated;
create trigger trg_business_users_protect_owner
  before update or delete on public.business_users
  for each row execute function public.protect_last_owner();

-- ------------------------------------------------------------ fonctions d'identité
-- Toutes dérivées de auth.uid() : jamais d'un paramètre fourni par le client.
create or replace function public.business_ids_with_role(p_roles text[])
returns uuid[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(bu.business_id), '{}'::uuid[])
  from public.business_users bu
  join public.businesses b on b.id = bu.business_id and b.deleted_at is null
  where bu.user_id = auth.uid() and bu.role = any (p_roles)
$$;

create or replace function public.my_business_ids()
returns uuid[]
language sql
stable
security definer
set search_path = public, pg_temp
as $$ select public.business_ids_with_role(array['owner', 'admin', 'manager', 'support']) $$;

create or replace function public.has_business_role(p_business uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$ select p_business = any (public.business_ids_with_role(p_roles)) $$;

-- Compatibilité : l'entreprise « courante » = la seule dont l'utilisateur est membre
-- (null s'il en a plusieurs ou aucune : l'API doit alors utiliser BUSINESS_ID du déploiement).
create or replace function public.current_business_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when cardinality(ids) = 1 then ids[1] end
  from (select public.my_business_ids() as ids) s
$$;

revoke all on function public.business_ids_with_role(text[]) from public, anon;
revoke all on function public.my_business_ids() from public, anon;
revoke all on function public.has_business_role(uuid, text[]) from public, anon;
revoke all on function public.current_business_id() from public, anon;
grant execute on function public.business_ids_with_role(text[]) to authenticated, service_role;
grant execute on function public.my_business_ids() to authenticated, service_role;
grant execute on function public.has_business_role(uuid, text[]) to authenticated, service_role;
grant execute on function public.current_business_id() to authenticated, service_role;

-- ------------------------------------------------------------ nouvelles tables
-- Réglages (non secrets) de l'entreprise, dont la RÈGLE DE RÉTENTION explicite.
create table public.business_settings (
  business_id              uuid primary key references public.businesses(id) on delete cascade,
  website_url              text,
  custom_domain            text,
  public_profile           jsonb not null default '{}'::jsonb check (jsonb_typeof(public_profile) = 'object'),
  features                 jsonb not null default '{}'::jsonb check (jsonb_typeof(features) = 'object'),
  message_retention_days   integer not null default 365  check (message_retention_days  between 30 and 3650),
  analytics_retention_days integer not null default 180  check (analytics_retention_days between 30 and 3650),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
select public.attach_updated_at('public.business_settings'::regclass);

-- Toute entreprise a toujours une ligne de réglages (donc une règle de rétention).
create or replace function public.create_default_business_settings()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.business_settings (business_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;
revoke all on function public.create_default_business_settings() from public, anon, authenticated;
create trigger trg_businesses_default_settings
  after insert on public.businesses
  for each row execute function public.create_default_business_settings();
insert into public.business_settings (business_id) select id from public.businesses on conflict do nothing;

-- Un créateur identifié (owner_user_id) devient automatiquement owner.
create or replace function public.create_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.owner_user_id is not null then
    insert into public.business_users (business_id, user_id, role)
    values (new.id, new.owner_user_id, 'owner')
    on conflict (business_id, user_id) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.create_owner_membership() from public, anon, authenticated;
create trigger trg_businesses_owner_membership
  after insert on public.businesses
  for each row execute function public.create_owner_membership();

create table public.product_categories (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  name         text not null check (length(btrim(name)) > 0),
  slug         text not null,
  position     integer not null default 0,
  is_public    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (business_id, id),
  unique (business_id, slug)
);
select public.attach_updated_at('public.product_categories'::regclass);

alter table public.catalog_items add column if not exists category_id uuid;
alter table public.catalog_items add column if not exists is_published boolean not null default true;

create table public.human_handoffs (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses(id) on delete cascade,
  conversation_id   uuid not null,
  status            text not null default 'requested' check (status in ('requested', 'taken', 'resolved')),
  reason            text,
  requested_at      timestamptz not null default now(),
  taken_by_user_id  uuid references auth.users(id) on delete set null,
  resolved_at       timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index human_handoffs_business_status_idx on public.human_handoffs (business_id, status, requested_at desc);
select public.attach_updated_at('public.human_handoffs'::regclass);

create table public.analytics_events (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  event_type   text not null check (length(event_type) between 1 and 64),
  session_id   text,
  properties   jsonb not null default '{}'::jsonb check (jsonb_typeof(properties) = 'object'),
  created_at   timestamptz not null default now()
);
create index analytics_events_business_created_idx on public.analytics_events (business_id, created_at desc);

create table public.media_assets (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses(id) on delete cascade,
  bucket        text not null,
  storage_path  text not null,
  mime_type     text,
  size_bytes    bigint check (size_bytes is null or size_bytes >= 0),
  alt_text      text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (bucket, storage_path),
  -- Le chemin doit commencer par l'identifiant de l'entreprise : impossible de pointer ailleurs.
  check (split_part(storage_path, '/', 1) = business_id::text)
);
create index media_assets_business_idx on public.media_assets (business_id, created_at desc);
select public.attach_updated_at('public.media_assets'::regclass);

-- ------------------------------------------------------------ clés étrangères COMPOSITES
-- 1) Cibles : (business_id, id) unique sur les tables parentes.
alter table public.bots           add constraint bots_business_id_id_uk           unique (business_id, id);
alter table public.catalog_items  add constraint catalog_items_business_id_id_uk  unique (business_id, id);
alter table public.contacts       add constraint contacts_business_id_id_uk       unique (business_id, id);
alter table public.conversations  add constraint conversations_business_id_id_uk  unique (business_id, id);
alter table public.orders         add constraint orders_business_id_id_uk         unique (business_id, id);
alter table public.services       add constraint services_business_id_id_uk       unique (business_id, id);
alter table public.subscriptions  add constraint subscriptions_business_id_id_uk  unique (business_id, id);

-- 2) Enfants : (business_id, parent_id) -> (business_id, id). Mêmes règles ON DELETE que les FK simples.
alter table public.whatsapp_accounts  add constraint whatsapp_accounts_bot_cfk
  foreign key (business_id, bot_id) references public.bots (business_id, id) on delete cascade;
alter table public.catalog_item_images add constraint catalog_item_images_item_cfk
  foreign key (business_id, item_id) references public.catalog_items (business_id, id) on delete cascade;
alter table public.catalog_embeddings add constraint catalog_embeddings_item_cfk
  foreign key (business_id, item_id) references public.catalog_items (business_id, id) on delete cascade;
alter table public.services           add constraint services_item_cfk
  foreign key (business_id, catalog_item_id) references public.catalog_items (business_id, id) on delete cascade;
alter table public.conversations      add constraint conversations_bot_cfk
  foreign key (business_id, bot_id) references public.bots (business_id, id) on delete cascade;
alter table public.conversations      add constraint conversations_contact_cfk
  foreign key (business_id, contact_id) references public.contacts (business_id, id) on delete cascade;
alter table public.messages           add constraint messages_conversation_cfk
  foreign key (business_id, conversation_id) references public.conversations (business_id, id) on delete cascade;
alter table public.orders             add constraint orders_contact_cfk
  foreign key (business_id, contact_id) references public.contacts (business_id, id);
alter table public.orders             add constraint orders_conversation_cfk
  foreign key (business_id, conversation_id) references public.conversations (business_id, id) on delete set null (conversation_id);
alter table public.order_items        add constraint order_items_order_cfk
  foreign key (business_id, order_id) references public.orders (business_id, id) on delete cascade;
alter table public.order_items        add constraint order_items_item_cfk
  foreign key (business_id, catalog_item_id) references public.catalog_items (business_id, id) on delete set null (catalog_item_id);
alter table public.appointments       add constraint appointments_contact_cfk
  foreign key (business_id, contact_id) references public.contacts (business_id, id) on delete cascade;
alter table public.appointments       add constraint appointments_service_cfk
  foreign key (business_id, service_id) references public.services (business_id, id);
alter table public.subscriptions      add constraint subscriptions_bot_cfk
  foreign key (business_id, bot_id) references public.bots (business_id, id) on delete cascade;
alter table public.payments           add constraint payments_subscription_cfk
  foreign key (business_id, subscription_id) references public.subscriptions (business_id, id) on delete set null (subscription_id);
alter table public.usage_counters     add constraint usage_counters_bot_cfk
  foreign key (business_id, bot_id) references public.bots (business_id, id) on delete cascade;
alter table public.ai_logs            add constraint ai_logs_conversation_cfk
  foreign key (business_id, conversation_id) references public.conversations (business_id, id) on delete set null (conversation_id);
alter table public.catalog_items      add constraint catalog_items_category_cfk
  foreign key (business_id, category_id) references public.product_categories (business_id, id) on delete set null (category_id);
alter table public.human_handoffs     add constraint human_handoffs_conversation_cfk
  foreign key (business_id, conversation_id) references public.conversations (business_id, id) on delete cascade;

-- Trigger de remplissage/contrôle pour les nouvelles tables enfants.
create trigger trg_human_handoffs_10_business_conversation_id
  before insert or update of business_id, conversation_id on public.human_handoffs
  for each row execute function public.enforce_business_id('conversations', 'conversation_id');

-- ------------------------------------------------------------ RLS : tables nouvelles
alter table public.business_users      enable row level security;
alter table public.business_settings   enable row level security;
alter table public.product_categories  enable row level security;
alter table public.human_handoffs      enable row level security;
alter table public.analytics_events    enable row level security;
alter table public.media_assets        enable row level security;

-- ------------------------------------------------------------ RLS : on remplace les policies « mono-propriétaire »
do $$
declare p record;
begin
  for p in
    select schemaname, tablename, policyname from pg_policies
    where (schemaname = 'public' and policyname like '%\_own' escape '\')
       or (schemaname = 'storage' and policyname in (
            'catalog_images_select_own', 'catalog_images_insert_own', 'catalog_images_update_own',
            'catalog_images_delete_own', 'catalog_images_enhanced_select_own', 'incoming_media_select_own'))
  loop
    execute format('drop policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
end $$;

-- Rôles : owner > admin > manager > support
--   lecture « exploitation » (conversations, commandes, catalogue...) : les 4 rôles
--   lecture « gestion » (journaux IA, réglages, médias)               : owner, admin, manager
--   lecture « sensible » (compte WhatsApp, abonnement, paiements)     : owner, admin
--   écriture du catalogue / FAQ / horaires / catégories              : owner, admin, manager
--   configuration du bot et de l'entreprise                          : owner, admin
--   membres                                                          : owner (tous rôles) ; admin (manager/support seulement)
do $$
declare
  t text;
  r_all  text := $a$array['owner','admin','manager','support']$a$;
  r_mgmt text := $a$array['owner','admin','manager']$a$;
  r_sens text := $a$array['owner','admin']$a$;
begin
  -- lecture : 4 rôles
  foreach t in array array['bots', 'contacts', 'conversations', 'messages', 'orders', 'order_items',
                           'appointments', 'catalog_items', 'catalog_item_images', 'catalog_embeddings',
                           'services', 'opening_hours', 'faqs', 'product_categories', 'human_handoffs',
                           'analytics_events', 'referrals'] loop
    execute format('create policy %I on public.%I for select to authenticated
                      using (business_id in (select unnest(public.business_ids_with_role(%s))))',
                   t || '_select_member', t, r_all);
  end loop;
  -- lecture : owner, admin, manager
  foreach t in array array['ai_logs', 'business_settings', 'media_assets'] loop
    execute format('create policy %I on public.%I for select to authenticated
                      using (business_id in (select unnest(public.business_ids_with_role(%s))))',
                   t || '_select_mgmt', t, r_mgmt);
  end loop;
  -- lecture : owner, admin
  foreach t in array array['whatsapp_accounts', 'subscriptions', 'payments', 'usage_counters'] loop
    execute format('create policy %I on public.%I for select to authenticated
                      using (business_id in (select unnest(public.business_ids_with_role(%s))))',
                   t || '_select_staff', t, r_sens);
  end loop;
  -- écriture catalogue & co : owner, admin, manager
  foreach t in array array['catalog_items', 'catalog_item_images', 'services', 'opening_hours', 'faqs',
                           'product_categories', 'media_assets'] loop
    execute format('create policy %I on public.%I for insert to authenticated
                      with check (business_id in (select unnest(public.business_ids_with_role(%s))))',
                   t || '_insert_mgmt', t, r_mgmt);
    execute format('create policy %I on public.%I for update to authenticated
                      using (business_id in (select unnest(public.business_ids_with_role(%s))))
                      with check (business_id in (select unnest(public.business_ids_with_role(%s))))',
                   t || '_update_mgmt', t, r_mgmt, r_mgmt);
    execute format('create policy %I on public.%I for delete to authenticated
                      using (business_id in (select unnest(public.business_ids_with_role(%s))))',
                   t || '_delete_mgmt', t, r_mgmt);
  end loop;
end $$;

-- businesses : lecture par les membres ; mise à jour (colonnes accordées) par owner/admin.
create policy businesses_select_member on public.businesses for select to authenticated
  using (id in (select unnest(public.my_business_ids())));
create policy businesses_update_staff on public.businesses for update to authenticated
  using (id in (select unnest(public.business_ids_with_role(array['owner', 'admin']))))
  with check (id in (select unnest(public.business_ids_with_role(array['owner', 'admin']))));

-- bots : mise à jour par owner/admin (le trigger/GRANT limite les colonnes).
create policy bots_update_staff on public.bots for update to authenticated
  using (business_id in (select unnest(public.business_ids_with_role(array['owner', 'admin']))))
  with check (business_id in (select unnest(public.business_ids_with_role(array['owner', 'admin']))));

-- business_settings : mise à jour owner/admin.
create policy business_settings_update_staff on public.business_settings for update to authenticated
  using (business_id in (select unnest(public.business_ids_with_role(array['owner', 'admin']))))
  with check (business_id in (select unnest(public.business_ids_with_role(array['owner', 'admin']))));

-- business_users : chacun voit les membres de SES entreprises.
create policy business_users_select_member on public.business_users for select to authenticated
  using (business_id in (select unnest(public.my_business_ids())));
create policy business_users_insert on public.business_users for insert to authenticated
  with check (
    public.has_business_role(business_id, array['owner'])
    or (public.has_business_role(business_id, array['admin']) and role in ('manager', 'support'))
  );
create policy business_users_update on public.business_users for update to authenticated
  using (
    public.has_business_role(business_id, array['owner'])
    or (public.has_business_role(business_id, array['admin']) and role in ('manager', 'support'))
  )
  with check (
    public.has_business_role(business_id, array['owner'])
    or (public.has_business_role(business_id, array['admin']) and role in ('manager', 'support'))
  );
create policy business_users_delete on public.business_users for delete to authenticated
  using (
    public.has_business_role(business_id, array['owner'])
    or (public.has_business_role(business_id, array['admin']) and role in ('manager', 'support'))
  );

-- Lecture « plateforme » (administrateur de la plateforme) sur les nouvelles tables.
do $$
declare t text;
begin
  foreach t in array array['business_users', 'business_settings', 'product_categories', 'human_handoffs',
                           'analytics_events', 'media_assets'] loop
    execute format('create policy %I on public.%I for select to authenticated using ((select public.is_admin()))',
                   t || '_select_platform_admin', t);
  end loop;
end $$;

-- ------------------------------------------------------------ GRANTs (refus par défaut, accordé au cas par cas)
grant select on public.business_users, public.business_settings, public.product_categories,
                public.human_handoffs, public.analytics_events, public.media_assets to authenticated;
grant insert, update, delete on public.business_users, public.product_categories, public.media_assets to authenticated;
grant update (website_url, custom_domain, public_profile, features, message_retention_days, analytics_retention_days)
  on public.business_settings to authenticated;
-- Un membre ne peut PAS changer le business_id ni l'utilisateur d'une appartenance.
revoke update on public.business_users from authenticated;
grant update (role) on public.business_users to authenticated;
-- Catalogue : nouvelles colonnes éditables.
-- (INSERT/UPDATE/DELETE déjà accordés sur catalog_items ; RLS borne l'entreprise.)

-- ------------------------------------------------------------ vues aux noms de l'addendum
-- security_invoker : la RLS des tables sous-jacentes s'applique à l'appelant.
create view public.products with (security_invoker = true) as
  select * from public.catalog_items where kind = 'product' and deleted_at is null;
create view public.conversation_messages with (security_invoker = true) as
  select * from public.messages;
create view public.bot_settings with (security_invoker = true) as
  select id, business_id, name, welcome_message, is_enabled, status, paused_reason, created_at, updated_at
  from public.bots;
create view public.product_variants with (security_invoker = true) as
  select ci.id as product_id, ci.business_id, v.name, v.options
  from public.catalog_items ci
  cross join lateral jsonb_to_recordset(ci.variants) as v(name text, options jsonb)
  where ci.deleted_at is null;
revoke all on public.products, public.conversation_messages, public.bot_settings, public.product_variants from anon, authenticated;
grant select on public.products, public.conversation_messages, public.bot_settings, public.product_variants to authenticated;

-- ------------------------------------------------------------ Storage : préfixe = une de MES entreprises
create policy catalog_images_select_member on storage.objects for select to authenticated
  using (bucket_id = 'catalog-images'
         and split_part(name, '/', 1) = any (select x::text from unnest((select public.my_business_ids())) x));
create policy catalog_images_insert_mgmt on storage.objects for insert to authenticated
  with check (bucket_id = 'catalog-images'
              and split_part(name, '/', 1) = any (select x::text from unnest((select public.business_ids_with_role(array['owner','admin','manager']))) x));
create policy catalog_images_update_mgmt on storage.objects for update to authenticated
  using (bucket_id = 'catalog-images'
         and split_part(name, '/', 1) = any (select x::text from unnest((select public.business_ids_with_role(array['owner','admin','manager']))) x))
  with check (bucket_id = 'catalog-images'
              and split_part(name, '/', 1) = any (select x::text from unnest((select public.business_ids_with_role(array['owner','admin','manager']))) x));
create policy catalog_images_delete_mgmt on storage.objects for delete to authenticated
  using (bucket_id = 'catalog-images'
         and split_part(name, '/', 1) = any (select x::text from unnest((select public.business_ids_with_role(array['owner','admin','manager']))) x));
create policy catalog_images_enhanced_select_member on storage.objects for select to authenticated
  using (bucket_id = 'catalog-images-enhanced'
         and split_part(name, '/', 1) = any (select x::text from unnest((select public.my_business_ids())) x));
create policy incoming_media_select_member on storage.objects for select to authenticated
  using (bucket_id = 'incoming-media'
         and split_part(name, '/', 1) = any (select x::text from unnest((select public.my_business_ids())) x));

-- ------------------------------------------------------------ provisionnement / inscription
-- provision_business : utilisé par scripts/new-client (service_role uniquement).
-- Crée l'entreprise, son bot (brouillon), ses réglages (via trigger) ; idempotente sur le slug.
-- Le propriétaire est relié à la première connexion avec owner_email vérifié (claim_business_ownership).
create or replace function public.provision_business(
  p_slug          text,
  p_business_name text,
  p_owner_email   text,
  p_business_type text default null,
  p_phone         text default null,
  p_city          text default null,
  p_partner_code  text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id      uuid;
  v_partner uuid;
begin
  if p_slug is null or p_slug !~ '^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$' then
    raise exception 'slug invalide (a-z, 0-9, tirets)' using errcode = '22023';
  end if;
  select id into v_id from public.businesses where lower(slug) = lower(p_slug) and deleted_at is null;
  if v_id is not null then return v_id; end if;

  if p_partner_code is not null and btrim(p_partner_code) <> '' then
    select id into v_partner from public.partners where lower(code) = lower(btrim(p_partner_code)) and is_active;
  end if;

  insert into public.businesses (slug, business_name, owner_email, business_type, phone, city, referred_by_partner_id)
  values (lower(p_slug), btrim(p_business_name), lower(btrim(p_owner_email)), p_business_type, p_phone, p_city, v_partner)
  returning id into v_id;
  insert into public.bots (business_id, name) values (v_id, btrim(p_business_name));
  if v_partner is not null then
    insert into public.referrals (partner_id, business_id) values (v_partner, v_id);
  end if;
  return v_id;
end;
$$;
revoke all on function public.provision_business(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.provision_business(text, text, text, text, text, text, text) to service_role;

-- claim_business_ownership : rattache l'utilisateur (e-mail VÉRIFIÉ par Supabase Auth) à
-- l'entreprise dont owner_email correspond, tant qu'elle n'a pas encore d'owner.
create or replace function public.claim_business_ownership(p_business_id uuid, p_user_id uuid, p_verified_email text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_verified_email is null then return false; end if;
  perform 1 from public.businesses
   where id = p_business_id and deleted_at is null and lower(owner_email) = lower(p_verified_email)
   for update;
  if not found then return false; end if;
  if exists (select 1 from public.business_users where business_id = p_business_id and role = 'owner') then
    return exists (select 1 from public.business_users where business_id = p_business_id and user_id = p_user_id and role = 'owner');
  end if;
  insert into public.business_users (business_id, user_id, role) values (p_business_id, p_user_id, 'owner')
  on conflict (business_id, user_id) do update set role = 'owner';
  update public.businesses set owner_user_id = p_user_id where id = p_business_id and owner_user_id is null;
  return true;
end;
$$;
revoke all on function public.claim_business_ownership(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_business_ownership(uuid, uuid, text) to service_role;

-- bootstrap_business (inscription libre, plateforme multi-entreprises) : crée aussi l'appartenance owner.
create or replace function public.bootstrap_business(
  p_owner_user_id uuid,
  p_business_name text,
  p_business_type text default null,
  p_phone         text default null,
  p_city          text default null,
  p_partner_code  text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id      uuid;
  v_partner uuid;
begin
  select b.id into v_id
    from public.businesses b
    join public.business_users u on u.business_id = b.id and u.user_id = p_owner_user_id and u.role = 'owner'
   where b.deleted_at is null
   order by b.created_at
   limit 1;
  if v_id is not null then
    return v_id;
  end if;

  if p_partner_code is not null and btrim(p_partner_code) <> '' then
    select id into v_partner from public.partners
     where lower(code) = lower(btrim(p_partner_code)) and is_active;
  end if;

  insert into public.businesses (owner_user_id, business_name, business_type, phone, city, referred_by_partner_id)
  values (p_owner_user_id, btrim(p_business_name), p_business_type, p_phone, p_city, v_partner)
  returning id into v_id;
  insert into public.business_users (business_id, user_id, role) values (v_id, p_owner_user_id, 'owner')
  on conflict (business_id, user_id) do nothing;
  insert into public.bots (business_id, name) values (v_id, btrim(p_business_name));
  if v_partner is not null then
    insert into public.referrals (partner_id, business_id) values (v_partner, v_id);
  end if;
  return v_id;
end;
$$;
revoke all on function public.bootstrap_business(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.bootstrap_business(uuid, text, text, text, text, text) to service_role;

-- ------------------------------------------------------------ rétention (règle explicite par entreprise)
-- Ne supprime QUE selon business_settings (toujours présent). À appeler depuis le Cron quotidien.
create or replace function public.purge_expired_business_data()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_messages  integer;
  v_analytics integer;
begin
  delete from public.messages m
   using public.business_settings s
   where s.business_id = m.business_id
     and m.created_at < now() - make_interval(days => s.message_retention_days);
  get diagnostics v_messages = row_count;

  delete from public.analytics_events e
   using public.business_settings s
   where s.business_id = e.business_id
     and e.created_at < now() - make_interval(days => s.analytics_retention_days);
  get diagnostics v_analytics = row_count;

  return jsonb_build_object('messages', v_messages, 'analytics_events', v_analytics);
end;
$$;
revoke all on function public.purge_expired_business_data() from public, anon, authenticated;
grant execute on function public.purge_expired_business_data() to service_role;

-- Droits finaux : les nouvelles tables sont accordées explicitement ci-dessus ; service_role = tout.
grant all on all tables in schema public to service_role;
