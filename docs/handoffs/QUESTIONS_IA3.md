> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# QUESTIONS_OUVERTES — IA-3

## Documents manquants
1. **Le PDF `Prompt_complet_Bot_WhatsApp_pour_commerces.pdf` ne m'a pas été transmis** (uniquement `PROMPT_3_Couche_IA.md` et `le-projet.zip`). Je n'ai donc pas pu relire mot pour mot la section 6 (anti-hallucination), les tons, ni les seuils chiffrés éventuels. Merci de le fournir ou de confirmer : noms des tons, seuil de similarité souhaité, texte exact du repli « je transmets au commerçant ».

## Points de doc non vérifiés (marqués `// À VÉRIFIER (doc)`)
2. **freellm** : « freellm » désigne plusieurs projets. Lequel utilisez-vous (URL de la doc) ? À confirmer : alias de modèle (`auto` ?), support de `response_format: json_object`, en-têtes de quota (`x-ratelimit-*`, `Retry-After`). Compte/clé : où se trouve `FREELLM_BASE_URL` / `FREELLM_API_KEY` (tableau de bord de votre instance).
3. **Workers AI — whisper-large-v3-turbo** : champ `audio` accepté (j'envoie du base64) et champs optionnels (`vad_filter`, `initial_prompt`…).
4. **Workers AI — vision** (`mistral-small-3.1-24b-instruct`, repli `llama-4-scout`) : format du contenu image dans `messages` (j'utilise `image_url` data-URL).
5. **Workers AI — bge-m3** : forme exacte de la sortie (`data: number[][]` attendu) et dimension 1024 (vérifiée au runtime ; sinon erreur `EMBEDDING_DIM_MISMATCH` → migration 0201 à écrire).
6. **Workers AI — flux-2-klein-4b** : champs multipart (`prompt`, `input_image_0`) et sortie `{image: base64}`.

## Dépendances sur IA-1 / schéma
7. Nom du package partagé (`@template/shared` ?) et fichier d'export de `AiUnavailableError`.
8. Bucket Supabase Storage des photos d'articles (défaut `catalog-images`, surchargeable : `app_settings.ai_config.catalogImagesBucket`).
9. `catalog_embeddings` a-t-elle une colonne `merchant_id` ? (la RPC gère les deux cas.)
10. `match_catalog.score` : similarité cosinus (plus grand = mieux) ou distance ? Mon seuil par défaut 0.5 suppose une similarité ; à calibrer sur de vrais articles.
11. `opening_hours.weekday` : 0 = dimanche ? (hypothèse retenue.)
12. `ai_logs.merchant_id` nullable (appels sans commerçant : transcription, vision, retouche) et `ai_logs.id` accepte un uuid fourni ; `public.is_admin()` existe-t-elle (policy de lecture de `ai_provider_status`) ?
13. Plan Cloudflare : KV gratuit = 1 000 écritures/jour (cache à désactiver ou plan payant) ; quota quotidien de « neurons » Workers AI (10 000 gratuits) à surveiller pour les vocaux/photos.

## Clés / comptes dont j'ai besoin
- Compte Cloudflare avec Workers AI activé (binding `AI`) et un namespace KV `CACHE`.
- Instance freellm + clé API (voir point 2).
