import { beforeEach, describe, expect, it } from "vitest";
import { makeWorld, type World } from "./helpers";

let w: World;
beforeEach(() => { w = makeWorld(); });

async function orderUntilConfirm() {
  await w.say("Je veux commander la robe wax");   // taille ?
  await w.say("2");                                 // M
  await w.say("2");                                 // quantité
  await w.say("non");                               // pas d'autre article
  await w.say("livraison");
  await w.say("Bastos, rue 1.234, près de la pharmacie");
  await w.say("Awa");
  return w.say("oui");                              // numéro de contact = WhatsApp
}

describe("parcours commande (5.6)", () => {
  it("de la demande à la commande en attente de paiement", async () => {
    const recap = await orderUntilConfirm();
    expect(recap).toContain("Récapitulatif");
    expect(recap).toContain("2 × Robe wax (M)");
    expect(recap).toContain("30 000 FCFA");
    const done = await w.say("oui");
    expect(done).toMatch(/Commande CMD-[A-Z0-9]{6} enregistrée/);
    expect(done).toContain("Payez par MTN MoMo");
    expect(done).toContain("670000009");
    const { order, items } = w.store.orders[0];
    expect(order.status).toBe("awaiting_payment");
    expect(order.totalXaf).toBe(30000);
    expect(order.deliveryMode).toBe("delivery");
    expect(items[0]).toMatchObject({ itemName: "Robe wax", quantity: 2, unitPriceXaf: 15000 });
    expect(w.store.notifications.some((n) => n.kind === "new_order")).toBe(true);
    expect(w.store.conversations[0].state.flow).toBe("idle");
  });
  it("ne marque jamais la commande comme payée toute seule", async () => {
    await orderUntilConfirm(); await w.say("oui");
    const r = await w.say("j'ai payé");
    expect(w.store.orders[0].order.status).toBe("awaiting_payment");
    expect(r).not.toMatch(/paiement reçu|payée/i);
  });
  it("refuse une quantité supérieure au stock (jamais de stock inventé)", async () => {
    await w.say("Je veux commander la robe wax"); await w.say("1");
    const r = await w.say("9");
    expect(r).toContain("Il ne reste que 5");
    expect(w.store.orders).toHaveLength(0);
  });
  it("article en rupture : indisponible, rien n'est ajouté", async () => {
    const r = await w.say("Je veux commander le sac en cuir");
    expect(r).toContain("Indisponible");
    expect(w.store.conversations[0].state.cart).toHaveLength(0);
  });
  it("le prix est relu en base avant l'enregistrement : un prix changé est signalé", async () => {
    await orderUntilConfirm();
    w.store.catalog[0].priceXaf = 20000;
    const r = await w.say("oui");
    expect(r).toContain("Le prix d'un article a changé");
    expect(r).toContain("40 000 FCFA");
    expect(w.store.orders).toHaveLength(0);
  });
  it("retrait en boutique : pas d'adresse demandée", async () => {
    await w.say("Je veux commander le pagne ankara"); await w.say("3"); await w.say("non");
    const r = await w.say("retrait");
    expect(r).toMatch(/nom/i);
    expect(r).not.toMatch(/adresse de livraison/);
  });
  it("annulation en cours de route", async () => {
    await w.say("Je veux commander la robe wax");
    const r = await w.say("annuler");
    expect(r).toContain("annulée");
    expect(w.store.conversations[0].state.flow).toBe("idle");
  });
  it("une question pratique en pleine commande est traitée sans perdre le fil", async () => {
    await w.say("Je veux commander la robe wax");
    const r = await w.say("vous fermez à quelle heure ?");
    expect(r).toContain("Lun–Ven 8h–18h");
    expect(r).toContain("Taille");
  });
  it("numéro après une liste = sélection de l'article", async () => {
    await w.say("1");                      // menu → catalogue ? (menu non affiché) : on passe par « catalogue »
    const r = await w.say("catalogue");
    expect(r).toContain("Robe wax");
    const sel = await w.say("2");
    expect(sel).toContain("Pagne Ankara");
  });
});

describe("recommandation (5.5)", () => {
  it("pose au plus 3 questions puis recommande dans le budget avec une raison", async () => {
    const q1 = await w.say("Que me conseillez-vous pour un mariage ?");
    expect(q1).toMatch(/budget/i);
    const q2 = await w.say("20 000 FCFA");
    expect(q2).toMatch(/préférence/i);
    const r = await w.say("plutôt une robe");
    expect(r).toContain("Robe wax");
    expect(r).toContain("💡");
    expect(r).not.toContain("Sac en cuir"); // en rupture
  });
  it("budget trop bas : le dit honnêtement", async () => {
    await w.say("Que me conseillez-vous pour un mariage ?"); await w.say("1000 FCFA");
    const r = await w.say("non");
    expect(r).toMatch(/rien à proposer/);
  });
  it("les raisons générées par l'IA sont validées ; une raison rejetée est remplacée", async () => {
    w.ai.generateImpl = () => JSON.stringify({ raisons: { "i-robe": "Parfaite et en promotion de 50 %" } });
    await w.say("Que me conseillez-vous pour un mariage ?"); await w.say("20 000 FCFA");
    const r = await w.say("robe");
    expect(r).not.toContain("50 %");
  });
});
