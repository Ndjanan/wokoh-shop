/**
 * Fonctions appelées par le tableau de bord (IA-4) — exportées depuis engine/index.ts.
 *
 * SÉCURITÉ : ces fonctions reçoivent un identifiant de commande / conversation. IA-4 DOIT passer `opts.businessId`
 * (tiré du JWT via requireBusiness) : on vérifie alors que la ressource appartient bien à ce commerçant.
 * Sans `businessId`, aucun contrôle d'appartenance n'est possible (usage interne / cron uniquement).
 */
import { ORDER_STATUS_LABEL_FR, type OrderStatus } from "../../../../packages/shared/src/contracts";
import { inWindow, sendTemplate, sendText, type Ctx } from "./outbox";
import { evidenceCoversOrder, manualPaymentSource, type PaymentEvidence } from "./payments";
import type { EngineDeps } from "./deps";
import { formatXaf } from "./text";
import { emptyState, type ConversationRow, type ContactRow, type BotContext } from "./types";

export class EngineActionError extends Error {
  constructor(public readonly code: "not_found" | "forbidden" | "invalid_state" | "window_closed" | "opted_out" | "payment_mismatch", message: string) { super(message); }
}

export interface ActionOpts { businessId?: string; userId?: string }

/** Noms des modèles WhatsApp (voir docs/TEMPLATES_WHATSAPP.md). */
export const TEMPLATES = {
  orderConfirmation: "confirmation_commande",
  appointmentReminder: "rappel_rdv",
  followUp: "relance_client",
  pickupReady: "retrait_magasin"
} as const;

async function loadOrderCtx(deps: EngineDeps, orderId: string, opts: ActionOpts) {
  const found = await deps.store.getOrder(orderId);
  if (!found) throw new EngineActionError("not_found", "Commande introuvable.");
  if (opts.businessId && found.order.businessId !== opts.businessId) throw new EngineActionError("not_found", "Commande introuvable."); // 404 : on ne révèle pas l'existence
  const contact = await deps.store.getContact(found.order.contactId);
  const conv = (found.order.conversationId ? await deps.store.getConversation(found.order.conversationId) : null) ?? (contact ? await deps.store.getLatestConversationForContact(contact.id) : null);
  if (!contact || !conv) throw new EngineActionError("not_found", "Client introuvable.");
  const bot = await deps.store.getBotContext(conv.botId);
  if (!bot) throw new EngineActionError("not_found", "Bot introuvable.");
  return { ...found, contact, conv, bot };
}

export function ctxFor(deps: EngineDeps, bot: BotContext, contact: ContactRow, conv: ConversationRow, key: string): Ctx {
  return {
    deps, bot, contact, conv, state: conv.state ?? emptyState(), now: deps.now(), seq: 0,
    job: { eventId: key, botId: bot.bot.id, businessId: bot.business.id, from: contact.whatsappId, providerMessageId: key, type: "text", receivedAt: deps.now().toISOString() },
    data: { catalog: async () => [], faqs: async () => [], hours: async () => [], services: async () => [] }
  };
}

/** Envoie `text` dans la fenêtre, sinon le modèle `template` (si fourni), sinon ne fait rien. */
export async function notify(c: Ctx, text: string, template?: { name: string; variables: string[] }): Promise<"sent" | "template" | "skipped"> {
  if (c.contact.optedOutAt) return "skipped"; // STOP : plus aucun envoi
  if (inWindow(c.conv.lastInboundAt, c.now)) return (await sendText(c, text)) ? "sent" : "skipped";
  if (template) return (await sendTemplate(c, template.name, template.variables)) ? "template" : "skipped";
  return "skipped";
}

/** Le commerçant confirme avoir reçu le paiement : commande → `paid`, client prévenu sur WhatsApp. */
export async function confirmPaymentReceived(deps: EngineDeps, orderId: string, opts: ActionOpts = {}, evidence: PaymentEvidence = { source: "manual", confirmedBy: opts.userId }) {
  const { order, contact, conv, bot } = await loadOrderCtx(deps, orderId, opts);
  if (order.status === "paid") return { order, notified: "skipped" as const, alreadyPaid: true };
  if (order.status !== "awaiting_payment") throw new EngineActionError("invalid_state", `Impossible de confirmer un paiement pour une commande « ${ORDER_STATUS_LABEL_FR[order.status]} ».`);
  if (!evidenceCoversOrder(order, evidence)) throw new EngineActionError("payment_mismatch", "Le montant reçu ne couvre pas la commande.");
  const paidAt = deps.now().toISOString();
  await deps.store.updateOrder(order.id, { status: "paid", paidAt });
  await deps.store.insertNotification({ businessId: order.businessId, kind: "order_paid", orderId: order.id, conversationId: conv.id, title: `Commande ${order.orderNumber} payée`, body: `${formatXaf(order.totalXaf)} (${evidence.source})` });
  const c = ctxFor(deps, bot, contact, conv, `order-paid:${order.id}`);
  const text = `✅ Paiement reçu, merci ! Votre commande ${order.orderNumber} (${formatXaf(order.totalXaf)}) est confirmée. ${bot.business.businessName} la prépare.`;
  const notified = await notify(c, text, { name: TEMPLATES.orderConfirmation, variables: [order.customerName ?? "client", order.orderNumber, formatXaf(order.totalXaf), bot.business.businessName] });
  return { order: { ...order, status: "paid" as OrderStatus, paidAt }, notified, alreadyPaid: false };
}

/** Entrée pour une future source automatique de confirmation (voir payments.ts). */
export async function applyPaymentConfirmation(deps: EngineDeps, orderId: string, evidence: PaymentEvidence) {
  return confirmPaymentReceived(deps, orderId, {}, evidence);
}

/** Change le statut (préparation, livraison, annulation) et prévient le client. `paid` passe par confirmPaymentReceived. */
export async function notifyCustomerOrderStatus(deps: EngineDeps, orderId: string, status: OrderStatus, opts: ActionOpts = {}) {
  if (status === "paid") return confirmPaymentReceived(deps, orderId, opts);
  const { order, contact, conv, bot } = await loadOrderCtx(deps, orderId, opts);
  await deps.store.updateOrder(order.id, { status });
  const c = ctxFor(deps, bot, contact, conv, `order-status:${order.id}:${status}`);
  const label = ORDER_STATUS_LABEL_FR[status];
  const body: Record<OrderStatus, string> = {
    awaiting_payment: `Votre commande ${order.orderNumber} est en attente de paiement.`,
    paid: "",
    preparing: `🛠️ Votre commande ${order.orderNumber} est en préparation.`,
    delivered: order.deliveryMode === "delivery" ? `📦 Votre commande ${order.orderNumber} a été livrée. Merci pour votre confiance !` : `📦 Votre commande ${order.orderNumber} a été remise. Merci pour votre confiance !`,
    cancelled: `Votre commande ${order.orderNumber} a été annulée. Écrivez-nous si vous avez une question.`
  };
  const notified = await notify(c, body[status]); // pas de modèle prévu pour ces statuts : hors fenêtre, on ne force rien
  return { order: { ...order, status }, label, notified };
}

/** Commande de retrait prête : modèle « retrait_magasin » si hors fenêtre. */
export async function notifyOrderReadyForPickup(deps: EngineDeps, orderId: string, opts: ActionOpts = {}) {
  const { order, contact, conv, bot } = await loadOrderCtx(deps, orderId, opts);
  const c = ctxFor(deps, bot, contact, conv, `order-pickup:${order.id}`);
  const where = [bot.business.address, bot.business.city].filter(Boolean).join(", ");
  const text = `🛍️ Votre commande ${order.orderNumber} est prête ! Vous pouvez venir la retirer chez ${bot.business.businessName}${where ? ` (${where})` : ""}.`;
  return notify(c, text, { name: TEMPLATES.pickupReady, variables: [order.customerName ?? "client", order.orderNumber, bot.business.businessName, where || bot.business.businessName] });
}

async function loadConv(deps: EngineDeps, conversationId: string, opts: ActionOpts) {
  const conv = await deps.store.getConversation(conversationId);
  if (!conv || (opts.businessId && conv.businessId !== opts.businessId)) throw new EngineActionError("not_found", "Conversation introuvable.");
  const [contact, bot] = await Promise.all([deps.store.getContact(conv.contactId), deps.store.getBotContext(conv.botId)]);
  if (!contact || !bot) throw new EngineActionError("not_found", "Conversation introuvable.");
  return { conv, contact, bot };
}

/** Réponse manuelle du commerçant. Le bot se met en pause pour ne pas parler par-dessus. Hors fenêtre de 24 h : refusé (aucun modèle libre n'existe). */
export async function sendBusinessReply(deps: EngineDeps, conversationId: string, text: string, opts: ActionOpts = {}) {
  const clean = text.trim();
  if (!clean) throw new EngineActionError("invalid_state", "Le message est vide.");
  const { conv, contact, bot } = await loadConv(deps, conversationId, opts);
  if (contact.optedOutAt) throw new EngineActionError("opted_out", "Ce client s'est désinscrit (STOP) : aucun message ne peut lui être envoyé.");
  if (!inWindow(conv.lastInboundAt, deps.now())) throw new EngineActionError("window_closed", "La fenêtre de 24 h est fermée : seul un modèle WhatsApp approuvé peut être envoyé. Attendez un nouveau message du client.");
  const key = `business:${conv.id}:${deps.now().getTime()}`;
  const r = await deps.messenger.sendText({ botId: bot.bot.id, to: contact.whatsappId, text: clean, idempotencyKey: key });
  await deps.store.insertMessage({ conversationId: conv.id, businessId: bot.business.id, providerMessageId: r.providerMessageId, direction: "outbound", sender: "business", contentType: "text", body: clean, deliveryStatus: "sent" });
  const patch: Parameters<typeof deps.store.updateConversation>[1] = { lastMessageAt: deps.now().toISOString() };
  if (conv.status !== "human_handover") { patch.status = "human_handover"; patch.humanHandoverAt = deps.now().toISOString(); }
  await deps.store.updateConversation(conv.id, patch);
  return { providerMessageId: r.providerMessageId };
}

/** Le commerçant rend la main au bot. */
export async function resumeBot(deps: EngineDeps, conversationId: string, opts: ActionOpts = {}) {
  const { conv } = await loadConv(deps, conversationId, opts);
  await deps.store.updateConversation(conv.id, { status: "open", humanHandoverAt: null, state: { ...emptyState(), cart: [], lastProcessedProviderId: conv.state?.lastProcessedProviderId } });
  return { status: "open" as const };
}

