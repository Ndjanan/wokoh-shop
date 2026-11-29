# Checklist de mise en production d'un client

**Une fois pour tous vos clients**
- [ ] Projet Supabase créé ; migrations appliquées (`supabase db push`) ; extension `vector` active
- [ ] Authentification Supabase configurée (voir `docs/AUTH_SETUP.md`) ; e-mails de confirmation activés
- [ ] Compte Cloudflare ; `npx wrangler login`

**Pour chaque client**
- [ ] `npm run new-client -- --slug … --name … --owner-email …` (entreprise créée, dossier `clients/<slug>/` généré)
- [ ] KV, file et DLQ créés ; `KV_ID` renseigné dans `clients/<slug>/wrangler.toml`
- [ ] Secrets posés sur le Worker (voir `clients/<slug>/NEXT_STEPS.md`) : Supabase, **Zernio du client**, secret de webhook, clé du modèle de langage
- [ ] `clients/<slug>/site.config.ts`, `theme.css`, `public/` personnalisés (nom, couleurs, WhatsApp, logo)
- [ ] Projets Pages `<slug>-site` et `<slug>-admin` créés ; `VITE_BRAND_NAME` défini pour le tableau de bord
- [ ] `npm run deploy-client -- --slug <slug>` ; URL du Worker reportée dans `PUBLIC_API_URL` si besoin
- [ ] Webhook Zernio déclaré (`/webhooks/zernio`) avec le secret du client
- [ ] Modèles WhatsApp approuvés sur le compte du client (`docs/TEMPLATES_WHATSAPP.md`)
- [ ] Le propriétaire se connecte avec l'e-mail donné à `--owner-email` : il voit SON entreprise
- [ ] Test réel : message WhatsApp → réponse du bot → conversation visible ; produit ajouté → visible sur le site après redéploiement
- [ ] Vérifier qu'aucun secret n'est dans le dépôt (`git grep -i "service_role"` ne doit rien montrer de réel)
