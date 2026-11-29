import { Hono } from 'hono';
import { z } from 'zod';
import type { OrderStatus } from '../../../../../packages/shared/src/contracts';
import { markPaymentReceived } from './adapters';
import { audit, db, getOwned, idParam, ok, pageSchema, paginate, parseBody, parseQuery, rangeOf, unwrap, type Ctx } from './http';
import { ApiError, type BusinessEnv, type Row } from './types';

export const orderRoutes = new Hono<BusinessEnv>();

const STATUSES = ['awaiting_payment', 'paid', 'preparing', 'delivered', 'cancelled'] as const;

/**
 * Transitions autorisées depuis l'écran. « paid » n'y figure JAMAIS : un paiement n'est « reçu » que par le bouton
 * dédié (POST /orders/:id/payment-received), qui passe par IA-2 et prévient le client.
 */
const NEXT: Record<OrderStatus, OrderStatus[]> = {
  awaiting_payment: ['preparing', 'cancelled'], // « preparing » sans paiement = paiement à la livraison / au retrait
  paid: ['preparing', 'delivered', 'cancelled'],
  preparing: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: []
};

const orderOut = (o: Row) => ({
  id: o.id, order_number: o.order_number, status: o.status, delivery_mode: o.delivery_mode, delivery_address: o.delivery_address ?? null,
  customer_name: o.customer_name ?? null, customer_phone: o.customer_phone ?? null, total_xaf: o.total_xaf, paid_at: o.paid_at ?? null,
  created_at: o.created_at, updated_at: o.updated_at
});

const getOrder = (c: Ctx, id: string) => getOwned(c, 'orders', id, 'Commande introuvable.', { softDelete: true });

orderRoutes.get('/orders', async (c) => {
  const { page, limit, status } = parseQuery(c, pageSchema.extend({ status: z.enum(STATUSES).optional() }));
  const [from, to] = rangeOf(page, limit);
  let q = db(c).from('orders').select('*').eq('business_id', c.var.businessId).is('deleted_at', null);
  if (status) q = q.eq('status', status);
  const rows = unwrap(await q.order('created_at', { ascending: false }).range(from, to), 'orders:list') as Row[];
  const { items, meta } = paginate(rows, page, limit);
  return ok(c, items.map(orderOut), meta);
});

orderRoutes.get('/orders/:id', async (c) => {
  const order = await getOrder(c, idParam(c, 'id', 'Commande'));
  const items = unwrap(
    await db(c).from('order_items').select('*').eq('order_id', order.id).eq('business_id', c.var.businessId), 'orders:items'
  ) as Row[];
  return ok(c, {
    ...orderOut(order),
    items: items.map((i) => ({ id: i.id, item_name: i.item_name, variant: i.variant ?? null, quantity: i.quantity, unit_price_xaf: i.unit_price_xaf }))
  });
});

orderRoutes.patch('/orders/:id/status', async (c) => {
  const id = idParam(c, 'id', 'Commande');
  const { status } = await parseBody(c, z.object({ status: z.enum(STATUSES) }).strict());
  const order = await getOrder(c, id);
  if (status === 'paid') {
    throw new ApiError(422, 'utiliser_paiement_recu', 'Pour marquer une commande comme payée, utilisez le bouton « Paiement reçu ».');
  }
  if (!NEXT[order.status as OrderStatus]?.includes(status)) {
    throw new ApiError(409, 'transition_interdite', 'Ce changement de statut n\'est pas possible pour cette commande.');
  }
  const row = unwrap(
    await db(c).from('orders').update({ status }).eq('id', id).eq('business_id', c.var.businessId).eq('status', order.status).select('*').maybeSingle(),
    'orders:status'
  ) as Row | null;
  if (!row) throw new ApiError(409, 'commande_modifiee', 'Cette commande vient d\'être modifiée. Rechargez la page.');
  await audit(c, 'order.status_changed', 'order', id, { from: order.status, to: status });
  return ok(c, orderOut(row));
});

/** Bouton « Paiement reçu » : seul le commerçant, qui a vu l'argent arriver, peut confirmer. IA-2 met à jour et prévient le client. */
orderRoutes.post('/orders/:id/payment-received', async (c) => {
  const id = idParam(c, 'id', 'Commande');
  const order = await getOrder(c, id); // 404 si la commande appartient à un autre commerçant : IA-2 n'est alors jamais appelée
  if (order.status === 'paid') return ok(c, { ...orderOut(order), already_paid: true }); // double clic : sans effet
  if (order.status !== 'awaiting_payment') {
    throw new ApiError(409, 'transition_interdite', 'Cette commande n\'attend pas de paiement.');
  }
  try {
    await markPaymentReceived(c.env, { businessId: c.var.businessId, userId: c.var.userId, orderId: id });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'payment-received', message: String(e) }));
    throw new ApiError(502, 'confirmation_impossible', 'Impossible de confirmer le paiement pour le moment. Réessayez dans un instant.');
  }
  await audit(c, 'order.payment_received', 'order', id);
  const fresh = await getOrder(c, id);
  return ok(c, { ...orderOut(fresh), already_paid: false });
});
