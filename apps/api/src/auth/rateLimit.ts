/**
 * Limitation de débit (IA-1) — fenêtre fixe, stockée dans le KV `CACHE`.
 *
 * Choix KV plutôt que Durable Object (justification) :
 *  - Un Durable Object exige d'exporter sa classe depuis `src/index.ts`, fichier qui
 *    appartient à l'intégrateur : impossible à livrer proprement depuis ma zone.
 *  - Le besoin est l'ANTI-ABUS (rafales d'un contact ou d'une IP), pas un quota facturable
 *    exact. Le KV étant « éventuellement cohérent » et non atomique, la limite peut être
 *    dépassée de quelques requêtes sous forte concurrence : acceptable ici.
 *  - Les quotas FACTURABLES (messages/mois, appels IA) sont comptés en base (usage_counters).
 *
 * Contraintes Cloudflare KV (doc officielle) : TTL minimum 60 s ; 1 écriture/s par clé ;
 * plan GRATUIT = 1 000 écritures/jour seulement => le plan Workers Payant est nécessaire
 * en production dès qu'on limite chaque message entrant (voir HANDOFF_1.md).
 *
 * Vie privée : la clé fournie (numéro, IP) est HACHÉE (SHA-256) avant d'être écrite dans le KV.
 * Panne du KV : on laisse passer (fail-open) et on journalise, pour ne jamais couper le service.
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv, Bindings } from '../env';
import { fail } from '../lib/http';
import { logger } from '../lib/logger';

export interface RateLimitOptions {
  /** Identifiant logique, ex. `contact:+237670000011` ou `login:203.0.113.7`. */
  key: string;
  /** Nombre maximal de requêtes autorisées par fenêtre. */
  limit: number;
  /** Durée de la fenêtre en secondes. */
  windowSec: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Fin de la fenêtre courante (ms epoch). */
  resetAt: number;
  retryAfterSec: number;
}

const KV_MIN_TTL_SEC = 60;

async function hashKey(key: string): Promise<string> {
  const data = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest).slice(0, 16))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Vérifie ET consomme une unité de quota. Utilisable partout (consommateur de Queue inclus),
 * sans contexte HTTP.
 */
export async function checkRateLimit(
  env: Pick<Bindings, 'CACHE'>,
  options: RateLimitOptions,
  now: number = Date.now()
): Promise<RateLimitResult> {
  const { key, limit, windowSec } = options;
  if (!Number.isInteger(limit) || limit < 1 || !Number.isFinite(windowSec) || windowSec < 1) {
    throw new Error('rateLimit : limit et windowSec doivent être des entiers positifs.');
  }

  const windowMs = windowSec * 1000;
  const windowIndex = Math.floor(now / windowMs);
  const resetAt = (windowIndex + 1) * windowMs;
  const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
  const open: RateLimitResult = { allowed: true, limit, remaining: limit, resetAt, retryAfterSec };

  try {
    const kvKey = `rl:v1:${await hashKey(key)}:${windowIndex}`;
    const current = Number((await env.CACHE.get(kvKey)) ?? '0');
    const count = Number.isFinite(current) ? current : 0;

    if (count >= limit) {
      return { allowed: false, limit, remaining: 0, resetAt, retryAfterSec };
    }
    await env.CACHE.put(kvKey, String(count + 1), {
      expirationTtl: Math.max(KV_MIN_TTL_SEC, Math.ceil((resetAt - now) / 1000))
    });
    return { ...open, remaining: limit - count - 1 };
  } catch (err) {
    logger.warn('rate_limit.kv_error', { error: err });
    return open; // fail-open
  }
}

/** Adresse IP du client (Cloudflare). 'unknown' si absente (tests, dev local). */
export function clientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? 'unknown';
}

/** Fabrique de clé « par IP » : `rateLimit({ key: byIp('login'), limit: 10, windowSec: 60 })`. */
export function byIp(prefix: string): (c: Context) => string {
  return (c) => `${prefix}:ip:${clientIp(c)}`;
}

export interface RateLimitMiddlewareOptions {
  key: string | ((c: Context<AppEnv>) => string | Promise<string>);
  limit: number;
  windowSec: number;
}

/**
 * Middleware Hono. Répond 429 `{ error: { code: 'rate_limited', ... } }` avec `Retry-After`.
 * Exemples :
 *   app.use('/api/*', rateLimit({ key: byIp('api'), limit: 120, windowSec: 60 }));
 *   // par commerçant (après requireBusiness) :
 *   rateLimit({ key: (c) => `business:${c.get('businessId')}`, limit: 60, windowSec: 60 })
 */
export function rateLimit(options: RateLimitMiddlewareOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = typeof options.key === 'function' ? await options.key(c) : options.key;
    const result = await checkRateLimit(c.env, { key, limit: options.limit, windowSec: options.windowSec });

    c.header('X-RateLimit-Limit', String(result.limit));
    c.header('X-RateLimit-Remaining', String(result.remaining));
    c.header('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));

    if (!result.allowed) {
      return fail(c, 429, 'rate_limited', 'Trop de requêtes. Réessayez dans quelques instants.', {
        'Retry-After': String(result.retryAfterSec)
      });
    }
    await next();
  };
}
