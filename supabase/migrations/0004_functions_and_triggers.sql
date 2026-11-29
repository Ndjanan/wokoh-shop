-- =============================================================================
-- 0004 — Triggers et fonctions métier
-- =============================================================================

-- ---------------------------------------------------------------- updated_at ---
do $$
declare
  r record;
begin
  for r in
    select c.oid::regclass as tbl
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'updated_at' and not a.attisdropped
    where n.nspname = 'public' and c.relkind = 'r'
  loop
    perform public.attach_updated_at(r.tbl);
  end loop;
end $$;

-- ---------------------------------------------------------------- business_id --
-- Remplissage automatique + refus des références inter-commerçants (voir 0001).
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('whatsapp_accounts', 'bots',          'bot_id'),
      ('catalog_item_images','catalog_items', 'item_id'),
      ('catalog_embeddings', 'catalog_items', 'item_id'),
      ('services',          'catalog_items', 'catalog_item_id'),
      ('conversations',     'bots',          'bot_id'),
      ('conversations',     'contacts',      'contact_id'),
      ('messages',          'conversations', 'conversation_id'),
      ('orders',            'contacts',      'contact_id'),
      ('orders',            'conversations', 'conversation_id'),
      ('order_items',       'orders',        'order_id'),
      ('order_items',       'catalog_items', 'catalog_item_id'),
      ('appointments',      'contacts',      'contact_id'),
      ('appointments',      'services',      'service_id'),
      ('subscriptions',     'bots',          'bot_id'),
      ('payments',          'subscriptions', 'subscription_id'),
      ('usage_counters',    'bots',          'bot_id'),
      ('ai_logs',           'conversations', 'conversation_id')
    ) as t(tbl, parent, fk)
  loop
    execute format(
      'create trigger %I before insert or update of business_id, %I on public.%I
         for each row execute function public.enforce_business_id(%L, %L)',
      'trg_' || r.tbl || '_10_business_' || r.fk, r.fk, r.tbl, r.parent, r.fk
    );
  end loop;
end $$;

-- ---------------------------------------------------------------- order_number --
-- Numéro de commande lisible et propre à chaque commerçant : CMD-0001, CMD-0002...
-- L'UPDATE du compteur prend un verrou de ligne : deux commandes simultanées ne
-- peuvent pas obtenir le même numéro.
create or replace function public.set_order_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n integer;
begin
  if new.order_number is null or btrim(new.order_number) = '' then
    update public.businesses
       set next_order_number = next_order_number + 1
     where id = new.business_id
    returning next_order_number - 1 into v_n;
    new.order_number := 'CMD-' || lpad(coalesce(v_n, 0)::text, 4, '0');
  end if;
  return new;
end;
$$;
revoke all on function public.set_order_number() from public, anon, authenticated;

-- Le NOT NULL de order_number est vérifié APRÈS les triggers BEFORE : on peut donc
-- insérer une commande sans numéro.
create trigger trg_orders_30_order_number
  before insert on public.orders
  for each row execute function public.set_order_number();

-- ---------------------------------------------------------------- profils auto --
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Rôle TOUJOURS 'member' à l'inscription. Un admin se promeut uniquement en SQL (docs/SECURITY.md).
  insert into public.profiles (id, role, full_name, phone)
  values (
    new.id,
    'member',
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    case when nullif(new.phone, '') is null then null else '+' || ltrim(new.phone, '+') end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- identité -----
-- SECURITY DEFINER : lecture de businesses/profiles sans passer par leur propre RLS
-- (évite la récursion de policies). Résultat toujours dérivé de auth.uid().
create or replace function public.current_business_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select m.id
  from public.businesses m
  where m.owner_user_id = auth.uid()
    and m.deleted_at is null
  limit 1
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  )
$$;

revoke all on function public.current_business_id() from public, anon;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.current_business_id() to authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;

-- ---------------------------------------------------------------- recherche ----
-- match_catalog : meilleurs articles pour un embedding, pour UN commerçant.
--  * SECURITY INVOKER : la RLS s'applique. Appelée par un client authentifié avec
--    le p_business d'un autre commerçant, elle renvoie 0 ligne. Le serveur
--    (service_role) passe le business_id issu du JWT.
--  * score = similarité cosinus (1 = identique), meilleur score par article.
--  * Les articles supprimés sont exclus ; les articles « indisponibles » restent
--    trouvables (le moteur doit pouvoir répondre « plus disponible »).
create or replace function public.match_catalog(
  query_embedding extensions.vector(1024),
  p_business      uuid,
  p_limit         integer default 5
)
returns table (item_id uuid, score double precision)
language sql
stable
security invoker
set search_path = public, extensions, pg_temp
as $$
  select ce.item_id,
         max(1 - (ce.embedding <=> query_embedding))::double precision as score
  from public.catalog_embeddings ce
  join public.catalog_items ci on ci.id = ce.item_id
  where ce.business_id = p_business
    and ci.business_id = p_business
    and ci.deleted_at is null
  group by ce.item_id
  order by score desc
  limit least(greatest(p_limit, 0), 50)
$$;
revoke all on function public.match_catalog(extensions.vector, uuid, integer) from public, anon;
grant execute on function public.match_catalog(extensions.vector, uuid, integer) to authenticated, service_role;

-- ---------------------------------------------------------------- inscription ---
-- bootstrap_business : crée le commerçant + son bot (brouillon) + le parrainage éventuel.
-- Idempotente. Réservée au serveur (service_role). NE crée PAS d'abonnement :
-- l'abonnement (essai / paiement) relève d'IA-5.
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
  select id into v_id from public.businesses
   where owner_user_id = p_owner_user_id and deleted_at is null;
  if v_id is not null then
    return v_id;
  end if;

  if p_partner_code is not null and btrim(p_partner_code) <> '' then
    select id into v_partner from public.partners
     where lower(code) = lower(btrim(p_partner_code)) and is_active;
  end if;

  begin
    insert into public.businesses (owner_user_id, business_name, business_type, phone, city, referred_by_partner_id)
    values (p_owner_user_id, btrim(p_business_name), p_business_type, p_phone, p_city, v_partner)
    returning id into v_id;
  exception when unique_violation then
    -- Deux appels simultanés : on renvoie celui qui a gagné.
    select id into v_id from public.businesses
     where owner_user_id = p_owner_user_id and deleted_at is null;
    return v_id;
  end;

  insert into public.bots (business_id, name) values (v_id, btrim(p_business_name));

  if v_partner is not null then
    insert into public.referrals (partner_id, business_id) values (v_partner, v_id);
  end if;

  return v_id;
end;
$$;
revoke all on function public.bootstrap_business(uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.bootstrap_business(uuid, text, text, text, text, text) to service_role;

-- ---------------------------------------------------------------- vie privée ---
-- anonymize_contact : suppression des données personnelles d'un client final.
-- On GARDE les montants/commandes (comptabilité) mais on retire tout ce qui
-- identifie la personne : numéro, nom, adresse, texte des messages, transcriptions,
-- questions envoyées à l'IA. Renvoie les chemins de médias à supprimer du Storage
-- (le SQL ne peut pas supprimer proprement les fichiers : l'API doit appeler
-- Supabase Storage `remove()` sur `media_paths`).
create or replace function public.anonymize_contact(p_business_id uuid, p_contact_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_media_paths text[];
  v_messages    integer := 0;
begin
  perform 1 from public.contacts
   where id = p_contact_id and business_id = p_business_id and anonymized_at is null
   for update;
  if not found then
    raise exception 'Contact introuvable ou déjà anonymisé' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(distinct m.media_path) filter (where m.media_path is not null), '{}')
    into v_media_paths
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
   where c.contact_id = p_contact_id;

  update public.messages m
     set body = null, transcription = null, media_path = null
    from public.conversations c
   where c.id = m.conversation_id and c.contact_id = p_contact_id;
  get diagnostics v_messages = row_count;

  update public.ai_logs l
     set question = null
    from public.conversations c
   where c.id = l.conversation_id and c.contact_id = p_contact_id;

  update public.conversations
     set state = '{}'::jsonb, status = 'closed'
   where contact_id = p_contact_id;

  update public.orders
     set customer_name = null, customer_phone = null, delivery_address = null
   where contact_id = p_contact_id;

  update public.contacts
     set whatsapp_id = 'anonymized:' || id::text,
         display_name = null,
         marketing_consent_at = null,
         anonymized_at = now()
   where id = p_contact_id;

  insert into public.audit_logs (business_id, action, entity_type, entity_id, metadata)
  values (p_business_id, 'contact.anonymized', 'contact', p_contact_id::text,
          jsonb_build_object('messages_scrubbed', v_messages));

  return jsonb_build_object(
    'contact_id', p_contact_id,
    'messages_scrubbed', v_messages,
    'media_paths', to_jsonb(v_media_paths)
  );
end;
$$;
revoke all on function public.anonymize_contact(uuid, uuid) from public, anon, authenticated;
grant execute on function public.anonymize_contact(uuid, uuid) to service_role;

-- purge_technical_logs : limite la conservation des données techniques (minimisation).
-- À appeler depuis le Cron quotidien (IA-5) : select public.purge_technical_logs();
create or replace function public.purge_technical_logs(
  p_webhook_days integer default 30,
  p_ai_log_days  integer default 90
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_webhooks integer;
  v_ai       integer;
begin
  delete from public.webhook_events
   where created_at < now() - make_interval(days => p_webhook_days)
     and processed_at is not null;
  get diagnostics v_webhooks = row_count;

  delete from public.ai_logs
   where created_at < now() - make_interval(days => p_ai_log_days);
  get diagnostics v_ai = row_count;

  return jsonb_build_object('webhook_events', v_webhooks, 'ai_logs', v_ai);
end;
$$;
revoke all on function public.purge_technical_logs(integer, integer) from public, anon, authenticated;
grant execute on function public.purge_technical_logs(integer, integer) to service_role;
