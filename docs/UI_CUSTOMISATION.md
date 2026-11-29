# Personnaliser l'interface d'un client

**Site vitrine** (`apps/site`, Astro, statique) :
- `clients/<slug>/site.config.ts` → nom, accroche, description (SEO), couleurs (`primaryColor`, `secondaryColor`, `onPrimary` pour la couleur du texte sur les boutons), police (`fontFamily`, Plus Jakarta Sans par défaut ; une autre police demande d'installer son paquet `@fontsource-variable/...` et de l'importer dans `Base.astro`), logo (`logo`, vide = pictogramme + nom), bloc d'ouverture (`hero` : label, title, text, button, proof, image), images et icônes des catégories (`categoryImages`, `categoryIcons`), deux bandeaux (`banners`), « pourquoi nous choisir » (`why`, `trust`), bandeau d'appel (`cta`), newsletter, avis (`reviews`, jamais d'avis inventés), réseaux (`socials`), téléphone, adresse, horaires, `demoNotice: false` pour un vrai client.
- `clients/<slug>/theme.css` → surcharges CSS (chargées après le style du modèle ; variables `--p`, `--s`, `--f` posées par la config).
- `clients/<slug>/public/` → logo/favicon (copiés dans `apps/site/public/` au déploiement).
- Pages : `apps/site/src/pages/*.astro`, composants : `apps/site/src/components/`. Modifier le modèle profite à tous les clients ; pour un cas particulier, passer par `theme.css`.
- Catalogue et FAQ : lus depuis l'API publique du client au build (`PUBLIC_API_URL`). Sans API, données de démonstration `src/data/*`.
- Les photos produits viennent du tableau de bord ; sans photo, une illustration générique s'affiche (formes : chaussure, talon, sandale, sac, ceinture, lunettes, sinon l'initiale du produit).

**Tableau de bord** (`apps/dashboard`) : identique pour tous les clients (Tailwind, `tailwind.config.js` pour les couleurs). Le marquage par client du tableau de bord (logo/nom) n'est pas encore branché sur `clients/<slug>/` — voir « Limites » du README.

Test local : `cd apps/site && CLIENT_SLUG=<slug> npm run dev`.


## Panier et offres
- Le panier est dans le navigateur du visiteur ; « Commander sur WhatsApp » envoie la liste des articles, les quantités et le total dans un message prérempli.
- La section « Offres à durée limitée » affiche les produits qui ont un `oldPrice` (ancien prix) dans `src/data/products.ts`. Avec le catalogue du tableau de bord (API), il n'y a pas d'ancien prix : la section est masquée.
- Les photos de démonstration (`apps/site/public/demo/produits/`) sont des photos de démonstration. Dans `src/data/products.ts`, `price: 0` s'affiche « Prix sur demande » (le panier le signale « à confirmer » dans le message WhatsApp) : renseignez les prix en FCFA. Avec le catalogue du tableau de bord, les photos et les prix viennent de la base.
