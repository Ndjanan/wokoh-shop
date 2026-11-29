import { Hono } from 'hono';
import { z } from 'zod';
import { businessReply, resumeBotFor } from './adapters';
import { audit, db, getOwned, idParam, ok, pageSchema, paginate, parseBody, parseQuery, rangeOf, unwrap, type Ctx } from './http';
import { ApiError, type BusinessEnv, type Row } from './types';

export const conversationRoutes = new Hono<BusinessEnv>();

const DAY_MS = 86_400_000;
/** WhatsApp n'autorise les messages libres que pendant 24 h après le dernier message du client (ou 72 h après une pub « Click to WhatsApp »). */
const windowOpen = (conv: Row, now = Date.now()) =>
  (conv.last_inbound_at && now - new Date(conv.last_inbound_at).getTime() < DAY_MS) ||
  (conv.entry_point_expires_at && new Date(conv.entry_point_expires_at).getTime() > now) || false;

async function contactsById(c: Ctx, ids: string[]): Promise<Map<string, Row>> {
  if (ids.length === 0) return new Map();
  const rows = unwrap(
    await db(c).from('contacts').select('id, display_name, whatsapp_id, anonymized_at').eq('business_id', c.var.businessId).in('id', ids), 'contacts:list'
  ) as Row[];
  return new Map(rows.map((r) => [r.id, { id: r.id, display_name: r.display_name ?? null, whatsapp_id: r.anonymized_at ? null : r.whatsapp_id, anonymized: !!r.anonymized_at }]));
}

const previewOf = (m: Row | null) => (!m ? null : m.body || (m.transcription ? `🎤 ${m.transcription}` : m.content_type === 'image' ? '📷 Photo' : m.content_type === 'audio' ? '🎤 Message vocal' : null));

conversationRoutes.get('/conversations', async (c) => {
  const { page, limit, status } = parseQuery(c, pageSchema.extend({
    limit: z.coerce.number().int().min(1).max(30).default(20), // un aperçu est lu par conversation : on borne la page
    status: z.enum(['open', 'human_handover', 'closed']).optional()
  }));
  const [from, to] = rangeOf(page, limit);
  let q = db(c).from('conversations').select('*').eq('business_id', c.var.businessId);
  if (status) q = q.eq('status', status);
  const rows = unwrap(await q.order('last_message_at', { ascending: false }).range(from, to), 'conversations:list') as Row[];
  const { items, meta } = paginate(rows, page, limit);
  const contacts = await contactsById(c, [...new Set(items.map((r) => r.contact_id as string))]);
  const lastMessages = await Promise.all(items.map(async (r) => {
    const m = unwrap(
      await db(c).from('messages').select('body, content_type, transcription, direction, sender, created_at').eq('conversation_id', r.id).eq('business_id', c.var.businessId)
        .order('created_at', { ascending: false }).limit(1), 'conversations:preview'
    ) as Row[];
    return m[0] ?? null;
  }));
  return ok(c, items.map((r, i) => ({
    id: r.id, status: r.status, needs_human: r.status === 'human_handover', last_message_at: r.last_message_at ?? null,
    contact: contacts.get(r.contact_id) ?? null, preview: previewOf(lastMessages[i]), last_sender: lastMessages[i]?.sender ?? null
  })), meta);
});

const getConversation = (c: Ctx, id: string) => getOwned(c, 'conversations', id, 'Conversation introuvable.');

conversationRoutes.get('/conversations/:id', async (c) => {
  const conv = await getConversation(c, idParam(c, 'id', 'Conversation'));
  const contact = (await contactsById(c, [conv.contact_id])).get(conv.contact_id) ?? null;
  return ok(c, { id: conv.id, status: conv.status, needs_human: conv.status === 'human_handover', human_handover_at: conv.human_handover_at ?? null, window_open: windowOpen(conv), contact });
});

conversationRoutes.get('/conversations/:id/messages', async (c) => {
  const id = idParam(c, 'id', 'Conversation');
  const { page, limit } = parseQuery(c, pageSchema.extend({ limit: z.coerce.number().int().min(1).max(100).default(40) }));
  await getConversation(c, id);
  const [from, to] = rangeOf(page, limit);
  const rows = unwrap(
    await db(c).from('messages').select('*').eq('conversation_id', id).eq('business_id', c.var.businessId).order('created_at', { ascending: false }).range(from, to), 'messages:list'
  ) as Row[];
  const { items, meta } = paginate(rows, page, limit);
  // plus récents d'abord côté base (pagination) ; l'écran les remet dans l'ordre de lecture
  return ok(c, items.map((m) => ({
    id: m.id, direction: m.direction, sender: m.sender, content_type: m.content_type, body: m.body ?? null, transcription: m.transcription ?? null,
    delivery_status: m.delivery_status ?? null, created_at: m.created_at
  })), meta);
});

/** Reprendre la main : le message part depuis le numéro du commerçant et le bot se met en retrait (IA-2). */
conversationRoutes.post('/conversations/:id/reply', async (c) => {
  const id = idParam(c, 'id', 'Conversation');
  const { text } = await parseBody(c, z.object({ text: z.string().trim().min(1).max(1000) }).strict());
  await getConversation(c, id);
  try {
    await businessReply(c.env, { businessId: c.var.businessId, userId: c.var.userId, conversationId: id, text });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'business-reply', message: String(e) }));
    throw new ApiError(502, 'envoi_impossible', "Le message n'a pas pu être envoyé. Si le dernier message du client date de plus de 24 h, WhatsApp bloque l'envoi libre.");
  }
  return ok(c, { sent: true });
});

conversationRoutes.post('/conversations/:id/resume-bot', async (c) => {
  const id = idParam(c, 'id', 'Conversation');
  await getConversation(c, id);
  try {
    await resumeBotFor(c.env, { businessId: c.var.businessId, userId: c.var.userId, conversationId: id });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', scope: 'business-api', action: 'resume-bot', message: String(e) }));
    throw new ApiError(502, 'reprise_impossible', "Impossible de rendre la main au bot pour le moment. Réessayez.");
  }
  return ok(c, { resumed: true });
});

// ---------- Suppression des données d'un contact (à la demande du client : protection des données personnelles) ----------
/**
 * Anonymisation : on efface ce qui identifie la personne (numéro, nom, contenu des messages, adresse/téléphone des commandes)
 * mais on garde les lignes de commande (comptabilité du commerçant). Seuls les contacts du commerçant du JWT sont concernés.
 */
conversationRoutes.post('/contacts/:id/erase', async (c) => {
  const id = idParam(c, 'id', 'Client');
  await parseBody(c, z.object({ confirm: z.literal(true) }).strict());
  const contact = await getOwned(c, 'contacts', id, 'Client introuvable.');
  const now = new Date().toISOString();
  const mid = c.var.businessId;

  const convs = unwrap(await db(c).from('conversations').select('id').eq('contact_id', id).eq('business_id', mid), 'erase:conversations') as Row[];
  const convIds = convs.map((r) => r.id);
  if (convIds.length) {
    unwrap(await db(c).from('messages').update({ body: null, transcription: null, media_path: null }).in('conversation_id', convIds).eq('business_id', mid), 'erase:messages');
    unwrap(await db(c).from('conversations').update({ state: {}, status: 'closed' }).in('id', convIds).eq('business_id', mid), 'erase:conversation-state');
  }
  unwrap(await db(c).from('orders').update({ customer_name: 'Client anonymisé', customer_phone: null, delivery_address: null }).eq('contact_id', id).eq('business_id', mid), 'erase:orders');
  unwrap(
    await db(c).from('contacts').update({ whatsapp_id: `anonymise:${id}`, display_name: null, marketing_consent_at: null, anonymized_at: now }).eq('id', id).eq('business_id', mid),
    'erase:contact'
  );
  await audit(c, 'contact.erased', 'contact', id, { conversations: convIds.length, was_anonymized: !!contact.anonymized_at });
  return ok(c, { id, anonymized_at: now });
});
