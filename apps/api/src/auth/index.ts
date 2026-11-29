/**
 * Authentification et autorisation (IA-1).
 *
 *   requireAuth      : JWT Supabase valide (signature, expiration, émetteur, audience).
 *                      Pose c.var.userId, c.var.accessToken, c.var.jwtClaims.
 *   requireBusiness  : requireAuth + appartenance (business_users) résolue EN BASE à partir du userId du JWT
 *                      (confinée à BUSINESS_ID sur un déploiement client). Pose c.var.businessId et businessRole.
 *                      Le business_id ne vient JAMAIS du client.
 *   requireRole(...) : restreint à certains rôles de l'entreprise (owner/admin/manager/support).
 *
 * Usage :
 *   const api = new Hono<AppEnv>();
 *   api.use('*', requireBusiness);
 *   api.get('/me', (c) => ok(c, { businessId: c.var.businessId }));
 *
 * Connexion (téléphone + OTP ou e-mail) : gérée par Supabase Auth côté front (IA-4).
 * Configuration requise : docs/AUTH_SETUP.md.
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';
import { getSupabaseAdmin, resolveBusinessAccess, type BusinessRole } from '../db';
import { fail } from '../lib/http';
import { logger } from '../lib/logger';
import { JwtError, verifySupabaseJwt } from './jwt';

export { getSupabaseAdmin, getSupabaseForUser } from '../db';
export { verifySupabaseJwt, JwtError, resetJwtCaches } from './jwt';
export type { VerifiedClaims, VerifyDeps } from './jwt';
export { rateLimit, checkRateLimit, byIp, clientIp } from './rateLimit';
export type { RateLimitOptions, RateLimitResult, RateLimitMiddlewareOptions } from './rateLimit';

const MESSAGES = {
  unauthorized: 'Connexion requise. Veuillez vous connecter.',
  invalid_token: 'Session invalide. Veuillez vous reconnecter.',
  token_expired: 'Votre session a expiré. Veuillez vous reconnecter.',
  auth_unavailable: 'Service d\'authentification momentanément indisponible. Réessayez dans un instant.',
  business_not_found: 'Aucun commerce n\'est associé à ce compte.',
  business_ambiguous: 'Ce compte appartient à plusieurs entreprises : utilisez le site de l\'entreprise concernée.',
  forbidden_role: 'Votre rôle ne permet pas cette action.',
  admin_required: 'Accès réservé à l\'administration.',
  server_error: 'Une erreur est survenue. Veuillez réessayer.'
} as const;

/** Extrait le jeton d'un en-tête `Authorization: Bearer <jwt>`. */
function readBearer(c: Context): string | null {
  const header = c.req.header('Authorization');
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/**
 * Vérifie le JWT et peuple les variables du contexte.
 * Renvoie une Response d'erreur à retourner telle quelle, ou null si tout va bien.
 */
async function authenticate(c: Context<AppEnv>): Promise<Response | null> {
  // Déjà authentifié par un middleware précédent de la même requête : on ne revérifie pas.
  if (c.get('jwtClaims')) return null;

  const token = readBearer(c);
  if (!token) {
    return fail(c, 401, 'unauthorized', MESSAGES.unauthorized);
  }

  try {
    const claims = await verifySupabaseJwt(token, c.env);
    c.set('userId', claims.sub);
    c.set('accessToken', token);
    c.set('jwtClaims', claims);
    return null;
  } catch (err) {
    if (err instanceof JwtError) {
      if (err.code === 'auth_unavailable') {
        logger.error('auth.unavailable', { path: c.req.path, error: err });
        return fail(c, 503, 'auth_unavailable', MESSAGES.auth_unavailable);
      }
      logger.warn('auth.rejected', { code: err.code, path: c.req.path });
      return fail(c, 401, err.code, MESSAGES[err.code]);
    }
    logger.error('auth.unexpected_error', { path: c.req.path, error: err });
    return fail(c, 500, 'server_error', MESSAGES.server_error);
  }
}

/** JWT Supabase valide. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const denied = await authenticate(c);
  if (denied) return denied;
  await next();
};

/**
 * JWT valide ET utilisateur MEMBRE d'une entreprise active (table business_users).
 * L'entreprise et le rôle sont lus en base avec la clé service_role à partir de `userId` (issu du
 * jeton vérifié) et, sur un déploiement client, confinés à `env.BUSINESS_ID` : aucune donnée fournie
 * par le client (corps, URL, en-tête) n'intervient. Pose c.var.businessId et c.var.businessRole.
 */
export const requireBusiness: MiddlewareHandler<AppEnv> = async (c, next) => {
  const denied = await authenticate(c);
  if (denied) return denied;

  try {
    const result = await resolveBusinessAccess(getSupabaseAdmin(c.env), c.get('userId'), {
      deploymentBusinessId: c.env.BUSINESS_ID || null
    });
    if (!result.ok) {
      return result.reason === 'ambiguous'
        ? fail(c, 409, 'business_ambiguous', MESSAGES.business_ambiguous)
        : fail(c, 403, 'business_not_found', MESSAGES.business_not_found);
    }
    c.set('businessId', result.access.id);
    c.set('businessRole', result.access.role);
  } catch (err) {
    logger.error('auth.business_lookup_failed', { path: c.req.path, error: err });
    return fail(c, 503, 'server_error', MESSAGES.server_error);
  }
  await next();
};

/** À placer APRÈS requireBusiness : n'autorise que les rôles listés (owner > admin > manager > support). */
export const requireRole = (...roles: BusinessRole[]): MiddlewareHandler<AppEnv> => async (c, next) => {
  if (!roles.includes(c.get('businessRole'))) {
    logger.warn('auth.role_denied', { path: c.req.path, role: c.get('businessRole') });
    return fail(c, 403, 'forbidden_role', MESSAGES.forbidden_role);
  }
  await next();
};

