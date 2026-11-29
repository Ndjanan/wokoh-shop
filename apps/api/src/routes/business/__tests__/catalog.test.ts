import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUnavailableError } from '../../../../../../packages/shared/src/contracts';
import { adaptersMock, ai, buildApp, call, fake, M_A, M_B, seedTwoBusinesses } from './harness';

vi.mock('../../../auth/index', async () => (await import('./harness')).authMock);
vi.mock('../adapters', async () => (await import('./harness')).adaptersMock);

let app: Awaited<ReturnType<typeof buildApp>>;
beforeEach(async () => { seedTwoBusinesses(); app = await buildApp(); });

const seedItem = (business_id: string, extra: Record<string, any> = {}) => {
  fake.seed('catalog_items', [{ business_id, kind: 'product', name: 'Robe', price_xaf: 15000, variants: [], stock_quantity: null, is_available: true, deleted_at: null, ...extra }]);
  return fake.rows('catalog_items').at(-1)!;
};

describe('catalogue — création', () => {
  it('crée un article avec le business_id du JWT et lance la description/embedding (IA-3)', async () => {
    const r = await call(app, 'POST', '/catalog', 'tok-a', { name: 'Robe wax', price_xaf: 15000, variants: [{ name: 'Taille', options: ['S', 'M'] }] });
    expect(r.status).toBe(201);
    const row = fake.rows('catalog_items')[0];
    expect(row.business_id).toBe(M_A);
    expect(adaptersMock.reindexItem).toHaveBeenCalledWith(expect.anything(), row.id);
    expect(r.json.data.variants).toEqual([{ name: 'Taille', options: ['S', 'M'] }]);
  });

  it('refuse un business_id fourni par le navigateur (champ inconnu)', async () => {
    const r = await call(app, 'POST', '/catalog', 'tok-a', { name: 'Robe', price_xaf: 1000, business_id: M_B });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe('donnees_invalides');
    expect(fake.rows('catalog_items')).toHaveLength(0);
  });

  it.each([[{ price_xaf: 1500.5 }], [{ price_xaf: -1 }], [{ name: '   ' }], [{ stock_quantity: -3 }]])('refuse des données invalides %j', async (bad) => {
    const r = await call(app, 'POST', '/catalog', 'tok-a', { name: 'Robe', price_xaf: 1000, ...bad });
    expect(r.status).toBe(422);
    expect(r.json.error.message).toMatch(/invalides/);
  });

  it('crée un service avec sa durée ; 30 min par défaut ; pas de stock', async () => {
    const r1 = await call(app, 'POST', '/catalog', 'tok-a', { kind: 'service', name: 'Tresses', price_xaf: 5000, stock_quantity: 4, service: { duration_minutes: 90, buffer_minutes: 10 } });
    expect(r1.status).toBe(201);
    expect(r1.json.data.stock_quantity).toBeNull();
    expect(r1.json.data.service).toMatchObject({ duration_minutes: 90, buffer_minutes: 10, is_active: true });
    const r2 = await call(app, 'POST', '/catalog', 'tok-a', { kind: 'service', name: 'Coupe', price_xaf: 2000 });
    expect(r2.json.data.service.duration_minutes).toBe(30);
    expect(fake.rows('services').every((s) => s.business_id === M_A)).toBe(true);
  });

  it("refuse une durée sur un produit", async () => {
    const r = await call(app, 'POST', '/catalog', 'tok-a', { name: 'Robe', price_xaf: 1000, service: { duration_minutes: 30 } });
    expect(r.status).toBe(422);
  });
});

describe('catalogue — lecture, isolation, suppression', () => {
  it('ne liste que les articles du commerçant, sans les supprimés, avec recherche et pagination', async () => {
    seedItem(M_A, { name: 'Robe rouge' }); seedItem(M_A, { name: 'Sac' }); seedItem(M_A, { name: 'Vieux', deleted_at: '2026-01-01T00:00:00Z' }); seedItem(M_B, { name: 'Robe de B' });
    const all = await call(app, 'GET', '/catalog', 'tok-a');
    expect(all.json.data.map((i: any) => i.name).sort()).toEqual(['Robe rouge', 'Sac']);
    const q = await call(app, 'GET', '/catalog?q=robe', 'tok-a');
    expect(q.json.data.map((i: any) => i.name)).toEqual(['Robe rouge']);
    const p = await call(app, 'GET', '/catalog?limit=1', 'tok-a');
    expect(p.json.data).toHaveLength(1);
    expect(p.json.meta).toMatchObject({ page: 1, limit: 1, has_more: true });
  });

  it("un commerçant ne peut ni lire, ni modifier, ni supprimer l'article d'un autre (404)", async () => {
    const itemB = seedItem(M_B, { name: 'Secret B' });
    expect((await call(app, 'GET', `/catalog/${itemB.id}`, 'tok-a')).status).toBe(404);
    expect((await call(app, 'PATCH', `/catalog/${itemB.id}`, 'tok-a', { name: 'Piraté' })).status).toBe(404);
    expect((await call(app, 'DELETE', `/catalog/${itemB.id}`, 'tok-a')).status).toBe(404);
    expect((await call(app, 'POST', `/catalog/${itemB.id}/images/upload-url`, 'tok-a', { content_type: 'image/png' })).status).toBe(404);
    expect(fake.rows('catalog_items')[0]).toMatchObject({ name: 'Secret B', deleted_at: null });
  });

  it("un identifiant mal formé est « introuvable » (404), pas une erreur serveur", async () => {
    expect((await call(app, 'GET', '/catalog/pas-un-uuid', 'tok-a')).status).toBe(404);
  });

  it('suppression douce : disparaît de la liste, la ligne reste en base', async () => {
    const item = seedItem(M_A);
    const r = await call(app, 'DELETE', `/catalog/${item.id}`, 'tok-a');
    expect(r.status).toBe(200);
    expect(fake.rows('catalog_items')[0].deleted_at).toBeTruthy();
    expect((await call(app, 'GET', `/catalog/${item.id}`, 'tok-a')).status).toBe(404);
    expect((await call(app, 'GET', '/catalog', 'tok-a')).json.data).toHaveLength(0);
  });

  it('modifier le stock seul ne relance pas la description IA ; modifier le nom oui', async () => {
    const item = seedItem(M_A);
    await call(app, 'PATCH', `/catalog/${item.id}`, 'tok-a', { stock_quantity: 3, is_available: false });
    expect(adaptersMock.reindexItem).not.toHaveBeenCalled();
    const r = await call(app, 'PATCH', `/catalog/${item.id}`, 'tok-a', { name: 'Robe bleue' });
    expect(r.json.data.name).toBe('Robe bleue');
    expect(adaptersMock.reindexItem).toHaveBeenCalledTimes(1);
  });
});

describe('catalogue — photos', () => {
  it("le chemin d'envoi est rangé sous <commerçant>/<article>/", async () => {
    const item = seedItem(M_A);
    const r = await call(app, 'POST', `/catalog/${item.id}/images/upload-url`, 'tok-a', { content_type: 'image/jpeg' });
    expect(r.status).toBe(200);
    expect(r.json.data.path.startsWith(`${M_A}/${item.id}/`)).toBe(true);
    expect(r.json.data.token).toBe('tok');
    expect((await call(app, 'POST', `/catalog/${item.id}/images/upload-url`, 'tok-a', { content_type: 'application/pdf' })).status).toBe(422);
  });

  it("enregistre une photo réellement envoyée, refuse celle d'un autre commerçant ou absente", async () => {
    const item = seedItem(M_A);
    const own = `${M_A}/${item.id}/abc.jpg`;
    fake.storage.put('catalog-images', own);
    expect((await call(app, 'POST', `/catalog/${item.id}/images`, 'tok-a', { storage_path: own })).status).toBe(201);
    expect(fake.rows('catalog_item_images')[0]).toMatchObject({ business_id: M_A, item_id: item.id, position: 0 });
    const foreign = `${M_B}/${item.id}/evil.jpg`;
    fake.storage.put('catalog-images', foreign);
    expect((await call(app, 'POST', `/catalog/${item.id}/images`, 'tok-a', { storage_path: foreign })).status).toBe(422);
    expect((await call(app, 'POST', `/catalog/${item.id}/images`, 'tok-a', { storage_path: `${M_A}/${item.id}/../x.jpg` })).status).toBe(422);
    expect((await call(app, 'POST', `/catalog/${item.id}/images`, 'tok-a', { storage_path: `${M_A}/${item.id}/jamais-envoyee.jpg` })).status).toBe(422);
  });

  it('limite à 8 photos par article', async () => {
    const item = seedItem(M_A);
    for (let i = 0; i < 8; i++) fake.seed('catalog_item_images', [{ business_id: M_A, item_id: item.id, storage_path: `${M_A}/${item.id}/${i}.jpg`, position: i }]);
    const r = await call(app, 'POST', `/catalog/${item.id}/images/upload-url`, 'tok-a', { content_type: 'image/png' });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('trop_de_photos');
  });

  it("« Améliorer l'image » : appelle l'IA, range la version améliorée à côté de l'originale", async () => {
    const item = seedItem(M_A);
    const path = `${M_A}/${item.id}/o.jpg`;
    fake.storage.put('catalog-images', path);
    fake.seed('catalog_item_images', [{ business_id: M_A, item_id: item.id, storage_path: path, position: 0 }]);
    const imageId = fake.rows('catalog_item_images')[0].id;
    ai.enhanceImage.mockResolvedValueOnce({ data: new Uint8Array([9, 9]).buffer, mime: 'image/png' });
    const r = await call(app, 'POST', `/catalog/${item.id}/images/${imageId}/enhance`, 'tok-a');
    expect(r.status).toBe(200);
    expect(ai.enhanceImage).toHaveBeenCalledWith(expect.any(ArrayBuffer), 'image/jpeg');
    const stored = fake.rows('catalog_item_images')[0].enhanced_storage_path as string;
    expect(stored.startsWith(`${M_A}/${item.id}/enhanced-`)).toBe(true);
    expect(stored.endsWith('.png')).toBe(true);
    expect(r.json.data.enhanced_url).toContain(stored);
  });

  it("amélioration indisponible : message clair (503), la photo d'origine est intacte", async () => {
    const item = seedItem(M_A);
    const path = `${M_A}/${item.id}/o.jpg`;
    fake.storage.put('catalog-images', path);
    fake.seed('catalog_item_images', [{ business_id: M_A, item_id: item.id, storage_path: path, position: 0 }]);
    ai.enhanceImage.mockRejectedValueOnce(new AiUnavailableError('tous les fournisseurs ont échoué'));
    const r = await call(app, 'POST', `/catalog/${item.id}/images/${fake.rows('catalog_item_images')[0].id}/enhance`, 'tok-a');
    expect(r.status).toBe(503);
    expect(r.json.error.code).toBe('ia_indisponible');
    expect(fake.rows('catalog_item_images')[0].enhanced_storage_path).toBeUndefined();
  });

  it("supprime une photo ; celle d'un autre commerçant reste inaccessible", async () => {
    const a = seedItem(M_A); const b = seedItem(M_B);
    fake.seed('catalog_item_images', [
      { business_id: M_A, item_id: a.id, storage_path: `${M_A}/${a.id}/1.jpg`, position: 0 },
      { business_id: M_B, item_id: b.id, storage_path: `${M_B}/${b.id}/1.jpg`, position: 0 }
    ]);
    const [imgA, imgB] = fake.rows('catalog_item_images');
    expect((await call(app, 'DELETE', `/catalog/${b.id}/images/${imgB.id}`, 'tok-a')).status).toBe(404);
    expect((await call(app, 'DELETE', `/catalog/${a.id}/images/${imgB.id}`, 'tok-a')).status).toBe(404); // bon article, mauvaise photo
    expect((await call(app, 'DELETE', `/catalog/${a.id}/images/${imgA.id}`, 'tok-a')).status).toBe(200);
    expect(fake.rows('catalog_item_images')).toHaveLength(1);
  });
});
