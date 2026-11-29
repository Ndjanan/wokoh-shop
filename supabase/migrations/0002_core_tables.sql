-- =============================================================================
-- 0002 — Tables (section 11 du PDF + profiles, webhook_events, audit_logs, app_settings)
-- Règles : montants = entiers FCFA (_xaf) ; dates = timestamptz (UTC) ;
-- suppression douce (deleted_at) sur businesses, catalog_items, orders.
-- Les colonnes du contrat commun sont figées : on peut en ajouter, jamais en retirer.
-- Les index sont dans 0003, les triggers/fonctions dans 0004, la RLS dans 0005.
-- =============================================================================

-- ---------------------------------------------------------------- profiles ----
-- Un profil par utilisateur Supabase Auth. Le rôle ne se modifie JAMAIS côté client.
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  role        text not null default 'member' check (role in ('member', 'admin')),
  full_name   text,
  phone       text,                       -- E.164 (copie de auth.users.phone)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- app_settings --
-- Réglages configurables par l'admin (rien n'est codé en dur : essai gratuit, délai de grâce...).
create table public.app_settings (
  id          uuid primary key default gen_random_uuid(),
  key         text not null unique,
  value       jsonb not null,
  description text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- partners -----
create table public.partners (
  id                 uuid primary key default gen_random_uuid(),
  name               text not null,
  code               text not null unique,
  commission_percent numeric(5,2) not null default 0 check (commission_percent between 0 and 100),
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- ---------------------------------------------------------------- businesses ----
create table public.businesses (
  id                      uuid primary key default gen_random_uuid(),
  owner_user_id           uuid not null references auth.users(id) on delete restrict,
  business_name           text not null check (length(btrim(business_name)) > 0),
  business_type           text,
  phone                   text,
  city                    text,
  address                 text,
  tone                    text not null default 'amical' check (tone in ('formel', 'amical', 'decontracte')),
  momo_number             text,
  payment_link            text,
  payment_instructions    text,
  levels_enabled          jsonb not null default '{"faq": true, "catalog": true, "ai": true}'::jsonb
                          check (jsonb_typeof(levels_enabled) = 'object'),
  referred_by_partner_id  uuid references public.partners(id) on delete set null,
  -- Compteur interne pour numéroter les commandes par commerçant (voir set_order_number).
  next_order_number       integer not null default 1,
  deleted_at              timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

-- ---------------------------------------------------------------- bots ---------
create table public.bots (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  name             text not null,
  welcome_message  text,
  is_enabled       boolean not null default false,
  status           text not null default 'draft'
                   check (status in ('draft', 'pending_connection', 'active', 'paused')),
  paused_reason    text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------- whatsapp_accounts
create table public.whatsapp_accounts (
  id                  uuid primary key default gen_random_uuid(),
  bot_id              uuid not null references public.bots(id) on delete cascade,
  business_id         uuid not null references public.businesses(id) on delete cascade,
  phone_number        text,
  zernio_profile_id   text,
  zernio_account_id   text,
  connection_status   text not null default 'pending',  -- valeurs libres : dictées par Zernio (IA-2)
  coexistence         boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- ---------------------------------------------------------------- catalogue ----
create table public.catalog_items (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses(id) on delete cascade,
  kind            text not null check (kind in ('product', 'service')),
  name            text not null check (length(btrim(name)) > 0),
  description     text,
  ai_description  text,
  price_xaf       integer not null default 0 check (price_xaf >= 0),
  -- [{ "name": "Taille", "options": ["S","M","L"] }]
  variants        jsonb not null default '[]'::jsonb check (jsonb_typeof(variants) = 'array'),
  stock_quantity  integer check (stock_quantity is null or stock_quantity >= 0),  -- null = illimité
  is_available    boolean not null default true,
  category        text,
  deleted_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table public.catalog_item_images (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid not null references public.businesses(id) on delete cascade,
  item_id               uuid not null references public.catalog_items(id) on delete cascade,
  storage_path          text not null,     -- bucket catalog-images : <business_id>/<fichier>
  enhanced_storage_path text,              -- bucket catalog-images-enhanced
  position              integer not null default 0,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create table public.catalog_embeddings (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  item_id      uuid not null references public.catalog_items(id) on delete cascade,
  source       text not null check (source in ('text', 'image')),
  content      text,
  embedding    extensions.vector(1024) not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table public.services (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  catalog_item_id  uuid not null references public.catalog_items(id) on delete cascade,
  duration_minutes integer not null default 30 check (duration_minutes > 0),
  buffer_minutes   integer not null default 0 check (buffer_minutes >= 0),
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table public.opening_hours (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  weekday      smallint not null check (weekday between 0 and 6),   -- 0 = dimanche ... 6 = samedi
  opens_at     time,
  closes_at    time,
  is_closed    boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- Plusieurs lignes par jour sont permises (pause déjeuner). Pas de passage minuit.
  constraint opening_hours_range check (
    is_closed or (opens_at is not null and closes_at is not null and opens_at < closes_at)
  )
);

create table public.faqs (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  question     text not null,
  answer       text not null,
  keywords     text[] not null default '{}',
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- clients finaux --
create table public.contacts (
  id                   uuid primary key default gen_random_uuid(),
  business_id          uuid not null references public.businesses(id) on delete cascade,
  whatsapp_id          text not null,
  display_name         text,
  marketing_consent_at timestamptz,
  opted_out_at         timestamptz,
  anonymized_at        timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  -- E.164 obligatoire, sauf pour un contact anonymisé (numéro remplacé).
  constraint contacts_whatsapp_id_e164 check (
    whatsapp_id ~ '^\+[1-9][0-9]{7,14}$' or anonymized_at is not null
  )
);

create table public.conversations (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid not null references public.businesses(id) on delete cascade,
  bot_id                uuid not null references public.bots(id) on delete cascade,
  contact_id            uuid not null references public.contacts(id) on delete cascade,
  status                text not null default 'open' check (status in ('open', 'human_handover', 'closed')),
  human_handover_at     timestamptz,
  last_inbound_at       timestamptz,
  entry_point_expires_at timestamptz,
  state                 jsonb not null default '{}'::jsonb,   -- état du moteur (IA-2)
  last_message_at       timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

create table public.messages (
  id                   uuid primary key default gen_random_uuid(),
  business_id          uuid not null references public.businesses(id) on delete cascade,
  conversation_id      uuid not null references public.conversations(id) on delete cascade,
  provider_message_id  text unique,          -- idempotence : un message Zernio n'est traité qu'une fois
  direction            text not null check (direction in ('inbound', 'outbound')),
  sender               text not null check (sender in ('customer', 'bot', 'business')),
  content_type         text not null default 'text',
  body                 text,
  media_path           text,                 -- bucket incoming-media : <business_id>/<fichier>
  transcription        text,
  template_name        text,
  delivery_status      text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint messages_direction_sender check (
    (direction = 'inbound'  and sender = 'customer') or
    (direction = 'outbound' and sender in ('bot', 'business'))
  )
);

-- ---------------------------------------------------------------- commandes ----
create table public.orders (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  contact_id       uuid not null references public.contacts(id),   -- NO ACTION : vérifié en fin d'instruction (la suppression en cascade d'un commerçant reste possible)
  conversation_id  uuid references public.conversations(id) on delete set null,
  order_number     text not null,            -- rempli par trigger (CMD-0001...) si absent
  status           text not null default 'awaiting_payment'
                   check (status in ('awaiting_payment', 'paid', 'preparing', 'delivered', 'cancelled')),
  delivery_mode    text check (delivery_mode in ('delivery', 'pickup')),
  delivery_address text,
  customer_name    text,
  customer_phone   text,
  total_xaf        integer not null default 0 check (total_xaf >= 0),
  paid_at          timestamptz,
  deleted_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table public.order_items (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  order_id         uuid not null references public.orders(id) on delete cascade,
  catalog_item_id  uuid references public.catalog_items(id) on delete set null,
  item_name        text not null,            -- copie du nom au moment de la commande
  variant          jsonb,
  quantity         integer not null default 1 check (quantity > 0),
  unit_price_xaf   integer not null check (unit_price_xaf >= 0),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------- rendez-vous --
create table public.appointments (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  contact_id       uuid not null references public.contacts(id) on delete cascade,
  service_id       uuid not null references public.services(id),   -- NO ACTION (idem)
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,
  status           text not null default 'confirmed'
                   check (status in ('confirmed', 'cancelled', 'rescheduled', 'done')),
  reminder_sent_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint appointments_range check (ends_at > starts_at)
);

-- ---------------------------------------------------------------- abonnement ---
create table public.subscriptions (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses(id) on delete cascade,
  bot_id              uuid not null references public.bots(id) on delete cascade,
  status              text not null check (status in ('trialing', 'active', 'past_due', 'paused', 'cancelled')),
  amount_xaf          integer not null default 7500 check (amount_xaf > 0),   -- prix par défaut : 7 500 FCFA
  trial_ends_at       timestamptz,
  current_period_end  timestamptz,
  grace_until         timestamptz,
  partner_id          uuid references public.partners(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table public.payments (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses(id) on delete cascade,
  subscription_id     uuid references public.subscriptions(id) on delete set null,
  provider            text not null default 'fapshi' check (provider in ('fapshi')),
  provider_reference  text not null unique,   -- idempotence des webhooks Fapshi
  amount_xaf          integer not null check (amount_xaf >= 0),
  fee_xaf             integer not null default 0 check (fee_xaf >= 0),
  status              text not null default 'pending'
                      check (status in ('pending', 'succeeded', 'failed', 'cancelled')),
  raw                 jsonb,
  processed_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table public.referrals (
  id           uuid primary key default gen_random_uuid(),
  partner_id   uuid not null references public.partners(id) on delete cascade,
  business_id  uuid not null references public.businesses(id) on delete cascade,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- usage / IA ---
create table public.usage_counters (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses(id) on delete cascade,
  bot_id            uuid not null references public.bots(id) on delete cascade,
  month             text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),   -- 'YYYY-MM'
  service_messages  integer not null default 0 check (service_messages >= 0),
  template_messages integer not null default 0 check (template_messages >= 0),
  ai_calls          integer not null default 0 check (ai_calls >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (bot_id, month)
);

create table public.ai_logs (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  conversation_id  uuid references public.conversations(id) on delete set null,
  provider         text,
  model            text,
  task             text,
  latency_ms       integer check (latency_ms is null or latency_ms >= 0),
  success          boolean not null default true,
  error            text,
  hesitated        boolean not null default false,
  confidence       numeric(4,3) check (confidence is null or confidence between 0 and 1),
  question         text,          -- contenu client : effacé à l'anonymisation du contact
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------- technique ----
-- Aucune policy client : accessibles UNIQUEMENT par le serveur (service_role).
create table public.webhook_events (
  id            uuid primary key default gen_random_uuid(),
  provider      text not null,
  event_id      text not null unique,      -- idempotence des webhooks
  payload       jsonb,
  processed_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table public.audit_logs (
  id             uuid primary key default gen_random_uuid(),
  actor_user_id  uuid,
  business_id    uuid,
  action         text not null,
  entity_type    text,
  entity_id      text,
  metadata       jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
