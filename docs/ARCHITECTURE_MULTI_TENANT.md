# Architecture multi-entreprises

```
                  ┌───────────────────────── Supabase (UN projet, partagé) ─────────────────────────┐
                  │ businesses · business_users(rôles) · catalog_items · conversations · … (business_id partout) │
                  │ RLS sur chaque table · clés étrangères composites · vues · fonctions SECURITY DEFINER │
                  └──────────────▲──────────────────────────▲───────────────────────────▲──────────┘
                                 │ service role (secret)     │ JWT utilisateur           │
   Client A  ┌──────────────┐    │                           │                           │
   (BUSINESS_ID=A) Worker A ──┘  Site A (Pages, statique) ← /public/*      Tableau de bord A (Pages, JWT)
             │ webhook Zernio A (secret A) · file A · KV A · cron │
   Client B  Worker B … Site B … Tableau de bord B … (aucune ressource commune avec A, sauf la base)
```

## Principes
1. **Un déploiement = une entreprise.** Le Worker reçoit `BUSINESS_ID` (variable non secrète, posée par `new-client`). Toute requête — JWT, webhook, API publique — est confinée à cette entreprise. Variable absente/invalide → refus (503/500), jamais de repli sur « n'importe quelle entreprise ».
2. **Le `business_id` ne vient jamais du client** (navigateur, corps, URL) : il vient du déploiement (`BUSINESS_ID`) ou de l'appartenance (`business_users`) lue en base.
3. **Isolation en profondeur** (3 barrières indépendantes) :
   - applicative : middleware `requireBusiness` + filtre `business_id` sur chaque requête ;
   - base : RLS par rôle sur toutes les tables (voir `RLS_STRATEGY.md`) ;
   - structure : clés étrangères composites `(business_id, parent_id)` + triggers `enforce_business_id` → une ligne ne peut pas pointer vers le parent d'une autre entreprise.
4. **Public / privé séparés** : l'API publique (`/public/*`) ne lit que des champs en liste blanche, des articles `is_published`, sans authentification ; images servies par le Worker depuis des buckets privés.
5. **Secrets par client** : Zernio (clé + secret de webhook), file, KV, Worker distincts. Secrets partagés (la clé Supabase service) posés par déploiement ; aucun secret dans le dépôt.
6. **Webhook → entreprise** : le webhook d'un client n'arrive que sur le Worker de ce client, signé avec le secret de ce client ; le compte Zernio (`zernio_account_id`) est unique en base → impossible de rattacher deux entreprises au même compte.

## Rôles (table `business_users`)
owner > admin > manager > support. Droits : voir `RLS_STRATEGY.md`. Il n'y a pas de console d'administration de plateforme : c'est un modèle, pas un SaaS.

## Limite assumée du modèle « base partagée »
Une base partagée protège par des règles, pas par une séparation physique. Prévu pour les **~20 premiers clients** ; au-delà, ou pour un client exigeant l'isolation physique, un projet Supabase dédié se branche sans changer le code (`SUPABASE_URL` dans son `wrangler.toml`).
