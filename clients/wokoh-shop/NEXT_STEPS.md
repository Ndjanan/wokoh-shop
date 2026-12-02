# Prochaines étapes — Wokoh Shop (wokoh-shop)

BUSINESS_ID : `e0842447-2f2b-4e1a-a33b-23d177fe8ab9`

Un client = UN Worker Cloudflare nommé `wokoh-shop` : site (/), tableau de bord (/admin/) et API/webhooks.

## 1. Cloudflare (tableau de bord web, une seule fois)
- Storage & databases → KV → créer `wokoh-shop-cache`, copier son ID dans `clients/wokoh-shop/wrangler.toml` (REPLACE_WITH_KV_ID).
- Queues → créer `wokoh-shop-incoming` et `wokoh-shop-incoming-dlq`.

## 2. Fichier clients/wokoh-shop/wrangler.toml (seules valeurs à compléter)
KV (étape 1) et SUPABASE_ANON_KEY (clé publique Supabase). L'IA est Workers AI (déjà branché, aucune clé).

## 3. Déployer (connecté à GitHub : un push suffit)
Workers & Pages → le Worker `wokoh-shop` → Settings → Build :
- Build command  : `npm run build:all`
- Deploy command : `npx wrangler deploy -c clients/wokoh-shop/wrangler.toml`
(En ligne de commande : `npm run deploy-client -- --slug wokoh-shop`.)

## 4. Secrets (Worker → Settings → Variables and Secrets → type « Secret »)
SUPABASE_SERVICE_ROLE_KEY, ZERNIO_API_KEY (clé Zernio PROPRE à ce client), ZERNIO_WEBHOOK_SECRET.

## 5. Webhook Zernio
URL à saisir dans le compte Zernio de ce client : `https://wokoh-shop.viro9543.workers.dev/webhooks/zernio`

## 6. Personnaliser (seuls fichiers à modifier)
- `clients/wokoh-shop/site.config.ts` : nom, couleurs, WhatsApp, adresse, horaires
- `clients/wokoh-shop/theme.css` : apparence
- `clients/wokoh-shop/public/` : logo, favicon, images fixes
- Catalogue, FAQ, horaires : depuis le tableau de bord (/admin) ; relancer un build pour mettre à jour le site.
