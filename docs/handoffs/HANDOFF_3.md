> Notes historiques de la construction (versions antérieures, avec facturation) — non à jour.

# HANDOFF_3 — IA-3 : couche IA (Grovo)

## État
**Fait** : tout le périmètre de la mission, **110 tests Vitest verts**, `tsc --noEmit` sans erreur (strict + `noUncheckedIndexedAccess`).
**Non vérifié** (voir `QUESTIONS_OUVERTES.md`) : le PDF source de vérité ne m'a pas été transmis (seulement le prompt 3 et le zip du socle) ; les formats exacts de freellm et de quelques entrées Workers AI sont marqués `// À VÉRIFIER (doc)`.

## Ce que contient ma zone
```
apps/api/src/ai/
  index.ts            createAiService + ré-exports (point d'entrée UNIQUE pour les autres zones)
  shared.ts           seul fichier qui importe les contrats d'IA-1 (@template/shared) → 1 ligne à corriger si le nom diffère
  types.ts            AiEnv (sous-ensemble structurel de Bindings), Provider, ProviderConfig…
  router.ts           rotation pondérée par paliers, timeout, retry + backoff, bascule, JSON strict, cache KV, ai_logs, ai_provider_status
  breaker.ts          circuit breaker (mémoire d'isolat + KV)      cache.ts   cache KV (clé = SHA-256)
  registry.ts         registerProviderKind(...) : ajouter un fournisseur sans toucher au routeur
  providers/          openai-compatible.ts (freellm), workers-ai.ts (texte, secours), mock.ts (tests)
  media.ts            transcribe, describeImage, embed, enhanceImage (Workers AI)
  search.ts           indexCatalogItem, searchSimilarItems(+Detailed)
  guard.ts            validateGrounded, checkOutputSafety, detectInjection
  answer.ts           answerCustomer (prompt cloisonné + validation + repli)   intent.ts   recommend.ts   prompts.ts
  settings.ts         config lue dans app_settings (cache 60 s)   store.ts   accès Supabase isolé derrière une interface
  __tests__/          7 fichiers, 110 tests
supabase/migrations/0200_ai_layer.sql   ai_provider_status, RPC replace_catalog_embeddings, index, seed app_settings.ai_providers
```

## Exports exacts (depuis `apps/api/src/ai/index.ts`)
| Export | Signature / rôle |
|---|---|
| `createAiService(env, opts?)` | `AiServiceEx` (⊂ contrat `AiService`). `opts.waitUntil = ctx.waitUntil.bind(ctx)` recommandé : logs/statut/cache n'allongent pas la réponse |
| `AiUnavailableError` | ré-export du contrat. Levée si tous les fournisseurs échouent / transcription, vision, embeddings, retouche indisponibles |
| `generate` | `GenerateResult` + `logId?`, `cached?` |
| `transcribe(audio, mime)` | vocal > 60 s, vide ou inexploitable → `{ text:'', lowQuality:true }` (pas d'exception) |
| `describeImage`, `embed` (1024 dim, bge-m3), `enhanceImage` | voir « Décisions » |
| `updateLog(logId, {hesitated, confidence, question})` | complète `ai_logs` |
| `answerCustomer(ai, {tone, data, customerMessage, history?, merchantId?, conversationId?})` | `AnswerResult {text, grounded, hesitated, confidence, fallbackReason?, violations, injection}` — **le moteur n'envoie que `text`** |
| `validateGrounded(answer, merchantData)` | `{ok, violations[]}` (types : price, stock, address, hours, promotion, policy, phone, url, unknown_item) |
| `checkOutputSafety`, `detectInjection` | fuite des consignes / demande de code secret ; détection d'injection (`severity: none|medium|high`) |
| `indexCatalogItem(env, itemId, {force?})` | génère `ai_description` + embeddings texte et photos ; saute si inchangé (hash en KV). À appeler à chaque création/modification d'article (IA-4) |
| `searchSimilarItems(env, {merchantId, text?|embedding?, limit?, minScore?})` | `{itemId, score}[]`, **tableau vide = « rien d'assez proche »**. `searchSimilarItemsDetailed` ajoute `nothingClose`, `bestScore` |
| `detectIntent(ai, text, opts?)`, `detectIntentByRules(text)` | intents : `greeting, menu, question, order, appointment, human, stop, other`. Règles d'abord (gratuit) ; STOP jamais décidé par l'IA |
| `recommendItems(ai, {items, need, budgetXaf?, rankedIds?, limit?})` | message prêt à envoyer, prix toujours issus des données |
| `registerProviderKind`, `MockProvider`, `ProviderError` | extension et tests |

Exemple (consommateur de queue, IA-2) :
```ts
const ai = createAiService(env, { waitUntil: ctx.waitUntil.bind(ctx) });
const r = await answerCustomer(ai, { tone: 'amical', data: merchantData, customerMessage: text, merchantId, conversationId });
await send(r.text);                    // jamais autre chose que r.text
if (r.hesitated) offerHandoverToMerchant();
```
`merchantData.allowedNumbers` : le moteur y met les nombres qu'il calcule lui-même (totaux, n° de commande, budget du client, durées). Tout nombre absent des données ET de cette liste est refusé.

## Variables d'environnement / bindings à ajouter (IA-1, `env.ts` + `wrangler.toml`)
| Nom | Type | Usage |
|---|---|---|
| `AI` | binding Workers AI (`[ai] binding = "AI"`) | STT, vision, embeddings, retouche, LLM de secours |
| `CACHE` | KV namespace | cache des réponses, vecteurs, état des circuits, hash d'indexation |
| `FREELLM_BASE_URL` | secret | URL OpenAI-compatible, **https obligatoire** (sinon fournisseur ignoré) |
| `FREELLM_API_KEY` | secret | clé freellm |
`APP_ENV`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` existent déjà. Pour ajouter d'autres fournisseurs OpenAI-compatibles : variables `AI_*`/`FREELLM_*` référencées par `baseUrlEnv`/`apiKeyEnv` dans `app_settings.ai_providers` (noms hors liste figée → à déclarer par IA-1).

## Ce que j'attends des autres zones (non livré par moi)
- **IA-1** : package `@template/shared` (`contracts.ts` exact) exportant `AiUnavailableError` ; `getSupabaseAdmin(env)` dans `auth/index.ts` ; tables `ai_logs` (colonnes du modèle commun, `merchant_id` **nullable**, `id` uuid acceptant une valeur fournie), `app_settings(key unique, value jsonb)`, `catalog_embeddings(item_id, source, content, embedding vector(1024))`, fonction `match_catalog(query_embedding, p_merchant, p_limit) → (item_id, score)` avec **score = similarité (plus grand = plus proche)**, `catalog_items` (`price_xaf, variants, ai_description, category, kind, deleted_at`), `catalog_item_images(item_id, storage_path, position)`. ⚠ Le `0001` du socle est un starter simplifié (prix `price numeric`, pas de ces tables) : sans la migration complète d'IA-1, rien de la recherche ne tourne.
- **IA-2** : passer par `answerCustomer` pour toute réponse libre ; appeler `updateLog` n'est pas nécessaire (déjà fait).
- **IA-4** : appeler `indexCatalogItem` après chaque écriture d'article (idéalement via `ctx.waitUntil`), `enhanceImage` à la demande en conservant l'original.

## Décisions et limites (à lire)
1. **Rotation = tirage pondéré**, pas un round-robin strict : un Worker n'a pas d'état partagé fiable. Même effet statistique, testé. Paliers (`tier`) : freellm (palier 0) puis Workers AI (palier 1, secours sans dépendance externe).
2. **Quotas** : 429 « limite/minute » → bascule immédiate + pause ; message contenant quota/crédit/daily → pause 15 min ; 401/403 → pause 10 min. Les pauses sont en mémoire d'isolat + 1 écriture KV à l'ouverture (pas par requête). `ai_provider_status` est écrit au plus toutes les 5 min (succès) / 20 s (échec) par fournisseur.
3. **Économie** : règles d'intention gratuites ; cache KV (6 h intention/FAQ, 1 h réponses) ; `max_tokens` par tâche (plafond 700) ; reprises d'indexation évitées par hash. **Si le plan Workers/KV est gratuit, KV limite à 1 000 écritures/jour** : désactiver le cache via `app_settings.ai_config.cache.enabled=false` ou passer au plan payant.
4. **Anti-hallucination** : validation *déterministe* (aucun appel IA). Elle est volontairement stricte : une réponse qui cite un prix/horaire/lieu/promo/numéro/lien absent des données est remplacée par « je transmets au commerçant » après 1 nouvelle tentative. Tolérance assumée : les multiples (×2…×20) et sommes d'articles cités d'une même phrase sont acceptés (totaux), donc un prix inventé égal à un tel multiple passe. Les faux positifs possibles (ex. nom de ville dans une phrase de livraison absent des données) vont toujours vers le repli sûr, jamais vers l'invention.
5. **Injection** : message client dans `<message_client>…</message_client>` (balises neutralisées, caractères invisibles retirés, 1000 car. max), jamais dans le prompt système ; injection grave détectée → refus poli sans appel IA ; sortie compromise (testée avec un modèle qui *obéit*) bloquée par validation + contrôle de fuite des consignes + contrôle « code secret ».
5 bis. **Vie privée** : `ai_logs.question` n'est rempli (300 car. max) que si l'IA a hésité, pour suggérer des FAQ.
6. **`enhanceImage`** : aucun modèle Workers AI ne fait un « fond propre » fidèle à coup sûr ; j'utilise FLUX.2 klein en édition. **Risque : le produit peut être modifié.** L'original doit toujours être gardé (colonne séparée) et validé par le commerçant. Désactivable (`enhanceMode:'off'`). Alternative fiable mais limitée (luminosité/contraste/netteté, sans changer le produit) : Cloudflare Images `cf.image` — exige une URL publique et la fonctionnalité activée sur la zone, d'où non retenue par défaut.
7. **Vocaux** : durée lue exactement pour l'Ogg/Opus (format WhatsApp) ; autres formats : limite de taille 3 Mo seulement. Rejet des hallucinations Whisper typiques (« Sous-titrage… », « Merci d'avoir regardé… »), répétitions, autres écritures.
8. Tons : `formel` (vouvoiement soigné), `amical` (vouvoiement chaleureux), `decontracte` (tutoiement léger) — **hypothèse**, à aligner sur le PDF.
9. Le logger d'IA-1 n'est pas importé (chemin inconnu) : `console.warn/error` structurés.

## Lancer les tests
Dans le dépôt fusionné (une fois `@template/shared` présent) : ajouter `vitest` en devDependency de `apps/api`, un `vitest.config.ts` avec l'alias `@template/shared → packages/shared/src/index.ts`, puis :
```
npx vitest run apps/api/src/ai
npm run typecheck        # inclut apps/api/src/ai/** (ajouter "vitest" aux types si besoin)
```
Les tests n'ont besoin d'aucun secret ni réseau (fournisseurs, Supabase et KV simulés dans `__tests__/helpers.ts`).

## Reste à faire / non couvert
- Test réel contre freellm et Workers AI (je n'ai pas pu appeler les services) — c'est le premier test d'intégration à faire.
- Tableau admin des fournisseurs (IA-5) : lit `ai_provider_status` ; statuts `ok | degraded | down | quota_exhausted | disabled`.
