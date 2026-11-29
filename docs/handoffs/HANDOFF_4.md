> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# HANDOFF IA-4 — Tableau de bord commerçant + API `/api/merchant/*`

## Contenu du zip
Tout est rangé dans UN dossier racine `grovo-ia4/`. **Copier le CONTENU de ce dossier à la racine du dépôt** (même arborescence).
Les 2 documents `HANDOFF_4.md` et `QUESTIONS_OUVERTES.md` sont à la racine du dossier : à lire, pas à copier dans le dépôt.

```
supabase/migrations/0300_merchant_dashboard.sql
apps/api/src/routes/merchant/{index,types,http,validators,storage,adapters,catalog,faq,orders,schedule,conversations,settings,summary}.ts
apps/api/src/routes/merchant/__tests__/{harness.ts, *.test.ts}
apps/dashboard/{package.json,vite.config.ts,tsconfig.json,tailwind.config.js,.env.example}
apps/dashboard/public/{_redirects,_headers}
apps/dashboard/src/{App.tsx,main.tsx,styles.css,vite-env.d.ts}, lib/, auth/, components/, pages/, test/, __tests__/
```
`apps/dashboard/package.json`, `vite.config.ts`, `tsconfig.json` et `tailwind.config.js` ne sont dans aucune zone listée : je les ai pris (ils ne concernent que le dashboard). Dites-le-moi si une autre IA y touche.

## Ce qui est fait
**API (Hono, tout derrière `requireMerchant` sauf `/me` et `/register` derrière `requireAuth`)** — le `merchant_id` vient UNIQUEMENT de `c.var.merchantId` (JWT). Les schémas zod sont `.strict()` : un `merchant_id` dans le corps = 422.
| Zone | Routes |
|---|---|
| Compte | `GET /me` (rôle, commerce, bot, WhatsApp, progression du parcours), `POST /register` (idempotent) |
| Accueil | `GET /summary` |
| Catalogue | `GET/POST /catalog`, `GET/PATCH/DELETE /catalog/:id` (suppression douce), photos : `POST /catalog/:id/images/upload-url`, `POST /catalog/:id/images`, `DELETE …/images/:imageId`, `POST …/images/:imageId/enhance` |
| FAQ | `GET/POST /faqs`, `PATCH/DELETE /faqs/:id`, `GET /faq-suggestions`, `POST /faq-suggestions/dismiss` |
| Commandes | `GET /orders`, `GET /orders/:id`, `PATCH /orders/:id/status`, `POST /orders/:id/payment-received` |
| Rendez-vous | `GET /appointments`, `PATCH /appointments/:id/status`, `GET /services`, `PATCH /services/:id`, `GET/PUT /opening-hours` |
| Conversations | `GET /conversations`, `GET /conversations/:id`, `GET …/messages`, `POST …/reply`, `POST …/resume-bot`, `POST /contacts/:id/erase` |
| Réglages | `GET/PATCH /settings`, `PATCH /bot/enabled`, `POST /whatsapp/connect`, `GET /whatsapp/status` |

Format : succès `{ data, meta? }`, erreur `{ error: { code, message-français } }`. Pagination `?page=&limit=` → `meta.has_more`. Les champs sont en snake_case.

**Dashboard (React/Vite/Tailwind, mobile d'abord)** : connexion par code (e-mail ; SMS en option), parcours guidé en 6 étapes, accueil, catalogue (produits/services, variantes, stock, photos compressées avant envoi, « Améliorer l'image »), FAQ + suggestions, commandes + bouton « Paiement reçu » (avec confirmation, anti double-clic), rendez-vous (semaine, horaires, durées), conversations (alerte « client en attente », reprise de main, fenêtre 24 h), paramètres, suppression des données d'un client. Écrans d'IA-5 chargés à la demande (`/abonnement/*`, `/admin/*`).

## Décisions
- **Paiement** : `PATCH …/status` refuse `paid` (422 `utiliser_paiement_recu`). Seul `POST …/payment-received` le fait, via IA-2 (qui prévient le client). Double clic = sans effet. Réponse 404 pour une commande d'un autre commerçant, **IA-2 jamais appelée**.
- **Statuts** : `awaiting_payment → preparing | cancelled` ; `paid → preparing | delivered | cancelled` ; `preparing → delivered | cancelled` ; `delivered`/`cancelled` définitifs. (`awaiting_payment → preparing` = paiement à la livraison : à confirmer avec le PDF.)
- **Activation du bot** (`PATCH /bot/enabled`) : exige WhatsApp connecté, active, puis interroge `getBotAccess` (IA-5) ; s'il refuse → retour arrière + 409 avec message (`acces_unpaid`, `acces_grace_expired`…). Une pause décidée par Grovo (raison hors `merchant/unpaid/grace_expired/not_connected`) ne peut pas être levée par le commerçant.
- **Suppression de données d'un client** = anonymisation (nom, numéro, contenu des messages, identité sur les commandes) ; les montants des commandes restent.
- **Photos** : bucket privé `catalog-images`, URLs signées (1 h), envoi direct navigateur → Supabase par URL signée ; chemins `<merchantId>/<itemId>/…`. 8 photos max.
- **Fuseau** : Cameroun UTC+1 fixe pour « aujourd'hui » et l'agenda. `weekday` : **0 = dimanche … 6 = samedi** (comme `Date.getDay()` / Postgres `DOW`) — IA-2 doit utiliser la même convention.
- **Couture** : tout appel aux autres IA passe par `apps/api/src/routes/merchant/adapters.ts` (un seul fichier à corriger si une signature diffère).
- Polices système (aucun téléchargement), build ≈ 148 Ko gzip.

## À faire par l'intégrateur
1. `apps/api/src/index.ts` : `import { merchantRoutes } from './routes/merchant'; app.route('/api/merchant', merchantRoutes);` — et retirer l'ancien stub `routes/merchants.ts`.
2. Dépendances API : `npm i -w apps/api zod @supabase/supabase-js && npm i -D -w apps/api vitest` (+ script `"test": "vitest run"`). Aucun `vitest.config` requis.
3. `packages/shared` doit être accessible : le dashboard l'importe par chemin relatif (`apps/dashboard/src/lib/shared.ts`, seul point d'entrée).
4. Appliquer `0300_merchant_dashboard.sql` APRÈS les migrations 0001–0199 définitives (il suppose le modèle commun : voir QUESTIONS_OUVERTES.md, point 4).
5. Supabase Auth : activer la connexion par e-mail et vérifier que le modèle d'e-mail contient le **code** (`{{ .Token }}`), pas seulement un lien.
6. Attendre IA-5 : `features/billing/SubscriptionPage.tsx` et `features/admin/AdminRoutes.tsx` (export `default`) — le build du dashboard échoue sans eux.

## Variables d'environnement
Dashboard (publiques) : `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_AUTH_PHONE_ENABLED` (`false` par défaut). API : **aucune nouvelle** (utilise celles d'IA-1). Aucun secret dans le code.

## Commandes
```
npm i
npm run typecheck                          # API (racine)
npm --workspace apps/api run test          # 84 tests
npm --workspace apps/dashboard run typecheck
npm --workspace apps/dashboard run test    # 39 tests
npm --workspace apps/dashboard run build
```
Les tests API utilisent une fausse base Supabase en mémoire (`__tests__/harness.ts`) qui applique réellement les filtres : j'ai vérifié par « mutation » que retirer le filtre `merchant_id` fait échouer 11 tests, et autoriser `paid` via le statut en fait échouer 1.
Dans mon environnement j'ai travaillé avec des **bouchons** pour les modules des autres IA (`auth`, `ai`, `billing`, `engine`, `whatsapp`, `env.ts`, `packages/shared`, écrans IA-5) : ils ne sont **pas** dans le zip.

## Exports exacts
- `apps/api/src/routes/merchant/index.ts` : `merchantRoutes` (Hono<MerchantEnv>).
- `apps/api/src/routes/merchant/types.ts` : `MerchantEnv`, `Row`, `ApiError`.
- `apps/dashboard/src/App.tsx` : `default App`. `src/main.tsx` inchangé (BrowserRouter).
- Imports que j'**attends** des autres zones : `requireAuth`, `requireMerchant`, `getSupabaseAdmin` (`auth/index`) ; `createAiService` (`ai/index`) ; `indexCatalogItem` (`ai/search`) ; `getBotAccess` (`billing/gate`) ; `confirmPaymentReceived`, `sendMerchantReply`, `resumeBot` (`engine/index`) ; `startConnection`, `getConnectionStatus` (`whatsapp/index`) ; `Bindings` (`env`) ; `contracts.ts`.

## Ce qui reste / limites
- **Le PDF n'était pas joint** : libellés, ordre du parcours et règles de gestion sont tirés de la mission et du contrat commun. À relire contre les sections 2, 3, 3 bis, 8, 13, 14.
- Contrôle visuel fait à 375 px et 320 px (Chromium) sur l'application réelle avec **données simulées** : aucun débordement horizontal, aucune cible tactile < 40 px, aucun texte < 12 px. Pas testé contre un vrai Supabase/Workers.
- Non fait : notification automatique du client quand une commande passe « en préparation/livrée » ou qu'un rendez-vous est annulé par le commerçant (l'écran le signale) ; annulation d'une « photo améliorée » ; mode hors-ligne/PWA ; limite de débit sur « Améliorer l'image » (voir QUESTIONS_OUVERTES.md, point 9).
