> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# QUESTIONS_OUVERTES — IA-2

## A. Éléments qui devaient venir du PDF (non reçu) — à confirmer
1. Ton, formulations exactes, parcours et messages d'erreur « mot pour mot » des sections 2 à 7, 12 et 13. Mes textes sont dans `engine/messages.ts` (3 tons : formel / amical / décontracté).
2. Noms de colonnes que j'ai **supposés** (hors contrat explicite). Si IA-1 a choisi autre chose, seul `engine/store.supabase.ts` (et `whatsapp/store.ts`) change :
   - `merchants` : `tone` (`formel|amical|decontracte`), `momo_number`, `payment_link`, `payment_instructions`, `levels_enabled` (jsonb `{faq,catalog,ai}`).
   - `contacts` : `merchant_id`, `whatsapp_id`, `display_name`, `marketing_consent_at`, `opted_out_at`.
   - `conversations` : `merchant_id`, `state` (jsonb), `last_inbound_at`, `entry_point_expires_at`, `human_handover_at`, `last_message_at`.
   - `messages` : `merchant_id`, `sender`, `media_path`, `transcription`, `template_name`, `delivery_status`.
   - `orders` : `contact_id`, `conversation_id`, `delivery_mode`, `delivery_address`, `customer_name`, `customer_phone`, `total_xaf`, `paid_at`, statuts `awaiting_payment|paid|preparing|delivered|cancelled`. `order_items` : `variant` (jsonb), `unit_price_xaf`, **sans** `merchant_id`.
   - `catalog_items` : `kind`, `price_xaf`, `ai_description`, `variants` (jsonb), `category`, `deleted_at` ; `catalog_item_images` : `storage_path`, `enhanced_storage_path`, `position`. Bucket Storage : `catalog-images` (constante `CATALOG_BUCKET`).
   - `services` : `catalog_item_id`, `duration_minutes`, `buffer_minutes`, `is_active`. `appointments` : `service_id`, `starts_at`, `ends_at`, `status`, `reminder_sent_at`.
   - `opening_hours` : `weekday` (**0 = dimanche ?** à confirmer), `opens_at`, `closes_at`, `is_closed`.
   - `whatsapp_accounts` : `bot_id`, `merchant_id`, `zernio_profile_id`, `zernio_account_id`, `phone_number`, `connection_status`, `coexistence` ; `bots.status` (`pending_connection`…).
   - `ai_logs` : colonnes `hesitated`, `confidence`, `question`, `latency_ms`, `provider`, `model`, `task`, `success`, `error`.
   - `webhook_events` : (provider, event_id unique, payload, processed_at) — **sans** `event_type` (présent dans 0001 mais pas au contrat).
3. Fenêtre gratuite Click-to-WhatsApp : 72 h (Meta) ou 7 jours (prompt) ? J'ai retenu 72 h. Confirmer le besoin métier.
4. Qui a la main sur `bots.status = active` après connexion ? Je ne l'active jamais ; je renvoie `connected` à IA-4/IA-5.

## B. Points de doc non vérifiés (marqués `// À VÉRIFIER (doc)` dans le code)
1. `sender.id` d'un message WhatsApp entrant = numéro en chiffres ? (`whatsapp/webhook.ts`, `senderPhone`).
2. Valeur exacte de `message.metadata.source` quand le commerçant répond depuis l'appli WhatsApp Business (écho coexistence) : j'ai supposé `whatsapp_business_app`.
3. `POST /v1/profiles` : corps (`name`, `externalId`) et forme de la réponse (`profile._id`). `GET /v1/accounts?profileId=` : forme de la liste. (`whatsapp/connect.ts`)
4. Événements `account.connected` / `account.disconnected` : champs (`account.profileId`, `account.username`) pour retrouver le commerçant.
5. Langue des modèles : `fr` ou `fr_FR` selon ce que Meta approuve (`TEMPLATE_LANGUAGE`).
6. Modèles par commerçant ou partagés ? Création par API (corps de l'appel non lu) ou tableau de bord Zernio ?
7. Meta Business Agent / `standby` : j'ignore les messages marqués `metadata.standby: true`. À confirmer que c'est le comportement souhaité.
8. Durée des vocaux : le champ `durationSec` d'IA-3 est-il toujours rempli ? Sinon seuil de taille 1 Mo (`MAX_VOICE_BYTES`).
9. Échelle du score de `searchSimilarItems` (cosinus 0–1 ?) : seuil `PHOTO_MIN_SCORE = 0.35`.

## C. Questions pour les autres IA
- **IA-1** : signature réelle de `rateLimit` (middleware Hono ou fonction `({key, limit, windowSec}) => Promise<boolean>` ?). Si fonction, remplacer `createKvRateLimiter` dans `engine/wiring.ts` par un appel (1 ligne). Existe-t-il déjà une table de notifications (sinon : `merchant_notifications` de ma migration) ?
- **IA-1** : ajouter à `Bindings` : `CACHE: KVNamespace`, `INCOMING_MESSAGES: Queue<IncomingJob>`, `PUBLIC_DASHBOARD_URL`. Dépendances npm : `@supabase/supabase-js`, `vitest`.
- **IA-3** : (a) forme de retour de `validateGrounded` ; (b) forme de `merchantData` attendue — je passe `{ merchant, catalog, faqs, openingHours, services }` (types dans `engine/guard.ts`) ; (c) comptez-vous `ai_call` dans `recordUsage` ? sinon je le fais seul (risque de doublon) ; (d) `describeImage` / `embed` doivent échouer par `AiUnavailableError` quand le service est indisponible (c'est le seul cas traité comme « repli »).
- **IA-4** : appeler `confirmPaymentReceived` etc. avec `{ merchantId, userId }` ; afficher `merchant_notifications` ; route de retour de connexion WhatsApp (défaut : `${PUBLIC_DASHBOARD_URL}/whatsapp?connected=1`).
- **IA-5** : appeler `sendAppointmentReminders(env)` et `sendFollowUps(env)` (cron horaire) ; `getBotAccess` doit renvoyer `neutralMessage` seulement si le produit veut répondre aux clients d'un commerçant impayé.

## D. Comptes et clés nécessaires (où les trouver)
- **Zernio** : clé API (tableau de bord Zernio → API keys) → `ZERNIO_API_KEY` ; secret de webhook choisi par nous (Zernio ne le génère pas) → `ZERNIO_WEBHOOK_SECRET` ; **add-on Inbox activé** ; crédits/solde du compte Zernio.
- **Meta** : compte Meta Business du commerçant avec **moyen de paiement valide** sur son WhatsApp Business Account (sinon envois facturables bloqués) ; numéro éligible à la coexistence (appli WhatsApp Business récente).
- **Cloudflare** : Queue `assistant-incoming-messages` + DLQ `assistant-dead-letter`, KV `CACHE`, Cron.
- **Supabase** : extension `btree_gist` ; bucket des photos du catalogue.

## E. Décision produit à prendre
- Coût Meta des messages « service » au-delà de 1 000 par numéro et par mois (depuis le 1er octobre 2026) : prix de l'abonnement, plafond de messages, ou parcours moins bavards ? (détail : HANDOFF_2.md §0 et docs/TEMPLATES_WHATSAPP.md).
