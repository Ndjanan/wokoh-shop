-- =============================================================================
-- Seed de DÉMONSTRATION (uniquement en local / staging — jamais en production).
-- Exécuté par `supabase db reset` après les migrations.
--
-- Comptes (mot de passe commun : Demo-2026!)
--   admin@demo.test            -> admin
--   akwa@demo.test             -> commerçant A « Mode Akwa » (vêtements, Douala)
--   belletresse@demo.test      -> commerçant B « Salon Belle Tresse » (coiffure, Yaoundé)
-- Les 2 commerçants servent à tester l'ISOLATION : A ne doit jamais voir B.
-- Les numéros +2376700000xx sont fictifs.
-- =============================================================================

-- ---------------------------------------------------------------- utilisateurs --
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'admin@demo.test', extensions.crypt('Demo-2026!', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{"full_name":"Admin démo"}'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'akwa@demo.test', extensions.crypt('Demo-2026!', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{"full_name":"Esther Mbarga"}'),
  ('00000000-0000-4000-8000-0000000000a3', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'belletresse@demo.test', extensions.crypt('Demo-2026!', extensions.gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}', '{"full_name":"Chantal Nkoulou"}');

insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at)
select u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email), 'email', now()
from auth.users u
where u.email in ('admin@demo.test', 'akwa@demo.test', 'belletresse@demo.test');

-- Le trigger on_auth_user_created a créé les profils (rôle 'member') : on promeut l'admin.
update public.profiles set role = 'admin' where id = '00000000-0000-4000-8000-0000000000a1';

-- ---------------------------------------------------------------- commerçant A --
insert into public.businesses (id, owner_user_id, business_name, business_type, phone, city, address, tone,
                              momo_number, payment_instructions)
values ('a0000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000a2',
        'Mode Akwa', 'vetements', '+237670000001', 'Douala', 'Marché Akwa, Allée 4', 'amical',
        '+237670000001', 'Paiement Mobile Money au +237 670 000 001 (nom : Esther Mbarga).');

insert into public.bots (id, business_id, name, welcome_message, is_enabled, status)
values ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
        'Assistante Mode Akwa', 'Bonjour 👋 Bienvenue chez Mode Akwa ! Que puis-je faire pour vous ?', true, 'active');

insert into public.whatsapp_accounts (bot_id, business_id, phone_number, zernio_profile_id, zernio_account_id, connection_status)
values ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001',
        '+237670000001', 'demo_profile_akwa', 'demo_account_akwa', 'connected');

insert into public.catalog_items (id, business_id, kind, name, description, price_xaf, variants, stock_quantity, category) values
  ('c1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'product',
   'Robe wax évasée', 'Robe en tissu wax, coupe évasée, doublée.', 18000,
   '[{"name":"Taille","options":["S","M","L","XL"]},{"name":"Couleur","options":["Bleu","Rouge"]}]', 12, 'Robes'),
  ('c1000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'product',
   'Chemise homme en pagne', 'Chemise manches longues, coton et pagne.', 12500,
   '[{"name":"Taille","options":["M","L","XL"]}]', 8, 'Chemises'),
  ('c1000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'product',
   'Ensemble boubou brodé', 'Ensemble deux pièces brodé main.', 35000,
   '[]', null, 'Ensembles');

insert into public.faqs (business_id, question, answer, keywords) values
  ('a0000000-0000-4000-8000-000000000001', 'Livrez-vous à Douala ?',
   'Oui, livraison à Douala en 24 h pour 1 500 FCFA. Retrait gratuit au marché Akwa.', '{livraison,douala,expedition}'),
  ('a0000000-0000-4000-8000-000000000001', 'Quels moyens de paiement acceptez-vous ?',
   'Mobile Money (MTN et Orange). Le paiement se fait avant la livraison.', '{paiement,momo,mobile money,orange,mtn}');

insert into public.opening_hours (business_id, weekday, opens_at, closes_at, is_closed)
select 'a0000000-0000-4000-8000-000000000001', d,
       case when d = 0 then null else time '08:00' end,
       case when d = 0 then null else time '18:00' end,
       d = 0
from generate_series(0, 6) as d;

insert into public.contacts (id, business_id, whatsapp_id, display_name, marketing_consent_at) values
  ('e1000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', '+237670000011', 'Marie Ndongo', now()),
  ('e1000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', '+237670000012', 'Paul Essomba', null);

insert into public.conversations (id, bot_id, contact_id, status, last_inbound_at, last_message_at)
values ('f1000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001',
        'e1000000-0000-4000-8000-000000000001', 'open', now() - interval '5 minutes', now() - interval '4 minutes');

insert into public.messages (conversation_id, provider_message_id, direction, sender, content_type, body, delivery_status) values
  ('f1000000-0000-4000-8000-000000000001', 'demo-akwa-msg-1', 'inbound',  'customer', 'text', 'Bonsoir, vous avez des robes en taille M ?', null),
  ('f1000000-0000-4000-8000-000000000001', 'demo-akwa-msg-2', 'outbound', 'bot',      'text', 'Bonsoir Marie ! Oui, la robe wax évasée existe en M (bleu ou rouge) : 18 000 FCFA.', 'delivered');

insert into public.orders (id, contact_id, conversation_id, status, delivery_mode, delivery_address, customer_name, customer_phone, total_xaf)
values ('a1000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000001',
        'f1000000-0000-4000-8000-000000000001', 'awaiting_payment', 'delivery', 'Bonapriso, rue des Palmiers',
        'Marie Ndongo', '+237670000011', 19500);
insert into public.order_items (order_id, catalog_item_id, item_name, variant, quantity, unit_price_xaf)
values ('a1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001',
        'Robe wax évasée', '{"Taille":"M","Couleur":"Bleu"}', 1, 18000);


-- ---------------------------------------------------------------- commerçant B --
insert into public.businesses (id, owner_user_id, business_name, business_type, phone, city, address, tone,
                              momo_number, payment_instructions)
values ('a0000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-0000000000a3',
        'Salon Belle Tresse', 'coiffure', '+237670000002', 'Yaoundé', 'Carrefour Bastos, face pharmacie', 'decontracte',
        '+237670000002', 'Acompte Mobile Money au +237 670 000 002.');

insert into public.bots (id, business_id, name, welcome_message, is_enabled, status)
values ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002',
        'Assistante Belle Tresse', 'Coucou ! Bienvenue au Salon Belle Tresse ✂️ On te prend un rendez-vous ?', false, 'pending_connection');

insert into public.catalog_items (id, business_id, kind, name, description, price_xaf, category) values
  ('c2000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', 'service',
   'Tresses africaines', 'Tresses collées ou nattes, mèches non incluses.', 15000, 'Tresses'),
  ('c2000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002', 'service',
   'Coupe + brushing', 'Coupe, shampoing et brushing.', 6000, 'Coiffure'),
  ('c2000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002', 'service',
   'Soin profond', 'Soin hydratant au karité.', 8000, 'Soins');

insert into public.services (id, catalog_item_id, duration_minutes, buffer_minutes) values
  ('51000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000001', 180, 15),
  ('51000000-0000-4000-8000-000000000002', 'c2000000-0000-4000-8000-000000000002',  60, 10),
  ('51000000-0000-4000-8000-000000000003', 'c2000000-0000-4000-8000-000000000003',  45,  0);

insert into public.faqs (business_id, question, answer, keywords) values
  ('a0000000-0000-4000-8000-000000000002', 'Faut-il apporter les mèches ?',
   'Oui pour les tresses, apportez vos mèches. Nous pouvons aussi vous en proposer sur place.', '{meches,tresses}'),
  ('a0000000-0000-4000-8000-000000000002', 'Peut-on payer sur place ?',
   'Oui, un acompte de 3 000 FCFA par Mobile Money confirme le rendez-vous, le reste se règle au salon.', '{paiement,acompte}');

-- Lundi à samedi 09:00-19:00 avec pause déjeuner 13:00-14:00 ; dimanche fermé.
insert into public.opening_hours (business_id, weekday, opens_at, closes_at, is_closed)
select 'a0000000-0000-4000-8000-000000000002'::uuid, d, time '09:00', time '13:00', false from generate_series(1, 6) as d
union all
select 'a0000000-0000-4000-8000-000000000002', d, time '14:00', time '19:00', false from generate_series(1, 6) as d
union all
select 'a0000000-0000-4000-8000-000000000002', 0, null, null, true;

insert into public.contacts (id, business_id, whatsapp_id, display_name) values
  ('e2000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000002', '+237670000021', 'Aïcha Fotso');

insert into public.appointments (business_id, contact_id, service_id, starts_at, ends_at, status)
values ('a0000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000001',
        '51000000-0000-4000-8000-000000000002',
        date_trunc('day', now()) + interval '1 day 10 hours', date_trunc('day', now()) + interval '1 day 11 hours', 'confirmed');

