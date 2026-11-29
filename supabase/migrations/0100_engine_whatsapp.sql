-- Modèle — migration IA-2 (WhatsApp + moteur conversationnel). 100 % additive : aucune table d'IA-1 n'est modifiée de façon destructive.
-- À appliquer APRÈS les migrations d'IA-1 (0001–0099).

create extension if not exists btree_gist;

-- 1. Lien client <-> conversation Zernio (nécessaire pour répondre via l'API inbox ; alimenté par le webhook).
create table if not exists public.whatsapp_conversation_links (
  business_id uuid not null references public.businesses(id) on delete cascade,
  bot_id uuid not null,
  phone text not null,                       -- E.164
  zernio_conversation_id text not null,
  updated_at timestamptz not null default now(),
  primary key (bot_id, phone),
  -- Clé composite : le bot référencé DOIT appartenir à la même entreprise.
  foreign key (business_id, bot_id) references public.bots (business_id, id) on delete cascade
);
create trigger trg_whatsapp_conversation_links_10_business_bot_id
  before insert or update of business_id, bot_id on public.whatsapp_conversation_links
  for each row execute function public.enforce_business_id('bots', 'bot_id');
create index if not exists whatsapp_conversation_links_zid_idx on public.whatsapp_conversation_links (bot_id, zernio_conversation_id);
alter table public.whatsapp_conversation_links enable row level security;   -- aucune policy : accès serveur (service role) uniquement

-- 2. Notifications destinées au commerçant (transfert humain, nouvelle commande, rendez-vous, photo sans résultat…).
--    IA-4 les affiche dans le tableau de bord (lecture + « marquer comme lu »).
create table if not exists public.business_notifications (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  kind text not null check (kind in ('handover','new_order','order_paid','appointment_booked','appointment_cancelled','photo_no_match','customer_message')),
  title text not null,
  body text not null default '',
  conversation_id uuid,
  order_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (business_id, conversation_id) references public.conversations (business_id, id) on delete set null (conversation_id),
  foreign key (business_id, order_id) references public.orders (business_id, id) on delete set null (order_id)
);
select public.attach_updated_at('public.business_notifications'::regclass);
create index if not exists business_notifications_business_idx on public.business_notifications (business_id, created_at desc);
create index if not exists business_notifications_unread_idx on public.business_notifications (business_id) where read_at is null;
alter table public.business_notifications enable row level security;
-- Tous les membres lisent et marquent « lu » ; l'écriture des notifications est réservée au serveur.
create policy business_notifications_select_member on public.business_notifications for select to authenticated
  using (business_id in (select unnest(public.my_business_ids())));
create policy business_notifications_update_member on public.business_notifications for update to authenticated
  using (business_id in (select unnest(public.my_business_ids())))
  with check (business_id in (select unnest(public.my_business_ids())));
grant select on public.business_notifications to authenticated;
grant update (read_at) on public.business_notifications to authenticated;
create policy business_notifications_select_platform_admin on public.business_notifications for select to authenticated
  using ((select public.is_admin()));

-- 3. Index et unicités utilisés par le webhook et le moteur.
create unique index if not exists whatsapp_accounts_bot_id_key on public.whatsapp_accounts (bot_id);
create unique index if not exists whatsapp_accounts_zernio_account_id_key on public.whatsapp_accounts (zernio_account_id) where zernio_account_id is not null;
create unique index if not exists contacts_business_whatsapp_key on public.contacts (business_id, whatsapp_id);
create index if not exists messages_conversation_created_idx on public.messages (conversation_id, created_at desc);
create index if not exists conversations_bot_contact_idx on public.conversations (bot_id, contact_id, created_at desc);
create index if not exists appointments_reminders_idx on public.appointments (starts_at) where status = 'confirmed' and reminder_sent_at is null;
create index if not exists orders_contact_idx on public.orders (contact_id, created_at desc);

-- 4. Anti double-réservation : un seul rendez-vous confirmé à la fois par commerçant (protection finale, même en cas de course).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'appointments_no_overlap') then
    alter table public.appointments
      add constraint appointments_no_overlap
      exclude using gist (business_id with =, tstzrange(starts_at, ends_at, '[)') with &&)
      where (status = 'confirmed');
  end if;
end $$;
