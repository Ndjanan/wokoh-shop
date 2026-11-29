> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# HANDOFF IA-1 — Fondations, base de données, authentification, sécurité

## Fait
- **Migrations `0001–0007`** : 25 tables (les 21 de la section 11 + `profiles`, `webhook_events`, `audit_logs`, `app_settings`), index justifiés, triggers `updated_at`, RLS sur toutes les tables, GRANTs en « refus par défaut », fonctions `current_merchant_id()`, `is_admin()`, `match_catalog()`, buckets Storage privés + policies par préfixe, `anonymize_contact`, `bootstrap_merchant`, `purge_technical_logs`, réglages `app_settings`.
- **`supabase/seed.sql`** : 1 admin, 2 commerçants (vêtements/Douala, coiffure/Yaoundé) avec catalogue, FAQ, horaires, contacts, commande, rendez-vous, abonnements.
- **`packages/shared`** : `contracts.ts` **identique octet pour octet** au contrat (vérifié par `diff`), `tables.ts` (types de toutes les lignes, énumérations, constantes), `index.ts`.
- **API** : `env.ts`, `wrangler.toml` (dev/prod), `auth/` (JWT, `requireAuth/Merchant/Admin`, `rateLimit`), `db/` (clients Supabase, helpers), `lib/` (`logger`, `normalizePhone`, réponses `ok/fail`).
- **Tests** : 70 unitaires + 80 tests d'isolation/intégrité sur un vrai Postgres 16 + pgvector (tous verts ; un test de mutation a confirmé qu'une policy cassée est détectée). `tsc --noEmit` strict : 0 erreur.
- **Docs** : `README.md`, `docs/DATA_MODEL.md`, `docs/SECURITY.md`, `docs/AUTH_SETUP.md`.

## Reste à faire / non vérifié
- Relecture contre le PDF et le socle (non transmis) : voir `QUESTIONS_OUVERTES.md` §A.
- `supabase db reset` n'a pas pu être lancé (pas de Docker ici) : j'ai appliqué **exactement les mêmes fichiers** sur un Postgres 16 + pgvector nu avec une couche qui simule `auth`/`storage`/rôles (`tests/db/supabase_stub.sql`, ne jamais l'appliquer sur Supabase). À confirmer une fois sur Supabase local : `supabase db reset && TEST_DB_PREAPPLIED=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npx vitest run --config tests/db/vitest.config.ts`.
- Pas d'écran de connexion (IA-4), pas de webhooks (IA-2/IA-5).

## Décisions importantes (pouvant impacter les autres IA)
1. **`merchant_id` est facultatif à l'insertion** des tables enfants (`messages`, `order_items`, `orders`, `appointments`, `conversations`, `usage_counters`, `subscriptions`, `whatsapp_accounts`, `catalog_item_images`, `catalog_embeddings`, `services`, `payments`, `ai_logs`) : un trigger le déduit du parent et refuse toute incohérence (`23514`). `payments` et `ai_logs` : `merchant_id` fourni, vérifié contre `subscription_id` / `conversation_id` s'ils sont présents.
2. **Une seule conversation `open`/`human_handover` par (bot, contact)** (index unique partiel) → IA-2 : gérer `23505` / upsert.
3. **`unique(bot_id)` sur `subscriptions`** → IA-5 : `upsert … on conflict (bot_id)`. `bootstrap_merchant` ne crée **aucun** abonnement ; en l'absence de ligne, `getBotAccess` doit répondre `reason: 'unpaid'`. Colonne `status` sans valeur par défaut (à fournir explicitement).
4. `webhook_events.event_id` unique **seul** (pas `(provider, event_id)`), conformément au contrat → `on conflict (event_id)`.
5. `messages.provider_message_id` nullable + unique (les sortants peuvent être insérés avant l'envoi).
6. `match_catalog` : *security invoker*, similarité cosinus (1 = identique), meilleur score par article, exclut `deleted_at` mais **garde** les articles `is_available=false` (le moteur répond « plus disponible »). Appel : `db.rpc('match_catalog', { query_embedding, p_merchant, p_limit })`.
7. Les clients (JWT utilisateur) n'ont **aucun droit d'écriture** sauf catalogue/images/services/horaires/FAQ et quelques colonnes de `merchants`/`bots`. Le serveur écrit tout le reste avec `getSupabaseAdmin`. Toute nouvelle table est inaccessible aux clients tant qu'on n'ajoute pas GRANT + policies.
8. **Rate limit sur KV** (pas Durable Object : une classe DO doit être exportée de `index.ts`, propriété de l'intégrateur). Approximatif par nature ; plan Workers Paid requis en prod (KV gratuit = 1 000 écritures/jour).
9. JWT : vérification locale par JWKS (aucun secret JWT dans l'API, car `SUPABASE_JWT_SECRET` n'est pas dans les noms figés) ; repli HS256 via `/auth/v1/user` (cache 30 s).
10. Anonymisation : renvoie `media_paths` ; **l'appelant supprime les fichiers** via Supabase Storage.

## Dépendances à ajouter (le `package.json` n'est pas dans ma zone)
- `apps/api` : `hono`, `jose` (^5), `@supabase/supabase-js` (^2) ; dev : `@cloudflare/workers-types`, `vitest`, `typescript`.
- racine/tests : dev `pg`, `@types/pg`, `@types/node`.
- Alias `@template/shared` -> `packages/shared/src/index.ts` (tsconfig `paths` + `vitest` `resolve.alias`). Types Workers : `"types": ["@cloudflare/workers-types"]`. `tsconfig` testé : `strict`, `noUncheckedIndexedAccess`, `moduleResolution: Bundler`.

## Variables d'environnement
Toutes celles du contrat (voir `apps/api/.dev.vars.example`). Secrets : `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ZERNIO_*`, `FAPSHI_*`, `FREELLM_API_KEY`, `ADMIN_ALERT_PHONE`. Dans `[vars]` (non secret) : `APP_ENV`, `SUPABASE_URL`, `CORS_ORIGIN`, `PUBLIC_DASHBOARD_URL`, `FREELLM_BASE_URL`. Tests DB : `TEST_DATABASE_URL`, `TEST_DB_PREAPPLIED`.

## Lancer mes tests
```bash
npx tsc -p <tsconfig> --noEmit                         # = npm run typecheck
npx vitest run                                         # unitaires (apps/api/src/**/__tests__)
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
  npx vitest run --config tests/db/vitest.config.ts    # base de données (Postgres+pgvector)
```

## Exports exacts
- `apps/api/src/auth/index.ts` : `requireAuth`, `requireMerchant` (pose `c.var.merchantId`, `c.var.userId`), `requireAdmin`, `getSupabaseAdmin(env)`, `getSupabaseForUser(env, jwt)`, `rateLimit({key, limit, windowSec})`, `checkRateLimit(env, {key, limit, windowSec}, now?)`, `byIp(prefix)`, `clientIp(c)`, `verifySupabaseJwt`, `JwtError`, `resetJwtCaches` ; types `VerifiedClaims`, `VerifyDeps`, `RateLimitOptions`, `RateLimitResult`, `RateLimitMiddlewareOptions`.
- `apps/api/src/lib/index.ts` : `logger`, `createLogger`, `maskPhone`, `sanitize`, `scrubString`, `normalizePhone`, `isE164`, `isCameroonMobile`, `toDigits`, `ok`, `fail`, `HttpError` ; types `Logger`, `LogLevel`, `LogFields`, `LoggerOptions`, `NormalizePhoneOptions`, `ErrorStatus`.
- `apps/api/src/db/index.ts` : `getSupabaseAdmin`, `getSupabaseForUser`, `bootstrapMerchant`, `findMerchantByOwner`, `isAdminUser`, `anonymizeContact` ; type `BootstrapMerchantInput`.
- `apps/api/src/env.ts` : `Bindings`, `Env` (alias), `Variables`, `AppEnv`.
- `packages/shared/src/index.ts` : tout `contracts.ts` + `tables.ts` (`*Row`, `TableRows`, `TableName`, énumérations, `AppSettingsValues`, `DEFAULT_SUBSCRIPTION_AMOUNT_XAF`, `EMBEDDING_DIMENSION`, `STORAGE_BUCKETS`, `ApiErrorCode`, `ApiErrorBody`, `ApiOkBody`).
- SQL : `current_merchant_id()`, `is_admin()`, `match_catalog(vector, uuid, int)`, `bootstrap_merchant(...)`, `anonymize_contact(uuid, uuid)`, `purge_technical_logs(int, int)`, `attach_updated_at(regclass)`.

## À l'intégrateur
- Monter `new Hono<AppEnv>()`, appliquer `requireMerchant` sur `/api/merchant/*`, `requireAdmin` sur `/api/admin/*`, `rateLimit({ key: byIp('api'), … })` en global, et un `app.onError` qui renvoie `fail(c, 500, 'server_error', …)` (convertir `HttpError`).
- Ajouter `.dev.vars` et `.env` au `.gitignore`. Supprimer l'ancien `0001_initial_schema.sql` du socle.
