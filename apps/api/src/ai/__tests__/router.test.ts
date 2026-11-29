import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiUnavailableError, createAiService, MockProvider, ProviderError, registerProviderKind } from '../index';
import { unregisterProviderKind } from '../registry';
import { freshState, makeEnv, MemStore, noSleep } from './helpers';

const req = { task: 'faq_match' as const, system: 'sys', messages: [{ role: 'user' as const, content: 'Bonjour' }], businessId: 'm1' };
const ok = (t: string) => [{ text: t }];

describe('routeur de fournisseurs', () => {
  let store: MemStore;
  let breaker: ReturnType<typeof freshState>;
  beforeEach(() => { breaker = freshState(); store = new MemStore(); });
  const svc = (providers: MockProvider[], extra: Record<string, unknown> = {}) =>
    createAiService(makeEnv(), { store, providers, breaker, sleep: noSleep, ...extra });

  it('répartit la charge selon les poids (tirage pondéré)', async () => {
    const a = new MockProvider('a', ok('A'), { weight: 9 });
    const b = new MockProvider('b', ok('B'), { weight: 1 });
    let seed = 42; const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const ai = svc([a, b], { random });
    for (let i = 0; i < 200; i++) await ai.generate({ ...req, task: 'answer', temperature: 0.9, messages: [{ role: 'user', content: `q${i}` }] });
    expect(a.calls.length + b.calls.length).toBe(200);
    expect(a.calls.length).toBeGreaterThan(150); // ≈ 90 %
    expect(b.calls.length).toBeGreaterThan(5);   // mais b n'est pas ignoré
  });

  it('respecte les paliers : le secours (tier 1) n\'est utilisé que si le palier 0 échoue', async () => {
    const main = new MockProvider('main', ok('M'), { tier: 0 });
    const backup = new MockProvider('backup', ok('B'), { tier: 1 });
    const r = await svc([backup, main]).generate(req);
    expect(r.provider).toBe('main');
    expect(backup.calls).toHaveLength(0);
  });

  it('abandonne un fournisseur qui dépasse le délai et bascule', async () => {
    const slow = new MockProvider('slow', [{ hang: true }], { timeoutMs: 30, tier: 0 });
    const fast = new MockProvider('fast', ok('rapide'), { tier: 1 });
    const r = await svc([slow, fast]).generate(req);
    expect(r.provider).toBe('fast');
    expect(store.logs.find((l) => l.provider === 'slow')?.error).toMatch(/timeout/);
  });

  it('réessaie les erreurs transitoires avec attente exponentielle', async () => {
    const waits: number[] = [];
    const flaky = new MockProvider('flaky', [{ error: new ProviderError('server', 'HTTP 503') }, { error: new ProviderError('server', 'HTTP 503') }, { text: 'enfin' }], { maxRetries: 2 });
    const r = await svc([flaky], { sleep: async (ms: number) => { waits.push(ms); } }).generate(req);
    expect(r.text).toBe('enfin');
    expect(flaky.calls).toHaveLength(3);
    expect(waits).toHaveLength(2);
    expect(waits[1]!).toBeGreaterThanOrEqual(waits[0]! / 2);
  });

  it('bascule immédiatement (sans réessayer) quand le quota est épuisé, et met le fournisseur en pause', async () => {
    const quota = new MockProvider('quota', [{ error: new ProviderError('quota', 'HTTP 429 daily quota exceeded', { status: 429 }) }], { tier: 0, maxRetries: 3 });
    const next = new MockProvider('next', ok('ok'), { tier: 1 });
    const ai = svc([quota, next]);
    expect((await ai.generate(req)).provider).toBe('next');
    expect(quota.calls).toHaveLength(1);
    // 2e requête : le circuit est ouvert, le fournisseur n'est même plus sollicité
    await ai.generate({ ...req, messages: [{ role: 'user', content: 'autre' }] });
    expect(quota.calls).toHaveLength(1);
    const st = store.statuses.find((s) => s.provider === 'quota');
    expect(st?.status).toBe('quota_exhausted');
    expect(st?.quota_remaining).toBe(0);
  });

  it('ouvre le circuit après des pannes répétées puis le referme après un succès (demi-ouvert)', async () => {
    let t = 0;
    const down = new MockProvider('down', (_r, i) => (i < 3 ? { error: new ProviderError('server', 'HTTP 500') } : { text: 'revenu' }), { maxRetries: 0 });
    const spare = new MockProvider('spare', ok('secours'), { tier: 1 });
    const ai = svc([down, spare], { now: () => t });
    for (let i = 0; i < 3; i++) await ai.generate({ ...req, messages: [{ role: 'user', content: `q${i}` }] });
    expect(breaker.isOpen('down', t)).toBe(true);
    t += 31_000; // fin de la pause : une sonde est autorisée
    const r = await ai.generate({ ...req, messages: [{ role: 'user', content: 'sonde' }] });
    expect(r.provider).toBe('down');
    expect(breaker.isOpen('down', t)).toBe(false);
  });

  it('lève AiUnavailableError quand tous les fournisseurs sont en panne', async () => {
    const e = () => [{ error: new ProviderError('server', 'HTTP 500') }];
    const ai = svc([new MockProvider('a', e()), new MockProvider('b', e(), { tier: 1 })]);
    await expect(ai.generate(req)).rejects.toBeInstanceOf(AiUnavailableError);
    // et aussi quand rien n'est configuré
    await expect(svc([]).generate({ ...req, messages: [{ role: 'user', content: 'zzz' }] })).rejects.toBeInstanceOf(AiUnavailableError);
  });

  it('écarte une réponse JSON invalide et bascule', async () => {
    const bad = new MockProvider('bad', ok('pas du json'), { tier: 0 });
    const good = new MockProvider('good', ok('```json\n{"a":1}\n```'), { tier: 1 });
    const r = await svc([bad, good]).generate({ ...req, json: true });
    expect(r.provider).toBe('good');
    expect(JSON.parse(r.text)).toEqual({ a: 1 });
  });

  it('sert la 2e requête identique depuis le cache KV sans appeler de fournisseur', async () => {
    const p = new MockProvider('p', ok('Réponse'));
    const env = makeEnv();
    const ai = createAiService(env, { store, providers: [p], breaker, sleep: noSleep });
    await ai.generate(req);
    const second = await ai.generate(req);
    expect(second.cached).toBe(true);
    expect(p.calls).toHaveLength(1);
  });

  it('ne met pas en cache les générations créatives (température élevée)', async () => {
    const p = new MockProvider('p', ok('x'));
    const ai = svc([p]);
    await ai.generate({ ...req, temperature: 0.9 });
    await ai.generate({ ...req, temperature: 0.9 });
    expect(p.calls).toHaveLength(2);
  });

  it('plafonne max_tokens et écrit ai_logs pour chaque tentative', async () => {
    const p = new MockProvider('p', ok('x'));
    await svc([p]).generate({ ...req, maxTokens: 99999, temperature: 0.9 });
    expect(p.calls[0]!.maxTokens).toBeLessThanOrEqual(700);
    expect(store.logs[0]).toMatchObject({ provider: 'p', task: 'faq_match', success: true, business_id: 'm1' });
  });

  it('une panne de la base (logs/statut) ne casse jamais la réponse IA', async () => {
    store.insertLog = async () => { throw new Error('db down'); };
    store.upsertProviderStatus = async () => { throw new Error('db down'); };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const r = await svc([new MockProvider('p', ok('fine'))]).generate(req);
    expect(r.text).toBe('fine');
  });

  it('ajouter un nouveau type de fournisseur ne demande aucune modification du routeur', async () => {
    registerProviderKind('custom', (cfg) => new MockProvider(cfg.name, ok('depuis custom'), { model: cfg.model, tier: cfg.tier }));
    store.settings.set('ai_providers', [{ name: 'nouveau', kind: 'custom', model: 'm-1', weight: 1, tier: 0 }]);
    const ai = createAiService(makeEnv(), { store, breaker, sleep: noSleep });
    const r = await ai.generate(req);
    expect(r).toMatchObject({ provider: 'nouveau', text: 'depuis custom' });
    unregisterProviderKind('custom');
  });

  it('change l\'ordre/les paliers uniquement via la configuration (app_settings)', async () => {
    registerProviderKind('custom2', (cfg) => new MockProvider(cfg.name, ok(cfg.name), { tier: cfg.tier }));
    store.settings.set('ai_providers', [
      { name: 'x', kind: 'custom2', model: 'm', tier: 1 },
      { name: 'y', kind: 'custom2', model: 'm', tier: 0 }
    ]);
    const r = await createAiService(makeEnv(), { store, breaker, sleep: noSleep }).generate(req);
    expect(r.provider).toBe('y');
    unregisterProviderKind('custom2');
  });
});
