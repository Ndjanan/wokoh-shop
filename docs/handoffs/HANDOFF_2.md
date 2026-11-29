> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# HANDOFF_2 — IA-2 : WhatsApp + moteur conversationnel

## 0. À lire d'abord (alertes)
1. **Le PDF « Prompt_complet_Bot_WhatsApp_pour_commerces.pdf » ne m'a jamais été transmis** (seuls le prompt IA-2 et le zip du socle l'ont été). J'ai donc suivi le contrat commun, le prompt IA-2, la doc officielle (Zernio, Meta) et le socle. Tout ce qui devait venir « mot pour mot » du PDF (ton exact, textes des parcours, noms de colonnes non cités au contrat) est à relire — voir QUESTIONS_OUVERTES.md §A.
2. **Coût Meta (important pour le modèle économique 7 500 FCFA/mois)** : depuis le 1er octobre 2026, les réponses libres du bot ne sont gratuites que pour les 1 000 premiers messages par numéro et par mois ; les suivants sont facturés par Meta au tarif « service » du pays. Une réponse « 3 à 5 articles avec photo » = 3 à 5 messages facturables. Voir docs/TEMPLATES_WHATSAPP.md. Levier prévu : listes en texte (1 message) plutôt qu'en photos ; photos seulement sur demande de détail. À arbitrer avec l'intégrateur/le produit.
3. **Fenêtre gratuite Click-to-WhatsApp = 72 h** (doc Meta), pas « jusqu'à 7 jours » comme dans le prompt (7 jours = attribution publicitaire). J'ai codé 72 h (`CTWA_WINDOW_HOURS` dans `engine/deps.ts`).
4. **Bug du socle corrigé** : le webhook lisait `event.type`, Zernio envoie `event.event`. Le socle est remplacé par `whatsapp/routes.ts`.
5. **Le schéma `0001` du socle ne correspond pas au contrat** (ex. `customers` au lieu de `contacts`, pas de `whatsapp_accounts`, statuts de commande différents). J'ai codé contre le **contrat** (modèle de données commun d'IA-1), pas contre 0001.
6. **Tests exécutés sans réseau** : ni Vitest, ni Hono, ni wrangler n'étaient installables ici. J'ai exécuté les 218 tests avec un mini-moteur compatible Vitest (`describe/it/expect`) : **218/218 passent**. `tsc --strict` passe sur ma zone avec des stubs des autres zones. Ils n'ont **pas** été lancés avec le vrai Vitest ni `npm run typecheck` du dépôt : à faire à l'intégration (commandes §6).

## 1. Fait
**Zone `apps/api/src/whatsapp/`**
- `zernio-client.ts` : client HTTP (timeouts, retries, `Retry-After`, erreurs typées : fenêtre fermée Meta 131047, débit 131056, auth, solde…).
- `messenger.ts` + `index.ts` : `createMessenger(env)` (contrat `Messenger`) : texte, image, modèle, téléchargement média. Idempotence (`Idempotency-Key`), **réconciliation avant tout renvoi après 5xx/timeout** (recommandation de la doc Zernio).
- `webhook.ts` : signature HMAC-SHA256 (hex minuscule, corps brut, temps constant), normalisation des événements (texte, vocal, image, bouton, publicité CTWA, `standby`, accusés, écho coexistence, compte connecté/déconnecté).
- `routes.ts` : `whatsappRoutes` ; `processZernioWebhook` (cœur testable) : vérifie → **enregistre dans `webhook_events` avant l'accusé** → enfile → 200. Base ou file en panne = 503 (Zernio réessaie, 7 fois sur ~51 h).
- `connect.ts` : `startConnection`, `getConnectionStatus` (Embedded Signup hébergé par Zernio, coexistence par défaut), `registerWebhook` (aide d'installation).
- `store.ts`, `phone.ts`.

**Zone `apps/api/src/engine/`**
- `handle.ts` (`handleIncoming`) : contact → conversation → message (idempotent) → STOP/START → accès (IA-5) → pause humaine → vocal/photo → sécurité → parcours ou **intention → FAQ → catalogue → IA → repli honnête**.
- Parcours : commande (panier, variantes, stock, livraison/retrait, récap, prix relus en base, `awaiting_payment`), rendez-vous (créneaux, anti double-réservation, annulation, report), recommandation (≤ 3 questions, raisons validées), vocal (≤ 60 s, transcription répétée au client), photo (similarité, sinon alerte commerçant), transfert humain.
- `queue.ts` (`handleQueueBatch`) : groupement par client, limite de débit, retries à délai croissant, erreurs permanentes accusées, DLQ via wrangler.
- `actions.ts` : fonctions du tableau de bord (voir §4). `payments.ts` : paiement **manuel** + interface `PaymentConfirmationSource` pour une source automatique future.
- `cron.ts` : `sendAppointmentReminders`, `sendFollowUps` (relance douce CTWA).
- `guard.ts` : garde-fou à deux barrières (IA-3 + contrôle local : prix, %, numéros, liens, mots engageants).
- Textes : `messages.ts` (3 tons), `lexicon.ts` (français, camerounais, pidgin).

**Autres livrables** : `supabase/migrations/0100_engine_whatsapp.sql`, `docs/TEMPLATES_WHATSAPP.md`, tests dans `tests/engine/`.

## 2. Reste à faire / limites connues
- Brancher `handleQueueBatch`, `whatsappRoutes`, `sendAppointmentReminders` et `sendFollowUps` dans `index.ts`/`cron` (intégrateur / IA-5, §5).
- Créer et faire approuver les 3 modèles (docs/TEMPLATES_WHATSAPP.md) **avant** d'activer un commerçant.
- Test réel avec un numéro (jamais fait) : format exact de `sender.id`, de `metadata.source` (écho coexistence), de `GET /v1/accounts` et de `POST /v1/profiles` sont marqués `À VÉRIFIER (doc)` dans le code.
- Pas de stockage des photos/vocaux reçus (Meta supprime le média sous ~7 jours) : seule la transcription est gardée.
- Pas de décrément automatique du stock à la commande ni au paiement (le commerçant gère son stock).
- Un seul rendez-vous à la fois par commerçant (une ressource).
- Pas de mémoire de conversation pour l'IA : chaque question est traitée seule (volontaire, moins de coûts et de risques).
- L'état de conversation n'a pas de verrou optimiste : deux messages d'un même client traités par deux workers en parallèle pourraient s'écraser (atténué : la Queue est groupée par client dans un lot, pas entre lots).
- Plusieurs relances / relances marketing avec consentement : non faites.

## 3. Décisions prises
- **Notifications commerçant** = table `merchant_notifications` (migration 0100) + RLS ; IA-4 les affiche. Aucun push WhatsApp vers le commerçant (son numéro est celui du bot en coexistence).
- **Lien client ↔ conversation Zernio** = table `whatsapp_conversation_links` (le contrat `IncomingJob` ne porte pas l'identifiant de conversation Zernio). Alimentée par le webhook avant la mise en file.
- **Aucune ouverture de conversation par nous** : le bot est réactif ; donc pas d'appel `POST /v1/inbox/conversations`.
- **Rate limit** : port `RateLimiter` + implémentation KV (`CACHE`), car la signature de `rateLimit` d'IA-1 (middleware ou fonction ?) n'est pas précisée.
- **Comptage `ai_call`** fait par le moteur (il est le seul à connaître `botId`) : si IA-3 compte aussi, il y aura doublon → à trancher.
- **Sécurité des actions du tableau de bord** : `opts.merchantId` (tiré du JWT) **doit** être passé par IA-4 ; sinon aucun contrôle d'appartenance.
- Fuseau Cameroun fixe UTC+1 ; `opening_hours.weekday` supposé 0 = dimanche (à confirmer).
- Hors fenêtre de 24 h et sans modèle approprié → on n'envoie rien plutôt que d'enfreindre la règle Meta.

## 4. Exports exacts
`apps/api/src/whatsapp/index.ts` : `createMessenger(env, opts?)`, `startConnection`, `getConnectionStatus`, `ZernioError`
`apps/api/src/whatsapp/routes.ts` : `whatsappRoutes`, `buildWhatsappRoutes`, `processZernioWebhook`
`apps/api/src/whatsapp/connect.ts` : `startConnection(env, botId, opts?)`, `getConnectionStatus(env, botId)`, `registerWebhook(env, publicApiUrl)`, `ZERNIO_WEBHOOK_EVENTS`
`apps/api/src/engine/index.ts` : `handleIncoming(env, job)`, `confirmPaymentReceived(env, orderId, opts?)`, `applyPaymentConfirmation`, `sendMerchantReply(env, conversationId, text, opts?)`, `resumeBot(env, conversationId, opts?)`, `notifyCustomerOrderStatus(env, orderId, status, opts?)`, `notifyOrderReadyForPickup`, `EngineActionError`, `TEMPLATES`, `manualPaymentSource`, `handleQueueBatch`, `sendAppointmentReminders`, `sendFollowUps` (types : `HandleResult`, `ActionOpts`, `PaymentConfirmationSource`, `PaymentEvidence`)
`apps/api/src/engine/queue.ts` : `handleQueueBatch(batch, env, ctx)`, `handleQueueBatchWith`, `isIncomingJob`
`apps/api/src/engine/cron.ts` : `sendAppointmentReminders(env)`, `sendFollowUps(env)`
`opts` = `{ merchantId?: string; userId?: string }`. Erreurs métier : `EngineActionError.code` ∈ `not_found | forbidden | invalid_state | window_closed | opted_out | payment_mismatch` (messages en français, prêts à renvoyer dans `{ error: { code, message } }`).

## 5. Câblage à faire (intégrateur)
```ts
// apps/api/src/index.ts
import { whatsappRoutes } from "./whatsapp/routes";
import { handleQueueBatch, sendAppointmentReminders, sendFollowUps } from "./engine";
app.route("/webhooks/zernio", whatsappRoutes);          // remplace routes/webhooks.ts pour Zernio
export default {
  fetch: app.fetch,
  queue: (batch, env, ctx) => handleQueueBatch(batch, env, ctx),
  // scheduled → IA-5 cron/index.ts : appeler sendAppointmentReminders(env) et sendFollowUps(env) toutes les heures
};
```
Webhook Zernio à créer (une fois par environnement) : URL `https://<api>/webhooks/zernio`, secret = `ZERNIO_WEBHOOK_SECRET`, événements : `message.received, message.sent, message.delivered, message.read, message.failed, account.connected, account.disconnected` (aide : `registerWebhook`). L'add-on **Inbox** de Zernio doit être activé (sinon 403 `feature_not_available`).

## 6. Variables d'environnement utilisées (aucune nouvelle)
`ZERNIO_API_KEY`, `ZERNIO_WEBHOOK_SECRET`, `PUBLIC_DASHBOARD_URL` (redirection après connexion), `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` (via IA-1), bindings `INCOMING_MESSAGES` (Queue) et `CACHE` (KV). Aucun secret dans le code.

## 7. Commandes
```bash
# depuis la racine du dépôt, après fusion (vitest, hono, @supabase/supabase-js installés par IA-1)
npx vitest run --config tests/engine/vitest.config.ts
npm run typecheck
```
Appliquer `supabase/migrations/0100_engine_whatsapp.sql` après les migrations d'IA-1 (nécessite `btree_gist`, disponible sur Supabase).

## 8. Ce que j'attends des autres zones (signatures supposées — contrat)
- IA-1 : `getSupabaseAdmin(env)` (`../auth`), `normalizePhone` (`../lib`) ; colonnes supposées (§A de QUESTIONS_OUVERTES.md).
- IA-3 : `createAiService(env)`, `searchSimilarItems(env, {merchantId, embedding?, text?, limit})` → `{item_id|itemId|id, score|similarity}[]`, `validateGrounded(answer, merchantData)` → boolean ou `{ok|valid|grounded}` (`wiring.ts` adapte ; une forme inconnue est traitée comme « rejeté »).
- IA-5 : `getBotAccess(env, botId)`, `recordUsage(env, {botId, kind})`.
- IA-4 : appeler mes fonctions avec `{ merchantId }` ; afficher `merchant_notifications`.
