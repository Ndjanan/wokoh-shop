# Sécurité (IA-1)

## 1. Modèle de menace en bref
Plusieurs commerçants partagent la même base. Le risque n°1 est qu'un commerçant voie ou modifie les données d'un autre. Défenses en couches :

| Couche | Mécanisme |
|---|---|
| API | `requireBusiness` : le `business_id` est lu **en base** à partir de l'identifiant utilisateur du JWT vérifié. Jamais du corps, de l'URL, d'un en-tête. |
| Base (accès direct) | RLS sur **toutes** les tables ; `anon` sans aucun droit ; `authenticated` en lecture filtrée + écriture limitée à la configuration du commerce (colonnes restreintes). |
| Base (intégrité) | triggers `enforce_business_id` : impossible de lier des lignes de deux commerçants, même avec la clé service_role. |
| Storage | buckets privés, chemin `<business_id>/…`, policies par préfixe ; URL signées courtes. |
| Tests | `tests/db/isolation.test.ts` (80 tests) prouve l'isolation ; un test échoue si une table publique n'a pas la RLS. |

## 2. Authentification
- JWT Supabase vérifié : signature (JWKS, ES256/RS256), expiration, émetteur, audience `authenticated`, `sub` obligatoire. Refusés : `alg=none`, clé `anon`, `service_role`, connexions anonymes.
- Le rôle de l'utilisateur dans l'entreprise est lu **en base** (`business_users`), jamais dans le jeton ni envoyé par le client. Aucune écriture client sur `business_users`.
- Si le projet est encore sur l'ancien secret HS256, le jeton est validé par le serveur Auth (pas de secret JWT dans l'API). Recommandé : migrer vers les clés de signature asymétriques (Supabase > Project Settings > JWT Keys) pour une vérification locale, sans appel réseau.

## 3. Secrets
- Aucun secret dans le dépôt : `wrangler secret put` (prod) / `.dev.vars` (local, ignoré par git). Ajouter à `.gitignore` : `.dev.vars`, `.env`.
- `SUPABASE_SERVICE_ROLE_KEY` : uniquement dans le Worker, jamais dans le dashboard (le front n'a que `VITE_SUPABASE_URL` et la clé anon).
- Le logger caviarde automatiquement les clés sensibles, jetons JWT et en-têtes `Authorization`.

## 4. Limitation de débit
`rateLimit` / `checkRateLimit` (KV) : par contact (anti-spam WhatsApp), par IP (login, API publique), par commerçant. La clé est hachée avant d'aller dans le KV (pas de numéro en clair). Exemple :
```ts
app.use('/api/*', rateLimit({ key: byIp('api'), limit: 120, windowSec: 60 }));
// dans le moteur : const r = await checkRateLimit(env, { key: `contact:${from}`, limit: 20, windowSec: 60 });
```
Limites : KV non atomique (dépassement possible de quelques requêtes) ; le plan gratuit n'autorise que 1 000 écritures/jour. Les quotas facturables sont comptés en base, pas en KV.

## 5. Vie privée (section 12)
- Journaux : numéros masqués (`+2376••••••11`), texte client jamais loggué (seulement sa longueur), pas de secrets.
- Droit à l'effacement : `anonymize_contact` (SQL) / `anonymizeContact()` (TS) efface numéro, nom, texte et transcriptions des messages, adresse et nom des commandes, questions envoyées à l'IA ; **conserve** montants et statuts (comptabilité). Retourne les chemins de médias : l'appelant doit les supprimer via l'API Storage (le SQL ne supprime pas les fichiers).
- Consentement marketing et désinscription : `contacts.marketing_consent_at` / `opted_out_at` (appliqués par IA-2).
- Minimisation : `purge_technical_logs()` (webhooks 30 j, journaux IA 90 j) à appeler depuis le Cron quotidien (IA-5).

## 6. À faire par l'intégrateur / l'exploitation
- Ajouter `.dev.vars` et `.env` au `.gitignore`.
- Activer la protection anti-bot (CAPTCHA Turnstile) sur l'envoi d'OTP dans Supabase Auth (docs/AUTH_SETUP.md).
- Poser `CORS_ORIGIN` sur le domaine exact du dashboard (jamais `*`).
- Vérifier les webhooks (HMAC Zernio) : zones IA-2 / IA-5.
