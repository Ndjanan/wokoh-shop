import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { fake, M_A, M_B } from '../../business/__tests__/harness';

vi.mock('../../../auth/index', async () => {
  const h = await import('../../business/__tests__/harness');
  return { ...h.authMock, getSupabaseAdmin: () => h.fake, rateLimit: () => async (_c: any, next: any) => next(), byIp: () => () => 'ip' };
});

const item = (business_id: string, over: Record<string, any> = {}) => {
  fake.seed('catalog_items', [{ business_id, kind: 'product', name: 'Robe', price_xaf: 15000, variants: [], stock_quantity: null, is_available: true, is_published: true, category: 'Robes', deleted_at: null, ...over }]);
  return fake.rows('catalog_items').at(-1)!;
};
async function appFor(businessId: string | undefined) {
  const { publicRoutes } = await import('../index');
  const app = new Hono<any>();
  app.route('/public', publicRoutes);
  return (path: string, init?: RequestInit) => app.request(`/public${path}`, init, { BUSINESS_ID: businessId } as any);
}

beforeEach(() => fake.reset());

describe('API publique du site (confinée au BUSINESS_ID du déploiement)', () => {
  it('sans BUSINESS_ID (ou invalide) : 503, aucune donnée servie', async () => {
    item(M_A);
    expect((await (await appFor(undefined))('/catalog')).status).toBe(503);
    expect((await (await appFor('pas-un-uuid'))('/catalog')).status).toBe(503);
  });

  it("ne renvoie QUE les articles publiés de l'entreprise du déploiement", async () => {
    const mine = item(M_A, { name: 'Pagne A' });
    item(M_A, { name: 'Brouillon', is_published: false });
    item(M_A, { name: 'Supprimé', deleted_at: new Date().toISOString() });
    item(M_B, { name: 'Pagne B' });
    const r = await (await appFor(M_A))('/catalog');
    const j: any = await r.json();
    expect(j.data.map((i: any) => i.name)).toEqual(['Pagne A']);
    expect(j.data[0].id).toBe(mine.id);
    expect(JSON.stringify(j)).not.toContain('business_id');
    expect(r.headers.get('cache-control')).toContain('public');
  });

  it("une fiche d'une autre entreprise est introuvable (404), même avec son id", async () => {
    const other = item(M_B, { name: 'Secret B' });
    expect((await (await appFor(M_A))(`/catalog/${other.id}`)).status).toBe(404);
    expect((await (await appFor(M_B))(`/catalog/${other.id}`)).status).toBe(200);
  });

  it('recherche, catégorie, tri et pagination', async () => {
    item(M_A, { name: 'Sac cuir', price_xaf: 30000, category: 'Sacs' });
    item(M_A, { name: 'Sac toile', price_xaf: 10000, category: 'Sacs' });
    item(M_A, { name: 'Robe', price_xaf: 20000, category: 'Robes' });
    const get = await appFor(M_A);
    const sacs: any = await (await get('/catalog?category=Sacs&sort=price_asc')).json();
    expect(sacs.data.map((i: any) => i.name)).toEqual(['Sac toile', 'Sac cuir']);
    const q: any = await (await get('/catalog?q=robe')).json();
    expect(q.data).toHaveLength(1);
    const p: any = await (await get('/catalog?limit=2&page=2')).json();
    expect(p.data).toHaveLength(1);
    expect(p.meta.total).toBe(3);
    expect((await get('/catalog?limit=9999')).status).toBe(400);
  });

  it('disponibilité : stock à 0 = indisponible', async () => {
    item(M_A, { stock_quantity: 0 });
    const j: any = await (await (await appFor(M_A))('/catalog')).json();
    expect(j.data[0].available).toBe(false);
  });

  it("images : servies depuis le bucket privé uniquement pour un article publié de l'entreprise", async () => {
    const it1 = item(M_A); const draft = item(M_A, { is_published: false }); const itB = item(M_B);
    const mk = (biz: string, item_id: string, name: string) => {
      fake.seed('catalog_item_images', [{ business_id: biz, item_id, storage_path: `${biz}/${name}`, position: 0 }]);
      fake.storage.put('catalog-images', `${biz}/${name}`);
      return fake.rows('catalog_item_images').at(-1)!.id as string;
    };
    const ok = mk(M_A, it1.id, 'a.jpg'); const hidden = mk(M_A, draft.id, 'd.jpg'); const foreign = mk(M_B, itB.id, 'b.jpg');
    const get = await appFor(M_A);
    expect((await get(`/images/${ok}`)).status).toBe(200);
    expect((await get(`/images/${hidden}`)).status).toBe(404);
    expect((await get(`/images/${foreign}`)).status).toBe(404);
    const j: any = await (await get('/catalog')).json();
    expect(j.data[0].images).toEqual([`/public/images/${ok}`]);
  });

  it("config publique : pas de champ de paiement ni de propriétaire ; FAQ : seulement les actives", async () => {
    fake.seed('businesses', [{ id: M_A, business_name: 'Maison Kalia', phone: '+237600000000', city: 'Yaoundé', address: 'Bastos', momo_number: '699999999', owner_email: 'secret@x.test', owner_user_id: 'u', deleted_at: null }]);
    fake.seed('faqs', [{ business_id: M_A, question: 'Livrez-vous ?', answer: 'Oui', is_active: true }, { business_id: M_A, question: 'Cachée', answer: 'x', is_active: false }, { business_id: M_B, question: 'Autre', answer: 'y', is_active: true }]);
    const get = await appFor(M_A);
    const cfg = JSON.stringify(await (await get('/config')).json());
    expect(cfg).toContain('Maison Kalia'); expect(cfg).not.toContain('699999999'); expect(cfg).not.toContain('secret@x.test');
    const f: any = await (await get('/faqs')).json();
    expect(f.data.map((x: any) => x.question)).toEqual(['Livrez-vous ?']);
  });

  it('clic WhatsApp : enregistré pour CETTE entreprise ; corps invalide refusé', async () => {
    const get = await appFor(M_A);
    const post = (b: unknown) => get('/events/whatsapp-click', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    expect((await post({ target: 'whatsapp_header' })).status).toBe(204);
    expect(fake.rows('analytics_events')[0]).toMatchObject({ business_id: M_A, event_type: 'whatsapp_click' });
    expect((await post({ target: 'whatsapp_header', business_id: M_B })).status).toBe(400);
    expect((await post({ target: 'x' })).status).toBe(400);
  });
});
