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

## Étapes
**0. Une seule fois pour tous vos clients** : projet Supabase créé, migrations appliquées (`supabase db push`), compte Cloudflare, `npx wrangler login`.

**1. Créer l'entreprise et le dossier client**
```bash
export SUPABASE_SERVICE_ROLE_KEY=...        # dans votre shell uniquement, jamais dans un fichier
npm run new-client -- --slug maison-kalia --name "Maison Kalia" \
  --owner-email proprietaire@exemple.cm --city Yaoundé \
  --supabase-url https://xxxx.supabase.co \
  --site-url https://maison-kalia.pages.dev --dashboard-url https://maison-kalia-admin.pages.dev
```
(`--dry-run` pour simuler.) Le script crée l'entreprise (fonction SQL `provision_business`, idempotente), génère `clients/maison-kalia/` et `NEXT_STEPS.md`.

**2. Ressources Cloudflare et secrets** : suivre `clients/<slug>/NEXT_STEPS.md` (KV, file, secrets dont **la clé Zernio propre au client**).

**3. Personnaliser** `site.config.ts`, `theme.css`, `public/`.

**4. Déployer**
```bash
npm run deploy-client -- --slug maison-kalia --dry-run   # vérifier
npm run deploy-client -- --slug maison-kalia              # Worker + site + tableau de bord
```

**5. Connecter WhatsApp** : voir `docs/ZERNIO_CLIENT.md`.

**6. Remise au client** : il ouvre le tableau de bord, se connecte **avec l'e-mail donné à `--owner-email`** (vérifié par Supabase Auth) ; il devient automatiquement *owner* de SON entreprise. Il crée catalogue et FAQ, active le bot.

**7. Mettre à jour le site après un changement de catalogue** : le site est statique et lu au build. Créez un *Deploy Hook* Cloudflare Pages et appelez-le (ou relancez `deploy-client --only site`).

## Importer un catalogue
Depuis le tableau de bord (ajout produit par produit). L'import CSV en masse n'est **pas encore implémenté** — voir « Limites » dans le README.

## Sécurité à retenir
- Le Worker d'un client ne sert **que** son `BUSINESS_ID` : même avec un jeton d'un autre client, l'accès est refusé.
- La clé `service_role` ne va que dans les secrets du Worker, jamais dans le site ni le tableau de bord.
