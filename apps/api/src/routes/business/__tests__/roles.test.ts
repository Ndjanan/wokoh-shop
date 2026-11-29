import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, call, seedTwoBusinesses, M_A } from './harness';
import { rolesAllowedFor } from '../index';

vi.mock('../../../auth/index', async () => (await import('./harness')).authMock);
vi.mock('../adapters', async () => (await import('./harness')).adaptersMock);

describe('rôles dans une entreprise (owner / admin / manager / support)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { seedTwoBusinesses(); app = await buildApp(); });

  it('la table des droits : lecture pour tous, réglages owner/admin, catalogue owner/admin/manager', () => {
    expect(rolesAllowedFor('GET', '/settings')).toHaveLength(4);
    expect(rolesAllowedFor('PATCH', '/settings')).toEqual(['owner', 'admin']);
    expect(rolesAllowedFor('POST', '/whatsapp/connect')).toEqual(['owner', 'admin']);
    expect(rolesAllowedFor('POST', '/contacts/abc/erase')).toEqual(['owner', 'admin']);
    expect(rolesAllowedFor('POST', '/catalog')).toEqual(['owner', 'admin', 'manager']);
    expect(rolesAllowedFor('PATCH', '/orders/1/status')).toEqual(['owner', 'admin', 'manager']);
    expect(rolesAllowedFor('POST', '/conversations/1/reply')).toHaveLength(4);
  });

  it('support : peut lire le catalogue mais pas le modifier (403 forbidden_role)', async () => {
    expect((await call(app, 'GET', '/catalog', 'tok-a-support')).status).toBe(200);
    const r = await call(app, 'POST', '/catalog', 'tok-a-support', { kind: 'product', name: 'X', price_xaf: 1000 });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('forbidden_role');
  });

  it('manager : ne peut pas changer les réglages ni connecter WhatsApp', async () => {
    expect((await call(app, 'PATCH', '/settings', 'tok-a-manager', { bot: { name: 'Nouveau' } })).status).toBe(403);
    expect((await call(app, 'POST', '/whatsapp/connect', 'tok-a-manager')).status).toBe(403);
  });

  it('admin et owner : peuvent changer les réglages', async () => {
    for (const tok of ['tok-a', 'tok-a-admin']) {
      expect((await call(app, 'PATCH', '/settings', tok, { bot: { name: 'Nouveau nom' } })).status, tok).toBe(200);
    }
  });

  it('support : peut répondre à une conversation (pas bloqué par le rôle)', async () => {
    const r = await call(app, 'POST', '/conversations/inconnue/reply', 'tok-a-support', { text: 'Bonjour' });
    expect(r.status).not.toBe(403);
    expect(M_A).toBeTruthy();
  });
});
