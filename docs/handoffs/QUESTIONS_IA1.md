> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# Questions ouvertes — IA-1

## A. Documents manquants (bloquant pour la vérification « mot pour mot »)
1. **`Prompt_complet_Bot_WhatsApp_pour_commerces.pdf` et `le-projet.zip` n'ont pas été transmis** : seul `PROMPT_1_Fondations_BDD_Auth.md` l'a été. J'ai donc construit uniquement à partir du contrat commun et de la mission IA-1. À relire contre le PDF (sections 3, 3 bis, 11, 12, 13 étape 1, 14) :
   - noms exacts des types d'activité (`business_type` est du texte libre pour l'instant) ;
   - format des numéros de commande (`CMD-0001` choisi par défaut) ;
   - valeurs par défaut de `levels_enabled` (`faq`, `catalog`, `ai` tous à `true` par défaut) ;
   - durées de conservation (webhooks 30 j, journaux IA 90 j : choisis par défaut) et périmètre exact de la « suppression des données d'un contact ».
2. **Socle (`le-projet.zip`) non vu** : j'ai supposé que le paquet partagé s'importe par **`@template/shared`** (alias vers `packages/shared/src/index.ts`) et que `src/index.ts` peut importer `Bindings`/`Env`/`AppEnv` depuis `env.ts`. Si le nom du paquet diffère, il suffit d'adapter les imports `@template/shared` (3 fichiers : `env.ts`, `lib/http.ts`, `db/merchants.ts`). Le socle peut aussi contenir un `0001_initial_schema.sql` et un `supabase/config.toml` : le premier doit être remplacé par mes migrations ; je n'ai pas livré `config.toml`.

## B. Valeurs métier à confirmer (placeholders dans `0007_app_settings_defaults.sql`)
| Clé | Valeur mise | À confirmer |
|---|---|---|
| `free_service_messages_per_month` | 1000 | quota réel inclus par bot |
| `alert_thresholds` | `{"usage_percent":[80,100]}` | seuils d'alerte admin |
| `zernio_unit_cost_xaf`, `meta_unit_cost_xaf` | 0 | coûts unitaires réels pour le calcul de marge |
| `default_partner_commission_percent` | 0 | commission partenaire par défaut |
Modifiables sans redéploiement (table `app_settings`).

## C. Documentation officielle non vérifiée entièrement — `// À VÉRIFIER (doc)`
- **GET `/auth/v1/user`** (voie de secours HS256, `auth/jwt.ts`) : comportement exact sur jeton révoqué. Vérifié en doc : l'URL JWKS `/auth/v1/.well-known/jwks.json` et le principe de vérification locale. Les projets ayant migré vers les clés asymétriques n'utilisent pas cette voie.
- **Hook « Send SMS » de Supabase Auth** (envoi d'OTP par un canal personnalisé, ex. WhatsApp via Zernio) : existence et contrat non vérifiés, utile si les SMS vers le Cameroun posent problème.
- **Clés Wrangler** `queues.consumers` (`dead_letter_queue`, `max_batch_timeout`, `max_retries`) et `[triggers] crons` : écrites de mémoire, à valider par `wrangler deploy --dry-run` avec la version de Wrangler du projet.
- Colonnes `storage.buckets.file_size_limit` / `allowed_mime_types` : présentes dans Supabase Storage récent ; à valider par `supabase db reset` sur votre version du CLI.

## D. Comptes et clés dont j'ai besoin (où les trouver)
| Besoin | Où |
|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase > Project Settings > API (ou `supabase status` en local) |
| Fournisseur SMS pour l'OTP téléphone **qui couvre le Cameroun** (Twilio/Vonage/MessageBird/Textlocal) | à choisir : coût et délivrabilité SMS Cameroun à vérifier. Alternative gratuite pour démarrer : OTP par e-mail |
| SMTP de production (Resend, Brevo…) | le service e-mail par défaut de Supabase est limité à 2 e-mails/heure |
| Namespace KV, Queues, compte Cloudflare **Workers Paid** | tableau de bord Cloudflare (IDs à coller dans `wrangler.toml`) |
| Clé Turnstile (anti-bot OTP) | Cloudflare > Turnstile |
