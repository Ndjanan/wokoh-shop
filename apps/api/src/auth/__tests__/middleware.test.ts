import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const J = (r: Response) => r.json() as Promise<any>;
import type { AppEnv } from '../../env';

const verify = vi.fn();
const findBusiness = vi.fn();
const isAdmin = vi.fn();

vi.mock('../jwt', async (orig) => ({ ...(await orig<typeof import('../jwt')>()), verifySupabaseJwt: (...a: unknown[]) => verify(...a) }));
vi.mock('../../db', () => ({
  getSupabaseAdmin: () => ({}),
  getSupabaseForUser: () => ({}),
  resolveBusinessAccess: (...a: unknown[]) => findBusiness(...a),
  isAdminUser: (...a: unknown[]) => isAdmin(...a)
}));

const { requireAuth, requireBusiness, requireRole } = await import('../index');
const { JwtError } = await import('../jwt');

const env = { SUPABASE_URL: 'https://p.supabase.co' } as never;
const claims = { sub: 'user-1', exp: 9999999999, role: 'authenticated' };

function app() {
  const a = new Hono<AppEnv>();
  a.get('/auth', requireAuth, (c) => c.json({ data: { userId: c.var.userId } }));
  a.get('/business', requireBusiness, (c) => c.json({ data: { businessId: c.var.businessId, userId: c.var.userId } }));
  a.get('/staff-only', requireBusiness, requireRole('owner', 'admin'), (c) => c.json({ data: c.var.businessRole }));
  a.get('/both', requireAuth, requireBusiness, (c) => c.json({ data: c.var.businessId }));
  return a;
}
const call = (path: string, headers: Record<string, string> = { Authorization: 'Bearer tok' }) => app().request(path, { headers }, env);

beforeEach(() => { verify.mockReset(); findBusiness.mockReset(); isAdmin.mockReset(); verify.mockResolvedValue(claims); });

describe('requireAuth', () => {
  it('401 sans en-tête, sans appeler la vérification', async () => {
    const r = await call('/auth', {});
    expect(r.status).toBe(401);
    expect((await J(r)).error.code).toBe('unauthorized');
    expect(verify).not.toHaveBeenCalled();
  });
  it('401 si le schéma n\'est pas Bearer', async () => {
    expect((await call('/auth', { Authorization: 'Basic abc' })).status).toBe(401);
  });
  it('401 jeton invalide / expiré avec message en français', async () => {
    verify.mockRejectedValueOnce(new JwtError('token_expired', 'x'));
    const r = await call('/auth');
    expect(r.status).toBe(401);
    const j = await J(r);
    expect(j.error.code).toBe('token_expired');
    expect(j.error.message).toMatch(/expiré/);
  });
  it('503 si le service d\'auth est indisponible', async () => {
    verify.mockRejectedValueOnce(new JwtError('auth_unavailable', 'x'));
    expect((await call('/auth')).status).toBe(503);
  });
  it('200 et userId posé', async () => {
    const r = await call('/auth');
    expect(r.status).toBe(200);
    expect((await J(r)).data.userId).toBe('user-1');
  });
});

describe('requireBusiness', () => {
  it('résout le business via la base à partir du userId du JWT', async () => {
    findBusiness.mockResolvedValue({ ok: true, access: { id: 'm-1', business_name: 'X', role: 'owner' } });
    const r = await call('/business');
    expect(r.status).toBe(200);
    expect((await J(r)).data).toEqual({ businessId: 'm-1', userId: 'user-1' });
    expect(findBusiness).toHaveBeenCalledWith(expect.anything(), 'user-1', { deploymentBusinessId: null });
  });
  it('ignore tout business_id fourni par le client (en-tête, query)', async () => {
    findBusiness.mockResolvedValue({ ok: true, access: { id: 'm-1', business_name: 'X', role: 'owner' } });
    const r = await app().request('/business?business_id=m-evil', { headers: { Authorization: 'Bearer tok', 'X-Business-Id': 'm-evil' } }, env);
    expect((await J(r)).data.businessId).toBe('m-1');
  });
  it('403 si aucun commerçant', async () => {
    findBusiness.mockResolvedValue({ ok: false, reason: 'not_member' });
    const r = await call('/business');
    expect(r.status).toBe(403);
    expect((await J(r)).error.code).toBe('business_not_found');
  });
  it('409 si le compte appartient à plusieurs entreprises (déploiement multi-entreprises)', async () => {
    findBusiness.mockResolvedValue({ ok: false, reason: 'ambiguous' });
    const r = await call('/business');
    expect(r.status).toBe(409);
    expect((await J(r)).error.code).toBe('business_ambiguous');
  });
  it('déploiement client : transmet BUSINESS_ID du serveur (jamais celui du client)', async () => {
    findBusiness.mockResolvedValue({ ok: true, access: { id: 'b-A', business_name: 'A', role: 'manager' } });
    const r = await app().request('/business', { headers: { Authorization: 'Bearer tok', 'X-Business-Id': 'b-B' } }, { ...(env as object), BUSINESS_ID: 'b-A' } as never);
    expect(r.status).toBe(200);
    expect(findBusiness).toHaveBeenCalledWith(expect.anything(), 'user-1', { deploymentBusinessId: 'b-A' });
  });
  it('503 si la base est en panne', async () => {
    findBusiness.mockRejectedValue(new Error('db'));
    expect((await call('/business')).status).toBe(503);
  });
  it('ne revérifie pas le jeton si requireAuth est déjà passé', async () => {
    findBusiness.mockResolvedValue({ ok: true, access: { id: 'm-1', business_name: 'X', role: 'owner' } });
    await call('/both');
    expect(verify).toHaveBeenCalledTimes(1);
  });
});

describe('requireRole', () => {
  it('autorise owner/admin, refuse manager et support (403 forbidden_role)', async () => {
    for (const [role, status] of [['owner', 200], ['admin', 200], ['manager', 403], ['support', 403]] as const) {
      findBusiness.mockResolvedValue({ ok: true, access: { id: 'm-1', business_name: 'X', role } });
      const r = await call('/staff-only');
      expect(r.status, role).toBe(status);
      if (status === 403) expect((await J(r)).error.code).toBe('forbidden_role');
    }
  });
});
