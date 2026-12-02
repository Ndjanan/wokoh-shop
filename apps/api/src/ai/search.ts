import { AiUnavailableError } from './shared';
import { sha256Hex } from './cache';
import { validateGrounded } from './guard';
import { createAiService } from './index';
import { buildCatalogDescriptionPrompt, wrapCustomerContent } from './prompts';
import { loadSettings } from './settings';
import { createSupabaseStore, type AiStore, type CatalogItemRecord } from './store';
import type { AiEnv, AiServiceEx } from './types';
import { EMBEDDING_DIM } from './media';

export interface SearchDeps {
  ai?: AiServiceEx;
  store?: AiStore;
  now?: () => number;
}

const resolve = (env: AiEnv, deps: SearchDeps) => {
  const store = deps.store ?? createSupabaseStore(env);
  const ai = deps.ai ?? createAiService(env, { store });
  return { store, ai };
};

export interface IndexResult { indexed: boolean; skipped?: 'unchanged' | 'deleted'; embeddings: number; aiDescription?: string }

/** Texte déterministe utilisé si l'IA est indisponible : l'indexation ne dépend jamais d'un quota. */
export function fallbackDescription(item: CatalogItemRecord): string {
  const base = (item.description ?? '').replace(/\s+/g, ' ').trim();
  const bits = [item.name, item.category].filter(Boolean).join(' — ');
  return (base ? `${bits}. ${base}` : bits).slice(0, 300);
}

function sourceText(item: CatalogItemRecord): string {
  const variants = (Array.isArray(item.variants) ? item.variants : []).filter((v) => v && Array.isArray(v.options)).map((v) => `${v.name}: ${v.options.join(', ')}`).join('; ');
  return [item.name, item.category, item.description, variants].filter(Boolean).join('. ');
}

/**
 * Génère la description automatique (catalog_items.ai_description) et les embeddings (texte + photos),
 * puis remplace atomiquement les anciens embeddings. À rappeler à chaque modification de l'article.
 */
export async function indexCatalogItem(env: AiEnv, itemId: string, opts: SearchDeps & { force?: boolean } = {}): Promise<IndexResult> {
  const { store, ai } = resolve(env, opts);
  const item = await store.getCatalogItem(itemId);
  if (!item || item.deleted_at) {
    await store.replaceEmbeddings(itemId, []);
    return { indexed: false, skipped: 'deleted', embeddings: 0 };
  }
  const settings = await loadSettings(store, opts.now);
  const images = (await store.getItemImages(itemId)).slice(0, settings.config.maxImagesDescribedPerItem);

  // Rien n'a changé (texte + photos) et des embeddings existent → on économise les quotas.
  const hash = await sha256Hex(JSON.stringify([sourceText(item), images.map((i) => i.storage_path), settings.workers.embed]));
  const hashKey = `ai:idx:${itemId}`;
  if (!opts.force && env.CACHE) {
    try {
      if ((await env.CACHE.get(hashKey)) === hash && (await store.countEmbeddings(itemId)) > 0) {
        return { indexed: false, skipped: 'unchanged', embeddings: 0, aiDescription: item.ai_description ?? undefined };
      }
    } catch { /* KV indisponible : on réindexe */ }
  }

  // 1) description automatique, validée (sinon repli déterministe)
  let aiDescription = fallbackDescription(item);
  try {
    const res = await ai.generate({
      task: 'summarize',
      system: buildCatalogDescriptionPrompt(),
      messages: [{ role: 'user', content: wrapCustomerContent(JSON.stringify({ nom: item.name, categorie: item.category, description: item.description, variantes: item.variants }), 1500) }],
      maxTokens: 160, temperature: 0.2, businessId: item.business_id
    });
    const text = res.text.replace(/\s+/g, ' ').trim();
    const check = validateGrounded(text, { items: [{ name: item.name, priceXaf: item.price_xaf, variants: item.variants, description: item.description, category: item.category }] });
    if (text && check.ok) aiDescription = text.slice(0, 400);
  } catch (e) {
    if (!(e instanceof AiUnavailableError)) throw e;
  }

  // 2) descriptions des photos (cache KV 30 j par chemin)
  const imageTexts: string[] = [];
  for (const img of images) {
    const key = `ai:imgdesc:${await sha256Hex(img.storage_path)}`;
    let text: string | null = null;
    try { text = env.CACHE ? await env.CACHE.get(key) : null; } catch { /* ignore */ }
    if (!text) {
      const file = await store.downloadImage(settings.config.catalogImagesBucket, img.storage_path).catch(() => null);
      if (!file) continue;
      try {
        text = (await ai.describeImage(file.data, file.mime)).text;
        if (text && env.CACHE) await env.CACHE.put(key, text, { expirationTtl: 30 * 86400 }).catch(() => undefined);
      } catch (e) {
        if (e instanceof AiUnavailableError) continue; // une photo non décrite ne bloque pas l'indexation
        throw e;
      }
    }
    if (text) imageTexts.push(text);
  }

  // 3) embeddings (un seul appel groupé)
  const textContent = [item.name, item.category, item.description, aiDescription].filter(Boolean).join('. ');
  const vectors = await ai.embed([textContent, ...imageTexts]); // lève AiUnavailableError : l'appelant réessaiera
  const rows = [
    { source: 'text' as const, content: textContent, embedding: vectors[0]! },
    ...imageTexts.map((t, i) => ({ source: 'image' as const, content: t, embedding: vectors[i + 1]! }))
  ];
  await store.replaceEmbeddings(itemId, rows);
  await store.updateAiDescription(itemId, aiDescription);
  if (env.CACHE) await env.CACHE.put(hashKey, hash, { expirationTtl: 90 * 86400 }).catch(() => undefined);
  return { indexed: true, embeddings: rows.length, aiDescription };
}

export interface SimilarItem { itemId: string; score: number }
export interface SearchOutcome { matches: SimilarItem[]; nothingClose: boolean; bestScore: number | null }

export interface SearchParams { businessId: string; text?: string; embedding?: number[]; limit?: number; minScore?: number }

/** Version détaillée : indique explicitement « rien d'assez proche » et le meilleur score. */
export async function searchSimilarItemsDetailed(env: AiEnv, p: SearchParams, deps: SearchDeps = {}): Promise<SearchOutcome> {
  const { store, ai } = resolve(env, deps);
  if (!p.businessId) throw new Error('businessId obligatoire');
  const settings = await loadSettings(store, deps.now);
  let embedding: number[];
  if (p.embedding) embedding = p.embedding;
  else {
    const text = (p.text ?? '').trim();
    if (!text) throw new Error('searchSimilarItems : `text` ou `embedding` requis');
    embedding = (await ai.embed([text]))[0]!;
  }
  if (embedding.length !== EMBEDDING_DIM) throw new Error(`embedding de ${embedding.length} dimensions (attendu ${EMBEDDING_DIM})`);
  const limit = Math.max(1, Math.min(p.limit ?? 5, 20));
  const raw = await store.matchCatalog(embedding, p.businessId, limit * settings.config.search.candidateMultiplier);
  // Plusieurs embeddings par article (texte + photos) : on garde le meilleur score par article.
  const best = new Map<string, number>();
  for (const r of raw) if (!best.has(r.item_id) || r.score > best.get(r.item_id)!) best.set(r.item_id, r.score);
  const min = p.minScore ?? settings.config.search.minScore;
  const sorted = [...best.entries()].map(([itemId, score]) => ({ itemId, score })).sort((a, b) => b.score - a.score);
  const matches = sorted.filter((m) => m.score >= min).slice(0, limit);
  return { matches, nothingClose: matches.length === 0, bestScore: sorted[0]?.score ?? null };
}

/** Contrat IA-3 : tableau vide = « rien d'assez proche ». */
export async function searchSimilarItems(env: AiEnv, p: SearchParams, deps: SearchDeps = {}): Promise<SimilarItem[]> {
  return (await searchSimilarItemsDetailed(env, p, deps)).matches;
}
