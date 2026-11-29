/**
 * Rappels de rendez-vous. Appelée par IA-5 (`cron/index.ts` → handleScheduled), par exemple toutes les heures.
 *  - sélectionne les rendez-vous confirmés dont le début est dans [maintenant + 1 h ; maintenant + 24 h] et sans rappel envoyé ;
 *  - dans la fenêtre de 24 h du client : message libre ; sinon : modèle approuvé « rappel_rdv » ;
 *  - ne contacte jamais un client qui a dit STOP ;
 *  - marque `reminder_sent_at` uniquement après un envoi réussi (un échec sera retenté au passage suivant).
 */
import type { Bindings } from "../env";
import { ctxFor, notify, TEMPLATES } from "./actions";
import type { EngineDeps } from "./deps";
import { defaultDeps } from "./wiring";
import { formatDateFr, formatDateTimeFr, isoToLocalHHMM, localDateString } from "./text";

export interface ReminderStats { due: number; sent: number; skipped: number; failed: number }

export const REMINDER_MIN_LEAD_MIN = 60;
export const REMINDER_HORIZON_H = 24;

export async function sendAppointmentRemindersWith(deps: EngineDeps): Promise<ReminderStats> {
  const now = deps.now();
  const from = new Date(now.getTime() + REMINDER_MIN_LEAD_MIN * 60_000).toISOString();
  const to = new Date(now.getTime() + REMINDER_HORIZON_H * 3600_000).toISOString();
  const due = (await deps.store.findDueAppointments(from, to)).filter((a) => a.status === "confirmed" && !a.reminderSentAt);
  const stats: ReminderStats = { due: due.length, sent: 0, skipped: 0, failed: 0 };

  for (const appt of due) {
    try {
      const contact = await deps.store.getContact(appt.contactId);
      const conv = contact ? await deps.store.getLatestConversationForContact(contact.id) : null;
      const bot = conv ? await deps.store.getBotContext(conv.botId) : null;
      if (!contact || !conv || !bot || bot.business.id !== appt.businessId) { stats.skipped++; continue; }
      const access = await deps.getBotAccess(bot.bot.id);
      if (!access.allowed) { stats.skipped++; continue; }
      const service = (await deps.store.listServices(bot.business.id)).find((s) => s.id === appt.serviceId);
      const serviceName = service?.item.name ?? "Rendez-vous";
      const c = ctxFor(deps, bot, contact, conv, `reminder:${appt.id}`);
      const text = `⏰ Rappel : ${serviceName}, ${formatDateTimeFr(appt.startsAt)} chez ${bot.business.businessName}.\nPour annuler ou reporter, répondez « annuler mon rendez-vous ».`;
      const result = await notify(c, text, {
        name: TEMPLATES.appointmentReminder,
        variables: [contact.displayName ?? "client", serviceName, formatDateFr(localDateString(new Date(appt.startsAt))), isoToLocalHHMM(appt.startsAt), bot.business.businessName]
      });
      if (result === "skipped") { stats.skipped++; continue; }
      await deps.store.updateAppointment(appt.id, { reminderSentAt: now.toISOString() });
      stats.sent++;
    } catch (e) {
      stats.failed++;
      deps.log("error", "reminder_failed", { appointmentId: appt.id, error: String((e as Error).message) });
    }
  }
  return stats;
}

export async function sendAppointmentReminders(env: Bindings): Promise<ReminderStats> {
  return sendAppointmentRemindersWith(defaultDeps(env));
}

// ---------------------------------------------------------------------------
// Relances Click-to-WhatsApp (section 7) : priorité à la fenêtre gratuite de l'entrée publicitaire
// ---------------------------------------------------------------------------

export interface FollowUpStats { candidates: number; sent: number; skipped: number; failed: number }

/**
 * Une seule relance douce par conversation, pour les clients arrivés par une publicité Click-to-WhatsApp, encore dans la
 * fenêtre gratuite, qui n'ont pas écrit depuis 3 h à 23 h (donc encore dans la fenêtre de 24 h : message libre, aucun modèle).
 * Pas de contenu promotionnel : un simple rappel de service. Au-delà de 24 h, un modèle « marketing » exigerait
 * `marketing_consent_at` : non géré ici volontairement (voir docs/TEMPLATES_WHATSAPP.md).
 * À appeler toutes les heures (même cron que les rappels de rendez-vous).
 */
export async function sendFollowUpsWith(deps: EngineDeps): Promise<FollowUpStats> {
  const now = deps.now();
  const from = new Date(now.getTime() - 23 * 3600_000).toISOString();
  const to = new Date(now.getTime() - 3 * 3600_000).toISOString();
  const convs = (await deps.store.findFollowUpCandidates(now.toISOString(), from, to)).filter((c) => !c.state?.followUpSentAt);
  const stats: FollowUpStats = { candidates: convs.length, sent: 0, skipped: 0, failed: 0 };
  for (const conv of convs) {
    try {
      const contact = await deps.store.getContact(conv.contactId);
      const bot = await deps.store.getBotContext(conv.botId);
      if (!contact || !bot || contact.optedOutAt) { stats.skipped++; continue; }
      if (!(await deps.getBotAccess(bot.bot.id)).allowed) { stats.skipped++; continue; }
      const c = ctxFor(deps, bot, contact, conv, `followup:${conv.id}`);
      const cart = conv.state?.cart ?? [];
      const text = cart.length
        ? `Bonjour 😊 Votre panier chez ${bot.business.businessName} est toujours là (${cart.length} article${cart.length > 1 ? "s" : ""}). Souhaitez-vous finaliser votre commande ? Répondez « commander ».`
        : `Bonjour 😊 Avez-vous trouvé ce que vous cherchiez chez ${bot.business.businessName} ? Écrivez « menu » pour voir les options, ou « commerçant » pour parler à quelqu'un.`;
      const r = await notify(c, text); // pas de modèle : texte libre dans la fenêtre uniquement
      if (r === "skipped") { stats.skipped++; continue; }
      await deps.store.updateConversation(conv.id, { state: { ...conv.state, followUpSentAt: now.toISOString() } });
      stats.sent++;
    } catch (e) {
      stats.failed++;
      deps.log("error", "followup_failed", { conversationId: conv.id, error: String((e as Error).message) });
    }
  }
  return stats;
}

export async function sendFollowUps(env: Bindings): Promise<FollowUpStats> {
  return sendFollowUpsWith(defaultDeps(env));
}
