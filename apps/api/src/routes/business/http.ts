import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { getSupabaseAdmin } from '../../auth/index';
import { ApiError, type BusinessEnv, type Row } from './types';

export type Ctx = Context<BusinessEnv>;
export type Db = ReturnType<typeof getSupabaseAdmin>;

/** Client Supabase « service role » : TOUTES les requêtes doivent filtrer sur business_id (voir getOwned). */
export const db = (c: Ctx): Db => getSupabaseAdmin(c.env);

export const ok = (c: Ctx, data: unknown, meta?: Record<string, unknown>, status: ContentfulStatusCode = 200) =>
  c.json(meta ? { data, meta } : { data }, status);

const GENERIC_DB_MESSAGE = 'Une erreur est survenue. Réessayez dans un instant.';

/** Déballe une réponse Supabase ; toute erreur SQL devient une 500 générique (le détail reste dans les logs). */
export function unwrap<T>(res: { data: T | null; error: { message: string } | null }, action: string): T {
  if (res.error) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action, message: res.error.message }));
    throw new ApiError(500, 'erreur_base', GENERIC_DB_MESSAGE);
  }
  return res.data as T;
}

export function unwrapCount(res: { count: number | null; error: { message: string } | null }, action: string): number {
  if (res.error) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action, message: res.error.message }));
    throw new ApiError(500, 'erreur_base', GENERIC_DB_MESSAGE);
  }
  return res.count ?? 0;
}

// ---------- Validation (zod) ----------
function describeZodError(err: z.ZodError): string {
  const fields = new Set<string>();
  for (const issue of err.issues) {
    if (issue.code === 'unrecognized_keys') issue.keys.forEach((k) => fields.add(k));
    else fields.add(issue.path.join('.') || 'corps de la requête');
  }
  return `Informations invalides ou non autorisées : ${[...fields].join(', ')}.`;
}

export async function parseBody<S extends z.ZodTypeAny>(c: Ctx, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(400, 'json_invalide', 'La requête est illisible.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, 'donnees_invalides', describeZodError(parsed.error));
  return parsed.data;
}

export function parseQuery<S extends z.ZodTypeAny>(c: Ctx, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new ApiError(422, 'parametres_invalides', describeZodError(parsed.error));
  return parsed.data;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Paramètre d'URL de type identifiant : un identifiant mal formé est traité comme « introuvable ». */
export function idParam(c: Ctx, name = 'id', what = 'Élément'): string {
  const v = c.req.param(name) ?? '';
  if (!UUID_RE.test(v)) throw new ApiError(404, 'introuvable', `${what} introuvable.`);
  return v;
}

// ---------- Pagination ----------
export const pageSchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});
/** Plage [from, to] à passer à .range() : on lit limit+1 lignes pour savoir s'il y a une page suivante. */
export const rangeOf = (page: number, limit: number): [number, number] => [(page - 1) * limit, (page - 1) * limit + limit];
export function paginate<T>(rows: T[], page: number, limit: number) {
  return { items: rows.slice(0, limit), meta: { page, limit, has_more: rows.length > limit } };
}

// ---------- Propriété des données ----------
/**
 * Lit UNE ligne appartenant au commerçant du JWT. Si elle n'existe pas OU appartient à un autre commerçant : 404
 * (même réponse dans les deux cas, pour ne rien révéler).
 */
export async function getOwned(
  c: Ctx, table: string, id: string, notFoundMessage: string, opts: { softDelete?: boolean } = {}
): Promise<Row> {
  let q = db(c).from(table).select('*').eq('id', id).eq('business_id', c.var.businessId);
  if (opts.softDelete) q = q.is('deleted_at', null);
  const row = unwrap(await q.maybeSingle(), `get:${table}`);
  if (!row) throw new ApiError(404, 'introuvable', notFoundMessage);
  return row as Row;
}

/** Journal d'audit (jamais bloquant). */
export async function audit(c: Ctx, action: string, targetType: string, targetId: string, metadata: Row = {}) {
  try {
    await db(c).from('audit_logs').insert({
      actor_user_id: c.var.userId, business_id: c.var.businessId, action, target_type: targetType, target_id: targetId, metadata
    });
  } catch (e) {
    console.error(JSON.stringify({ level: 'warn', scope: 'business-api', action: 'audit', message: String(e) }));
  }
}

/** Lance une tâche après la réponse (Workers : waitUntil). Les erreurs sont journalisées, jamais propagées. */
export function background(c: Ctx, task: Promise<unknown>) {
  const safe = task.catch((e) => console.error(JSON.stringify({ level: 'warn', scope: 'business-api', action: 'background', message: String(e) })));
  try { c.executionCtx.waitUntil(safe); } catch { /* pas d'ExecutionContext (tests) : la promesse tourne seule */ }
}

// ---------- Dates : le Cameroun est en UTC+1 toute l'année (pas d'heure d'été) ----------
const WAT_OFFSET_MS = 3_600_000;
export function startOfTodayWat(now = new Date()): Date {
  const shifted = now.getTime() + WAT_OFFSET_MS;
  return new Date(Math.floor(shifted / 86_400_000) * 86_400_000 - WAT_OFFSET_MS);
}

// ---------- Gestion d'erreurs de tout le sous-ensemble /api/business ----------
export function handleError(err: Error, c: Context) {
  if (err instanceof ApiError) {
    return c.json({ error: { code: err.code, message: err.message } }, err.status as ContentfulStatusCode);
  }
  if (err instanceof HTTPException) return err.getResponse(); // 401/403 posés par le middleware d'IA-1
  console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'unhandled', message: err.message }));
  return c.json({ error: { code: 'erreur_interne', message: GENERIC_DB_MESSAGE } }, 500);
}
