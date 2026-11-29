import { beforeEach, describe, expect, it } from "vitest";
import { applyPaymentConfirmation, confirmPaymentReceived, EngineActionError, notifyCustomerOrderStatus, resumeBot, sendBusinessReply, TEMPLATES } from "../../apps/api/src/engine/actions";
import { sendAppointmentRemindersWith, sendFollowUpsWith } from "../../apps/api/src/engine/cron";
import { makeWorld, type World } from "./helpers";

let w: World;
async function withOrder() {
  await w.say("Bonjour"); // crée contact + conversation (fenêtre ouverte)
  const contact = w.store.contacts[0], conv = w.store.conversations[0];
  return w.store.createOrder({ businessId: "m1", contactId: contact.id, conversationId: conv.id, status: "awaiting_payment", deliveryMode: "pickup", customerName: "Awa", customerPhone: "+237670000001", totalXaf: 30000 }, [], "CMD-TEST01") as Promise<any>;
}
beforeEach(() => { w = makeWorld(); });

describe("confirmation de paiement", () => {
  it("passe la commande à « paid » et prévient le client dans la fenêtre", async () => {
    const o = await withOrder(); w.messenger.clear();
    const res = await confirmPaymentReceived(w.deps, o.id, { businessId: "m1" });
    expect(res.order.status).toBe("paid");
    expect(w.store.orders[0].order.status).toBe("paid");
    expect(w.messenger.last()).toContain("Paiement reçu");
    expect(w.messenger.sent[0].kind).toBe("text");
  });
  it("hors fenêtre de 24 h : utilise le modèle approuvé", async () => {
    const o = await withOrder(); w.messenger.clear();
    w.store.conversations[0].lastInboundAt = "2026-11-10T08:00:00Z";
    await confirmPaymentReceived(w.deps, o.id, { businessId: "m1" });
    expect(w.messenger.sent[0]).toMatchObject({ kind: "template", template: TEMPLATES.orderConfirmation });
    expect(w.messenger.sent[0].vars).toContain("CMD-TEST01");
  });
  it("client désinscrit (STOP) : commande payée mais aucun message", async () => {
    const o = await withOrder(); w.messenger.clear();
    w.store.contacts[0].optedOutAt = "2026-11-01T00:00:00Z";
    await confirmPaymentReceived(w.deps, o.id);
    expect(w.messenger.sent).toHaveLength(0);
    expect(w.store.orders[0].order.status).toBe("paid");
  });
  it("refuse la commande d'un autre commerçant (isolation)", async () => {
    const o = await withOrder();
    await expect(confirmPaymentReceived(w.deps, o.id, { businessId: "autre" })).rejects.toMatchObject({ code: "not_found" });
    expect(w.store.orders[0].order.status).toBe("awaiting_payment");
  });
  it("est idempotente : un second clic ne renvoie rien", async () => {
    const o = await withOrder();
    await confirmPaymentReceived(w.deps, o.id, { businessId: "m1" }); w.messenger.clear();
    const again = await confirmPaymentReceived(w.deps, o.id, { businessId: "m1" });
    expect(again.alreadyPaid).toBe(true);
    expect(w.messenger.sent).toHaveLength(0);
  });
  it("une preuve automatique insuffisante est refusée", async () => {
    const o = await withOrder();
    await expect(applyPaymentConfirmation(w.deps, o.id, { source: "mtn_momo", amountXaf: 1000 })).rejects.toMatchObject({ code: "payment_mismatch" });
    const ok = await applyPaymentConfirmation(w.deps, o.id, { source: "mtn_momo", amountXaf: 30000, reference: "TX1" });
    expect(ok.order.status).toBe("paid");
  });
  it("statuts suivants : préparation, livraison", async () => {
    const o = await withOrder(); w.messenger.clear();
    await confirmPaymentReceived(w.deps, o.id); w.messenger.clear();
    await notifyCustomerOrderStatus(w.deps, o.id, "preparing", { businessId: "m1" });
    expect(w.messenger.last()).toContain("en préparation");
    expect(w.store.orders[0].order.status).toBe("preparing");
  });
});

describe("réponse manuelle et reprise du bot", () => {
  it("le commerçant répond : le bot se met en pause", async () => {
    await w.say("Bonjour");
    const convId = w.store.conversations[0].id;
    await sendBusinessReply(w.deps, convId, "Bonjour, la robe est disponible !", { businessId: "m1" });
    expect(w.store.conversations[0].status).toBe("human_handover");
    expect(w.store.messages.some((m) => m.sender === "business")).toBe(true);
    expect(await w.say("Merci")).toBe("");
  });
  it("hors fenêtre de 24 h : refus explicite", async () => {
    await w.say("Bonjour");
    w.store.conversations[0].lastInboundAt = "2026-11-10T08:00:00Z";
    await expect(sendBusinessReply(w.deps, w.store.conversations[0].id, "Salut", { businessId: "m1" })).rejects.toMatchObject({ code: "window_closed" });
  });
  it("jamais vers un client STOP", async () => {
    await w.say("STOP");
    await expect(sendBusinessReply(w.deps, w.store.conversations[0].id, "Salut")).rejects.toMatchObject({ code: "opted_out" });
  });
  it("autre commerçant : introuvable", async () => {
    await w.say("Bonjour");
    await expect(sendBusinessReply(w.deps, w.store.conversations[0].id, "Salut", { businessId: "autre" })).rejects.toMatchObject({ code: "not_found" });
  });
  it("resumeBot rend la main au bot", async () => {
    await w.say("je veux parler au commerçant");
    await resumeBot(w.deps, w.store.conversations[0].id, { businessId: "m1" });
    expect(w.store.conversations[0].status).toBe("open");
    expect(await w.say("Bonjour")).toContain("Chez Mado");
  });
});

describe("rappels de rendez-vous (cron)", () => {
  async function appt(hoursAhead: number) {
    await w.say("Bonjour");
    const start = new Date(w.clock.now.getTime() + hoursAhead * 3600_000);
    return w.store.createAppointment({ businessId: "m1", contactId: w.store.contacts[0].id, serviceId: "s1", startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3600_000).toISOString(), status: "confirmed" });
  }
  it("envoie un texte libre dans la fenêtre, une seule fois", async () => {
    const a = await appt(5); w.messenger.clear();
    const s1 = await sendAppointmentRemindersWith(w.deps);
    expect(s1).toMatchObject({ due: 1, sent: 1 });
    expect(w.messenger.last()).toContain("Rappel");
    expect(w.store.appointments[0].reminderSentAt).toBeTruthy();
    const s2 = await sendAppointmentRemindersWith(w.deps);
    expect(s2.sent).toBe(0);
    expect(a.id).toBeTruthy();
  });
  it("hors fenêtre : modèle « rappel_rdv »", async () => {
    await appt(5); w.messenger.clear();
    w.store.conversations[0].lastInboundAt = "2026-11-10T08:00:00Z";
    await sendAppointmentRemindersWith(w.deps);
    expect(w.messenger.sent[0]).toMatchObject({ kind: "template", template: TEMPLATES.appointmentReminder });
    expect(w.messenger.sent[0].vars).toHaveLength(5);
  });
  it("jamais de rappel à un client STOP, ni trop tôt, ni pour un rendez-vous annulé", async () => {
    await appt(5); w.messenger.clear();
    w.store.contacts[0].optedOutAt = "2026-11-01T00:00:00Z";
    expect((await sendAppointmentRemindersWith(w.deps)).sent).toBe(0);
    w.store.contacts[0].optedOutAt = null;
    w.store.appointments[0].startsAt = new Date(w.clock.now.getTime() + 40 * 3600_000).toISOString();
    expect((await sendAppointmentRemindersWith(w.deps)).due).toBe(0);
    w.store.appointments[0].startsAt = new Date(w.clock.now.getTime() + 5 * 3600_000).toISOString();
    w.store.appointments[0].status = "cancelled";
    expect((await sendAppointmentRemindersWith(w.deps)).sent).toBe(0);
  });
  it("un envoi qui échoue n'est pas marqué comme envoyé (nouvel essai au prochain passage)", async () => {
    await appt(5); w.messenger.failNext = 1;
    const s = await sendAppointmentRemindersWith(w.deps);
    expect(s.failed).toBe(1);
    expect(w.store.appointments[0].reminderSentAt).toBeFalsy();
  });
});

describe("relance Click-to-WhatsApp", () => {
  it("une seule relance douce, dans la fenêtre gratuite et la fenêtre de 24 h", async () => {
    await w.say("Bonjour", { referral: { source: "click_to_whatsapp", adId: "ad1" } });
    expect(w.store.conversations[0].entryPointExpiresAt).toBeTruthy();
    w.clock.now = new Date(w.clock.now.getTime() + 5 * 3600_000); w.messenger.clear();
    const s = await sendFollowUpsWith(w.deps);
    expect(s.sent).toBe(1);
    expect(w.messenger.last()).toContain("Chez Mado");
    expect((await sendFollowUpsWith(w.deps)).sent).toBe(0);
  });
  it("pas de relance pour un client qui n'est pas venu d'une publicité", async () => {
    await w.say("Bonjour"); w.clock.now = new Date(w.clock.now.getTime() + 5 * 3600_000);
    expect((await sendFollowUpsWith(w.deps)).candidates).toBe(0);
  });
  it("jamais de relance après STOP", async () => {
    await w.say("Bonjour", { referral: { source: "click_to_whatsapp" } });
    w.store.contacts[0].optedOutAt = "2026-11-23T08:30:00Z"; w.clock.now = new Date(w.clock.now.getTime() + 5 * 3600_000);
    expect((await sendFollowUpsWith(w.deps)).sent).toBe(0);
  });
});
export { EngineActionError };
