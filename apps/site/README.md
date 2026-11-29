# Maison Kalia — site vitrine (template réutilisable)

Astro, 100 % statique → Cloudflare Pages. Aucune base de données, aucun secret.

## Lancer
    npm install
    npm run dev       # développement
    npm run build     # génère ./dist

## Déployer sur Cloudflare Pages
Build command : `npm run build` — Output directory : `dist`
Variable optionnelle : `SITE_URL` (domaine final, utilisé par sitemap et canonical).

## Optimisations
Police auto-hébergée (aucun appel Google), CSS en un fichier mis en cache, préchargement des pages au survol/toucher, filtres boutique partageables par URL, en-têtes de sécurité et cache (`public/_headers`).

## Nouveau client (3 fichiers)
1. `src/config/client.ts` : nom, couleurs, numéro WhatsApp (format 237XXXXXXXXX), adresse, horaires, réseaux.
2. `src/data/products.ts` : catalogue. Ajoutez les photos dans `public/images/` puis `image: '/images/xxx.jpg'` (sinon une illustration générique s'affiche).
3. `src/data/faqs.ts` : questions/réponses. Adaptez aussi `cgv.astro` et `confidentialite.astro` (modèles à faire valider).

Le numéro WhatsApp actuel est un numéro de démonstration. Produits, adresse et textes sont fictifs.
