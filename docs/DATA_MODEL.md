# Modèle de données

Source : `supabase/migrations/0001…0007`. Postgres + pgvector. Montants en **FCFA entiers** (`_xaf`), dates en `timestamptz` (UTC).
Toutes les tables ont `id uuid`, `created_at`, `updated_at` (trigger automatique). Les tables d'un commerçant portent `business_id`.

## Tables

| Groupe | Tables |
|---|---|
| Identité | `profiles` (rôle `business`/`admin`, 1 par utilisateur Auth), `businesses`, `business_users` (rôles) |
| Bot & WhatsApp | `bots`, `whatsapp_accounts` |
| Catalogue | `catalog_items` (produit/service, variantes JSON, stock null = illimité), `catalog_item_images`, `catalog_embeddings` (`vector(1024)`), `services` (durée, marge), `opening_hours`, `faqs` |
| Clients finaux | `contacts` (E.164), `conversations` (état moteur en JSON), `messages` |
| Ventes | `orders` (statuts `awaiting_payment, paid, preparing, delivered, cancelled`), `order_items`, `appointments` |
| IA | `ai_logs` (`ai_provider_status` : migration 0200, IA-3) |
| Technique | `app_settings`, `webhook_events` (`event_id` unique), `audit_logs` |

Suppression douce (`deleted_at`) : `businesses`, `catalog_items`, `orders`. **Le filtrage `deleted_at is null` est fait par le code applicatif** ; la RLS isole les commerçants mais ne masque pas les lignes supprimées (sauf un commerçant supprimé, qui perd tout accès).

## Règles d'intégrité ajoutées (au-delà du contrat)

- **`business_id` automatique + anti-croisement** (trigger `enforce_business_id`) : sur les tables enfants, `business_id` est rempli depuis la ligne parente ; s'il est fourni et différent → erreur `23514`. Les autres IA peuvent donc insérer `messages`, `order_items`, `usage_counters`… sans connaître `business_id`, et une référence inter-commerçants est impossible même avec la clé service_role.
- **Numéro de commande** `CMD-0001…` par commerçant (compteur `businesses.next_order_number`, verrou de ligne : pas de doublon).
- **Une conversation « vivante » par (bot, contact)** (index unique partiel sur `open`/`human_handover`) : empêche les doublons si deux messages arrivent en parallèle. Le moteur doit faire un *upsert* / gérer l'erreur `23505`.
- `contacts.whatsapp_id` doit être en E.164 (`normalizePhone` avant insertion) sauf contact anonymisé.
- 
## Index et justification

| Index | Requête servie |
|---|---|
| `businesses(owner_user_id)` unique partiel | `requireBusiness` : JWT → commerçant ; 1 commerce actif par utilisateur |
| `whatsapp_accounts(zernio_account_id)` unique | webhook Zernio : retrouver le bot |
| `catalog_items(business_id, created_at)` ; `(business_id, kind, is_available) where deleted_at is null` | liste du catalogue, produits disponibles |
| `catalog_embeddings` HNSW cosinus ; `(business_id)` ; `(item_id)` | recherche sémantique (voir note HNSW) |
| `faqs(keywords)` GIN | recherche FAQ par mot-clé |
| `contacts(business_id, whatsapp_id)` unique | upsert du client à chaque message |
| `conversations(business_id, last_message_at desc)` | boîte de réception |
| `conversations(bot_id, contact_id)` unique partiel | une seule conversation vivante |
| `conversations(business_id, human_handover_at) where status='human_handover'` | file « à reprendre » |
| `messages(conversation_id, created_at)` ; `messages.provider_message_id` unique | historique ; idempotence + mise à jour du statut de livraison |
| `orders(business_id, status)` ; `(business_id, created_at)` ; `(business_id, order_number)` unique | tableau de commandes, filtres, numéro unique par commerçant |
| `appointments(business_id, starts_at)` ; partiel rappels | agenda, créneaux libres, cron des rappels |
| `ai_logs(business_id, created_at desc)` ; partiel `hesitated` | journal IA, « questions où le bot a hésité » |
| `webhook_events(event_id)` unique ; `(created_at)` | idempotence, purge |

**Note HNSW.** `match_catalog` filtre par commerçant (quelques dizaines à centaines de vecteurs chacun). Un HNSW filtre *après* avoir pris ses k voisins globaux et peut renvoyer trop peu de résultats ; sur un petit sous-ensemble, la recherche exacte via l'index `business_id` est plus fiable. L'index HNSW est conservé (exigé, et utile pour une recherche globale future) mais `match_catalog` n'en dépend pas.

## Fonctions SQL

| Fonction | Rôle | Qui peut l'appeler |
|---|---|---|
| `current_business_id()` | commerçant du `auth.uid()` | authenticated, service_role |
| `is_admin()` | `profiles.role='admin'` | authenticated, service_role |
| `match_catalog(query_embedding, p_business, p_limit)` → `(item_id, score)` | similarité cosinus, meilleur score par article, exclut les articles supprimés (pas les « indisponibles »). *Security invoker* : la RLS s'applique | authenticated, service_role |
| `provision_business(...)` | crée l'entreprise + son bot brouillon (idempotent sur le slug) ; utilisé par `npm run new-client` | service_role |
| `anonymize_contact(business, contact)` | vie privée ; renvoie `media_paths` à supprimer du Storage | service_role |
| `purge_technical_logs(webhook_days=30, ai_log_days=90)` | minimisation des données techniques | service_role |
| `attach_updated_at(table)` | à appeler par les autres IA sur leurs nouvelles tables | migrations |

## Réglages (`app_settings`)

Les réglages de facturation d'une ancienne version « plateforme » ont été retirés (migration 0900). `app_settings` ne garde que les réglages de la couche IA.

## Règles pour les migrations des autres IA

1. Numéros : IA-2 `0100–0199`, IA-3 `0200–0299`, IA-4 `0300–0399`, IA-5 `0400–0499`. Additives uniquement (colonnes, index, fonctions).
2. Toute nouvelle table : `enable row level security` **et** GRANT/policies explicites (par défaut les clients n'ont aucun droit : voir `0005`). Le test `tests/db` échoue si une table publique n'a pas la RLS.
3. Appeler `select public.attach_updated_at('public.ma_table');`.
