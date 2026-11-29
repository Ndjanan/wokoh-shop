import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adaptersMock, buildApp, call, fake, M_A, M_B, seedTwoBusinesses, U_NEW } from './harness';

vi.mock('../../../auth/index', async () => (await import('./harness')).authMock);
vi.mock('../adapters', async () => (await import('./harness')).adaptersMock);

let app: Awaited<ReturnType<typeof buildApp>>;
beforeEach(async () => { seedTwoBusinesses(); app = await buildApp(); });

describe('Authentification (401 / 403)', () => {
  const routes: [string, string][] = [['GET', '/me'], ['GET', '/summary'], ['GET', '/catalog'], ['GET', '/orders'], ['GET', '/faqs'], ['GET', '/conversations'], ['GET', '/settings'], ['GET', '/appointments'], ['PATCH', '/bot/enabled']];
  it.each(routes)('%s %s sans jeton → 401 avec message français', async (method, path) => {
    const r = await call(app, method, path);
    expect(r.status).toBe(401);
    expect(r.json.error).toEqual({ code: 'non_authentifie', message: expect.stringMatching(/Connexion/) });
  });
  it('jeton inconnu → 401', async () => { expect((await call(app, 'GET', '/catalog', 'tok-pirate')).status).toBe(401); });
  it("compte sans commerce → 403 sur les routes commerçant, mais /me et /register restent accessibles", async () => {
    for (const p of ['/summary', '/catalog', '/orders', '/settings']) expect((await call(app, 'GET', p, 'tok-new')).status).toBe(403);
    expect((await call(app, 'GET', '/me', 'tok-new')).status).toBe(200);
  });
});

describe('/me et parcours de démarrage', () => {
  it('nouveau compte : pas de commerce, parcours non commencé', async () => {
    const r = await call(app, 'GET', '/me', 'tok-new');
    expect(r.json.data).toMatchObject({ business: null, is_staff: false, onboarding: { done: false, completed: 0, total: 6 } });
  });

  it("/register crée commerce + assistant (brouillon, désactivé), est idempotent et n'accepte aucun business_id", async () => {
    const bad = await call(app, 'POST', '/register', 'tok-new', { business_name: 'Chez Awa', owner_user_id: M_B });
    expect(bad.status).toBe(422);
    const r = await call(app, 'POST', '/register', 'tok-new', { business_name: 'Chez Awa', city: 'Yaoundé', phone: '677 12 34 56' });
    expect(r.status).toBe(201);
    expect(fake.rows('businesses').find((m) => m.owner_user_id === U_NEW)).toMatchObject({ business_name: 'Chez Awa', phone: '+237677123456' });
    const bot = fake.rows('bots').find((b) => b.name === 'Chez Awa')!;
    expect(bot).toMatchObject({ status: 'draft', is_enabled: false });
    expect(bot.welcome_message).toContain('Chez Awa');
    const again = await call(app, 'POST', '/register', 'tok-new', { business_name: 'Autre nom' });
    expect(again.status).toBe(200);
    expect(again.json.data.created).toBe(false);
    expect(fake.rows('businesses').filter((m) => m.owner_user_id === U_NEW)).toHaveLength(1);
    const me = await call(app, 'GET', '/me', 'tok-new');
    expect(me.json.data.onboarding.steps).toEqual({ business: true, payment: false, product: false, faq: false, whatsapp: false, activated: false });
  });

  it('la progression suit les vraies données (paiement, produit, FAQ, WhatsApp, bot actif)', async () => {
    const me1 = await call(app, 'GET', '/me', 'tok-a');
    expect(me1.json.data.onboarding.steps).toEqual({ business: true, payment: true, product: false, faq: false, whatsapp: true, activated: false });
    await call(app, 'POST', '/catalog', 'tok-a', { name: 'Robe', price_xaf: 1000 });
    await call(app, 'POST', '/faqs', 'tok-a', { question: 'Vous livrez ?', answer: 'Oui' });
    await call(app, 'PATCH', '/bot/enabled', 'tok-a', { enabled: true });
    const me2 = await call(app, 'GET', '/me', 'tok-a');
    expect(me2.json.data.onboarding).toMatchObject({ completed: 6, done: true });
    // le commerçant B n'a rien de tout ça
    expect((await call(app, 'GET', '/me', 'tok-b')).json.data.onboarding.steps).toMatchObject({ product: false, faq: false, whatsapp: false, activated: false });
  });

  it('expose le rôle pour afficher (ou non) l’espace admin', async () => {
    fake.rows('profiles').find((p) => p.id === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')!.role = 'support';
    expect((await call(app, 'GET', '/me', 'tok-a')).json.data).toMatchObject({ role: 'support', is_staff: true });
    expect((await call(app, 'GET', '/me', 'tok-b')).json.data).toMatchObject({ role: 'member', is_staff: false });
  });
});

describe('Paramètres du bot', () => {
  it("modifie le commerce et l'assistant ; normalise les numéros au format +237", async () => {
    const r = await call(app, 'PATCH', '/settings', 'tok-a', {
      business: { business_name: 'Boutique Élégance', tone: 'decontracte', momo_number: '6 55 12 34 56', payment_link: 'https://pay.example/awa', payment_instructions: 'Envoyez puis écrivez « payé ».', levels_enabled: { faq: true, catalog: true, ai: false } },
      bot: { welcome_message: 'Salut !' }
    });
    expect(r.status).toBe(200);
    expect(fake.rows('businesses')[0]).toMatchObject({ business_name: 'Boutique Élégance', tone: 'decontracte', momo_number: '+237655123456', levels_enabled: { faq: true, catalog: true, ai: false } });
    expect(fake.rows('bots')[0].welcome_message).toBe('Salut !');
    expect(fake.rows('businesses')[1].business_name).toBe('Boutique B'); // l'autre commerce n'a pas bougé
    expect(fake.rows('bots')[1].welcome_message).toBeUndefined();
  });

  it('refuse les champs sensibles ou inconnus (business_id, owner_user_id, status du bot…)', async () => {
    for (const business of [{ business_id: M_B }, { id: M_B }, { owner_user_id: 'x' }, { deleted_at: null }]) {
      expect((await call(app, 'PATCH', '/settings', 'tok-a', { business })).status).toBe(422);
    }
    expect((await call(app, 'PATCH', '/settings', 'tok-a', { bot: { is_enabled: true, status: 'active' } })).status).toBe(422);
    expect((await call(app, 'PATCH', '/settings', 'tok-a', { business_id: M_B, business: { business_name: 'Ok' } })).status).toBe(422);
    expect((await call(app, 'PATCH', '/settings', 'tok-a', {})).status).toBe(422);
    expect(fake.rows('businesses')[0].business_name).toBe('Boutique A');
    expect(fake.rows('bots')[0].is_enabled).toBe(false);
  });

  it.each([
    [{ momo_number: '12345' }], [{ payment_link: 'http://pas-securise.example' }], [{ payment_link: 'pas un lien' }], [{ tone: 'agressif' }],
    [{ levels_enabled: { faq: true } }], [{ business_name: 'A' }], [{ payment_instructions: 'x'.repeat(501) }]
  ])('refuse %j', async (business) => { expect((await call(app, 'PATCH', '/settings', 'tok-a', { business })).status).toBe(422); });

  it('un champ vide efface la valeur (null) au lieu d’enregistrer une chaîne vide', async () => {
    await call(app, 'PATCH', '/settings', 'tok-a', { business: { momo_number: '' } });
    expect(fake.rows('businesses')[0].momo_number).toBeNull();
  });

  it('lecture : chacun ne voit que son commerce', async () => {
    expect((await call(app, 'GET', '/settings', 'tok-a')).json.data.business.business_name).toBe('Boutique A');
    expect((await call(app, 'GET', '/settings', 'tok-b')).json.data.business.business_name).toBe('Boutique B');
  });
});

describe('Interrupteur du bot', () => {
  it("refuse d'activer sans WhatsApp connecté", async () => {
    const r = await call(app, 'PATCH', '/bot/enabled', 'tok-b', { enabled: true });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('whatsapp_non_connecte');
    expect(fake.rows('bots')[1].is_enabled).toBe(false);
  });

  it('active quand tout est en règle, puis met en pause (raison : commerçant) et peut réactiver', async () => {
    expect((await call(app, 'PATCH', '/bot/enabled', 'tok-a', { enabled: true })).json.data).toMatchObject({ is_enabled: true, status: 'active' });
    expect(adaptersMock.botAccess).toHaveBeenCalledWith(expect.anything(), 'bot-a');
    expect((await call(app, 'PATCH', '/bot/enabled', 'tok-a', { enabled: false })).json.data).toMatchObject({ is_enabled: false, status: 'paused', paused_reason: 'business' });
    expect((await call(app, 'PATCH', '/bot/enabled', 'tok-a', { enabled: true })).json.data).toMatchObject({ is_enabled: true, status: 'active', paused_reason: null });
  });

  it("bot en pause côté serveur : refus avec message clair et retour à l'état précédent", async () => {
    adaptersMock.botAccess.mockResolvedValueOnce({ allowed: false, reason: 'paused' } as any);
    const r = await call(app, 'PATCH', '/bot/enabled', 'tok-a', { enabled: true });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatchObject({ code: 'acces_paused', message: expect.stringMatching(/pause/) });
    expect(fake.rows('bots')[0]).toMatchObject({ is_enabled: false, status: 'pending_connection' });
  });

  it("un bot suspendu côté serveur ne peut pas être réactivé par le commerçant", async () => {
    Object.assign(fake.rows('bots')[0], { status: 'paused', paused_reason: 'abuse' });
    const r = await call(app, 'PATCH', '/bot/enabled', 'tok-a', { enabled: true });
    expect(r.json.error.code).toBe('bot_suspendu');
    expect(fake.rows('bots')[0].is_enabled).toBe(false);
  });

  it("n'agit que sur le bot du commerçant du JWT", async () => {
    await call(app, 'PATCH', '/bot/enabled', 'tok-a', { enabled: true });
    expect(fake.rows('bots')[1]).toMatchObject({ is_enabled: false, status: 'pending_connection' });
  });
});

describe('Connexion WhatsApp', () => {
  it("lance la connexion et lit le statut avec le business_id du JWT", async () => {
    expect((await call(app, 'POST', '/whatsapp/connect', 'tok-a', { business_id: M_B })).json.data.url).toBe('https://connect.example/start');
    expect(adaptersMock.beginWhatsappConnection).toHaveBeenCalledWith(expect.anything(), { businessId: M_A });
    expect((await call(app, 'GET', '/whatsapp/status', 'tok-a')).json.data).toEqual({ connected: true, status: 'connected', phone_number: '+237677000000' });
    expect(adaptersMock.whatsappStatus).toHaveBeenCalledWith(expect.anything(), { businessId: M_A });
  });
  it('panne du fournisseur : message clair, sans détail technique', async () => {
    adaptersMock.beginWhatsappConnection.mockRejectedValueOnce(new Error('Zernio 503 secret-detail'));
    const r = await call(app, 'POST', '/whatsapp/connect', 'tok-a');
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.json)).not.toMatch(/Zernio|secret/);
  });
});

describe('Résumé de l’accueil', () => {
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const ahead = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

  it('renvoie des chiffres réels, propres au commerçant', async () => {
    fake.seed('contacts', [{ business_id: M_A, whatsapp_id: '+237677111111', display_name: 'Awa' }]);
    const awa = fake.rows('contacts')[0];
    fake.seed('conversations', [
      { business_id: M_A, bot_id: 'bot-a', contact_id: awa.id, status: 'human_handover', last_message_at: new Date().toISOString() },
      { business_id: M_A, bot_id: 'bot-a', contact_id: awa.id, status: 'open', last_message_at: ago(72) },
      { business_id: M_B, bot_id: 'bot-b', contact_id: awa.id, status: 'human_handover', last_message_at: new Date().toISOString() }
    ]);
    fake.seed('orders', [
      { business_id: M_A, status: 'awaiting_payment', order_number: 'C1', total_xaf: 1000, deleted_at: null }, { business_id: M_A, status: 'preparing', order_number: 'C2', total_xaf: 2000, deleted_at: null },
      { business_id: M_A, status: 'delivered', order_number: 'C3', total_xaf: 3000, deleted_at: null }, { business_id: M_A, status: 'paid', order_number: 'C4', total_xaf: 4000, deleted_at: '2026-01-01T00:00:00Z' },
      { business_id: M_B, status: 'awaiting_payment', order_number: 'C5', total_xaf: 5000, deleted_at: null }
    ]);
    fake.seed('appointments', [
      { business_id: M_A, contact_id: awa.id, starts_at: ahead(3), ends_at: ahead(4), status: 'confirmed' }, { business_id: M_A, contact_id: awa.id, starts_at: ahead(5), ends_at: ahead(6), status: 'cancelled' },
      { business_id: M_A, contact_id: awa.id, starts_at: ago(3), ends_at: ago(2), status: 'confirmed' }, { business_id: M_B, contact_id: awa.id, starts_at: ahead(3), ends_at: ahead(4), status: 'confirmed' }
    ]);
    const r = await call(app, 'GET', '/summary', 'tok-a');
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ conversations_today: 1, handover_waiting: 1, orders_pending: 2, orders_awaiting_payment: 1, upcoming_appointments: 1 });
    expect(r.json.data.next_appointments).toEqual([expect.objectContaining({ contact_name: 'Awa' })]);
    expect(r.json.data.pending_orders.map((o: any) => o.order_number).sort()).toEqual(['C1', 'C2']);
    const empty = await call(app, 'GET', '/summary', 'tok-b');
    expect(empty.json.data).toMatchObject({ conversations_today: 1, orders_pending: 1, upcoming_appointments: 1 });
  });

  it('tout à zéro pour un commerce vide (aucun chiffre inventé)', async () => {
    fake.reset(); fake.seed('businesses', [{ id: M_A, owner_user_id: 'x', business_name: 'Vide' }]);
    const r = await call(app, 'GET', '/summary', 'tok-a');
    expect(r.json.data).toMatchObject({ conversations_today: 0, handover_waiting: 0, orders_pending: 0, upcoming_appointments: 0, next_appointments: [], pending_orders: [], bot: null });
  });
});
