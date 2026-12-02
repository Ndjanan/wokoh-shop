/** Parcours commande (5.6) : panier → variantes → quantité → livraison/retrait → coordonnées → récapitulatif → commande `awaiting_payment`. */
import { randomBytes } from "node:crypto";
import { sendText, type Ctx } from "../outbox";
import { findItemByName, isInStock } from "../search";
import { clip, formatXaf, isNo, isYes, normalize, parseInteger } from "../text";
import type { CartLine, CatalogItem, OrderDraft } from "../types";
import { biz, pickNumber, showItemList, stockLabel, tone } from "./info";

const Y = (c: Ctx, vous: string, tu: string) => (tone(c) === "decontracte" ? tu : vous);
const cartTotal = (cart: CartLine[]) => cart.reduce((s, l) => s + l.unitPriceXaf * l.quantity, 0);
const lineLabel = (l: CartLine) => `${l.quantity} × ${l.name}${Object.keys(l.variant).length ? ` (${Object.values(l.variant).join(", ")})` : ""}`;

const ORDER_PAGE_SIZE = 8;

async function products(c: Ctx): Promise<CatalogItem[]> {
  return (await c.data.catalog()).filter((i) => i.kind === "product");
}

export async function startOrder(c: Ctx, item?: CatalogItem | null, qty?: number | null) {
  if (!c.bot.business.levels.catalog) {
    await sendText(c, Y(c, `Les commandes par WhatsApp ne sont pas activées. Écrivez « commerçant » pour passer commande avec ${biz(c)}.`, `Les commandes par WhatsApp ne sont pas activées. Écris « commerçant » pour commander avec ${biz(c)}.`));
    return;
  }
  const list = await products(c);
  if (!list.length) { await sendText(c, `Aucun article n'est disponible à la commande pour le moment. Écrivez « commerçant » pour contacter ${biz(c)}.`); return; }
  c.state.flow = "order";
  c.state.order = { step: "item" };
  if (item) { await beginItem(c, item, qty ?? null); return; }
  await promptStep(c);
}

export async function promptStep(c: Ctx) {
  const o = c.state.order;
  if (!o) return;
  switch (o.step) {
    case "item": {
      const all = await products(c);
      const pages = Math.max(1, Math.ceil(all.length / ORDER_PAGE_SIZE));
      const page = Math.min(Math.max(o.page ?? 0, 0), pages - 1);
      o.page = page;
      const list = all.slice(page * ORDER_PAGE_SIZE, (page + 1) * ORDER_PAGE_SIZE);
      await showItemList(c, list, Y(c, "Quel article souhaitez-vous commander ? Répondez par le numéro ou le nom :", "Quel article tu veux commander ? Réponds avec le numéro ou le nom :"));
      if (pages > 1) await sendText(c, `Page ${page + 1}/${pages} — ${all.length} articles au total. Écrivez « suite » pour voir la suite${page > 0 ? ", « retour » pour revenir" : ""}, ou directement le nom de l'article.`);
      return;
    }
    case "variants": {
      const { item, variant } = await pendingVariant(c);
      if (!item || !variant) return;
      await sendText(c, `${variant.name} ?\n${variant.options.map((o2, i) => `${i + 1}. ${o2}`).join("\n")}`);
      return;
    }
    case "quantity": await sendText(c, Y(c, "Quelle quantité ?", "Quelle quantité ?")); return;
    case "more": await sendText(c, Y(c, "Souhaitez-vous ajouter un autre article ? (oui / non)", "Tu veux ajouter un autre article ? (oui / non)")); return;
    case "delivery_mode": await sendText(c, "Livraison ou retrait en boutique ?\n1. Livraison\n2. Retrait en boutique"); return;
    case "address": await sendText(c, Y(c, "Quelle est votre adresse de livraison ? (quartier, rue, point de repère)", "C'est quelle adresse de livraison ? (quartier, rue, point de repère)")); return;
    case "name":
      await sendText(c, c.contact.displayName
        ? Y(c, `Je mets la commande au nom de ${c.contact.displayName} ? (oui, ou écrivez un autre nom)`, `Je mets la commande au nom de ${c.contact.displayName} ? (oui, ou écris un autre nom)`)
        : Y(c, "À quel nom dois-je enregistrer la commande ?", "À quel nom je mets la commande ?"));
      return;
    case "phone":
      await sendText(c, Y(c, `Je note ${c.contact.whatsappId} comme numéro de contact ? (oui, ou écrivez un autre numéro)`, `Je note ${c.contact.whatsappId} comme numéro de contact ? (oui, ou écris un autre numéro)`));
      return;
    case "confirm": await sendText(c, recap(c)); return;
  }
}

function recap(c: Ctx, note?: string): string {
  const o = c.state.order!;
  const lines = c.state.cart.map((l) => `• ${lineLabel(l)} — ${formatXaf(l.unitPriceXaf * l.quantity)}`);
  const mode = o.deliveryMode === "delivery" ? `Livraison : ${o.address}` : "Retrait en boutique";
  return [
    note ?? "", "🧾 Récapitulatif :", ...lines,
    `Total : ${formatXaf(cartTotal(c.state.cart))}`, mode,
    `Nom : ${o.customerName}`, `Contact : ${o.customerPhone}`,
    "", Y(c, "Confirmez-vous la commande ? (oui / non)", "Tu confirmes la commande ? (oui / non)")
  ].filter((l, i) => l !== "" || i > 0).join("\n");
}

async function pendingVariant(c: Ctx) {
  const p = c.state.order?.pending;
  if (!p) return { item: null, variant: null };
  const [item] = await c.deps.store.getCatalogItems([p.itemId]);
  const variants = (item?.variants ?? []).filter((v) => v.options?.length);
  return { item: item ?? null, variant: variants[p.variantIdx] ?? null, variants };
}

async function beginItem(c: Ctx, item: CatalogItem, qty: number | null) {
  const o = c.state.order!;
  if (!isInStock(item)) {
    await sendText(c, `${item.name} : ${stockLabel(item).replace(/^❌ /, "")}. Choisissez un autre article :`);
    o.step = "item"; await promptStep(c); return;
  }
  o.pending = { itemId: item.id, chosen: {}, variantIdx: 0 };
  const hasVariants = (item.variants ?? []).some((v) => v.options?.length);
  if (hasVariants) { o.step = "variants"; await sendText(c, `*${item.name}* — ${formatXaf(item.priceXaf)}`); await promptStep(c); return; }
  if (qty) { await addToCart(c, item, qty); return; }
  o.step = "quantity"; await sendText(c, `*${item.name}* — ${formatXaf(item.priceXaf)}`); await promptStep(c);
}

async function addToCart(c: Ctx, item: CatalogItem, qty: number) {
  const o = c.state.order!;
  const chosen = o.pending?.chosen ?? {};
  if (item.stockQuantity !== null && qty > item.stockQuantity) {
    await sendText(c, `Il ne reste que ${item.stockQuantity} × ${item.name}. Quelle quantité souhaitez-vous ?`);
    o.step = "quantity"; return;
  }
  const existing = c.state.cart.find((l) => l.itemId === item.id && JSON.stringify(l.variant) === JSON.stringify(chosen));
  if (existing) existing.quantity += qty;
  else c.state.cart.push({ itemId: item.id, name: item.name, variant: chosen, quantity: qty, unitPriceXaf: item.priceXaf });
  o.pending = undefined;
  o.step = "more";
  await sendText(c, `✅ ${qty} × ${item.name}${Object.keys(chosen).length ? ` (${Object.values(chosen).join(", ")})` : ""} ajouté.\nTotal actuel : ${formatXaf(cartTotal(c.state.cart))}`);
  await promptStep(c);
}

export function cancelOrderFlow(c: Ctx) {
  c.state.flow = "idle"; c.state.order = undefined; c.state.cart = [];
}

/** Traite un message pendant le parcours de commande. */
export async function handleOrderStep(c: Ctx, text: string) {
  const o = c.state.order;
  if (!o) { c.state.flow = "idle"; return; }
  const n = normalize(text);
  if (/^(annule|annuler|laisse tomber|stop commande|je n'?en veux plus|cancel)\b/.test(n)) {
    cancelOrderFlow(c);
    await sendText(c, Y(c, "D'accord, commande annulée. Écrivez « menu » si vous avez besoin d'autre chose.", "D'accord, commande annulée. Écris « menu » si tu as besoin d'autre chose."));
    return;
  }
  const list = await products(c);

  switch (o.step) {
    case "item": {
      if (/^(suite|suivant|plus|encore|page suivante|voir plus)$/.test(n)) {
        const pages = Math.max(1, Math.ceil(list.length / ORDER_PAGE_SIZE));
        o.page = ((o.page ?? 0) + 1) % pages;
        await promptStep(c);
        return;
      }
      if (/^(retour|precedent|page precedente)$/.test(n)) { o.page = Math.max(0, (o.page ?? 0) - 1); await promptStep(c); return; }
      if (/\b(toutes?|tous|tout le catalogue|tout le stock|l'?ensemble des articles)\b/.test(n) && !findItemByName(text, list)) {
        await sendText(c, Y(c, "Avec plaisir ! Je prends les articles un par un : choisissez le premier (numéro ou nom), puis je vous proposerai d'ajouter les suivants. Pour une grosse commande, écrivez « commerçant ».", "Avec plaisir ! Je prends les articles un par un : choisis le premier (numéro ou nom), puis je te proposerai d'ajouter les suivants. Pour une grosse commande, écris « commerçant »."));
        return;
      }
      const idx = pickNumber(text, (c.state.shown ?? []).length);
      let item: CatalogItem | null = null;
      if (idx !== null && c.state.shown) item = list.find((i) => i.id === c.state.shown![idx]) ?? null;
      if (!item) item = findItemByName(text, list);
      if (!item) { c.state.misses += 1; await sendText(c, c.state.misses >= 2 ? Y(c, "Je ne trouve pas cet article. Écrivez « commerçant » pour être aidé, ou « annuler ».", "Je ne trouve pas cet article. Écris « commerçant » pour être aidé, ou « annuler ».") : Y(c, "Je n'ai pas trouvé cet article. Répondez par un numéro de la liste ou par le nom.", "Je n'ai pas trouvé cet article. Réponds avec un numéro de la liste ou le nom.")); if (c.state.misses < 2) await promptStep(c); return; }
      c.state.misses = 0;
      await beginItem(c, item, parseQty(text));
      return;
    }
    case "variants": {
      const { item, variant, variants } = await pendingVariant(c);
      if (!item || !variant || !variants) { o.step = "item"; await promptStep(c); return; }
      const idx = pickNumber(text, variant.options.length);
      const byName = variant.options.findIndex((opt) => normalize(opt) === n || n.split(" ").includes(normalize(opt)));
      const chosenIdx = idx ?? (byName >= 0 ? byName : null);
      if (chosenIdx === null) { await sendText(c, Y(c, "Merci de choisir une option de la liste (numéro).", "Choisis une option de la liste (numéro).")); await promptStep(c); return; }
      o.pending!.chosen[variant.name] = variant.options[chosenIdx];
      o.pending!.variantIdx += 1;
      if (o.pending!.variantIdx < variants.length) { await promptStep(c); return; }
      o.step = "quantity"; await promptStep(c); return;
    }
    case "quantity": {
      const q = parseInteger(text);
      if (!q || q < 1 || q > 99) { await sendText(c, "Indiquez une quantité en chiffres (par exemple 2)."); return; }
      const [item] = await c.deps.store.getCatalogItems([o.pending!.itemId]);
      if (!item) { o.step = "item"; await promptStep(c); return; }
      await addToCart(c, item, q);
      return;
    }
    case "more": {
      if (isNo(text) || /\b(c'est tout|ca sera tout|ça sera tout|rien d'autre)\b/.test(n)) { o.step = "delivery_mode"; await promptStep(c); return; }
      if (isYes(text)) { o.step = "item"; await promptStep(c); return; }
      const item = findItemByName(text, list);
      if (item) { o.step = "item"; await beginItem(c, item, parseQty(text)); return; }
      await promptStep(c); return;
    }
    case "delivery_mode": {
      if (/\b(1|livraison|livrer|livre|deliver\w*|chez moi|domicile)\b/.test(n) && !/retrait/.test(n)) { o.deliveryMode = "delivery"; o.step = "address"; }
      else if (/\b(2|retrait|retirer|boutique|sur place|passer|recuperer|pickup)\b/.test(n)) { o.deliveryMode = "pickup"; o.step = "name"; }
      else { await promptStep(c); return; }
      await promptStep(c); return;
    }
    case "address": {
      if (text.trim().length < 6) { await sendText(c, "Pouvez-vous préciser l'adresse (quartier, rue, repère) ?"); return; }
      o.address = clip(text, 200); o.step = "name"; await promptStep(c); return;
    }
    case "name": {
      if (isYes(text) && c.contact.displayName) o.customerName = c.contact.displayName;
      else if (text.trim().length >= 2 && text.trim().length <= 60 && !isNo(text)) o.customerName = clip(text.replace(/^(au nom de|nom\s*:)\s*/i, ""), 60);
      else { await promptStep(c); return; }
      o.step = "phone"; await promptStep(c); return;
    }
    case "phone": {
      const digits = text.replace(/\D/g, "");
      if (isYes(text)) o.customerPhone = c.contact.whatsappId;
      else if (digits.length >= 8 && digits.length <= 15) o.customerPhone = c.deps.normalizePhone(text);
      else { await promptStep(c); return; }
      o.step = "confirm"; await promptStep(c); return;
    }
    case "confirm": {
      if (isYes(text)) { await finalizeOrder(c); return; }
      if (isNo(text)) { cancelOrderFlow(c); await sendText(c, Y(c, "D'accord, rien n'est enregistré. Écrivez « commander » pour recommencer.", "D'accord, rien n'est enregistré. Écris « commander » pour recommencer.")); return; }
      await promptStep(c); return;
    }
  }
}

function parseQty(text: string): number | null {
  const m = normalize(text).match(/\b(\d{1,2})\s*(x|fois|pieces?|pcs)?\b/);
  return m && /(x|fois|pieces?|pcs)/.test(normalize(text)) ? parseInt(m[1], 10) : null;
}

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // sans 0/O/1/I/L
export function newOrderNumber(): string {
  const b = randomBytes(6);
  return "CMD-" + [...b].map((x) => ALPHABET[x % ALPHABET.length]).join("");
}

async function finalizeOrder(c: Ctx) {
  const o = c.state.order!;
  const ids = [...new Set(c.state.cart.map((l) => l.itemId))];
  const fresh = new Map((await c.deps.store.getCatalogItems(ids)).map((i) => [i.id, i]));
  // Les prix et le stock sont relus en base : on n'enregistre jamais un montant vieilli.
  const problems: string[] = [];
  let priceChanged = false;
  for (const l of [...c.state.cart]) {
    const it = fresh.get(l.itemId);
    if (!it || !isInStock(it) || (it.stockQuantity !== null && it.stockQuantity < l.quantity)) {
      problems.push(`${l.name} n'est plus disponible en quantité suffisante.`);
      c.state.cart = c.state.cart.filter((x) => x !== l);
    } else if (it.priceXaf !== l.unitPriceXaf) { l.unitPriceXaf = it.priceXaf; priceChanged = true; }
  }
  if (problems.length || priceChanged) {
    const msg = [...problems, priceChanged ? "Le prix d'un article a changé, voici le récapitulatif à jour." : ""].filter(Boolean).join("\n");
    if (!c.state.cart.length) { cancelOrderFlow(c); await sendText(c, `${msg}\nVotre panier est vide. Écrivez « catalogue » pour voir les articles.`); return; }
    await sendText(c, recap(c, msg)); return;
  }

  let order: Awaited<ReturnType<typeof c.deps.store.createOrder>> = { conflict: true };
  for (let i = 0; i < 3 && "conflict" in order; i++) {
    order = await c.deps.store.createOrder(
      {
        businessId: c.bot.business.id, contactId: c.contact.id, conversationId: c.conv.id, status: "awaiting_payment",
        deliveryMode: o.deliveryMode ?? "pickup", deliveryAddress: o.deliveryMode === "delivery" ? o.address ?? null : null,
        customerName: o.customerName ?? null, customerPhone: o.customerPhone ?? null, totalXaf: cartTotal(c.state.cart)
      },
      c.state.cart.map((l) => ({ catalogItemId: l.itemId, itemName: l.name, variant: l.variant, quantity: l.quantity, unitPriceXaf: l.unitPriceXaf })),
      newOrderNumber()
    );
  }
  if ("conflict" in order) throw new Error("order_number_conflict");

  const m = c.bot.business;
  const pay: string[] = [];
  if (m.paymentInstructions) pay.push(m.paymentInstructions);
  if (m.momoNumber) pay.push(`Mobile Money : ${m.momoNumber}`);
  if (m.paymentLink) pay.push(`Lien de paiement : ${m.paymentLink}`);
  const payText = pay.length
    ? `💳 Pour payer ${formatXaf(order.totalXaf)} directement à ${biz(c)} :\n${pay.join("\n")}\nIndiquez ensuite le numéro de commande ${order.orderNumber} dans la référence.`
    : `${biz(c)} vous indiquera comment payer.`;
  await sendText(c, [
    `✅ Commande ${order.orderNumber} enregistrée — en attente de paiement.`,
    payText,
    `${biz(c)} confirmera la réception de votre paiement ici même. Ne partagez jamais votre code secret Mobile Money.`
  ].join("\n\n"));

  await c.deps.store.insertNotification({
    businessId: m.id, kind: "new_order", conversationId: c.conv.id, orderId: order.id,
    title: `Nouvelle commande ${order.orderNumber} — ${formatXaf(order.totalXaf)}`,
    body: `${c.state.cart.map(lineLabel).join(", ")} · ${o.deliveryMode === "delivery" ? `Livraison : ${o.address}` : "Retrait"} · ${o.customerName} · ${o.customerPhone}`
  });
  cancelOrderFlow(c);
}
