import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
// @ts-expect-error module .mjs sans types
import { run, validate, parseArgs, renderTemplate } from '../../scripts/new-client.mjs';
// @ts-expect-error module .mjs sans types
import { plan } from '../../scripts/deploy-client.mjs';

const UUID = '3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c';
const base = ['--slug', 'test-client-zz', '--name', 'Test Client', '--owner-email', 'boss@client.test', '--supabase-url', 'https://abc.supabase.co'];
afterEach(() => { vi.unstubAllGlobals(); rmSync(new URL('../../clients/test-client-zz', import.meta.url), { recursive: true, force: true }); });

describe('new-client', () => {
  it('valide le slug, le nom, le courriel et les URL', () => {
    expect(validate(parseArgs(['--slug', 'Mauvais Slug', '--name', 'x', '--owner-email', 'pas-un-mail']))).toHaveLength(3);
    expect(validate(parseArgs(base))).toEqual([]);
    expect(validate(parseArgs([...base, '--site-url', 'javascript:alert(1)']))[0]).toContain('--site-url');
  });

  it('--dry-run : aucun fichier écrit, aucun appel réseau', async () => {
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    const r = await run([...base, '--dry-run'], {}, () => {});
    expect(r.dry).toBe(true);
    expect(f).not.toHaveBeenCalled();
    expect(existsSync(new URL('../../clients/test-client-zz', import.meta.url))).toBe(false);
  });

  it('refuse de travailler sans clé service role (et ne la demande pas en argument)', async () => {
    await expect(run(base, {}, () => {})).rejects.toThrow('SUPABASE_SERVICE_ROLE_KEY');
    expect(() => parseArgs(['--service-role-key', 'x'])).not.toThrow(); // simplement ignorée par validate : jamais utilisée
  });

  it('appelle provision_business avec la clé du shell, écrit BUSINESS_ID, et ne laisse AUCUN secret sur le disque', async () => {
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => { calls.push({ url, init }); return new Response(JSON.stringify(UUID), { status: 200 }); }));
    const KEY = 'SERVICE-ROLE-SECRET-VALUE-123';
    const r = await run(base, { SUPABASE_SERVICE_ROLE_KEY: KEY }, () => {});
    expect(calls[0].url).toBe('https://abc.supabase.co/rest/v1/rpc/provision_business');
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ p_slug: 'test-client-zz', p_owner_email: 'boss@client.test' });
    const toml = readFileSync(new URL('../../clients/test-client-zz/wrangler.toml', import.meta.url), 'utf8');
    const steps = readFileSync(new URL('../../clients/test-client-zz/NEXT_STEPS.md', import.meta.url), 'utf8');
    expect(toml).toContain(`BUSINESS_ID = "${UUID}"`);
    expect(toml).toContain('name = "test-client-zz"');
    expect(toml).toContain('queue = "test-client-zz-incoming"');
    expect(toml + steps + JSON.stringify(r)).not.toContain(KEY);
    expect(toml).not.toMatch(/\{\{[A-Z_]+\}\}/);
    // les secrets ne sont jamais des [vars]
    expect(toml).not.toMatch(/ZERNIO_API_KEY|SERVICE_ROLE|FREELLM_API_KEY/);
    expect(toml).toContain('binding = "ASSETS"');
    expect(steps).toContain('ZERNIO_API_KEY');
    const cfg = readFileSync(new URL('../../clients/test-client-zz/site.config.ts', import.meta.url), 'utf8');
    expect(cfg).toContain("businessName: 'Test Client'");
    expect(cfg).not.toMatch(/\{\{[A-Z_]+\}\}/);
    expect(existsSync(new URL('../../clients/test-client-zz/theme.css', import.meta.url))).toBe(true);
  });

  it("deux clients n'ont aucune ressource en commun (Worker, file, DLQ)", async () => {
    const t = readFileSync(new URL('../../deploy/wrangler.client.template.toml', import.meta.url), 'utf8');
    const a = renderTemplate(t, { SLUG: 'aaa', BUSINESS_ID: UUID });
    const b = renderTemplate(t, { SLUG: 'bbb', BUSINESS_ID: UUID.replace('3f', '4f') });
    for (const re of [/^name = "(.*)"/m, /^queue = "(.*)"/m, /dead_letter_queue = "(.*)"/m, /^BUSINESS_ID = "(.*)"/m]) expect(a.match(re)![1]).not.toBe(b.match(re)![1]);
  });

  it('échoue proprement si provision_business renvoie une erreur', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"boom"}', { status: 400 })));
    await expect(run(base, { SUPABASE_SERVICE_ROLE_KEY: 'k' }, () => {})).rejects.toThrow('provision_business a échoué');
  });
});

describe('deploy-client', () => {
  const toml = `name = "kalia"\nBUSINESS_ID = "${UUID}"\nSUPABASE_URL = "https://abc.supabase.co"\nSUPABASE_ANON_KEY = "anon-public"\nCORS_ORIGIN = "https://site.test"\nid = "kv123"`;
  it("planifie UN build puis UN déploiement de Worker", () => {
    const p = plan('kalia', toml);
    expect(p.steps).toHaveLength(2);
    expect(p.steps[0].cmd).toContain('scripts/build-all.mjs');
    expect(p.steps[1].cmd).toEqual(['npx', 'wrangler', 'deploy', '-c', 'clients/kalia/wrangler.toml']);
    expect(p.siteUrl).toBe('https://site.test');
  });
  it('refuse un fichier incomplet, une clé anon ou un KV non renseignés', () => {
    expect(() => plan('kalia', 'name = "x"')).toThrow('à renseigner');
    expect(() => plan('kalia', toml.replace('anon-public', 'REPLACE_WITH_SUPABASE_ANON_KEY'))).toThrow('SUPABASE_ANON_KEY');
    expect(() => plan('kalia', toml + '\nid = "REPLACE_WITH_KV_ID"')).toThrow('KV');
  });
});
