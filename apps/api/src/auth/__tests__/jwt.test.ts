import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK, type KeyLike } from 'jose';
import { JwtError, resetJwtCaches, verifySupabaseJwt } from '../jwt';

const env = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon' };
const ISS = 'https://proj.supabase.co/auth/v1';
const SUB = '00000000-0000-4000-8000-0000000000a2';

let priv: KeyLike, other: KeyLike;
let jwks: ReturnType<typeof createLocalJWKSet>;

async function sign(claims: Record<string, unknown> = {}, opts: { key?: KeyLike; exp?: string | number; iss?: string; aud?: string; alg?: string } = {}) {
  const jwt = new SignJWT({ role: 'authenticated', ...claims })
    .setProtectedHeader({ alg: opts.alg ?? 'ES256', kid: 'k1' })
    .setIssuer(opts.iss ?? ISS)
    .setAudience(opts.aud ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h');
  if (!('sub' in claims) || claims.sub !== null) jwt.setSubject((claims.sub as string) ?? SUB);
  return jwt.sign(opts.key ?? priv);
}
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e instanceof JwtError ? e.code : `autre:${e}`));

beforeAll(async () => {
  const a = await generateKeyPair('ES256');
  const b = await generateKeyPair('ES256');
  priv = a.privateKey; other = b.privateKey;
  const jwk: JWK = { ...(await exportJWK(a.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  jwks = createLocalJWKSet({ keys: [jwk] });
});
beforeEach(() => resetJwtCaches());

describe('verifySupabaseJwt (ES256 / JWKS)', () => {
  it('accepte un jeton valide', async () => {
    const claims = await verifySupabaseJwt(await sign({ email: 'a@b.cm' }), env, { jwks });
    expect(claims.sub).toBe(SUB);
    expect(claims.email).toBe('a@b.cm');
  });
  it('refuse un jeton expiré', async () => {
    expect(await code(verifySupabaseJwt(await sign({}, { exp: Math.floor(Date.now() / 1000) - 3600 }), env, { jwks }))).toBe('token_expired');
  });
  it('refuse une mauvaise signature', async () => {
    expect(await code(verifySupabaseJwt(await sign({}, { key: other }), env, { jwks }))).toBe('invalid_token');
  });
  it('refuse un mauvais émetteur ou une mauvaise audience', async () => {
    expect(await code(verifySupabaseJwt(await sign({}, { iss: 'https://evil.example/auth/v1' }), env, { jwks }))).toBe('invalid_token');
    expect(await code(verifySupabaseJwt(await sign({}, { aud: 'autre' }), env, { jwks }))).toBe('invalid_token');
  });
  it('refuse la clé anon (pas de sub / rôle anon)', async () => {
    expect(await code(verifySupabaseJwt(await sign({ role: 'anon', sub: null }), env, { jwks }))).toBe('invalid_token');
  });
  it('refuse un rôle service_role et les connexions anonymes', async () => {
    expect(await code(verifySupabaseJwt(await sign({ role: 'service_role' }), env, { jwks }))).toBe('invalid_token');
    expect(await code(verifySupabaseJwt(await sign({ is_anonymous: true }), env, { jwks }))).toBe('invalid_token');
  });
  it('refuse le vide, le trop long, le non-JWT et alg=none', async () => {
    expect(await code(verifySupabaseJwt('', env, { jwks }))).toBe('invalid_token');
    expect(await code(verifySupabaseJwt('x'.repeat(5000), env, { jwks }))).toBe('invalid_token');
    expect(await code(verifySupabaseJwt('pas.un.jwt', env, { jwks }))).toBe('invalid_token');
    const none = `${btoa('{"alg":"none"}').replace(/=/g, '')}.${btoa(`{"sub":"${SUB}","role":"authenticated"}`).replace(/=/g, '')}.`;
    expect(await code(verifySupabaseJwt(none, env, { jwks }))).toBe('invalid_token');
  });
  it('signale auth_unavailable si les clés sont injoignables', async () => {
    const down = vi.fn().mockRejectedValue(new TypeError('network'));
    expect(await code(verifySupabaseJwt(await sign(), env, { jwks: down as never }))).toBe('auth_unavailable');
  });
});

describe('verifySupabaseJwt (HS256 hérité, validé par le serveur Auth)', () => {
  const hs = async (exp: string | number = '1h') =>
    new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' }).setSubject(SUB)
      .setIssuer(ISS).setAudience('authenticated').setExpirationTime(exp).sign(new TextEncoder().encode('secret-de-test-32-octets-minimum!!'));

  it('accepte si le serveur confirme et met en cache 30 s', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: SUB }), { status: 200 }));
    const t = await hs();
    expect((await verifySupabaseJwt(t, env, { fetchImpl })).sub).toBe(SUB);
    await verifySupabaseJwt(t, env, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe(`${ISS}/user`);
  });
  it('refuse si le serveur répond 401', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }));
    expect(await code(verifySupabaseJwt(await hs(), env, { fetchImpl }))).toBe('invalid_token');
  });
  it('refuse si l\'identité renvoyée diffère du jeton', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'autre' }), { status: 200 }));
    expect(await code(verifySupabaseJwt(await hs(), env, { fetchImpl }))).toBe('invalid_token');
  });
  it('refuse un jeton expiré sans appel réseau', async () => {
    const fetchImpl = vi.fn();
    expect(await code(verifySupabaseJwt(await hs(Math.floor(Date.now() / 1000) - 600), env, { fetchImpl }))).toBe('token_expired');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('auth_unavailable si le serveur est en panne', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('', { status: 500 }));
    expect(await code(verifySupabaseJwt(await hs(), env, { fetchImpl }))).toBe('auth_unavailable');
  });
});
