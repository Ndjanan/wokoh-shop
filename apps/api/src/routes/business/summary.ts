import { Hono } from 'hono';
import { db, ok, startOfTodayWat, unwrap, unwrapCount } from './http';
import type { BusinessEnv, Row } from './types';

export const summaryRoutes = new Hono<BusinessEnv>();

// « À traiter » = commandes qui demandent encore une action du commerçant.
const PENDING_ORDER_STATUSES = ['awaiting_payment', 'paid', 'preparing'];

/** Accueil : conversations du jour, commandes en attente, rendez-vous à venir. Données réelles uniquement. */
summaryRoutes.get('/summary', async (c) => {
  const mid = c.var.businessId;
  const todayStart = startOfTodayWat().toISOString();
  const now = new Date().toISOString();
  const head = { count: 'exact', head: true } as const;

  const [conversationsToday, handoverWaiting, ordersPending, awaitingPayment, upcomingCount] = await Promise.all([
    db(c).from('conversations').select('id', head).eq('business_id', mid).gte('last_message_at', todayStart),
    db(c).from('conversations').select('id', head).eq('business_id', mid).eq('status', 'human_handover'),
    db(c).from('orders').select('id', head).eq('business_id', mid).is('deleted_at', null).in('status', PENDING_ORDER_STATUSES),
    db(c).from('orders').select('id', head).eq('business_id', mid).is('deleted_at', null).eq('status', 'awaiting_payment'),
    db(c).from('appointments').select('id', head).eq('business_id', mid).gte('starts_at', now).in('status', ['confirmed', 'rescheduled'])
  ]);

  const [nextAppointments, pendingOrders, bots] = await Promise.all([
    db(c).from('appointments').select('id, starts_at, ends_at, status, contact_id').eq('business_id', mid).gte('starts_at', now).in('status', ['confirmed', 'rescheduled']).order('starts_at', { ascending: true }).limit(5),
    db(c).from('orders').select('id, order_number, status, total_xaf, customer_name, created_at').eq('business_id', mid).is('deleted_at', null).in('status', PENDING_ORDER_STATUSES).order('created_at', { ascending: false }).limit(5),
    db(c).from('bots').select('is_enabled, status').eq('business_id', mid).maybeSingle()
  ]);

  const appts = unwrap(nextAppointments, 'summary:appointments') as Row[];
  const contactIds = [...new Set(appts.map((a) => a.contact_id).filter(Boolean))];
  const contacts = contactIds.length
    ? (unwrap(await db(c).from('contacts').select('id, display_name').eq('business_id', mid).in('id', contactIds), 'summary:contacts') as Row[])
    : [];
  const nameOf = new Map(contacts.map((x) => [x.id, x.display_name ?? null]));
  const bot = unwrap(bots, 'summary:bot') as Row | null;

  return ok(c, {
    conversations_today: unwrapCount(conversationsToday, 'summary:conversations'),
    handover_waiting: unwrapCount(handoverWaiting, 'summary:handover'),
    orders_pending: unwrapCount(ordersPending, 'summary:orders'),
    orders_awaiting_payment: unwrapCount(awaitingPayment, 'summary:awaiting'),
    upcoming_appointments: unwrapCount(upcomingCount, 'summary:upcoming'),
    next_appointments: appts.map((a) => ({ id: a.id, starts_at: a.starts_at, ends_at: a.ends_at, status: a.status, contact_name: nameOf.get(a.contact_id) ?? null })),
    pending_orders: (unwrap(pendingOrders, 'summary:pending') as Row[]).map((o) => ({
      id: o.id, order_number: o.order_number, status: o.status, total_xaf: o.total_xaf, customer_name: o.customer_name ?? null, created_at: o.created_at
    })),
    bot: bot ? { is_enabled: !!bot.is_enabled, status: bot.status } : null,
    generated_at: now
  });
});
