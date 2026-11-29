# Stratégie RLS (Row Level Security)

Toutes les tables du schéma `public` ont la RLS activée (test `isolation.test.ts`). `anon` n'a aucun droit sur les tables.

## Fonctions d'aide (SECURITY DEFINER, `search_path` figé)
`business_ids_with_role(roles text[])`, `my_business_ids()`, `has_business_role(business, roles)`.
Les politiques s'écrivent `business_id in (select unnest(public.business_ids_with_role(array[...])))` (évalué une fois par requête).

## Droits par rôle
| Donnée | owner | admin | manager | support |
|---|:-:|:-:|:-:|:-:|
| Lecture conversations, commandes, catalogue, FAQ, contacts | ✔ | ✔ | ✔ | ✔ |
| Lecture journaux IA, réglages, médias | ✔ | ✔ | ✔ | ✖ |
| Lecture compte WhatsApp | ✔ | ✔ | ✖ | ✖ |
| Écriture catalogue, FAQ, horaires, catégories | ✔ | ✔ | ✔ | ✖ |
| Réglages entreprise/bot | ✔ | ✔ | ✖ | ✖ |
| Membres | tous rôles | manager/support | ✖ | ✖ |
Le dernier *owner* ne peut être ni supprimé ni rétrogradé (trigger).

## Écriture : SELECT / INSERT / UPDATE / DELETE
Chaque table inscriptible a ses 4 politiques bornées par `business_id` ; `WITH CHECK` empêche de « déplacer » une ligne vers une autre entreprise.

## Vues
`products`, `conversation_messages`, `bot_settings`, `product_variants` : `security_invoker = true` → la RLS de l'appelant s'applique.

## Stockage
3 buckets **privés**, préfixe `<business_id>/` imposé par politique ; lecture publique uniquement via `/public/images/:id` (Worker).

## Tests
`tests/db/isolation.test.ts` (80 tests) et `tests/db/business_isolation.test.ts` (19 tests : les 10 obligatoires + rôles, FK composites, facturation, provisionnement), sur un vrai PostgreSQL 16 + pgvector.
