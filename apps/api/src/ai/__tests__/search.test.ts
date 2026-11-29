import { beforeEach, describe, expect, it } from 'vitest';
import { indexCatalogItem, searchSimilarItems, searchSimilarItemsDetailed } from '../search';
import { createAiService, MockProvider } from '../index';
import { freshState, makeEnv, MemStore, noSleep, vec } from './helpers';
import type { CatalogItemRecord } from '../store';

const item = (id: string, name: string, extra: Partial<CatalogItemRecord> = {}): CatalogItemRecord => ({
  id, business_id: 'm1', kind: 'product', name, description: null, ai_description: null, price_xaf: 5000, variants: null,
  stock_quantity: 3, is_available: true, category: null, deleted_at: null, ...extra
});

describe('indexation et recherche sémantique', () => {
  let store: MemStore;
  beforeEach(() => { freshState(); store = new MemStore(); });
  // Modèle d'embedding factice : le « sujet » du texte choisit la dimension allumée.
  const topic = (t: string) => (/robe|wax|pagne/i.test(t) ? [1] : /chaussure|basket/i.test(t) ? [2] : [3]);
  const env = () => makeEnv({ run: async (_m, i) => ({ data: i.text.map((t: string) => vec(topic(t))) }) });
  const deps = (e = env(), desc = 'Article du catalogue.') => ({ store, ai: createAiService(e, { store, providers: [new MockProvider('p', [{ text: desc }])], breaker: freshState(), sleep: noSleep }) });

  it('génère ai_description, indexe texte + photo et remplace les anciens embeddings', async () => {
    store.items.set('i1', item('i1', 'Robe wax', { description: 'Robe en pagne' }));
    store.images.set('i1', [{ id: 'im1', storage_path: 'm1/robe.jpg', position: 0 }]);
    store.files.set('m1/robe.jpg', { data: new Uint8Array([1, 2, 3]).buffer, mime: 'image/jpeg' });
    const e = makeEnv({ run: async (m, i) => (m.includes('bge') ? { data: i.text.map((t: string) => vec(topic(t))) } : { response: '{"garmentOrStyle":"robe wax","colors":["rouge"],"style":"africain","text":"Robe wax rouge"}' }) });
    const res = await indexCatalogItem(e, 'i1', deps(e, 'Belle robe en pagne.'));
    expect(res).toMatchObject({ indexed: true, embeddings: 2 });
    expect(store.embeddings.get('i1')!.map((r) => r.source)).toEqual(['text', 'image']);
    expect(store.descriptions.get('i1')).toBe('Belle robe en pagne.');
    await indexCatalogItem(e, 'i1', { ...deps(e, 'Belle robe en pagne.'), force: true });
    expect(store.embeddings.get('i1')).toHaveLength(2); // remplacés, pas cumulés
  });

  it('n\'invente rien : repli sur une description déterministe si le texte généré contient un prix inventé', async () => {
    store.items.set('i1', item('i1', 'Robe wax', { price_xaf: 5000 }));
    const e = env();
    const ai = createAiService(e, { store, providers: [new MockProvider('p', [{ text: 'Robe wax à seulement 1 500 FCFA !' }])], breaker: freshState(), sleep: noSleep });
    await indexCatalogItem(e, 'i1', { store, ai });
    expect(store.descriptions.get('i1')).toBe('Robe wax');
  });

  it('indexe même si l\'IA texte est indisponible, et saute si rien n\'a changé', async () => {
    store.items.set('i1', item('i1', 'Basket blanche'));
    const e = env();
    const ai = createAiService(e, { store, providers: [], breaker: freshState(), sleep: noSleep });
    expect((await indexCatalogItem(e, 'i1', { store, ai })).indexed).toBe(true);
    expect((await indexCatalogItem(e, 'i1', { store, ai })).skipped).toBe('unchanged');
  });

  it('supprime les embeddings d\'un article supprimé', async () => {
    store.items.set('i1', item('i1', 'Robe', { deleted_at: '2026-01-01' }));
    store.embeddings.set('i1', [{ source: 'text', content: 'x', embedding: vec([1]) }]);
    expect((await indexCatalogItem(env(), 'i1', deps())).skipped).toBe('deleted');
    expect(store.embeddings.get('i1')).toEqual([]);
  });

  it('retrouve l\'article le plus proche, applique le seuil et dédoublonne par article', async () => {
    for (const [id, name] of [['i1', 'Robe wax'], ['i2', 'Basket blanche'], ['i3', 'Pagne rouge']] as const) {
      store.items.set(id, item(id, name));
      await indexCatalogItem(env(), id, { ...deps(), force: true });
    }
    store.items.set('i9', { ...item('i9', 'Autre commerçant'), business_id: 'm2' });
    store.embeddings.set('i9', [{ source: 'text', content: 'x', embedding: vec([1]) }]);

    const res = await searchSimilarItems(env(), { businessId: 'm1', text: 'je cherche une robe pour mariage' }, deps());
    expect(res.map((r) => r.itemId).sort()).toEqual(['i1', 'i3']); // même sujet « robe/pagne »
    expect(res.every((r) => r.score >= 0.5)).toBe(true);
    expect(res.find((r) => r.itemId === 'i9')).toBeUndefined();    // isolation multi-commerçant
  });

  it('renvoie « rien d\'assez proche » (tableau vide) sous le seuil', async () => {
    store.items.set('i2', item('i2', 'Basket blanche'));
    await indexCatalogItem(env(), 'i2', deps());
    const e = makeEnv({ run: async (_m, i) => ({ data: i.text.map(() => vec([2], 0)) }) });
    const q = await searchSimilarItemsDetailed(env(), { businessId: 'm1', embedding: vec([7]), minScore: 0.5 }, deps(e));
    expect(q.nothingClose).toBe(true);
    expect(q.matches).toEqual([]);
    expect(await searchSimilarItems(env(), { businessId: 'm1', embedding: vec([7]) }, deps())).toEqual([]);
  });

  it('rejette un embedding de mauvaise taille et une requête vide', async () => {
    await expect(searchSimilarItems(env(), { businessId: 'm1', embedding: [1, 2] }, deps())).rejects.toThrow(/1024/);
    await expect(searchSimilarItems(env(), { businessId: 'm1' }, deps())).rejects.toThrow();
  });
});
