import { CircuitBreaker } from '../breaker';
import { resetRouterState } from '../router';
import { resetSettingsCache } from '../settings';
import type { AiLogRow, AiStore, CatalogItemRecord, EmbeddingRow, ItemImageRecord, ProviderStatusRow } from '../store';
import type { AiEnv, KvLike } from '../types';

export class MemKv implements KvLike {
  data = new Map<string, string>();
  puts = 0;
  async get(k: string) { return this.data.get(k) ?? null; }
  async put(k: string, v: string) { this.puts++; this.data.set(k, v); }
}

export class MemStore implements AiStore {
  logs: (AiLogRow & { id: string })[] = [];
  statuses: ProviderStatusRow[] = [];
  settings = new Map<string, unknown>();
  items = new Map<string, CatalogItemRecord>();
  images = new Map<string, ItemImageRecord[]>();
  files = new Map<string, { data: ArrayBuffer; mime: string }>();
  embeddings = new Map<string, EmbeddingRow[]>();
  itemOfEmbedding: Record<string, string> = {};
  descriptions = new Map<string, string>();
  async insertLog(row: AiLogRow) { const id = row.id ?? crypto.randomUUID(); this.logs.push({ ...row, id }); return id; }
  async updateLog(id: string, patch: Partial<AiLogRow>) { const l = this.logs.find((x) => x.id === id); if (l) Object.assign(l, patch); }
  async upsertProviderStatus(row: ProviderStatusRow) { this.statuses.push(row); }
  async getSetting(key: string) { return this.settings.get(key) ?? null; }
  async getCatalogItem(id: string) { return this.items.get(id) ?? null; }
  async getItemImages(id: string) { return this.images.get(id) ?? []; }
  async downloadImage(_b: string, path: string) { return this.files.get(path) ?? null; }
  async updateAiDescription(id: string, d: string) { this.descriptions.set(id, d); }
  async countEmbeddings(id: string) { return this.embeddings.get(id)?.length ?? 0; }
  async replaceEmbeddings(id: string, rows: EmbeddingRow[]) { this.embeddings.set(id, rows); }
  async matchCatalog(q: number[], businessId: string, limit: number) {
    const out: { item_id: string; score: number }[] = [];
    for (const [id, rows] of this.embeddings) {
      if (this.items.get(id)?.business_id !== businessId) continue;
      for (const r of rows) out.push({ item_id: id, score: cosine(q, r.embedding) });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}

export function cosine(a: number[], b: number[]): number {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i]! * b[i]!; na += a[i]! ** 2; nb += b[i]! ** 2; }
  return d / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

/** Vecteur de 1024 dimensions « one-hot » : permet des similarités prévisibles. */
export const vec = (hot: number[], noise = 0): number[] => Array.from({ length: 1024 }, (_, i) => (hot.includes(i) ? 1 : noise));

export function makeEnv(over: Partial<AiEnv> & { run?: (model: string, input: any) => Promise<unknown> } = {}): AiEnv & { kv: MemKv } {
  const kv = new MemKv();
  const { run, ...rest } = over;
  return { AI: { run: run ?? (async () => ({ response: 'ok' })) }, CACHE: kv, SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k', kv, ...rest } as AiEnv & { kv: MemKv };
}

export function freshState() {
  resetRouterState();
  resetSettingsCache();
  return new CircuitBreaker();
}

export const noSleep = async () => undefined;
export const sleeps: number[] = [];
export const recordSleep = async (ms: number) => { sleeps.push(ms); };
