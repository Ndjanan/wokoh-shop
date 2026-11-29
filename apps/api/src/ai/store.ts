import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '../auth/index';
import type { AiEnv } from './types';

export interface AiLogRow {
  /** Généré côté Worker (crypto.randomUUID) pour pouvoir compléter la ligne plus tard sans attendre l'insertion. */
  id?: string;
  business_id: string | null;
  conversation_id: string | null;
  provider: string;
  model: string;
  task: string;
  latency_ms: number;
  success: boolean;
  error: string | null;
  hesitated?: boolean;
  confidence?: number | null;
  question?: string | null;
}

/** Les champs absents ne sont pas écrasés (upsert partiel) : on garde par ex. la dernière erreur après un succès. */
export interface ProviderStatusRow {
  provider: string;
  model: string;
  status: 'ok' | 'degraded' | 'down' | 'quota_exhausted' | 'disabled';
  quota_remaining?: number | null;
  quota_reset_at?: string | null;
  last_error?: string | null;
  last_success_at?: string | null;
}

export interface CatalogItemRecord {
  id: string;
  business_id: string;
  kind: 'product' | 'service';
  name: string;
  description: string | null;
  ai_description: string | null;
  price_xaf: number | null;
  variants: { name: string; options: string[] }[] | null;
  stock_quantity: number | null;
  is_available: boolean;
  category: string | null;
  deleted_at: string | null;
}

export interface ItemImageRecord { id: string; storage_path: string; position: number }
export interface EmbeddingRow { source: 'text' | 'image'; content: string; embedding: number[] }

/** Accès base de données de la couche IA. Isolé derrière une interface pour les tests et pour limiter le couplage. */
export interface AiStore {
  insertLog(row: AiLogRow): Promise<string | null>;
  updateLog(id: string, patch: Partial<Pick<AiLogRow, 'hesitated' | 'confidence' | 'question'>>): Promise<void>;
  upsertProviderStatus(row: ProviderStatusRow): Promise<void>;
  getSetting(key: string): Promise<unknown | null>;

  getCatalogItem(itemId: string): Promise<CatalogItemRecord | null>;
  getItemImages(itemId: string): Promise<ItemImageRecord[]>;
  downloadImage(bucket: string, path: string): Promise<{ data: ArrayBuffer; mime: string } | null>;
  updateAiDescription(itemId: string, description: string): Promise<void>;
  countEmbeddings(itemId: string): Promise<number>;
  replaceEmbeddings(itemId: string, rows: EmbeddingRow[]): Promise<void>;
  matchCatalog(embedding: number[], businessId: string, limit: number): Promise<{ item_id: string; score: number }[]>;
}

const fail = (op: string, error: { message: string } | null): never => {
  throw new Error(`${op} : ${error?.message ?? 'erreur inconnue'}`);
};

export function createSupabaseStore(env: AiEnv): AiStore {
  // getSupabaseAdmin(env) est fourni par IA-1 (auth/index.ts) ; `env` est un sous-ensemble de ses Bindings.
  const db = (): SupabaseClient => getSupabaseAdmin(env as unknown as Parameters<typeof getSupabaseAdmin>[0]);

  return {
    async insertLog(row) {
      const { data, error } = await db().from('ai_logs').insert(row).select('id').single();
      if (error) fail('ai_logs.insert', error);
      return (data as { id: string } | null)?.id ?? row.id ?? null;
    },
    async updateLog(id, patch) {
      const { error } = await db().from('ai_logs').update(patch).eq('id', id);
      if (error) fail('ai_logs.update', error);
    },
    async upsertProviderStatus(row) {
      const { error } = await db()
        .from('ai_provider_status')
        .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: 'provider,model' });
      if (error) fail('ai_provider_status.upsert', error);
    },
    async getSetting(key) {
      const { data, error } = await db().from('app_settings').select('value').eq('key', key).maybeSingle();
      if (error) fail('app_settings.select', error);
      return (data as { value: unknown } | null)?.value ?? null;
    },

    async getCatalogItem(itemId) {
      const { data, error } = await db()
        .from('catalog_items')
        .select('id,business_id,kind,name,description,ai_description,price_xaf,variants,stock_quantity,is_available,category,deleted_at')
        .eq('id', itemId)
        .maybeSingle();
      if (error) fail('catalog_items.select', error);
      return (data as CatalogItemRecord | null) ?? null;
    },
    async getItemImages(itemId) {
      const { data, error } = await db()
        .from('catalog_item_images')
        .select('id,storage_path,position')
        .eq('item_id', itemId)
        .order('position', { ascending: true });
      if (error) fail('catalog_item_images.select', error);
      return (data as ItemImageRecord[] | null) ?? [];
    },
    async downloadImage(bucket, path) {
      const { data, error } = await db().storage.from(bucket).download(path);
      if (error || !data) return null;
      return { data: await data.arrayBuffer(), mime: data.type || 'image/jpeg' };
    },
    async updateAiDescription(itemId, description) {
      const { error } = await db().from('catalog_items').update({ ai_description: description }).eq('id', itemId);
      if (error) fail('catalog_items.update', error);
    },
    async countEmbeddings(itemId) {
      const { count, error } = await db().from('catalog_embeddings').select('id', { count: 'exact', head: true }).eq('item_id', itemId);
      if (error) fail('catalog_embeddings.count', error);
      return count ?? 0;
    },
    async replaceEmbeddings(itemId, rows) {
      // Fonction SQL (migration 0200) : suppression + insertion dans UNE transaction.
      const { error } = await db().rpc('replace_catalog_embeddings', {
        p_item: itemId,
        p_rows: rows.map((r) => ({ source: r.source, content: r.content, embedding: `[${r.embedding.join(',')}]` }))
      });
      if (error) fail('replace_catalog_embeddings', error);
    },
    async matchCatalog(embedding, businessId, limit) {
      // Signature figée par IA-1 : match_catalog(query_embedding vector(1024), p_business uuid, p_limit int) → (item_id, score)
      const { data, error } = await db().rpc('match_catalog', {
        query_embedding: `[${embedding.join(',')}]`,
        p_business: businessId,
        p_limit: limit
      });
      if (error) fail('match_catalog', error);
      return ((data as { item_id: string; score: number }[] | null) ?? []).map((r) => ({ item_id: r.item_id, score: Number(r.score) }));
    }
  };
}
