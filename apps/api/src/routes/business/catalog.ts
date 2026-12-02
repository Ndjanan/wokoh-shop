import { Hono } from 'hono';
import { z } from 'zod';
import { AiUnavailableError } from '../../../../../packages/shared/src/contracts';
import { aiService, reindexItem, reindexMissing } from './adapters';
import { background, db, getOwned, idParam, ok, pageSchema, paginate, parseBody, parseQuery, rangeOf, unwrap, type Ctx } from './http';
import { assertOwnPath, BUCKET, IMAGE_TYPES, imagePrefix, MAX_IMAGES_PER_ITEM, signPaths } from './storage';
import { ApiError, type BusinessEnv, type Row } from './types';
import { optionalText } from './validators';

export const catalogRoutes = new Hono<BusinessEnv>();

// ---------- Schémas ----------
const variantSchema = z.object({
  name: z.string().trim().min(1).max(40),
  options: z.array(z.string().trim().min(1).max(40)).min(1).max(20)
}).strict();

const serviceSchema = z.object({
  duration_minutes: z.number().int().min(5).max(1440),
  buffer_minutes: z.number().int().min(0).max(240).default(0),
  is_active: z.boolean().default(true)
}).strict();

const itemBase = z.object({
  kind: z.enum(['product', 'service']).default('product'),
  name: z.string().trim().min(1).max(120),
  description: optionalText(2000).optional(),
  price_xaf: z.number().int().min(0).max(100_000_000),         // entier en FCFA, jamais de décimales
  variants: z.array(variantSchema).max(5).default([]),
  stock_quantity: z.number().int().min(0).max(1_000_000).nullable().default(null), // null = illimité
  is_available: z.boolean().default(true),
  category: optionalText(60).optional(),
  service: serviceSchema.optional()
}).strict();

const createSchema = itemBase;
const updateSchema = itemBase.omit({ kind: true }).partial().strict();

const listQuery = pageSchema.extend({
  q: z.string().trim().max(60).optional(),
  kind: z.enum(['product', 'service']).optional()
});

// ---------- Sérialisation ----------
async function loadImages(c: Ctx, itemIds: string[]): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  if (itemIds.length === 0) return out;
  const rows = unwrap(
    await db(c).from('catalog_item_images').select('*').eq('business_id', c.var.businessId).in('item_id', itemIds).order('position', { ascending: true }),
    'images:list'
  ) as Row[];
  const urls = await signPaths(db(c), rows.flatMap((r) => [r.storage_path, r.enhanced_storage_path]));
  for (const r of rows) {
    const list = out.get(r.item_id) ?? [];
    list.push({
      id: r.id, position: r.position,
      url: urls.get(r.storage_path) ?? null,
      enhanced_url: r.enhanced_storage_path ? urls.get(r.enhanced_storage_path) ?? null : null
    });
    out.set(r.item_id, list);
  }
  return out;
}

async function loadServices(c: Ctx, itemIds: string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  if (itemIds.length === 0) return out;
  const rows = unwrap(
    await db(c).from('services').select('*').eq('business_id', c.var.businessId).in('catalog_item_id', itemIds), 'services:list'
  ) as Row[];
  for (const r of rows) out.set(r.catalog_item_id, { duration_minutes: r.duration_minutes, buffer_minutes: r.buffer_minutes, is_active: r.is_active });
  return out;
}

async function serialize(c: Ctx, items: Row[]) {
  const ids = items.map((i) => i.id as string);
  const [images, services] = await Promise.all([loadImages(c, ids), loadServices(c, ids)]);
  return items.map((i) => ({
    id: i.id, kind: i.kind, name: i.name, description: i.description ?? null, ai_description: i.ai_description ?? null,
    price_xaf: i.price_xaf, variants: i.variants ?? [], stock_quantity: i.stock_quantity ?? null,
    is_available: i.is_available, category: i.category ?? null, created_at: i.created_at, updated_at: i.updated_at,
    images: images.get(i.id) ?? [], service: services.get(i.id) ?? null
  }));
}

const getItem = (c: Ctx, id: string) => getOwned(c, 'catalog_items', id, 'Article introuvable.', { softDelete: true });

/** Description automatique + embedding (IA-3) : lancé après la réponse, un échec ne bloque jamais l'enregistrement. */
const reindex = (c: Ctx, itemId: string) => background(c, reindexItem(c.env, itemId));

async function saveService(c: Ctx, itemId: string, s: z.infer<typeof serviceSchema>) {
  const existing = unwrap(
    await db(c).from('services').select('id').eq('catalog_item_id', itemId).eq('business_id', c.var.businessId).maybeSingle(), 'services:get'
  ) as Row | null;
  if (existing) {
    unwrap(await db(c).from('services').update(s).eq('id', existing.id).eq('business_id', c.var.businessId), 'services:update');
  } else {
    unwrap(await db(c).from('services').insert({ ...s, catalog_item_id: itemId, business_id: c.var.businessId }), 'services:insert');
  }
}

// ---------- Articles ----------
catalogRoutes.get('/catalog', async (c) => {
  const { page, limit, q, kind } = parseQuery(c, listQuery);
  const [from, to] = rangeOf(page, limit);
  let query = db(c).from('catalog_items').select('*').eq('business_id', c.var.businessId).is('deleted_at', null);
  if (kind) query = query.eq('kind', kind);
  if (q) query = query.ilike('name', `%${q.replace(/[%_,()\\]/g, ' ')}%`);
  const rows = unwrap(await query.order('created_at', { ascending: false }).range(from, to), 'catalog:list') as Row[];
  const { items, meta } = paginate(rows, page, limit);
  return ok(c, await serialize(c, items), meta);
});

/** Synchronise l'assistant avec le catalogue : indexe les articles jamais indexés (ex. ajoutés en SQL). Rappeler tant que remaining > 0. */
catalogRoutes.post('/catalog/reindex', async (c) => {
  try {
    return ok(c, await reindexMissing(c.env, c.var.businessId));
  } catch (e) {
    if (e instanceof AiUnavailableError) throw new ApiError(503, 'ia_indisponible', "L'assistant est momentanément indisponible. Réessayez dans quelques minutes.");
    throw e;
  }
});

catalogRoutes.get('/catalog/:id', async (c) => {
  const item = await getItem(c, idParam(c, 'id', 'Article'));
  return ok(c, (await serialize(c, [item]))[0]);
});

catalogRoutes.post('/catalog', async (c) => {
  const body = await parseBody(c, createSchema);
  const isService = body.kind === 'service';
  if (!isService && body.service) throw new ApiError(422, 'donnees_invalides', 'La durée ne concerne que les services.');
  const { service, ...fields } = body;
  const inserted = unwrap(
    await db(c).from('catalog_items').insert({
      ...fields,
      // un service n'a pas de stock ; jamais de business_id venant du client : il vient du JWT
      stock_quantity: isService ? null : fields.stock_quantity,
      business_id: c.var.businessId
    }).select('*').single(), 'catalog:insert'
  ) as Row;
  if (isService) await saveService(c, inserted.id, service ?? serviceSchema.parse({ duration_minutes: 30 }));
  reindex(c, inserted.id);
  return ok(c, (await serialize(c, [inserted]))[0], undefined, 201);
});

catalogRoutes.patch('/catalog/:id', async (c) => {
  const id = idParam(c, 'id', 'Article');
  const body = await parseBody(c, updateSchema);
  const item = await getItem(c, id);
  const { service, ...fields } = body;
  if (service && item.kind !== 'service') throw new ApiError(422, 'donnees_invalides', 'La durée ne concerne que les services.');
  if (item.kind === 'service') delete (fields as Row).stock_quantity;
  let current = item;
  if (Object.keys(fields).length > 0) {
    current = unwrap(
      await db(c).from('catalog_items').update(fields).eq('id', id).eq('business_id', c.var.businessId).is('deleted_at', null).select('*').single(),
      'catalog:update'
    ) as Row;
  }
  if (service) await saveService(c, id, service);
  // stock / disponibilité seuls : pas besoin de recalculer description et embedding
  if (Object.keys(fields).some((k) => k !== 'stock_quantity' && k !== 'is_available')) reindex(c, id);
  return ok(c, (await serialize(c, [current]))[0]);
});

/** Suppression « douce » : l'article disparaît de l'écran et du bot, mais les commandes passées gardent son nom. */
catalogRoutes.delete('/catalog/:id', async (c) => {
  const id = idParam(c, 'id', 'Article');
  const item = await getItem(c, id);
  unwrap(await db(c).from('catalog_items').update({ deleted_at: new Date().toISOString(), is_available: false }).eq('id', id).eq('business_id', c.var.businessId), 'catalog:delete');
  if (item.kind === 'service') {
    unwrap(await db(c).from('services').update({ is_active: false }).eq('catalog_item_id', id).eq('business_id', c.var.businessId), 'services:deactivate');
  }
  return ok(c, { id });
});

// ---------- Images (upload direct vers Supabase Storage par URL signée : le Worker ne transporte pas les fichiers) ----------
catalogRoutes.post('/catalog/:id/images/upload-url', async (c) => {
  const id = idParam(c, 'id', 'Article');
  const { content_type } = await parseBody(c, z.object({ content_type: z.enum(['image/jpeg', 'image/png', 'image/webp']) }).strict());
  await getItem(c, id);
  const count = unwrap(await db(c).from('catalog_item_images').select('id').eq('business_id', c.var.businessId).eq('item_id', id), 'images:count') as Row[];
  if (count.length >= MAX_IMAGES_PER_ITEM) {
    throw new ApiError(409, 'trop_de_photos', `Vous pouvez ajouter ${MAX_IMAGES_PER_ITEM} photos au maximum par article.`);
  }
  const path = `${imagePrefix(c.var.businessId, id)}${crypto.randomUUID()}.${IMAGE_TYPES[content_type]}`;
  const { data, error } = await db(c).storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'signed-upload', message: error?.message }));
    throw new ApiError(502, 'stockage_indisponible', "Impossible d'envoyer la photo pour le moment. Réessayez.");
  }
  return ok(c, { bucket: BUCKET, path, token: data.token });
});

catalogRoutes.post('/catalog/:id/images', async (c) => {
  const id = idParam(c, 'id', 'Article');
  const { storage_path } = await parseBody(c, z.object({ storage_path: z.string().min(10).max(300) }).strict());
  await getItem(c, id);
  assertOwnPath(storage_path, c.var.businessId, id);
  // la photo doit réellement avoir été envoyée
  const probe = await db(c).storage.from(BUCKET).createSignedUrl(storage_path, 60);
  if (probe.error || !probe.data) throw new ApiError(422, 'photo_absente', "La photo n'a pas été envoyée. Réessayez.");
  const existing = unwrap(await db(c).from('catalog_item_images').select('id').eq('business_id', c.var.businessId).eq('item_id', id), 'images:count') as Row[];
  if (existing.length >= MAX_IMAGES_PER_ITEM) throw new ApiError(409, 'trop_de_photos', `Vous pouvez ajouter ${MAX_IMAGES_PER_ITEM} photos au maximum par article.`);
  const row = unwrap(
    await db(c).from('catalog_item_images').insert({ business_id: c.var.businessId, item_id: id, storage_path, position: existing.length }).select('*').single(),
    'images:insert'
  ) as Row;
  reindex(c, id); // la description automatique tient compte des photos
  return ok(c, (await loadImages(c, [id])).get(id)?.find((i) => i.id === row.id), undefined, 201);
});

async function getImage(c: Ctx, itemId: string, imageId: string): Promise<Row> {
  await getItem(c, itemId);
  const row = unwrap(
    await db(c).from('catalog_item_images').select('*').eq('id', imageId).eq('item_id', itemId).eq('business_id', c.var.businessId).maybeSingle(), 'images:get'
  ) as Row | null;
  if (!row) throw new ApiError(404, 'introuvable', 'Photo introuvable.');
  return row;
}

catalogRoutes.delete('/catalog/:id/images/:imageId', async (c) => {
  const itemId = idParam(c, 'id', 'Article');
  const imageId = idParam(c, 'imageId', 'Photo');
  const img = await getImage(c, itemId, imageId);
  unwrap(await db(c).from('catalog_item_images').delete().eq('id', imageId).eq('business_id', c.var.businessId), 'images:delete');
  const paths = [img.storage_path, img.enhanced_storage_path].filter(Boolean) as string[];
  background(c, db(c).storage.from(BUCKET).remove(paths));
  reindex(c, itemId);
  return ok(c, { id: imageId });
});

/** Bouton « Améliorer l'image » : télécharge la photo, appelle ai.enhanceImage (IA-3), range le résultat à côté de l'original. */
catalogRoutes.post('/catalog/:id/images/:imageId/enhance', async (c) => {
  const itemId = idParam(c, 'id', 'Article');
  const imageId = idParam(c, 'imageId', 'Photo');
  const img = await getImage(c, itemId, imageId);
  const dl = await db(c).storage.from(BUCKET).download(img.storage_path);
  if (dl.error || !dl.data) throw new ApiError(502, 'stockage_indisponible', "Impossible de lire la photo pour le moment. Réessayez.");
  const mime = dl.data.type || 'image/jpeg';
  let enhanced: { data: ArrayBuffer; mime: string };
  try {
    enhanced = await aiService(c.env).enhanceImage(await dl.data.arrayBuffer(), mime);
  } catch (e) {
    if (e instanceof AiUnavailableError) {
      throw new ApiError(503, 'ia_indisponible', "L'amélioration des photos est momentanément indisponible. Votre photo d'origine est conservée, réessayez plus tard.");
    }
    throw e;
  }
  const ext = enhanced.mime === 'image/png' ? 'png' : enhanced.mime === 'image/webp' ? 'webp' : 'jpg';
  const enhancedPath = `${imagePrefix(c.var.businessId, itemId)}enhanced-${crypto.randomUUID()}.${ext}`;
  const up = await db(c).storage.from(BUCKET).upload(enhancedPath, enhanced.data, { contentType: enhanced.mime, upsert: false });
  if (up.error) throw new ApiError(502, 'stockage_indisponible', "Impossible d'enregistrer la photo améliorée. Réessayez.");
  unwrap(await db(c).from('catalog_item_images').update({ enhanced_storage_path: enhancedPath }).eq('id', imageId).eq('business_id', c.var.businessId), 'images:enhance');
  // l'ancienne version améliorée (s'il y en avait une) est supprimée pour ne pas encombrer le stockage
  if (img.enhanced_storage_path) background(c, db(c).storage.from(BUCKET).remove([img.enhanced_storage_path]));
  reindex(c, itemId);
  return ok(c, (await loadImages(c, [itemId])).get(itemId)?.find((i) => i.id === imageId));
});
