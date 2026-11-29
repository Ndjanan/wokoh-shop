import { Hono } from 'hono';
import { z } from 'zod';
import { audit, db, getOwned, idParam, ok, parseBody, parseQuery, startOfTodayWat, unwrap } from './http';
import { ApiError, type BusinessEnv, type Row } from './types';
import { hhmm, timeSchema } from './validators';

export const scheduleRoutes = new Hono<BusinessEnv>();

// ---------- Rendez-vous ----------
const rangeQuery = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  status: z.enum(['confirmed', 'cancelled', 'rescheduled', 'done']).optional()
});

scheduleRoutes.get('/appointments', async (c) => {
  const { from, to, status } = parseQuery(c, rangeQuery);
  const start = from ?? startOfTodayWat().toISOString();
  const end = to ?? new Date(new Date(start).getTime() + 14 * 86_400_000).toISOString();
  if (new Date(end).getTime() - new Date(start).getTime() > 62 * 86_400_000) {
    throw new ApiError(422, 'periode_trop_longue', 'Choisissez une période de deux mois maximum.');
  }
  let q = db(c).from('appointments').select('*').eq('business_id', c.var.businessId).gte('starts_at', start).lt('starts_at', end);
  if (status) q = q.eq('status', status);
  const rows = unwrap(await q.order('starts_at', { ascending: true }).limit(500), 'appointments:list') as Row[];

  const contactIds = [...new Set(rows.map((r) => r.contact_id).filter(Boolean))];
  const serviceIds = [...new Set(rows.map((r) => r.service_id).filter(Boolean))];
  const contacts = contactIds.length
    ? (unwrap(await db(c).from('contacts').select('id, display_name, whatsapp_id').eq('business_id', c.var.businessId).in('id', contactIds), 'appointments:contacts') as Row[])
    : [];
  const services = serviceIds.length
    ? (unwrap(await db(c).from('services').select('id, catalog_item_id, duration_minutes').eq('business_id', c.var.businessId).in('id', serviceIds), 'appointments:services') as Row[])
    : [];
  const itemIds = services.map((s) => s.catalog_item_id);
  const items = itemIds.length
    ? (unwrap(await db(c).from('catalog_items').select('id, name').eq('business_id', c.var.businessId).in('id', itemIds), 'appointments:items') as Row[])
    : [];
  const contactById = new Map(contacts.map((x) => [x.id, x]));
  const itemName = new Map(items.map((x) => [x.id, x.name]));
  const serviceById = new Map(services.map((s) => [s.id, { id: s.id, name: itemName.get(s.catalog_item_id) ?? 'Service', duration_minutes: s.duration_minutes }]));

  return ok(c, rows.map((r) => ({
    id: r.id, starts_at: r.starts_at, ends_at: r.ends_at, status: r.status,
    contact: contactById.get(r.contact_id) ? { id: r.contact_id, display_name: contactById.get(r.contact_id)!.display_name ?? null, whatsapp_id: contactById.get(r.contact_id)!.whatsapp_id } : null,
    service: serviceById.get(r.service_id) ?? null
  })), { from: start, to: end });
});

/** Le commerçant peut annuler ou marquer « terminé » ; confirmer/déplacer reste l'affaire du bot (IA-2). */
scheduleRoutes.patch('/appointments/:id/status', async (c) => {
  const id = idParam(c, 'id', 'Rendez-vous');
  const { status } = await parseBody(c, z.object({ status: z.enum(['cancelled', 'done']) }).strict());
  const appt = await getOwned(c, 'appointments', id, 'Rendez-vous introuvable.');
  if (!['confirmed', 'rescheduled'].includes(appt.status)) {
    throw new ApiError(409, 'transition_interdite', 'Ce rendez-vous ne peut plus être modifié.');
  }
  const row = unwrap(await db(c).from('appointments').update({ status }).eq('id', id).eq('business_id', c.var.businessId).select('*').single(), 'appointments:status') as Row;
  await audit(c, 'appointment.status_changed', 'appointment', id, { from: appt.status, to: status });
  return ok(c, { id: row.id, status: row.status });
});

// ---------- Services (durée) ----------
scheduleRoutes.get('/services', async (c) => {
  const items = unwrap(
    await db(c).from('catalog_items').select('id, name, price_xaf').eq('business_id', c.var.businessId).eq('kind', 'service').is('deleted_at', null).order('name', { ascending: true }),
    'services:items'
  ) as Row[];
  const ids = items.map((i) => i.id);
  const services = ids.length ? (unwrap(await db(c).from('services').select('*').eq('business_id', c.var.businessId).in('catalog_item_id', ids), 'services:list') as Row[]) : [];
  const byItem = new Map(services.map((s) => [s.catalog_item_id, s]));
  return ok(c, items.map((i) => {
    const s = byItem.get(i.id);
    return { catalog_item_id: i.id, name: i.name, price_xaf: i.price_xaf, duration_minutes: s?.duration_minutes ?? null, buffer_minutes: s?.buffer_minutes ?? 0, is_active: s?.is_active ?? false };
  }));
});

scheduleRoutes.patch('/services/:id', async (c) => {
  const itemId = idParam(c, 'id', 'Service');
  const body = await parseBody(c, z.object({
    duration_minutes: z.number().int().min(5).max(1440).optional(),
    buffer_minutes: z.number().int().min(0).max(240).optional(),
    is_active: z.boolean().optional()
  }).strict());
  const item = await getOwned(c, 'catalog_items', itemId, 'Service introuvable.', { softDelete: true });
  if (item.kind !== 'service') throw new ApiError(404, 'introuvable', 'Service introuvable.');
  const existing = unwrap(await db(c).from('services').select('*').eq('catalog_item_id', itemId).eq('business_id', c.var.businessId).maybeSingle(), 'services:get') as Row | null;
  let row: Row;
  if (existing) {
    row = unwrap(await db(c).from('services').update(body).eq('id', existing.id).eq('business_id', c.var.businessId).select('*').single(), 'services:update') as Row;
  } else {
    if (body.duration_minutes === undefined) throw new ApiError(422, 'donnees_invalides', 'Indiquez la durée du service.');
    row = unwrap(await db(c).from('services').insert({ buffer_minutes: 0, is_active: true, ...body, catalog_item_id: itemId, business_id: c.var.businessId }).select('*').single(), 'services:insert') as Row;
  }
  return ok(c, { catalog_item_id: itemId, duration_minutes: row.duration_minutes, buffer_minutes: row.buffer_minutes, is_active: row.is_active });
});

// ---------- Horaires d'ouverture ----------
// weekday : 0 = dimanche … 6 = samedi (même convention que Date.getDay() et Postgres EXTRACT(DOW)).
const DEFAULT_HOURS = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday, is_closed: weekday === 0, opens_at: '08:00', closes_at: '18:00'
}));

const hoursSchema = z.object({
  hours: z.array(z.object({
    weekday: z.number().int().min(0).max(6),
    is_closed: z.boolean(),
    opens_at: timeSchema.nullable().default(null),
    closes_at: timeSchema.nullable().default(null)
  }).strict()).min(1).max(7)
}).strict().superRefine((v, ctx) => {
  const seen = new Set<number>();
  v.hours.forEach((h, i) => {
    if (seen.has(h.weekday)) ctx.addIssue({ code: 'custom', path: ['hours', i, 'weekday'], message: 'Jour en double' });
    seen.add(h.weekday);
    if (!h.is_closed) {
      if (!h.opens_at || !h.closes_at) ctx.addIssue({ code: 'custom', path: ['hours', i], message: 'Heures manquantes' });
      else if (h.opens_at >= h.closes_at) ctx.addIssue({ code: 'custom', path: ['hours', i], message: "L'ouverture doit être avant la fermeture" });
    }
  });
});

const hoursOut = (r: Row) => ({ weekday: r.weekday, is_closed: !!r.is_closed, opens_at: hhmm(r.opens_at), closes_at: hhmm(r.closes_at) });

scheduleRoutes.get('/opening-hours', async (c) => {
  const rows = unwrap(await db(c).from('opening_hours').select('*').eq('business_id', c.var.businessId).order('weekday', { ascending: true }), 'hours:list') as Row[];
  if (rows.length === 0) return ok(c, DEFAULT_HOURS, { is_default: true });
  const byDay = new Map(rows.map((r) => [r.weekday, hoursOut(r)]));
  return ok(c, DEFAULT_HOURS.map((d) => byDay.get(d.weekday) ?? { weekday: d.weekday, is_closed: true, opens_at: null, closes_at: null }), { is_default: false });
});

scheduleRoutes.put('/opening-hours', async (c) => {
  const { hours } = await parseBody(c, hoursSchema);
  const existing = unwrap(await db(c).from('opening_hours').select('id, weekday').eq('business_id', c.var.businessId), 'hours:existing') as Row[];
  const idByDay = new Map(existing.map((r) => [r.weekday, r.id]));
  for (const h of hours) {
    const values = { weekday: h.weekday, is_closed: h.is_closed, opens_at: h.is_closed ? null : h.opens_at, closes_at: h.is_closed ? null : h.closes_at };
    const id = idByDay.get(h.weekday);
    if (id) unwrap(await db(c).from('opening_hours').update(values).eq('id', id).eq('business_id', c.var.businessId), 'hours:update');
    else unwrap(await db(c).from('opening_hours').insert({ ...values, business_id: c.var.businessId }), 'hours:insert');
  }
  const rows = unwrap(await db(c).from('opening_hours').select('*').eq('business_id', c.var.businessId).order('weekday', { ascending: true }), 'hours:list') as Row[];
  return ok(c, rows.map(hoursOut), { is_default: false });
});
