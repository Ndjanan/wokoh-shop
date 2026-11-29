-- =============================================================================
-- 0003 — Index (chacun est justifié par la requête qu'il sert)
-- Règle : toute requête commerçant commence par `business_id = ?` ; les index
-- composites commencent donc par business_id. Postgres n'indexe PAS
-- automatiquement les clés étrangères : on le fait quand une suppression en
-- cascade ou une jointure en dépend.
-- =============================================================================

-- businesses ------------------------------------------------------------------
-- 1 commerçant actif par utilisateur ; sert aussi à requireBusiness (JWT -> business).
create unique index businesses_owner_active_uidx on public.businesses (owner_user_id) where deleted_at is null;
create index businesses_partner_idx on public.businesses (referred_by_partner_id) where referred_by_partner_id is not null;

-- bots / whatsapp_accounts -----------------------------------------------------
create index bots_business_idx on public.bots (business_id);
create index whatsapp_accounts_business_idx on public.whatsapp_accounts (business_id);
create index whatsapp_accounts_bot_idx on public.whatsapp_accounts (bot_id);
-- Le webhook Zernio retrouve le bot à partir de l'id de compte : lookup unique et rapide.
create unique index whatsapp_accounts_zernio_account_uidx
  on public.whatsapp_accounts (zernio_account_id) where zernio_account_id is not null;
create index whatsapp_accounts_phone_idx on public.whatsapp_accounts (phone_number) where phone_number is not null;

-- catalogue --------------------------------------------------------------------
create index catalog_items_business_created_idx on public.catalog_items (business_id, created_at);
-- Liste « produits disponibles » du bot : exclut les lignes supprimées/indisponibles.
create index catalog_items_business_active_idx
  on public.catalog_items (business_id, kind, is_available) where deleted_at is null;
create index catalog_item_images_item_idx on public.catalog_item_images (item_id, position);
create index catalog_item_images_business_idx on public.catalog_item_images (business_id);
create unique index services_catalog_item_uidx on public.services (catalog_item_id);
create index services_business_idx on public.services (business_id);
create index opening_hours_business_weekday_idx on public.opening_hours (business_id, weekday);
create index faqs_business_active_idx on public.faqs (business_id, is_active);
-- Recherche FAQ par mots-clés (opérateur && / @>) sans parcourir toute la table.
create index faqs_keywords_gin_idx on public.faqs using gin (keywords);

-- embeddings -------------------------------------------------------------------
create index catalog_embeddings_item_idx on public.catalog_embeddings (item_id);
create index catalog_embeddings_business_idx on public.catalog_embeddings (business_id);
-- HNSW cosinus : requis par le cahier des charges et prêt pour une recherche globale.
-- NOTE : match_catalog() filtre par commerçant (quelques dizaines/centaines de
-- vecteurs). Pour ce cas, une recherche EXACTE sur l'index business_id est plus
-- fiable qu'un HNSW (qui filtrerait APRÈS avoir pris les k voisins globaux et
-- pourrait renvoyer trop peu de résultats). C'est volontaire.
create index catalog_embeddings_hnsw_idx
  on public.catalog_embeddings using hnsw (embedding extensions.vector_cosine_ops);

-- contacts / conversations / messages ------------------------------------------
-- Un client = une ligne par commerçant : le webhook fait « upsert on (business_id, whatsapp_id) ».
create unique index contacts_business_whatsapp_uidx on public.contacts (business_id, whatsapp_id);
create index contacts_business_created_idx on public.contacts (business_id, created_at);

-- Boîte de réception du dashboard : conversations récentes du commerçant.
create index conversations_business_last_message_idx on public.conversations (business_id, last_message_at desc nulls last);
create index conversations_contact_idx on public.conversations (contact_id);
create index conversations_bot_idx on public.conversations (bot_id);
-- Une seule conversation « vivante » par (bot, client) : évite les doublons si deux
-- messages du même client arrivent en parallèle dans la Queue.
create unique index conversations_one_live_uidx
  on public.conversations (bot_id, contact_id) where status in ('open', 'human_handover');
-- File « à reprendre par l'humain ».
create index conversations_handover_idx
  on public.conversations (business_id, human_handover_at) where status = 'human_handover';

-- Historique d'une conversation (lecture la plus fréquente du moteur et du dashboard).
create index messages_conversation_created_idx on public.messages (conversation_id, created_at);
create index messages_business_created_idx on public.messages (business_id, created_at);
-- (provider_message_id est déjà couvert par sa contrainte UNIQUE : mise à jour des statuts de livraison.)

-- commandes --------------------------------------------------------------------
create index orders_business_status_idx on public.orders (business_id, status);
create index orders_business_created_idx on public.orders (business_id, created_at);
create unique index orders_business_number_uidx on public.orders (business_id, order_number);
create index orders_contact_idx on public.orders (contact_id);
create index order_items_order_idx on public.order_items (order_id);
create index order_items_business_idx on public.order_items (business_id);

-- rendez-vous ------------------------------------------------------------------
-- Agenda + calcul des créneaux libres.
create index appointments_business_starts_idx on public.appointments (business_id, starts_at);
create index appointments_contact_idx on public.appointments (contact_id);
create index appointments_service_idx on public.appointments (service_id);
-- Cron des rappels : ne parcourt que les rendez-vous à rappeler.
create index appointments_reminder_idx on public.appointments (starts_at)
  where status = 'confirmed' and reminder_sent_at is null;

-- abonnement / paiements -------------------------------------------------------
create unique index subscriptions_bot_uidx on public.subscriptions (bot_id);   -- 1 abonnement par bot
create index subscriptions_business_idx on public.subscriptions (business_id);
-- Cron : abonnements arrivant à échéance / en grâce.
create index subscriptions_status_period_idx on public.subscriptions (status, current_period_end);
create index subscriptions_grace_idx on public.subscriptions (grace_until) where status = 'past_due';
create index subscriptions_partner_idx on public.subscriptions (partner_id) where partner_id is not null;
create index payments_business_created_idx on public.payments (business_id, created_at);
create index payments_subscription_idx on public.payments (subscription_id);
create index payments_pending_idx on public.payments (created_at) where status = 'pending';
create unique index partners_code_lower_uidx on public.partners (lower(code));
create unique index referrals_business_uidx on public.referrals (business_id);   -- 1 parrain par commerçant
create index referrals_partner_idx on public.referrals (partner_id);

-- usage / IA -------------------------------------------------------------------
-- (bot_id, month) est déjà unique ; celui-ci sert aux totaux par commerçant.
create index usage_counters_business_month_idx on public.usage_counters (business_id, month);
create index ai_logs_business_created_idx on public.ai_logs (business_id, created_at desc);
create index ai_logs_task_idx on public.ai_logs (task, success, created_at desc);
-- Tableau « questions où le bot a hésité ».
create index ai_logs_hesitated_idx on public.ai_logs (business_id, created_at desc) where hesitated;
create index ai_logs_conversation_idx on public.ai_logs (conversation_id) where conversation_id is not null;

-- technique --------------------------------------------------------------------
-- (event_id est UNIQUE : idempotence.) Purge périodique par ancienneté :
create index webhook_events_created_idx on public.webhook_events (created_at);
create index audit_logs_business_created_idx on public.audit_logs (business_id, created_at desc);
create index audit_logs_actor_created_idx on public.audit_logs (actor_user_id, created_at desc);
