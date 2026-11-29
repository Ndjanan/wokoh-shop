import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';

const J = (r: Response) => r.json() as Promise<any>;
import type { AppEnv } from '../../env';
import { byIp, checkRateLimit, rateLimit } from '../rateLimit';

function fakeKv() {
  const store = new Map<string, { v: string; ttl?: number }>();
  return {
    store,
    kv: {
      get: async (k: string) => store.get(k)?.v ?? null,
      put: async (k: string, v: string, o?: { expirationTtl?: number }) => void store.set(k, { v, ttl: o?.expirationTtl })
    } as unknown as KVNamespace
  };
}

describe('checkRateLimit', () => {
  it('autorise jusqu\'à la limite puis bloque', async () => {
    const { kv } = fakeKv();
    const o = { key: 'contact:+237670000011', limit: 3, windowSec: 60 };
    const t = 1_000_000;
    const r = [] as boolean[];
    for (let i = 0; i < 5; i++) r.push((await checkRateLimit({ CACHE: kv }, o, t)).allowed);
    expect(r).toEqual([true, true, true, false, false]);
  });
  it('compte restant et retryAfter', async () => {
    const { kv } = fakeKv();
    const res = await checkRateLimit({ CACHE: kv }, { key: 'k', limit: 2, windowSec: 60 }, 60_000 * 10 + 15_000);
    expect(res.remaining).toBe(1);
    expect(res.retryAfterSec).toBe(45);
  });
  it('repart à zéro à la fenêtre suivante', async () => {
    const { kv } = fakeKv();
    const o = { key: 'k', limit: 1, windowSec: 60 };
    expect((await checkRateLimit({ CACHE: kv }, o, 0)).allowed).toBe(true);
    expect((await checkRateLimit({ CACHE: kv }, o, 1000)).allowed).toBe(false);
    expect((await checkRateLimit({ CACHE: kv }, o, 61_000)).allowed).toBe(true);
  });
  it('isole les clés entre elles', async () => {
    const { kv } = fakeKv();
    await checkRateLimit({ CACHE: kv }, { key: 'a', limit: 1, windowSec: 60 }, 0);
    expect((await checkRateLimit({ CACHE: kv }, { key: 'b', limit: 1, windowSec: 60 }, 0)).allowed).toBe(true);
  });
  it('respecte le TTL minimum KV de 60 s et ne stocke jamais le numéro en clair', async () => {
    const { kv, store } = fakeKv();
    await checkRateLimit({ CACHE: kv }, { key: 'contact:+237670000011', limit: 5, windowSec: 10 }, 0);
    const [k, v] = [...store.entries()][0]!;
    expect(v.ttl).toBeGreaterThanOrEqual(60);
    expect(k).not.toContain('670000011');
  });
  it('laisse passer si le KV tombe (fail-open)', async () => {
    const broken = { get: async () => { throw new Error('KV down'); }, put: async () => {} } as unknown as KVNamespace;
    expect((await checkRateLimit({ CACHE: broken }, { key: 'k', limit: 1, windowSec: 60 })).allowed).toBe(true);
  });
  it('refuse des paramètres invalides', async () => {
    const { kv } = fakeKv();
    await expect(checkRateLimit({ CACHE: kv }, { key: 'k', limit: 0, windowSec: 60 })).rejects.toThrow();
  });
});

describe('middleware rateLimit', () => {
  it('répond 429 au format commun avec Retry-After', async () => {
    const { kv } = fakeKv();
    const app = new Hono<AppEnv>();
    app.use('*', rateLimit({ key: byIp('t'), limit: 2, windowSec: 60 }));
    app.get('/x', (c) => c.json({ data: 1 }));
    const env = { CACHE: kv } as never;
    const hit = () => app.request('/x', { headers: { 'CF-Connecting-IP': '203.0.113.7' } }, env);
    expect((await hit()).status).toBe(200);
    expect((await hit()).status).toBe(200);
    const blocked = await hit();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
    expect((await J(blocked)).error.code).toBe('rate_limited');
    // une autre IP n'est pas bloquée
    expect((await app.request('/x', { headers: { 'CF-Connecting-IP': '203.0.113.8' } }, env)).status).toBe(200);
  });
});
