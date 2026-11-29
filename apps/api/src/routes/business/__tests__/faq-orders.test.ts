import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adaptersMock, buildApp, call, fake, M_A, M_B, seedTwoBusinesses } from './harness';

vi.mock('../../../auth/index', async () => (await import('./harness')).authMock);
vi.mock('../adapters', async () => (await import('./harness')).adaptersMock);

let app: Awaited<ReturnType<typeof buildApp>>;
beforeEach(async () => { seedTwoBusinesses(); app = await buildApp(); });

describe('FAQ', () => {
  it('crée, liste, modifie, supprime — uniquement pour son propre commerce', async () => {
    const created = await call(app, 'POST', '/faqs', 'tok-a', { question: 'Vous livrez ?', answer: 'Oui, partout à Yaoundé.', keywords: ['livraison'] });
    expect(created.status).toBe(201);
    expect(fake.rows('faqs')[0].business_id).toBe(M_A);
    const id = created.json.data.id;
    expect((await call(app, 'PATCH', `/faqs/${id}`, 'tok-a', { answer: 'Oui, 1000 FCFA.' })).json.data.answer).toBe('Oui, 1000 FCFA.');
    expect((await call(app, 'GET', '/faqs', 'tok-a')).json.data).toHaveLength(1);
    expect((await call(app, 'GET', '/faqs', 'tok-b')).json.data).toHaveLength(0);
    expect((await call(app, 'DELETE', `/faqs/${id}`, 'tok-b')).status).toBe(404);
    expect((await call(app, 'PATCH', `/faqs/${id}`, 'tok-b', { answer: 'Piraté' })).status).toBe(404);
    expect(fake.rows('faqs')[0].answer).toBe('Oui, 1000 FCFA.');
    expect((await call(app, 'DELETE', `/faqs/${id}`, 'tok-a')).status).toBe(200);
    expect(fake.rows('faqs')).toHaveLength(0);
  });

  it('refuse un business_id, une question trop courte, trop de mots-clés', async () => {
    expect((await call(app, 'POST', '/faqs', 'tok-a', { question: 'Vous livrez ?', answer: 'Oui', business_id: M_B })).status).toBe(422);
    expect((await call(app, 'POST', '/faqs', 'tok-a', { question: 'Hé', answer: 'Oui' })).status).toBe(422);
    expect((await call(app, 'POST', '/faqs', 'tok-a', { question: 'Vous livrez ?', answer: 'Oui', keywords: Array(11).fill('x') })).status).toBe(422);
  });

  it("suggestions : regroupe les questions où le bot a hésité, ignore celles déjà en FAQ, celles des autres et les « sans hésitation »", async () => {
    fake.seed('faqs', [{ business_id: M_A, question: 'Horaires ?', answer: '8h-18h' }]);
    fake.seed('ai_logs', [
      { business_id: M_A, hesitated: true, question: 'Vous livrez à Douala ?', dismissed_at: null },
      { business_id: M_A, hesitated: true, question: 'vous livrez à  douala', dismissed_at: null },
      { business_id: M_A, hesitated: true, question: 'horaires', dismissed_at: null },
      { business_id: M_A, hesitated: false, question: 'Question sûre', dismissed_at: null },
      { business_id: M_B, hesitated: true, question: "Question de l'autre commerce", dismissed_at: null }
    ]);
    const r = await call(app, 'GET', '/faq-suggestions', 'tok-a');
    expect(r.json.data).toEqual([expect.objectContaining({ question: expect.stringMatching(/livrez/i), count: 2 })]);
  });

  it('« Ignorer » une suggestion ne touche que les lignes du commerçant', async () => {
    fake.seed('ai_logs', [
      { business_id: M_A, hesitated: true, question: 'Acceptez-vous Orange Money ?', dismissed_at: null },
      { business_id: M_B, hesitated: true, question: 'Acceptez-vous Orange Money ?', dismissed_at: null }
    ]);
    const r = await call(app, 'POST', '/faq-suggestions/dismiss', 'tok-a', { question: 'acceptez-vous orange money' });
    expect(r.json.data.dismissed).toBe(1);
    const [a, b] = fake.rows('ai_logs');
    expect(a.dismissed_at).toBeTruthy();
    expect(b.dismissed_at).toBeNull();
    expect((await call(app, 'GET', '/faq-suggestions', 'tok-a')).json.data).toEqual([]);
  });
});

describe('Commandes', () => {
  const seedOrder = (business_id: string, status: string, extra: Record<string, any> = {}) => {
    fake.seed('orders', [{ business_id, status, order_number: `CMD-${fake.rows('orders').length + 1}`, delivery_mode: 'pickup', total_xaf: 10000, customer_name: 'Awa', customer_phone: '+237677111111', deleted_at: null, paid_at: null, ...extra }]);
    return fake.rows('orders').at(-1)!;
  };

  it('liste les commandes du commerçant, filtrables par statut, sans celles des autres ni les supprimées', async () => {
    seedOrder(M_A, 'awaiting_payment'); seedOrder(M_A, 'paid'); seedOrder(M_A, 'paid', { deleted_at: '2026-01-01T00:00:00Z' }); seedOrder(M_B, 'paid');
    expect((await call(app, 'GET', '/orders', 'tok-a')).json.data).toHaveLength(2);
    const paid = await call(app, 'GET', '/orders?status=paid', 'tok-a');
    expect(paid.json.data).toHaveLength(1);
    expect((await call(app, 'GET', '/orders?status=nimporte', 'tok-a')).status).toBe(422);
  });

  it('détail avec ses lignes ; 404 pour la commande d’un autre', async () => {
    const o = seedOrder(M_A, 'awaiting_payment');
    fake.seed('order_items', [{ business_id: M_A, order_id: o.id, item_name: 'Robe', quantity: 2, unit_price_xaf: 5000, variant: { Taille: 'M' } }]);
    const r = await call(app, 'GET', `/orders/${o.id}`, 'tok-a');
    expect(r.json.data.items).toEqual([expect.objectContaining({ item_name: 'Robe', quantity: 2, unit_price_xaf: 5000 })]);
    expect((await call(app, 'GET', `/orders/${o.id}`, 'tok-b')).status).toBe(404);
  });

  it('changements de statut : « payée » refusé ici, transitions invalides refusées, valides acceptées', async () => {
    const o = seedOrder(M_A, 'awaiting_payment');
    const viaStatus = await call(app, 'PATCH', `/orders/${o.id}/status`, 'tok-a', { status: 'paid' });
    expect(viaStatus.status).toBe(422);
    expect(viaStatus.json.error.code).toBe('utiliser_paiement_recu');
    expect((await call(app, 'PATCH', `/orders/${o.id}/status`, 'tok-a', { status: 'delivered' })).status).toBe(409);
    expect((await call(app, 'PATCH', `/orders/${o.id}/status`, 'tok-a', { status: 'preparing' })).json.data.status).toBe('preparing');
    expect((await call(app, 'PATCH', `/orders/${o.id}/status`, 'tok-a', { status: 'delivered' })).json.data.status).toBe('delivered');
    expect((await call(app, 'PATCH', `/orders/${o.id}/status`, 'tok-a', { status: 'preparing' })).status).toBe(409); // livrée : définitif
    expect((await call(app, 'PATCH', `/orders/${o.id}/status`, 'tok-a', { status: 'inconnu' })).status).toBe(422);
  });

  it("changer le statut d'une commande d'un autre commerçant : 404, rien ne change", async () => {
    const o = seedOrder(M_B, 'awaiting_payment');
    expect((await call(app, 'PATCH', `/orders/${o.id}/status`, 'tok-a', { status: 'cancelled' })).status).toBe(404);
    expect(fake.rows('orders')[0].status).toBe('awaiting_payment');
  });

  it("« Paiement reçu » : IA-2 est appelée avec le business_id du JWT, jamais celui du corps", async () => {
    const o = seedOrder(M_A, 'awaiting_payment');
    const r = await call(app, 'POST', `/orders/${o.id}/payment-received`, 'tok-a', { business_id: M_B });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ status: 'paid', already_paid: false });
    expect(adaptersMock.markPaymentReceived).toHaveBeenCalledTimes(1);
    expect(adaptersMock.markPaymentReceived).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ businessId: M_A, orderId: o.id }));
    expect(fake.rows('audit_logs')[0]).toMatchObject({ action: 'order.payment_received', business_id: M_A });
  });

  it('double clic : sans effet, le client n’est pas prévenu deux fois', async () => {
    const o = seedOrder(M_A, 'awaiting_payment');
    await call(app, 'POST', `/orders/${o.id}/payment-received`, 'tok-a');
    const again = await call(app, 'POST', `/orders/${o.id}/payment-received`, 'tok-a');
    expect(again.json.data.already_paid).toBe(true);
    expect(adaptersMock.markPaymentReceived).toHaveBeenCalledTimes(1);
  });

  it("« Paiement reçu » sur la commande d'un autre : 404 et IA-2 n'est JAMAIS appelée", async () => {
    const o = seedOrder(M_B, 'awaiting_payment');
    expect((await call(app, 'POST', `/orders/${o.id}/payment-received`, 'tok-a')).status).toBe(404);
    expect(adaptersMock.markPaymentReceived).not.toHaveBeenCalled();
    expect(fake.rows('orders')[0].status).toBe('awaiting_payment');
  });

  it('commande annulée : refus ; panne côté WhatsApp : message clair (502)', async () => {
    const cancelled = seedOrder(M_A, 'cancelled');
    expect((await call(app, 'POST', `/orders/${cancelled.id}/payment-received`, 'tok-a')).status).toBe(409);
    const o = seedOrder(M_A, 'awaiting_payment');
    adaptersMock.markPaymentReceived.mockRejectedValueOnce(new Error('Zernio 500'));
    const r = await call(app, 'POST', `/orders/${o.id}/payment-received`, 'tok-a');
    expect(r.status).toBe(502);
    expect(r.json.error.code).toBe('confirmation_impossible');
    expect(JSON.stringify(r.json)).not.toMatch(/Zernio/);
  });
});
