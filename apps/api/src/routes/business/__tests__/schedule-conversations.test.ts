import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adaptersMock, buildApp, call, fake, M_A, M_B, seedTwoBusinesses } from './harness';

vi.mock('../../../auth/index', async () => (await import('./harness')).authMock);
vi.mock('../adapters', async () => (await import('./harness')).adaptersMock);

let app: Awaited<ReturnType<typeof buildApp>>;
beforeEach(async () => { seedTwoBusinesses(); app = await buildApp(); });

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describe('Rendez-vous', () => {
  function seedAgenda() {
    fake.seed('catalog_items', [{ business_id: M_A, kind: 'service', name: 'Tresses', price_xaf: 5000, deleted_at: null }, { business_id: M_B, kind: 'service', name: 'Coupe B', price_xaf: 2000, deleted_at: null }]);
    const [itemA, itemB] = fake.rows('catalog_items');
    fake.seed('services', [{ business_id: M_A, catalog_item_id: itemA.id, duration_minutes: 90, buffer_minutes: 0, is_active: true }, { business_id: M_B, catalog_item_id: itemB.id, duration_minutes: 30, buffer_minutes: 0, is_active: true }]);
    fake.seed('contacts', [{ business_id: M_A, whatsapp_id: '+237677111111', display_name: 'Awa' }, { business_id: M_B, whatsapp_id: '+237699222222', display_name: 'Client B' }]);
    const [cA, cB] = fake.rows('contacts'); const [sA, sB] = fake.rows('services');
    fake.seed('appointments', [
      { business_id: M_A, contact_id: cA.id, service_id: sA.id, starts_at: inHours(5), ends_at: inHours(6.5), status: 'confirmed' },
      { business_id: M_B, contact_id: cB.id, service_id: sB.id, starts_at: inHours(5), ends_at: inHours(6), status: 'confirmed' }
    ]);
    return { itemA, itemB };
  }

  it('liste les rendez-vous du commerçant avec le nom du client et du service — jamais ceux des autres', async () => {
    seedAgenda();
    const r = await call(app, 'GET', '/appointments', 'tok-a');
    expect(r.status).toBe(200);
    expect(r.json.data).toHaveLength(1);
    expect(r.json.data[0]).toMatchObject({ status: 'confirmed', contact: { display_name: 'Awa' }, service: { name: 'Tresses', duration_minutes: 90 } });
  });

  it('filtre par période et par statut ; refuse une période invalide ou trop longue', async () => {
    seedAgenda();
    const far = encodeURIComponent(inHours(24 * 30));
    expect((await call(app, 'GET', `/appointments?from=${far}`, 'tok-a')).json.data).toHaveLength(0);
    expect((await call(app, 'GET', '/appointments?status=cancelled', 'tok-a')).json.data).toHaveLength(0);
    expect((await call(app, 'GET', '/appointments?from=demain', 'tok-a')).status).toBe(422);
    const to = encodeURIComponent(inHours(24 * 200));
    expect((await call(app, 'GET', `/appointments?to=${to}`, 'tok-a')).json.error.code).toBe('periode_trop_longue');
  });

  it("annuler : OK pour le sien, 404 pour celui d'un autre ; un rendez-vous terminé ne bouge plus", async () => {
    seedAgenda();
    const [mine, theirs] = fake.rows('appointments');
    expect((await call(app, 'PATCH', `/appointments/${theirs.id}/status`, 'tok-a', { status: 'cancelled' })).status).toBe(404);
    expect(theirs.status).toBe('confirmed');
    expect((await call(app, 'PATCH', `/appointments/${mine.id}/status`, 'tok-a', { status: 'cancelled' })).json.data.status).toBe('cancelled');
    expect((await call(app, 'PATCH', `/appointments/${mine.id}/status`, 'tok-a', { status: 'done' })).status).toBe(409);
    expect((await call(app, 'PATCH', `/appointments/${mine.id}/status`, 'tok-a', { status: 'confirmed' })).status).toBe(422);
  });

  it('services : liste et durée modifiable pour les siens uniquement', async () => {
    const { itemA, itemB } = seedAgenda();
    const list = await call(app, 'GET', '/services', 'tok-a');
    expect(list.json.data).toEqual([expect.objectContaining({ catalog_item_id: itemA.id, name: 'Tresses', duration_minutes: 90 })]);
    expect((await call(app, 'PATCH', `/services/${itemA.id}`, 'tok-a', { duration_minutes: 60 })).json.data.duration_minutes).toBe(60);
    expect((await call(app, 'PATCH', `/services/${itemB.id}`, 'tok-a', { duration_minutes: 5 })).status).toBe(404);
    expect(fake.rows('services')[1].duration_minutes).toBe(30);
    expect((await call(app, 'PATCH', `/services/${itemA.id}`, 'tok-a', { duration_minutes: 2 })).status).toBe(422);
  });
});

describe("Horaires d'ouverture", () => {
  const week = (over: Record<number, any> = {}) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, is_closed: false, opens_at: '09:00', closes_at: '17:30', ...over[weekday] }));

  it('proposent des horaires par défaut tant que rien n’est enregistré', async () => {
    const r = await call(app, 'GET', '/opening-hours', 'tok-a');
    expect(r.json.meta.is_default).toBe(true);
    expect(r.json.data).toHaveLength(7);
    expect(r.json.data[0]).toMatchObject({ weekday: 0, is_closed: true });
  });

  it('enregistrent, relisent, et ne touchent pas aux horaires des autres', async () => {
    fake.seed('opening_hours', [{ business_id: M_B, weekday: 1, is_closed: false, opens_at: '07:00:00', closes_at: '12:00:00' }]);
    const put = await call(app, 'PUT', '/opening-hours', 'tok-a', { hours: week({ 0: { is_closed: true, opens_at: null, closes_at: null } }) });
    expect(put.status).toBe(200);
    const get = await call(app, 'GET', '/opening-hours', 'tok-a');
    expect(get.json.meta.is_default).toBe(false);
    expect(get.json.data[1]).toEqual({ weekday: 1, is_closed: false, opens_at: '09:00', closes_at: '17:30' });
    expect(get.json.data[0]).toMatchObject({ weekday: 0, is_closed: true, opens_at: null });
    expect(fake.rows('opening_hours').filter((r) => r.business_id === M_B)).toEqual([expect.objectContaining({ opens_at: '07:00:00' })]);
    await call(app, 'PUT', '/opening-hours', 'tok-a', { hours: week() }); // 2e enregistrement : met à jour, ne duplique pas
    expect(fake.rows('opening_hours').filter((r) => r.business_id === M_A)).toHaveLength(7);
    expect((await call(app, 'GET', '/opening-hours', 'tok-b')).json.data[1]).toMatchObject({ opens_at: '07:00', closes_at: '12:00' });
  });

  it.each([
    ['ouverture après fermeture', week({ 1: { opens_at: '18:00', closes_at: '08:00' } })],
    ['heures manquantes', week({ 2: { opens_at: null } })],
    ['jour en double', [...week(), { weekday: 1, is_closed: true, opens_at: null, closes_at: null }]],
    ['heure invalide', week({ 3: { opens_at: '25:99' } })]
  ])('refusent : %s', async (_n, hours) => {
    expect((await call(app, 'PUT', '/opening-hours', 'tok-a', { hours })).status).toBe(422);
  });
});

describe('Conversations', () => {
  function seedChats() {
    fake.seed('contacts', [{ business_id: M_A, whatsapp_id: '+237677111111', display_name: 'Awa' }, { business_id: M_B, whatsapp_id: '+237699222222', display_name: 'Client B' }]);
    const [cA, cB] = fake.rows('contacts');
    fake.seed('conversations', [
      { business_id: M_A, bot_id: 'bot-a', contact_id: cA.id, status: 'human_handover', last_message_at: inHours(-1), last_inbound_at: inHours(-1), state: { step: 'x' } },
      { business_id: M_B, bot_id: 'bot-b', contact_id: cB.id, status: 'open', last_message_at: inHours(-1), last_inbound_at: inHours(-1) }
    ]);
    const [vA, vB] = fake.rows('conversations');
    fake.seed('messages', [
      { business_id: M_A, conversation_id: vA.id, direction: 'inbound', sender: 'customer', content_type: 'text', body: 'Bonjour, vous avez du 42 ?', created_at: inHours(-2) },
      { business_id: M_A, conversation_id: vA.id, direction: 'inbound', sender: 'customer', content_type: 'audio', body: null, transcription: 'Je voudrais parler à quelqu’un', created_at: inHours(-1) },
      { business_id: M_B, conversation_id: vB.id, direction: 'inbound', sender: 'customer', content_type: 'text', body: 'Secret de B', created_at: inHours(-1) }
    ]);
    return { cA, cB, vA, vB };
  }

  it('liste uniquement les conversations du commerçant, avec aperçu et alerte « humain attendu »', async () => {
    seedChats();
    const r = await call(app, 'GET', '/conversations', 'tok-a');
    expect(r.json.data).toHaveLength(1);
    expect(r.json.data[0]).toMatchObject({ needs_human: true, contact: { display_name: 'Awa' }, preview: expect.stringContaining('quelqu’un') });
    expect(JSON.stringify(r.json)).not.toMatch(/Secret de B|Client B/);
    expect((await call(app, 'GET', '/conversations?status=open', 'tok-a')).json.data).toHaveLength(0);
  });

  it("messages : lecture de la sienne ; 404 pour celle d'un autre", async () => {
    const { vA, vB } = seedChats();
    const r = await call(app, 'GET', `/conversations/${vA.id}/messages`, 'tok-a');
    expect(r.json.data).toHaveLength(2);
    expect(r.json.data[0].created_at > r.json.data[1].created_at).toBe(true); // plus récent d'abord
    expect((await call(app, 'GET', `/conversations/${vB.id}/messages`, 'tok-a')).status).toBe(404);
    expect((await call(app, 'GET', `/conversations/${vB.id}`, 'tok-a')).status).toBe(404);
  });

  it('indique si la fenêtre WhatsApp de 24 h est ouverte', async () => {
    const { vA } = seedChats();
    expect((await call(app, 'GET', `/conversations/${vA.id}`, 'tok-a')).json.data.window_open).toBe(true);
    vA.last_inbound_at = inHours(-30);
    expect((await call(app, 'GET', `/conversations/${vA.id}`, 'tok-a')).json.data.window_open).toBe(false);
    vA.entry_point_expires_at = inHours(20); // pub « Click to WhatsApp » : fenêtre étendue
    expect((await call(app, 'GET', `/conversations/${vA.id}`, 'tok-a')).json.data.window_open).toBe(true);
  });

  it('reprendre la main : envoie via IA-2 avec le business_id du JWT ; 404/422/502 gérés', async () => {
    const { vA, vB } = seedChats();
    expect((await call(app, 'POST', `/conversations/${vA.id}/reply`, 'tok-a', { text: 'Bonjour, oui nous avons du 42 !' })).json.data.sent).toBe(true);
    expect(adaptersMock.businessReply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ businessId: M_A, conversationId: vA.id, text: 'Bonjour, oui nous avons du 42 !' }));
    adaptersMock.businessReply.mockClear();
    expect((await call(app, 'POST', `/conversations/${vB.id}/reply`, 'tok-a', { text: 'Intrusion' })).status).toBe(404);
    expect(adaptersMock.businessReply).not.toHaveBeenCalled();
    expect((await call(app, 'POST', `/conversations/${vA.id}/reply`, 'tok-a', { text: '   ' })).status).toBe(422);
    adaptersMock.businessReply.mockRejectedValueOnce(new Error('fenêtre 24h fermée'));
    const fail = await call(app, 'POST', `/conversations/${vA.id}/reply`, 'tok-a', { text: 'Bonjour' });
    expect(fail.status).toBe(502);
    expect(fail.json.error.message).toMatch(/24 h/);
  });

  it('rendre la main au bot : sien seulement', async () => {
    const { vA, vB } = seedChats();
    expect((await call(app, 'POST', `/conversations/${vA.id}/resume-bot`, 'tok-a')).status).toBe(200);
    expect(adaptersMock.resumeBotFor).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ businessId: M_A, conversationId: vA.id }));
    expect((await call(app, 'POST', `/conversations/${vB.id}/resume-bot`, 'tok-a')).status).toBe(404);
    expect(adaptersMock.resumeBotFor).toHaveBeenCalledTimes(1);
  });
});

describe("Suppression des données d'un contact", () => {
  function seedData() {
    fake.seed('contacts', [{ business_id: M_A, whatsapp_id: '+237677111111', display_name: 'Awa', marketing_consent_at: '2026-01-01T00:00:00Z' }, { business_id: M_B, whatsapp_id: '+237699222222', display_name: 'Client B' }]);
    const [cA, cB] = fake.rows('contacts');
    fake.seed('conversations', [{ business_id: M_A, bot_id: 'bot-a', contact_id: cA.id, status: 'open', state: { cart: ['x'] } }, { business_id: M_B, bot_id: 'bot-b', contact_id: cB.id, status: 'open', state: { cart: ['y'] } }]);
    const [vA, vB] = fake.rows('conversations');
    fake.seed('messages', [{ business_id: M_A, conversation_id: vA.id, body: 'Mon adresse : Bastos', transcription: null, media_path: 'p/1' }, { business_id: M_B, conversation_id: vB.id, body: 'Message de B', media_path: 'p/2' }]);
    fake.seed('orders', [{ business_id: M_A, contact_id: cA.id, status: 'delivered', order_number: 'CMD-1', total_xaf: 5000, customer_name: 'Awa', customer_phone: '+237677111111', delivery_address: 'Bastos' }, { business_id: M_B, contact_id: cB.id, status: 'delivered', order_number: 'CMD-2', total_xaf: 7000, customer_name: 'Client B', customer_phone: '+237699222222', delivery_address: 'Mvog-Mbi' }]);
    return { cA, cB };
  }

  it('anonymise le contact, ses messages et ses commandes — et garde les montants', async () => {
    const { cA } = seedData();
    const r = await call(app, 'POST', `/contacts/${cA.id}/erase`, 'tok-a', { confirm: true });
    expect(r.status).toBe(200);
    const [contact] = fake.rows('contacts');
    expect(contact).toMatchObject({ display_name: null, marketing_consent_at: null, whatsapp_id: `anonymise:${cA.id}` });
    expect(contact.anonymized_at).toBeTruthy();
    expect(fake.rows('messages')[0]).toMatchObject({ body: null, media_path: null });
    expect(fake.rows('conversations')[0]).toMatchObject({ state: {}, status: 'closed' });
    expect(fake.rows('orders')[0]).toMatchObject({ customer_name: 'Client anonymisé', customer_phone: null, delivery_address: null, total_xaf: 5000 });
    expect(fake.rows('audit_logs')[0]).toMatchObject({ action: 'contact.erased', business_id: M_A });
  });

  it("ne touche à AUCUNE donnée d'un autre commerçant (404)", async () => {
    const { cB } = seedData();
    expect((await call(app, 'POST', `/contacts/${cB.id}/erase`, 'tok-a', { confirm: true })).status).toBe(404);
    expect(fake.rows('contacts')[1]).toMatchObject({ display_name: 'Client B', whatsapp_id: '+237699222222' });
    expect(fake.rows('messages')[1].body).toBe('Message de B');
    expect(fake.rows('orders')[1].customer_name).toBe('Client B');
  });

  it('exige une confirmation explicite', async () => {
    const { cA } = seedData();
    expect((await call(app, 'POST', `/contacts/${cA.id}/erase`, 'tok-a', {})).status).toBe(422);
    expect((await call(app, 'POST', `/contacts/${cA.id}/erase`, 'tok-a', { confirm: false })).status).toBe(422);
    expect(fake.rows('contacts')[0].display_name).toBe('Awa');
  });
});
