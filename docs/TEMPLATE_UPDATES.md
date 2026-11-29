# Faire évoluer le modèle pour tous les clients

Un seul dépôt : une amélioration du code (site, API, tableau de bord) profite à tous les clients **au prochain déploiement** de chacun.

- Ce qui est propre à un client vit uniquement dans `clients/<slug>/` : une mise à jour du modèle ne l'écrase jamais.
- Procédure : corriger → `npm run build && npm test && npm run test:db` → `npm run deploy-client -- --slug X` pour chaque client (commencer par un client de test).
- Migrations SQL : **additives uniquement**, appliquées une fois sur le Supabase partagé (`supabase db push`) **avant** de déployer le code qui en dépend. Jamais de colonne supprimée/renommée sans période de transition (les anciens Workers tournent encore pendant le déploiement).
- Rollback : `wrangler rollback -c clients/<slug>/wrangler.toml` (Worker) ; Pages garde l'historique des déploiements.
- Si un client a besoin d'une fonctionnalité spécifique : l'ajouter au modèle derrière un interrupteur de `features` plutôt que de forker.
