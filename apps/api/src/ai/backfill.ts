import { getSupabaseAdmin } from '../auth/index';
import { AiUnavailableError } from './shared';
import { indexCatalogItem } from './search';
import type { AiEnv } from './types';

export interface BackfillResult { indexed: number; failed: number; remaining: number }

/**
 * Indexe (description automatique + embeddings) les articles qui n'ont encore AUCUN embedding :
 * typiquement ceux ajoutés directement en SQL, qui n'ont pas déclenché l'indexation du tableau de bord.
 * Par petits lots (limite de sous-requêtes d'un Worker) : rappeler jusqu'à remaining = 0.
 */
export async function indexMissingItems(env: AiEnv & Parameters<typeof getSupabaseAdmin>[0], opts: { businessId?: string; limit?: number } = {}): Promise<BackfillResult> {
  const db = getSupabaseAdmin(env);
  const limit = Math.max(1, Math.min(opts.limit ?? 4, 10));
  let items = db.from('catalog_items').select('id').is('deleted_at', null).order('created_at', { ascending: true }).limit(1000);
  if (opts.businessId) items = items.eq('business_id', opts.businessId);
  const { data: rows, error } = await items;
  if (error) throw new Error(`catalog_items.select : ${error.message}`);
  const ids = (rows ?? []).map((r: { id: string }) => r.id);
  if (!ids.length) return { indexed: 0, failed: 0, remaining: 0 };

  const have = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error: e2 } = await db.from('catalog_embeddings').select('item_id').in('item_id', ids.slice(i, i + 200));
    if (e2) throw new Error(`catalog_embeddings.select : ${e2.message}`);
    for (const r of data ?? []) have.add((r as { item_id: string }).item_id);
  }
  const missing = ids.filter((id) => !have.has(id));
  let indexed = 0, failed = 0;
  for (const id of missing.slice(0, limit)) {
    try {
      const res = await indexCatalogItem(env, id);
      if (res.indexed || res.skipped === 'unchanged') indexed++; else failed++;
    } catch (e) {
      failed++;
      if (e instanceof AiUnavailableError) break; // quota / panne IA : on réessaiera au prochain passage
      if (/too many subrequests/i.test(String((e as Error)?.message ?? e))) break; // budget d'appels de l'exécution épuisé : reprise au prochain passage
      console.error(JSON.stringify({ level: 'error', msg: 'backfill.item_failed', item: id, error: e instanceof Error ? e.message : String(e) }));
    }
  }
  return { indexed, failed, remaining: Math.max(0, missing.length - indexed) };
}
