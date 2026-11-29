/**
 * Banc de test : fausse base Supabase EN MÉMOIRE (les filtres sont réellement appliqués, c'est ce qui rend les tests
 * d'isolation entre commerçants significatifs), faux stockage, faux middlewares d'auth et fausses couches IA-2/3/5.
 */
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { vi } from 'vitest';

type Row = Record<string, any>;
type Result = { data: any; error: { message: string } | null; count?: number | null };

export class FakeDb {
  tables: Record<string, Row[]> = {};
  storage = new FakeStorage();
  reset() { this.tables = {}; this.storage = new FakeStorage(); }
  seed(table: string, rows: Row[]) { (this.tables[table] ??= []).push(...rows.map((r) => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...r }))); }
  rows(table: string) { return (this.tables[table] ??= []); }
  from(table: string) { return new Query(this, table); }
}

class Query implements PromiseLike<Result> {
  private op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
  private filters: ((r: Row) => boolean)[] = [];
  private payload: any; private returning = false; private head = false; private wantCount = false;
  private orderBy: { col: string; asc: boolean }[] = []; private from_ = 0; private to_ = Infinity; private max = Infinity;
  private mode: 'many' | 'single' | 'maybe' = 'many'; private upsertOpts: any;
  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (this.op === 'select') { this.wantCount = !!opts?.count; this.head = !!opts?.head; } else this.returning = true;
    return this;
  }
  insert(p: any) { this.op = 'insert'; this.payload = p; return this; }
  update(p: any) { this.op = 'update'; this.payload = p; return this; }
  upsert(p: any, o?: any) { this.op = 'upsert'; this.payload = p; this.upsertOpts = o; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c: string, v: any) { this.filters.push((r) => r[c] === v); return this; }
  neq(c: string, v: any) { this.filters.push((r) => r[c] !== v); return this; }
  is(c: string, v: null) { this.filters.push((r) => (r[c] ?? null) === v); return this; }
  not(c: string, _op: string, v: null) { this.filters.push((r) => (r[c] ?? null) !== v); return this; }
  in(c: string, vs: any[]) { this.filters.push((r) => vs.includes(r[c])); return this; }
  gte(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] >= v); return this; }
  gt(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] > v); return this; }
  lte(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] <= v); return this; }
  lt(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] < v); return this; }
  ilike(c: string, pat: string) {
    const re = new RegExp('^' + pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i');
    this.filters.push((r) => re.test(String(r[c] ?? ''))); return this;
  }
  order(col: string, o?: { ascending?: boolean }) { this.orderBy.push({ col, asc: o?.ascending !== false }); return this; }
  range(a: number, b: number) { this.from_ = a; this.to_ = b; return this; }
  limit(n: number) { this.max = n; return this; }
  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  then<A, B>(ok?: ((v: Result) => A | PromiseLike<A>) | null, ko?: ((e: any) => B | PromiseLike<B>) | null) { return Promise.resolve(this.run()).then(ok, ko); }

  private run(): Result {
    const rows = this.db.rows(this.table);
    const now = new Date().toISOString();
    let out: Row[];
    if (this.op === 'insert' || this.op === 'upsert') {
      const list = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
      out = [];
      for (const p of list) {
        if (this.op === 'upsert' && this.upsertOpts?.onConflict) {
          const key = this.upsertOpts.onConflict as string;
          const found = rows.find((r) => r[key] === p[key]);
          if (found) { if (!this.upsertOpts.ignoreDuplicates) Object.assign(found, p); out.push(found); continue; }
        }
        const row = { id: crypto.randomUUID(), created_at: now, updated_at: now, ...p };
        rows.push(row); out.push(row);
      }
    } else {
      const matched = rows.filter((r) => this.filters.every((f) => f(r)));
      if (this.op === 'update') { matched.forEach((r) => Object.assign(r, this.payload, { updated_at: now })); out = matched; }
      else if (this.op === 'delete') { this.db.tables[this.table] = rows.filter((r) => !matched.includes(r)); out = matched; }
      else {
        out = [...matched];
        for (const { col, asc } of [...this.orderBy].reverse()) out.sort((a, b) => (a[col] === b[col] ? 0 : (a[col] ?? '') > (b[col] ?? '') ? 1 : -1) * (asc ? 1 : -1));
      }
    }
    const total = out.length;
    out = out.slice(this.from_, Math.min(this.to_ + 1, this.from_ + this.max));
    const clone = (r: Row) => structuredClone(r);
    if (this.op !== 'select' && !this.returning) return { data: null, error: null };
    if (this.head) return { data: null, error: null, count: total };
    if (this.mode === 'single') return out.length === 1 ? { data: clone(out[0]), error: null } : { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
    if (this.mode === 'maybe') return { data: out[0] ? clone(out[0]) : null, error: null };
    return { data: out.map(clone), error: null, count: this.wantCount ? total : null };
  }
}

export class FakeStorage {
  objects = new Map<string, { data: ArrayBuffer; type: string }>();
  from(bucket: string) {
    const key = (p: string) => `${bucket}/${p}`;
    return {
      createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://fake/upload/${path}`, token: 'tok', path }, error: null }),
      createSignedUrl: async (path: string) => (this.objects.has(key(path)) ? { data: { signedUrl: `https://fake/sign/${path}` }, error: null } : { data: null, error: { message: 'Object not found' } }),
      createSignedUrls: async (paths: string[]) => ({ data: paths.map((p) => ({ path: p, signedUrl: `https://fake/sign/${p}`, error: null })), error: null }),
      download: async (path: string) => { const o = this.objects.get(key(path)); return o ? { data: new Blob([o.data], { type: o.type }), error: null } : { data: null, error: { message: 'not found' } }; },
      upload: async (path: string, data: ArrayBuffer, o: { contentType: string }) => { this.objects.set(key(path), { data, type: o.contentType }); return { data: { path }, error: null }; },
      remove: async (paths: string[]) => { paths.forEach((p) => this.objects.delete(key(p))); return { data: [], error: null }; }
    };
  }
  put(bucket: string, path: string, type = 'image/jpeg') { this.objects.set(`${bucket}/${path}`, { data: new Uint8Array([1, 2, 3]).buffer, type }); }
}

export const fake = new FakeDb();

// ---------- Faux JWT : « Bearer tok-a » -> commerçant A, etc. ----------
export const M_A = '11111111-1111-4111-8111-111111111111';
export const M_B = '22222222-2222-4222-8222-222222222222';
export const U_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const U_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const U_NEW = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const tokens: Record<string, { userId: string; businessId?: string; role?: string }> = {
  'tok-a': { userId: U_A, businessId: M_A, role: 'owner' }, 'tok-b': { userId: U_B, businessId: M_B, role: 'owner' }, 'tok-new': { userId: U_NEW },
  // Autres rôles de l'entreprise A (voir roles.test.ts)
  'tok-a-admin': { userId: U_A, businessId: M_A, role: 'admin' }, 'tok-a-manager': { userId: U_A, businessId: M_A, role: 'manager' }, 'tok-a-support': { userId: U_A, businessId: M_A, role: 'support' }
};
const identify = (h: string | undefined) => tokens[(h ?? '').replace(/^Bearer /, '')];

export const authMock = {
  requireAuth: async (c: any, next: any) => {
    const t = identify(c.req.header('Authorization'));
    if (!t) throw new HTTPException(401, { res: Response.json({ error: { code: 'non_authentifie', message: 'Connexion requise.' } }, { status: 401 }) });
    c.set('userId', t.userId); await next();
  },
  requireBusiness: async (c: any, next: any) => {
    const t = identify(c.req.header('Authorization'));
    if (!t) throw new HTTPException(401, { res: Response.json({ error: { code: 'non_authentifie', message: 'Connexion requise.' } }, { status: 401 }) });
    if (!t.businessId) throw new HTTPException(403, { res: Response.json({ error: { code: 'pas_de_commerce', message: "Aucun commerce n'est associé à ce compte." } }, { status: 403 }) });
    c.set('userId', t.userId); c.set('businessId', t.businessId); c.set('businessRole', t.role ?? 'owner'); await next();
  },
  getSupabaseAdmin: () => fake
};

// ---------- Fausses couches des autres IA (couture adapters.ts) ----------
export const ai = { enhanceImage: vi.fn() };
export const adaptersMock = {
  aiService: () => ai,
  reindexItem: vi.fn(async () => {}),
  botAccess: vi.fn(async () => ({ allowed: true })),
  markPaymentReceived: vi.fn(async (_env: any, a: { orderId: string }) => { const o = fake.rows('orders').find((r) => r.id === a.orderId); if (o) { o.status = 'paid'; o.paid_at = new Date().toISOString(); } return { notified: true }; }),
  businessReply: vi.fn(async () => {}),
  resumeBotFor: vi.fn(async () => {}),
  beginWhatsappConnection: vi.fn(async () => ({ url: 'https://connect.example/start' })),
  whatsappStatus: vi.fn(async () => ({ connected: true, status: 'connected', phoneNumber: '+237677000000' }))
};

export async function buildApp() {
  const { businessRoutes } = await import('../index');
  const app = new Hono();
  app.route('/api/business', businessRoutes);
  return app;
}

export async function call(app: Hono, method: string, path: string, token?: string, body?: unknown) {
  const res = await app.request(`/api/business${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  }, {} as any);
  let json: any = null;
  try { json = await res.json(); } catch { /* corps vide */ }
  return { status: res.status, json };
}

/** Deux commerçants avec chacun leur commerce, leur bot et un compte WhatsApp. */
export function seedTwoBusinesses() {
  fake.reset();
  Object.values(adaptersMock).forEach((m: any) => m.mockClear?.());
  fake.seed('profiles', [{ id: U_A, role: 'member' }, { id: U_B, role: 'member' }, { id: U_NEW, role: 'member' }]);
  fake.seed('businesses', [
    { id: M_A, owner_user_id: U_A, business_name: 'Boutique A', tone: 'amical', momo_number: '+237677000001' },
    { id: M_B, owner_user_id: U_B, business_name: 'Boutique B', tone: 'formel' }
  ]);
  fake.seed('business_users', [
    { business_id: M_A, user_id: U_A, role: 'owner' },
    { business_id: M_B, user_id: U_B, role: 'owner' }
  ]);
  fake.seed('bots', [
    { id: 'bot-a', business_id: M_A, name: 'Bot A', status: 'pending_connection', is_enabled: false },
    { id: 'bot-b', business_id: M_B, name: 'Bot B', status: 'pending_connection', is_enabled: false }
  ]);
  fake.seed('whatsapp_accounts', [
    { business_id: M_A, bot_id: 'bot-a', connection_status: 'connected', phone_number: '+237677000001' },
    { business_id: M_B, bot_id: 'bot-b', connection_status: 'disconnected' }
  ]);
}
