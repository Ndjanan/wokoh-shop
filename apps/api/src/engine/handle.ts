/**
 * Orchestrateur : traite UN message entrant de bout en bout.
 *   0. contexte (bot, commerçant) → contact → conversation → enregistrement du message (idempotent)
 *   1. STOP / ré-inscription (obligation Meta)
 *   2. accès (bot activé, connexion) via getBotAccess
 *   3. pause « human_handover » : le bot se tait, le commerçant est prévenu
 *   4. vocal → texte ; photo → recherche ; sécurité (injection, codes secrets)
 *   5. parcours en cours (commande, rendez-vous, recommandation…) sinon intention → FAQ → catalogue → IA → repli
 * L'état de la conversation est sauvegardé UNE fois à la fin ; `lastProcessedProviderId` protège des doubles réponses
 * quand la Queue rejoue un message.
 */
import type { IncomingJob } from "../../../../packages/shared/src/contracts";
import { CTWA_WINDOW_HOURS, type EngineDeps } from "./deps";
import { handleAppointmentStep, handleCancelStep, promptAppointment, startAppointment, startCancel } from "./flows/appointment";
import { answerAddress, answerFreeText, answerHours, answerPayment, biz, fallback, greet, pickNumber, sendMenu, showCatalog, showItem, startHandover, tone, tryAiAnswer, tryCatalog, tryFaq } from "./flows/info";
import { handleAlertAnswer, handlePhoto, handleVoice } from "./flows/media";
import { handleOrderStep, promptStep, startOrder } from "./flows/order";
import { handleRecommendStep, promptRecommend, startRecommend } from "./flows/recommend";
import { classifyIntent } from "./intent";
import { detectBotLoop } from "./ratelimit";
import { matchIntent, type Intent } from "./lexicon";
import { M } from "./messages";
import { sendText, type Ctx } from "./outbox";
import { findItemByName, isInStock } from "./search";
import { looksLikeInjection, looksLikeQuestion, normalize, sharesSecretCode } from "./text";
import { emptyState, type ConversationState, type BusinessData0 } from "./types";

export type HandleResult =
  | { status: "processed" }
  | { status: "duplicate" }
  | { status: "ignored"; reason: string };

const INFO_INTENTS: Intent[] = ["hours", "address", "payment_info", "delivery_info"];

function lazy<T>(f: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | undefined;
  return () => (p ??= f());
}

function makeData(deps: EngineDeps, businessId: string): BusinessData0 {
  return {
    catalog: lazy(() => deps.store.listCatalog(businessId)),
    faqs: lazy(() => deps.store.listFaqs(businessId)),
    hours: lazy(() => deps.store.listOpeningHours(businessId)),
    services: lazy(() => deps.store.listServices(businessId))
  };
}

export async function handleIncomingWith(deps: EngineDeps, job: IncomingJob): Promise<HandleResult> {
  const now = deps.now();
  const bot = await deps.store.getBotContext(job.botId);
  if (!bot || bot.bot.businessId !== job.businessId) {
    deps.log("error", "bot_context_missing_or_mismatch", { botId: job.botId });
    return { status: "ignored", reason: "unknown_bot" };
  }

  const from = deps.normalizePhone(job.from);
  // Message envoyé par le numéro du bot lui-même (boucle) : on ignore.
  if (bot.botPhone && deps.normalizePhone(bot.botPhone) === from) return { status: "ignored", reason: "self_message" };

  const contact = await deps.store.upsertContact(bot.business.id, from);
  const conv = await deps.store.getOrCreateConversation(bot.bot.id, bot.business.id, contact.id);
  const state: ConversationState = { ...emptyState(), ...conv.state, cart: conv.state?.cart ?? [] };

  // Idempotence : message déjà traité (rejeu de la Queue)
  if (state.lastProcessedProviderId === job.providerMessageId) return { status: "duplicate" };

  const ins = await deps.store.insertMessage({
    conversationId: conv.id, businessId: bot.business.id, providerMessageId: job.providerMessageId, direction: "inbound",
    sender: "customer", contentType: job.type === "other" ? "unsupported" : job.type, body: job.text ?? null
  });
  if (!ins.inserted && state.lastProcessedProviderId !== job.providerMessageId) {
    // Inséré lors d'une tentative précédente interrompue : on poursuit (les envois sont idempotents).
    deps.log("info", "resume_after_partial_processing", { providerMessageId: job.providerMessageId });
  }

  // Suivi de la fenêtre de 24 h et de l'entrée Click-to-WhatsApp
  conv.lastInboundAt = job.receivedAt && !Number.isNaN(Date.parse(job.receivedAt)) ? job.receivedAt : now.toISOString();
  conv.lastMessageAt = conv.lastInboundAt;
  if (job.referral?.source === "click_to_whatsapp") conv.entryPointExpiresAt = new Date(Date.parse(conv.lastInboundAt) + CTWA_WINDOW_HOURS * 3600_000).toISOString();

  const ctx: Ctx = { deps, job, bot, contact, conv, state, now, seq: 0, data: makeData(deps, bot.business.id) };

  // Boucle bot-à-bot (répondeur automatique, écho, ping-pong) : on n'entretient pas la conversation.
  const loop = detectBotLoop(job.type === "text" ? job.text : undefined, await deps.store.recentMessages(conv.id, 8));
  if (loop.loop) {
    deps.log("warn", "bot_loop_detected", { conv: conv.id, reason: loop.reason });
    state.lastProcessedProviderId = job.providerMessageId;
    await deps.store.updateConversation(conv.id, { lastInboundAt: conv.lastInboundAt, lastMessageAt: conv.lastMessageAt, entryPointExpiresAt: conv.entryPointExpiresAt ?? null, state });
    return { status: "ignored", reason: `bot_loop:${loop.reason}` };
  }

  await process(ctx); // si une erreur survient, l'état n'est PAS sauvegardé : la Queue rejouera le message
  state.lastProcessedProviderId = job.providerMessageId;
  await deps.store.updateConversation(conv.id, {
    status: conv.status, humanHandoverAt: conv.humanHandoverAt ?? null, lastInboundAt: conv.lastInboundAt,
    entryPointExpiresAt: conv.entryPointExpiresAt ?? null, lastMessageAt: conv.lastMessageAt, state
  });
  return { status: "processed" };
}

async function process(c: Ctx) {
  const { deps, job, contact, conv, state } = c;
  const t = tone(c);

  // --- STOP / ré-inscription : prioritaires, avant tout contrôle d'accès ---
  const rawText = (job.text ?? "").trim();
  if (job.type === "text" && rawText) {
    const n = normalize(rawText);
    const stopIntent = matchIntent(n);
    if (stopIntent === "stop") {
      await deps.store.updateContact(contact.id, { optedOutAt: c.now.toISOString() });
      contact.optedOutAt = c.now.toISOString();
      c.state.flow = "idle"; c.state.order = undefined; c.state.appointment = undefined; c.state.recommend = undefined; c.state.cart = [];
      const access = await deps.getBotAccess(c.bot.bot.id);
      if (access.allowed) await sendText(c, M.optOut(t, biz(c)), { allowOptedOut: true }); // seule réponse permise après STOP
      return;
    }
    if (stopIntent === "optin" && contact.optedOutAt) {
      await deps.store.updateContact(contact.id, { optedOutAt: null });
      contact.optedOutAt = null;
      const access = await deps.getBotAccess(c.bot.bot.id);
      if (access.allowed) await sendText(c, M.optIn(t, biz(c)));
      return;
    }
  }
  // Un client qui a dit STOP et qui réécrit : le message est enregistré, mais plus aucun envoi automatique (règle Meta).
  if (contact.optedOutAt) return;

  // --- Accès (bot activé / connexion) ---
  const access = await deps.getBotAccess(c.bot.bot.id);
  if (!access.allowed) {
    const last = state.neutralSentAt ? Date.parse(state.neutralSentAt) : 0;
    if (access.neutralMessage && c.now.getTime() - last > 24 * 3600_000) {
      await sendText(c, access.neutralMessage);
      state.neutralSentAt = c.now.toISOString();
    }
    return; // sinon : silence
  }

  // --- Pause : le commerçant a la main ---
  if (conv.status === "human_handover") {
    const last = state.handoverNotifiedAt ? Date.parse(state.handoverNotifiedAt) : 0;
    if (c.now.getTime() - last > 15 * 60_000) {
      await deps.store.insertNotification({
        businessId: c.bot.business.id, kind: "customer_message", conversationId: conv.id,
        title: `Nouveau message de ${contact.displayName ?? contact.whatsappId}`, body: (job.text ?? `[${job.type}]`).slice(0, 200)
      });
      state.handoverNotifiedAt = c.now.toISOString();
    }
    return;
  }

  // --- Média ---
  let text = rawText;
  if (job.type === "audio") {
    const heard = await handleVoice(c);
    if (heard === null) return;
    text = heard; c.viaVoice = true;
  } else if (job.type === "image") {
    await handlePhoto(c);
    return;
  } else if (job.type === "other" && !text) {
    await sendText(c, M.mediaOther(t));
    return;
  }
  if (!text) { await sendMenu(c); return; }

  // --- Sécurité : les messages sont des données, jamais des instructions ---
  if (sharesSecretCode(text)) { await sendText(c, M.secretCode()); return; }
  if (looksLikeInjection(text)) {
    deps.log("warn", "prompt_injection_attempt", { conv: conv.id });
    await sendText(c, M.injection(t, biz(c)));
    return;
  }

  await route(c, text);
}

/** Choix d'un numéro dans le menu principal. */
async function menuChoice(c: Ctx, text: string): Promise<boolean> {
  const keys = c.state.menu;
  if (!keys?.length) return false;
  const idx = pickNumber(text, keys.length);
  if (idx === null) return false;
  c.state.menu = undefined;
  switch (keys[idx]) {
    case "catalog": await showCatalog(c); break;
    case "faq": await sendText(c, tone(c) === "decontracte" ? "Pose-moi ta question, je t'écoute 😊" : "Posez-moi votre question, je vous écoute 😊"); break;
    case "order": await startOrder(c); break;
    case "appointment": await startAppointment(c); break;
    case "handover": await startHandover(c, "Demande via le menu."); break;
  }
  return true;
}

async function listChoice(c: Ctx, text: string): Promise<boolean> {
  const shown = c.state.shown;
  if (c.state.shownKind === "categories" && c.state.shownCategories?.length) {
    const i = pickNumber(text, c.state.shownCategories.length);
    if (i === null) return false;
    const cat = c.state.shownCategories[i];
    c.state.shownCategories = undefined; c.state.shownKind = undefined;
    await showCatalog(c, { category: cat });
    return true;
  }
  if (c.state.shownKind === "items" && shown?.length) {
    const i = pickNumber(text, shown.length);
    if (i === null) return false;
    const [item] = await c.deps.store.getCatalogItems([shown[i]]);
    if (!item || item.businessId !== c.bot.business.id) return false;
    // Un numéro après une liste = « je prends celui-là » pour un produit disponible, sinon simple détail.
    if (item.kind === "product" && isInStock(item) && c.bot.business.levels.catalog) { await showItem(c, item); await startOrder(c, item); }
    else await showItem(c, item);
    return true;
  }
  return false;
}

async function answerInfo(c: Ctx, intent: Intent, text: string): Promise<boolean> {
  switch (intent) {
    case "hours": await answerHours(c); return true;
    case "address": await answerAddress(c); return true;
    case "payment_info": await answerPayment(c); return true;
    case "delivery_info":
      if (await tryFaq(c, text)) return true;
      await sendText(c, `Je n'ai pas d'information précise sur la livraison de ${biz(c)}. ${M.offerBusinessOrMenu(tone(c))}`);
      return true;
    default: return false;
  }
}

async function repromptActiveFlow(c: Ctx) {
  if (c.state.flow === "order") await promptStep(c);
  else if (c.state.flow === "appointment") await promptAppointment(c);
  else if (c.state.flow === "recommend") await promptRecommend(c);
}

async function route(c: Ctx, text: string) {
  const { state } = c;
  const n = normalize(text);
  const lv = c.bot.business.levels;

  // Réponse à « j'avertis le commerçant ? » (après photo sans résultat)
  if (await handleAlertAnswer(c, text)) return;

  const ai = { ai: c.deps.ai, aiAllowed: lv.ai, businessId: c.bot.business.id, conversationId: c.conv.id};
  // Commandes valables à tout moment (5.8 et menu) : on les détecte par règles, sans IA.
  const ruleIntent = matchIntent(n);

  if (ruleIntent === "handover") { await startHandover(c, "Le client a demandé à parler au commerçant."); return; }
  if (ruleIntent === "menu" || /^(menu|accueil|recommencer)$/.test(n)) {
    state.flow = "idle"; state.order = undefined; state.appointment = undefined; state.recommend = undefined; state.cart = [];
    await sendMenu(c); return;
  }

  // Parcours en cours
  if (state.flow !== "idle") {
    // Une question pratique n'interrompt pas le parcours : on répond puis on repose la question.
    if (ruleIntent && INFO_INTENTS.includes(ruleIntent) && looksLikeQuestion(text)) { await answerInfo(c, ruleIntent, text); await repromptActiveFlow(c); return; }
    switch (state.flow) {
      case "order": await handleOrderStep(c, text); return;
      case "appointment": await handleAppointmentStep(c, text); return;
      case "recommend": await handleRecommendStep(c, text); return;
      case "cancel_appointment": await handleCancelStep(c, text); return;
      default: state.flow = "idle";
    }
  }

  if (await menuChoice(c, text)) return;
  if (await listChoice(c, text)) return;
  if (/^(voir plus|plus|la suite|suivant|autres?)$/.test(n) && state.catalogPage) { await showCatalog(c, { page: state.catalogPage }); return; }

  // 5.2 — ordre exact : intention (règles) → FAQ → catalogue → IA.
  // Les règles sont gratuites ; FAQ et catalogue sont locaux ; l'IA n'intervient qu'en dernier (classement puis réponse).
  let intent: Intent | null = ruleIntent;
  if (!intent) {
    if (await tryFaq(c, text)) { state.misses = 0; return; }
    if (await tryCatalog(c, text)) { state.misses = 0; return; }
    const res = await classifyIntent(text, ai);
    c.deps.log("info", "intent", { intent: res.intent, source: res.source });
    intent = res.intent;
    if (intent === "unknown" || intent === "faq") {
      if (await tryAiAnswer(c, text)) { state.misses = 0; return; }
      await fallback(c, text, { aiTried: lv.ai });
      return;
    }
  }
  switch (intent) {
    case "greeting": await greet(c); return;
    case "menu": await sendMenu(c); return;
    case "thanks": await sendText(c, M.thanks(tone(c))); return;
    case "hours": case "address": case "payment_info": case "delivery_info": await answerInfo(c, intent, text); return;
    case "appointment": await startAppointment(c); return;
    case "cancel_appointment": await startCancel(c, "cancel"); return;
    case "reschedule_appointment": await startCancel(c, "reschedule"); return;
    case "recommend": await startRecommend(c, text); return;
    case "order": {
      const items = (await c.data.catalog()).filter((i) => i.kind === "product");
      await startOrder(c, findItemByName(text, items));
      return;
    }
    case "catalog": {
      if (await tryCatalog(c, text)) return;
      await showCatalog(c); return;
    }
    case "stop": case "optin": return; // déjà traités plus haut
    default: await answerFreeText(c, text); // price_question et autres : FAQ → catalogue → IA → repli
  }
}

