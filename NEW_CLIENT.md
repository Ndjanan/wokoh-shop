# Créer un nouveau client — procédure complète

Ceci est un **modèle réutilisable, pas un SaaS** : pas d'abonnement ni de console d'administration. Pour chaque nouveau client : vous personnalisez le site et les informations de l'entreprise, puis vous déployez avec les clés Supabase du même projet.
Même dépôt, même Supabase ; chaque client a son propre déploiement, ses propres clés Zernio et son dossier `clients/<slug>/`.

## Ce que vous modifiez pour chaque client (et rien d'autre)
| Quoi | Où |
|---|---|
| Nom, couleurs, WhatsApp, adresse, horaires, réseaux | `clients/<slug>/site.config.ts` |
| Apparence fine (polices, arrondis…) | `clients/<slug>/theme.css` |
| Logo, favicon, images fixes | `clients/<slug>/public/` |
| Catalogue, FAQ, horaires, bot | **tableau de bord du client** (aucun code) |
| Textes légaux (CGV, confidentialité) | `apps/site/src/pages/cgv.astro`, `confidentialite.astro` (modèles à faire valider) |

## Architecture simple : UN Worker par client
Un seul Worker Cloudflare (nom = le slug) sert le site (`/`), le tableau de bord (`/admin/`), l'API et les webhooks WhatsApp, et lance les tâches planifiées. Une seule adresse, pas de CORS, un seul déploiement. Ressources : 1 KV et 1 file (+ sa file d'erreurs).

## Étapes
1. **Supabase (une fois pour tous les clients)** : exécuter `supabase/migrations/*.sql` dans le SQL Editor.
2. **Entreprise** : dans le SQL Editor, `select public.provision_business('slug','Nom','email-proprio','boutique','+237…','Ville');` → BUSINESS_ID. (Ou `npm run new-client -- --slug … --name … --owner-email … --supabase-url … --supabase-anon-key … --site-url https://<slug>.<sous-domaine>.workers.dev`.)
3. **Dossier client** `clients/<slug>/` (wrangler.toml, site.config.ts, theme.css, public/) : voir `NEXT_STEPS.md` généré.
4. **Cloudflare** : créer le KV et les 2 files ; compléter KV et SUPABASE_ANON_KEY dans `clients/<slug>/wrangler.toml`.
5. **Déployer** : connecter le dépôt GitHub au Worker `<slug>` ; Build command `npm run build:all`, Deploy command `npx wrangler deploy -c clients/<slug>/wrangler.toml`. (CLI : `npm run deploy-client -- --slug <slug>`.)
6. **Secrets** (Worker → Settings → Variables and Secrets) : `SUPABASE_SERVICE_ROLE_KEY`, `ZERNIO_API_KEY`, `ZERNIO_WEBHOOK_SECRET` (l'IA utilise Workers AI : aucune clé).
7. **WhatsApp** : voir `docs/ZERNIO_CLIENT.md` (webhook `https://<worker>/webhooks/zernio`).
8. **Remise au client** : il ouvre `https://<worker>/admin`, se connecte avec l'e-mail du propriétaire, crée catalogue et FAQ, active le bot.
9. **Après un changement de catalogue** : relancer un build (bouton « Retry build » ou Deploy hook Cloudflare) : le site est statique et lu au build. Au 1er déploiement l'API n'existe pas encore : le site est construit avec les données de démonstration, il suffit de relancer le build ensuite.

## Importer un catalogue
Depuis le tableau de bord (ajout produit par produit). L'import CSV en masse n'est **pas encore implémenté** — voir « Limites » dans le README.

## Sécurité à retenir
- Le Worker d'un client ne sert **que** son `BUSINESS_ID` : même avec un jeton d'un autre client, l'accès est refusé.
- La clé `service_role` ne va que dans les secrets du Worker, jamais dans le site ni le tableau de bord.
