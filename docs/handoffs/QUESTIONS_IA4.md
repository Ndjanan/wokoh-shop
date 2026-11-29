> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# Questions ouvertes — IA-4

## A. Documents / comptes à fournir
1. **Le PDF `Prompt_complet_Bot_WhatsApp_pour_commerces.pdf` n'a pas été joint** (seul le zip du socle l'a été). Je n'ai pas pu lire les sections 2, 3, 3 bis, 8, 13, 14. À relire : libellés d'écrans, ton, ordre exact du parcours de démarrage, règle « paiement reçu », valeurs de `tone`.
2. Aucune clé ni compte nécessaire pour mes tests. Pour utiliser le dashboard : projet Supabase (`VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` : Supabase → Project Settings → API) et l'URL du Worker (`VITE_API_URL`).

## B. Points de contrat non vérifiables (isolés, faciles à corriger)
3. **Signatures et chemins d'IA-2** (`// À VÉRIFIER (doc)` dans `adapters.ts`) : j'ai supposé
   `confirmPaymentReceived(env, {merchantId, orderId})`, `sendMerchantReply(env, {merchantId, conversationId, text})`, `resumeBot(env, {merchantId, conversationId})` dans `engine/index`, et `startConnection(env, {merchantId}) → {url}`, `getConnectionStatus(env, {merchantId}) → {connected, status, phoneNumber?}` dans `whatsapp/index`. À corriger **uniquement** dans `adapters.ts`.
4. **Colonnes supposées** (le contrat dit « `merchant_id` quand propre à un commerçant », je l'ai lu à la lettre) :
   - `merchant_id` sur : `catalog_items, catalog_item_images, services, faqs, contacts, conversations, messages, orders, order_items, appointments, opening_hours, ai_logs`.
   - `catalog_items` : `kind, name, description, ai_description, price_xaf, variants (jsonb), stock_quantity, is_available, category, deleted_at`. `catalog_item_images` : `item_id, storage_path, enhanced_storage_path, position`. `services` : `catalog_item_id, duration_minutes, buffer_minutes, is_active`.
   - `orders` : `order_number, status, delivery_mode, delivery_address, customer_name, customer_phone, total_xaf, paid_at, contact_id, deleted_at`. `order_items` : `order_id, item_name, variant, quantity, unit_price_xaf`.
   - `appointments` : `contact_id, service_id (= services.id), starts_at, ends_at, status ('confirmed'|'cancelled'|'rescheduled'|'done')`. `opening_hours` : `weekday, is_closed, opens_at, closes_at`.
   - `conversations` : `contact_id, status ('open'|'human_handover'|'closed'), last_message_at, last_inbound_at, entry_point_expires_at, human_handover_at, state`. `messages` : `conversation_id, direction ('inbound'|'outbound'), sender ('customer'|'bot'|'merchant'), content_type, body, transcription, media_path, delivery_status`.
   - `contacts` : `whatsapp_id, display_name, marketing_consent_at` (+ `anonymized_at`, ajouté par ma migration). `ai_logs` : `question, hesitated` (+ `dismissed_at`, ajouté par ma migration).
   - `merchants` : `owner_user_id, business_name, business_type, phone, city, address, tone ('formel'|'amical'|'decontracte'), momo_number, payment_link, payment_instructions, levels_enabled (jsonb {faq,catalog,ai}), deleted_at`. `bots` : `merchant_id, name, welcome_message, status ('draft'|'pending_connection'|'active'|'paused'), is_enabled, paused_reason`. `whatsapp_accounts` : `merchant_id, phone_number, connection_status`. `profiles` : `id, role`.
   - Si l'un de ces noms diffère chez IA-1/IA-2, l'erreur remontera en 500 générique : lancer les tests d'intégration.
5. **`requireAuth` pose-t-il `c.var.userId` ?** `/me` et `/register` en dépendent. Et `requireMerchant`/`requireAuth` sont-ils des **handlers** (utilisés `app.use('*', requireMerchant)`) ou des **fabriques** (`requireMerchant()`) ? J'ai supposé des handlers. `getSupabaseAdmin(env)` doit renvoyer un `SupabaseClient` (storage + requêtes).
6. **Valeurs de `whatsapp_accounts.connection_status` = « connecté »** : j'ai supposé `connected | active | open` (constante `CONNECTED` dans `settings.ts`).
7. **Création du commerce** : qui crée la ligne `merchants` à l'inscription ? Si IA-1 le fait par trigger SQL, mon `POST /register` est idempotent et se contentera de renvoyer l'existant — mais le nom saisi à l'étape 1 passerait alors par `PATCH /settings` (déjà géré : le front choisit selon que le commerce existe).
8. **`weekday` : 0 = dimanche.** IA-2 (créneaux) doit utiliser la même convention.

## C. Décisions produit à valider
9. **Limite de débit sur « Améliorer l'image »** (coût IA) : je n'ai pas utilisé `rateLimit` d'IA-1 (signature inconnue). À brancher sur `POST /catalog/:id/images/:imageId/enhance`, par commerçant (ex. 20/heure).
10. **Bucket privé** : IA-3/IA-2 qui envoient des photos du catalogue sur WhatsApp devront créer une URL signée à partir de `storage_path` / `enhanced_storage_path` (bucket `catalog-images`).
11. **`awaiting_payment → preparing`** autorisé (paiement à la livraison). À confirmer avec le PDF ; sinon retirer la ligne dans `NEXT` (`orders.ts` et `OrderDetailPage.tsx`).
12. **Notifications au client** quand le commerçant passe une commande en « préparation/livrée » ou annule un rendez-vous : non faites (aucune fonction IA-2 listée pour cela). L'écran avertit seulement le commerçant pour l'annulation de rendez-vous.
13. **Connexion** : e-mail + code par défaut (le SMS exige un fournisseur payant dans Supabase Auth, coût et fiabilité à vérifier pour le Cameroun). Activable avec `VITE_AUTH_PHONE_ENABLED=true`.
14. **Fichiers IA-5 attendus** : `apps/dashboard/src/features/billing/SubscriptionPage.tsx` et `features/admin/AdminRoutes.tsx` (exports `default`). Si les noms diffèrent, adapter les 2 `lazy(...)` en haut de `App.tsx`.
