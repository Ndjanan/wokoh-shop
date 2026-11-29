# Coûts d'exploitation par client

Ce modèle **ne gère pas de facturation d'abonnement** : vous facturez vos clients comme vous l'entendez. Voici ce que chaque client déploie et ce qui peut coûter. Aucun tarif n'est codé en dur ; vérifiez les prix à jour chez chaque fournisseur.

| Poste | Facturé par | Remarque |
|---|---|---|
| Supabase (un projet partagé par tous vos clients) | Supabase | Coût fixe réparti entre clients ; plan payant conseillé en production (le gratuit se met en pause). Surveillez la taille de la base : la purge quotidienne supprime les anciens messages (`business_settings.message_retention_days`, 365 j par défaut) |
| Cloudflare Workers, KV, files | Cloudflare | 1 Worker, 1 KV, 1 file + 1 DLQ par client ; plan Workers Paid conseillé dès qu'un client a du trafic réel (limites d'écriture KV du plan gratuit) |
| Cloudflare Pages (site + tableau de bord) | Cloudflare | Gratuit |
| Workers AI (voix, images, embeddings) | Cloudflare | Quota gratuit journalier, puis à l'usage |
| Modèle de langage (freellm ou autre) | Fournisseur choisi | Quotas gratuits possibles ; repli automatique sur le menu simple si indisponible |
| WhatsApp via Zernio | Zernio | Un compte par client |
| Messages WhatsApp (Meta) | Meta, via Zernio | Facturés par message délivré selon la catégorie et le pays ; les réponses dans la fenêtre de 24 h après un message du client sont gratuites — voir `docs/TEMPLATES_WHATSAPP.md` |
