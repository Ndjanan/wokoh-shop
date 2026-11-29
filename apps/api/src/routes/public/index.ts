/**
 * API PUBLIQUE du site vitrine — montée sur /public.
 *
 * Règles (addendum multi-entreprises) :
 *  - AUCUNE authentification, donc UNIQUEMENT des données publiées, jamais de données privées
 *    (pas de conversations, contacts, commandes, paiements, comptes WhatsApp, clés...).
 *  - Le déploiement est confiné à `env.BUSINESS_ID` : l'entreprise ne vient JAMAIS de l'URL ni du corps.
 *    Sans BUSINESS_ID → 503 (on refuse plutôt que de servir une autre entreprise).
 *  - Les images sont dans des buckets PRIVÉS : elles sont servies par /public/images/:id (le Worker lit le
 *    bucket avec la clé serveur, uniquement pour un article publié de CETTE entreprise) → URL stables et cachables.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../../env';
import { getSupabaseAdmin, rateLimit, byIp } from '../../auth/index';
import { isUuid } from '../../db/businesses';

export const publicRoutes = new Hono<AppEnv>();

type C = Context<AppEnv>;
const err = (c: C, status: 400 | 404 | 500 | 503, code: string, message: string) => c.json({ error: { code, message } }, status);
const cache = (c: C, seconds: number) => c.header('Cache-Control', `public, max-age=${seconds}, s-maxage=${seconds}, stale-while-revalidate=${seconds * 5}`);

/** Entreprise du déploiement, ou null si la configuration est absente/invalide. */
const businessId = (c: C): string | null => (c.env.BUSINESS_ID && isUuid(c.env.BUSINESS_ID) ? c.env.BUSINESS_ID : null);

publicRoutes.use('*', async (c, next) => {
  if (!businessId(c)) return err(c, 503, 'deploiement_non_configure', "Ce site n'est pas encore relié à une entreprise.");
  await next();
});

/** Liste blanche de champs : même si une requête ramenait plus de colonnes, rien d'autre ne sort. */
const pick = (o: Record<string, any>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));

const ITEM_COLUMNS = 'id, kind, name, description, ai_description, price_xaf, variants, stock_quantity, is_available, category, created_at';

type Item = Record<string, any>;
const itemOut = (i: Item, imageIds: { id: string }[]) => ({
  id: i.id, kind: i.kind, name: i.name,
  description: i.description ?? i.ai_description ?? null,
  price_xaf: i.price_xaf, variants: i.variants ?? [], category: i.category ?? null,
  available: !!i.is_available && (i.stock_quantity === null || i.stock_quantity > 0),
  images: imageIds.map((im) => `/public/images/${im.id}`)
});

async function imagesFor(c: C, ids: string[]): Promise<Map<string, { id: string }[]>> {
  const map = new Map<string, { id: string }[]>();
  if (ids.length === 0) return map;
  const { data } = await getSupabaseAdmin(c.env).from('catalog_item_images').select('id, item_id, position')
    .eq('business_id', businessId(c)!).in('item_id', ids).order('position', { ascending: true });
  for (const r of (data ?? []) as { id: string; item_id: string }[]) map.set(r.item_id, [...(map.get(r.item_id) ?? []), { id: r.id }]);
  return map;
}

/** Profil public de l'entreprise (coordonnées, horaires). Jamais de champ de paiement ni de propriétaire. */
publicRoutes.get('/config', async (c) => {
  const db = getSupabaseAdmin(c.env); const id = businessId(c)!;
  const [b, s, h] = await Promise.all([
    db.from('businesses').select('business_name, business_type, phone, city, address').eq('id', id).is('deleted_at', null).maybeSingle(),
    db.from('business_settings').select('website_url, public_profile, features').eq('business_id', id).maybeSingle(),
    db.from('opening_hours').select('weekday, opens_at, closes_at, is_closed').eq('business_id', id).order('weekday')
  ]);
  if (b.error || !b.data) return err(c, 404, 'introuvable', 'Entreprise introuvable.');
  cache(c, 300);
  return c.json({ data: { business: pick(b.data, ['business_name', 'business_type', 'phone', 'city', 'address']), website_url: s.data?.website_url ?? null, profile: s.data?.public_profile ?? {}, features: s.data?.features ?? {}, hours: ((h.data ?? []) as Item[]).map((r) => pick(r, ['weekday', 'opens_at', 'closes_at', 'is_closed'])) } });
});

const catalogQuery = z.object({
  q: z.string().trim().max(80).optional(),
  category: z.string().trim().max(60).optional(),
  available: z.enum(['1', '0']).optional(),
  sort: z.enum(['recent', 'price_asc', 'price_desc']).default('recent'),
  page: z.coerce.number().int().min(1).max(500).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(24)
});

/** Catalogue publié (is_published, non supprimé), paginé. */
publicRoutes.get('/catalog', async (c) => {
  const parsed = catalogQuery.safeParse(c.req.query());
  if (!parsed.success) return err(c, 400, 'parametres_invalides', 'Paramètres de recherche invalides.');
  const { q, category, available, sort, page, limit } = parsed.data;
  let query = getSupabaseAdmin(c.env).from('catalog_items').select(ITEM_COLUMNS, { count: 'exact' })
    .eq('business_id', businessId(c)!).eq('is_published', true).is('deleted_at', null);
  if (category) query = query.eq('category', category);
  if (available === '1') query = query.eq('is_available', true);
  if (q) query = query.ilike('name', `%${q.replace(/[%_\\,()]/g, ' ')}%`);
  query = sort === 'price_asc' ? query.order('price_xaf', { ascending: true }) : sort === 'price_desc' ? query.order('price_xaf', { ascending: false }) : query.order('created_at', { ascending: false });
  const { data, count, error } = await query.range((page - 1) * limit, page * limit - 1);
  if (error) return err(c, 500, 'erreur_base', 'Une erreur est survenue.');
  const imgs = await imagesFor(c, (data ?? []).map((i: Item) => i.id));
  cache(c, 60);
  return c.json({ data: (data ?? []).map((i: Item) => itemOut(i, imgs.get(i.id) ?? [])), meta: { page, limit, total: count ?? 0 } });
});

publicRoutes.get('/catalog/:id', async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) return err(c, 404, 'introuvable', 'Article introuvable.');
  const { data } = await getSupabaseAdmin(c.env).from('catalog_items').select(ITEM_COLUMNS)
    .eq('business_id', businessId(c)!).eq('id', id).eq('is_published', true).is('deleted_at', null).maybeSingle();
  if (!data) return err(c, 404, 'introuvable', 'Article introuvable.');
  const imgs = await imagesFor(c, [id]);
  cache(c, 60);
  return c.json({ data: itemOut(data as Item, imgs.get(id) ?? []) });
});

/** Catégories distinctes des articles publiés. */
publicRoutes.get('/categories', async (c) => {
  const { data } = await getSupabaseAdmin(c.env).from('catalog_items').select('category')
    .eq('business_id', businessId(c)!).eq('is_published', true).is('deleted_at', null).not('category', 'is', null);
  cache(c, 300);
  return c.json({ data: [...new Set(((data ?? []) as { category: string }[]).map((r) => r.category))].sort() });
});

publicRoutes.get('/faqs', async (c) => {
  const { data } = await getSupabaseAdmin(c.env).from('faqs').select('id, question, answer')
    .eq('business_id', businessId(c)!).eq('is_active', true).order('created_at', { ascending: true });
  cache(c, 300);
  return c.json({ data: ((data ?? []) as Item[]).map((f) => pick(f, ['id', 'question', 'answer'])) });
});

/** Image d'un article PUBLIÉ de cette entreprise (le bucket reste privé). */
publicRoutes.get('/images/:id', async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) return err(c, 404, 'introuvable', 'Image introuvable.');
  const db = getSupabaseAdmin(c.env);
  const { data: img } = await db.from('catalog_item_images').select('storage_path, enhanced_storage_path, item_id')
    .eq('business_id', businessId(c)!).eq('id', id).maybeSingle();
  if (!img) return err(c, 404, 'introuvable', 'Image introuvable.');
  const { data: item } = await db.from('catalog_items').select('id').eq('business_id', businessId(c)!).eq('id', img.item_id).eq('is_published', true).is('deleted_at', null).maybeSingle();
  if (!item) return err(c, 404, 'introuvable', 'Image introuvable.');
  const enhanced = !!img.enhanced_storage_path;
  const path = (enhanced ? img.enhanced_storage_path : img.storage_path) as string;
  if (!path.startsWith(`${businessId(c)}/`)) return err(c, 404, 'introuvable', 'Image introuvable.'); // défense en profondeur
  const { data: blob, error } = await db.storage.from(enhanced ? 'catalog-images-enhanced' : 'catalog-images').download(path);
  if (error || !blob) return err(c, 404, 'introuvable', 'Image introuvable.');
  return new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg', 'Cache-Control': 'public, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff' } });
});

const clickSchema = z.object({ target: z.enum(['whatsapp_header', 'whatsapp_product', 'whatsapp_floating', 'whatsapp_contact']), item_id: z.string().uuid().optional(), session_id: z.string().max(64).optional() }).strict();

/** Compte un clic WhatsApp du site (statistique réelle). Limité par IP. */
publicRoutes.post('/events/whatsapp-click', rateLimit({ key: byIp('wa-click'), limit: 30, windowSec: 60 }), async (c) => {
  const body = clickSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return err(c, 400, 'donnees_invalides', 'Évènement invalide.');
  await getSupabaseAdmin(c.env).from('analytics_events').insert({
    business_id: businessId(c)!, event_type: 'whatsapp_click', session_id: body.data.session_id ?? null,
    properties: { target: body.data.target, item_id: body.data.item_id ?? null }
  });
  return c.body(null, 204);
});
