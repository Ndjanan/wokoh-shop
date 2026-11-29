# Déploiement Cloudflare (par client)

Pour chaque client : 1 Worker (`<slug>-api`), 1 file + 1 DLQ, 1 KV, 2 projets Pages (`<slug>-site`, `<slug>-admin`).

1. `npx wrangler login`
2. Créer les projets Pages (une fois par client) : `npx wrangler pages project create <slug>-site --production-branch main` et `<slug>-admin`.
3. Suivre `clients/<slug>/NEXT_STEPS.md` (KV, files, secrets).
4. `npm run deploy-client -- --slug <slug>`.
5. Variables des projets Pages (si vous déployez via Git plutôt que le script) : site → `CLIENT_SLUG`, `PUBLIC_API_URL`, `SITE_URL` ; tableau de bord → `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
6. Domaine personnalisé : Cloudflare → Pages → Custom domains ; mettre à jour `CORS_ORIGIN` et `PUBLIC_DASHBOARD_URL` dans `clients/<slug>/wrangler.toml`, puis `deploy-client --only api`.

## Plans et limites à connaître
- La limitation de débit utilise le KV : le plan gratuit limite les écritures KV (1 000/jour) → prévoir **Workers Paid** dès qu'un client a du trafic réel.
- Workers AI (transcription, vision, embeddings) a un quota gratuit journalier ; au-delà, facturation à l'usage.
- Cron : toutes les 15 min + chaque jour 03:00 UTC (rappels RDV, impayés, purge de rétention).
- Supabase gratuit : projet mis en pause après inactivité → utiliser le plan payant en production.
