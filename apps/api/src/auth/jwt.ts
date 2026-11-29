/**
 * Vérification des JWT Supabase (IA-1).
 *
 * Voie normale (clés de signature ASYMÉTRIQUES ES256/RS256, défaut des projets Supabase) :
 *   signature vérifiée LOCALEMENT avec les clés publiques de
 *   `${SUPABASE_URL}/auth/v1/.well-known/jwks.json` (aucun secret côté API, aucun appel
 *   réseau par requête une fois les clés en cache), + expiration, émetteur, audience.
 *
 * Voie de secours (projet resté sur l'ancien secret partagé HS256) :
 *   on NE possède PAS ce secret (les noms de variables sont figés par le contrat et
 *   `SUPABASE_JWT_SECRET` n'en fait pas partie, ce qui est plus sûr). On demande donc au
 *   serveur Supabase Auth de valider le jeton : GET `${SUPABASE_URL}/auth/v1/user`.
 *   Résultat gardé 30 s en mémoire d'isolate pour éviter un aller-retour par requête.
 *   // À VÉRIFIER (doc) : comportement exact de GET /auth/v1/user sur un jeton révoqué.
 *
 * Algorithmes acceptés : ES256, RS256 (JWKS) et HS256 (voie de secours). Jamais `none`.
 */
import {
  createRemoteJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  errors as joseErrors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey
} from 'jose';
import type { Bindings } from '../env';

export interface VerifiedClaims {
  /** Identifiant de l'utilisateur Supabase (auth.users.id). */
  sub: string;
  /** Expiration (secondes epoch). */
  exp: number;
  iat?: number;
  /** Rôle Postgres du jeton (toujours 'authenticated' pour un utilisateur connecté). */
  role: string;
  email?: string;
  phone?: string;
  sessionId?: string;
}

export type JwtErrorCode = 'invalid_token' | 'token_expired' | 'auth_unavailable';

export class JwtError extends Error {
  constructor(
    public readonly code: JwtErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'JwtError';
  }
}

/** Dépendances injectables (tests). */
export interface VerifyDeps {
  /** Résolveur de clés (défaut : JWKS distant du projet). */
  jwks?: JWTVerifyGetKey;
  fetchImpl?: typeof fetch;
  /** Horloge en millisecondes (défaut : Date.now). */
  now?: () => number;
}

type JwtEnv = Pick<Bindings, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>;

const MAX_TOKEN_LENGTH = 4096;
const CLOCK_TOLERANCE_SEC = 5;
const LEGACY_CACHE_TTL_MS = 30_000;
const LEGACY_CACHE_MAX = 200;

const ASYMMETRIC_ALGS = ['ES256', 'RS256'];

const authBase = (env: JwtEnv): string => `${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`;

// Un résolveur JWKS par URL de projet, conservé pour la durée de l'isolate
// (jose gère le cache des clés et le rafraîchissement sur `kid` inconnu).
const jwksByUrl = new Map<string, JWTVerifyGetKey>();
function getRemoteJwks(env: JwtEnv): JWTVerifyGetKey {
  const url = `${authBase(env)}/.well-known/jwks.json`;
  let jwks = jwksByUrl.get(url);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(url));
    jwksByUrl.set(url, jwks);
  }
  return jwks;
}

// Cache mémoire de la voie de secours : jeton -> claims, 30 s max.
const legacyCache = new Map<string, { until: number; claims: VerifiedClaims }>();

/** Vide les caches mémoire (tests). */
export function resetJwtCaches(): void {
  jwksByUrl.clear();
  legacyCache.clear();
}

function toClaims(payload: JWTPayload): VerifiedClaims {
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  if (!sub) throw new JwtError('invalid_token', 'Jeton sans identifiant utilisateur.');
  if (typeof payload.exp !== 'number') throw new JwtError('invalid_token', 'Jeton sans expiration.');

  // Le jeton « anon » (clé publique) n'a pas de sub ; un jeton « service_role » n'est jamais
  // un utilisateur. Seuls les utilisateurs connectés sont acceptés.
  if (payload['role'] !== 'authenticated') {
    throw new JwtError('invalid_token', 'Jeton non destiné à un utilisateur connecté.');
  }
  // Les connexions anonymes Supabase ne sont pas autorisées dans cette application.
  if (payload['is_anonymous'] === true) {
    throw new JwtError('invalid_token', 'Connexion anonyme non autorisée.');
  }

  return {
    sub,
    exp: payload.exp,
    iat: typeof payload.iat === 'number' ? payload.iat : undefined,
    role: 'authenticated',
    email: typeof payload['email'] === 'string' ? (payload['email'] as string) : undefined,
    phone: typeof payload['phone'] === 'string' ? (payload['phone'] as string) : undefined,
    sessionId: typeof payload['session_id'] === 'string' ? (payload['session_id'] as string) : undefined
  };
}

function classifyJoseError(err: unknown): JwtError {
  if (err instanceof JwtError) return err;
  if (err instanceof joseErrors.JWTExpired) return new JwtError('token_expired', 'Jeton expiré.');
  // Clés publiques injoignables / réponse JWKS anormale : ce n'est pas la faute de l'utilisateur.
  if (
    err instanceof joseErrors.JWKSTimeout ||
    (err instanceof joseErrors.JOSEError && err.code === 'ERR_JOSE_GENERIC') ||
    !(err instanceof joseErrors.JOSEError)
  ) {
    return new JwtError('auth_unavailable', 'Impossible de récupérer les clés de signature.');
  }
  return new JwtError('invalid_token', 'Jeton invalide.');
}

/** Voie normale : signature vérifiée localement. */
async function verifyWithJwks(token: string, env: JwtEnv, deps: VerifyDeps): Promise<VerifiedClaims> {
  try {
    const { payload } = await jwtVerify(token, deps.jwks ?? getRemoteJwks(env), {
      algorithms: ASYMMETRIC_ALGS,
      issuer: authBase(env),
      audience: 'authenticated',
      clockTolerance: CLOCK_TOLERANCE_SEC,
      currentDate: deps.now ? new Date(deps.now()) : undefined
    });
    return toClaims(payload);
  } catch (err) {
    throw classifyJoseError(err);
  }
}

/** Voie de secours HS256 : validation par le serveur Supabase Auth. */
async function verifyWithAuthServer(token: string, env: JwtEnv, deps: VerifyDeps): Promise<VerifiedClaims> {
  const now = deps.now ?? Date.now;
  const cached = legacyCache.get(token);
  if (cached && cached.until > now() && cached.claims.exp * 1000 > now()) return cached.claims;

  let unverified: JWTPayload;
  try {
    unverified = decodeJwt(token);
  } catch {
    throw new JwtError('invalid_token', 'Jeton invalide.');
  }
  // Refus rapide d'un jeton déjà expiré, sans appel réseau.
  if (typeof unverified.exp === 'number' && unverified.exp * 1000 <= now() - CLOCK_TOLERANCE_SEC * 1000) {
    throw new JwtError('token_expired', 'Jeton expiré.');
  }

  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${authBase(env)}/user`, {
      headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
    });
  } catch {
    throw new JwtError('auth_unavailable', 'Service d\'authentification injoignable.');
  }
  if (res.status === 401 || res.status === 403) throw new JwtError('invalid_token', 'Jeton invalide.');
  if (!res.ok) throw new JwtError('auth_unavailable', 'Service d\'authentification indisponible.');

  const user = (await res.json().catch(() => null)) as { id?: string } | null;
  // Le serveur confirme la validité ; on vérifie en plus que l'identité correspond au jeton lu.
  if (!user?.id || user.id !== unverified.sub) throw new JwtError('invalid_token', 'Jeton invalide.');

  const claims = toClaims(unverified);
  if (legacyCache.size >= LEGACY_CACHE_MAX) legacyCache.clear();
  legacyCache.set(token, { until: now() + LEGACY_CACHE_TTL_MS, claims });
  return claims;
}

/**
 * Vérifie un JWT d'accès Supabase et renvoie ses claims.
 * Lève `JwtError` (`invalid_token`, `token_expired` ou `auth_unavailable`).
 */
export async function verifySupabaseJwt(
  token: string,
  env: JwtEnv,
  deps: VerifyDeps = {}
): Promise<VerifiedClaims> {
  if (!env.SUPABASE_URL) throw new JwtError('auth_unavailable', 'Configuration Supabase manquante.');
  if (!token || token.length > MAX_TOKEN_LENGTH) throw new JwtError('invalid_token', 'Jeton invalide.');

  let alg: string | undefined;
  try {
    alg = decodeProtectedHeader(token).alg;
  } catch {
    throw new JwtError('invalid_token', 'Jeton invalide.');
  }

  if (alg && ASYMMETRIC_ALGS.includes(alg)) return verifyWithJwks(token, env, deps);
  if (alg === 'HS256') return verifyWithAuthServer(token, env, deps);
  throw new JwtError('invalid_token', 'Algorithme de signature non accepté.');
}
