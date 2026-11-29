/**
 * Envoi de messages avec toutes les règles Meta (section 7) :
 *  - fenêtre de 24 h après le dernier message du client : hors fenêtre → uniquement des modèles approuvés ;
 *  - jamais de message après STOP (opted_out_at), sauf la confirmation du STOP elle-même ;
 *  - message promotionnel uniquement avec marketing_consent_at ;
 *  - clé d'idempotence déterministe (jamais de double envoi lors d'une nouvelle tentative) ;
 *  - comptage d'usage (IA-5) et historique en base.
 */
import type { EngineDeps } from "./deps";
import type { BotContext, CatalogItem, ContactRow, ConversationRow, ConversationState, BusinessData0 } from "./types";
import type { IncomingJob } from "../../../../packages/shared/src/contracts";

export const WINDOW_MS = 24 * 3600_000;

export interface Ctx {
  deps: EngineDeps;
  job: IncomingJob;
  bot: BotContext;
  contact: ContactRow;
  conv: ConversationRow;
  state: ConversationState;
  now: Date;
  seq: number;
  viaVoice?: boolean;
  data: BusinessData0;
}

export function inWindow(lastInboundAt: string | null | undefined, now: Date): boolean {
  if (!lastInboundAt) return false;
  return now.getTime() - Date.parse(lastInboundAt) < WINDOW_MS;
}

export interface SendOpts { allowOptedOut?: boolean; promo?: boolean }

async function persist(ctx: Ctx, providerMessageId: string, contentType: string, body: string | null, templateName?: string) {
  await ctx.deps.store.insertMessage({
    conversationId: ctx.conv.id, businessId: ctx.bot.business.id, providerMessageId,
    direction: "outbound", sender: "bot", contentType, body, templateName: templateName ?? null, deliveryStatus: "sent"
  });
}

function allowed(ctx: Ctx, o: SendOpts): boolean {
  if (ctx.contact.optedOutAt && !o.allowOptedOut) return false;
  if (o.promo && !ctx.contact.marketingConsentAt) return false;
  return true;
}

const key = (ctx: Ctx) => `${ctx.job.providerMessageId}:${ctx.seq++}`;

/** Texte libre : seulement dans la fenêtre de 24 h. */
export async function sendText(ctx: Ctx, text: string, o: SendOpts = {}): Promise<boolean> {
  if (!allowed(ctx, o)) return false;
  if (!inWindow(ctx.conv.lastInboundAt, ctx.now)) {
    ctx.deps.log("warn", "freeform_outside_window_blocked", { conv: ctx.conv.id });
    return false;
  }
  const r = await ctx.deps.messenger.sendText({ botId: ctx.bot.bot.id, to: ctx.contact.whatsappId, text, idempotencyKey: key(ctx) });
  await persist(ctx, r.providerMessageId, "text", text);
  return true;
}

/** Image d'article avec légende (si l'image est introuvable : texte seul). */
export async function sendItem(ctx: Ctx, item: CatalogItem, caption: string): Promise<boolean> {
  if (!allowed(ctx, {})) return false;
  if (!inWindow(ctx.conv.lastInboundAt, ctx.now)) return false;
  const url = item.imagePath ? await ctx.deps.store.signedImageUrl(item.imagePath).catch(() => null) : null;
  if (!url) return sendText(ctx, caption);
  try {
    const r = await ctx.deps.messenger.sendImage({ botId: ctx.bot.bot.id, to: ctx.contact.whatsappId, imageUrl: url, caption, idempotencyKey: key(ctx) });
    await persist(ctx, r.providerMessageId, "image", caption);
    return true;
  } catch (e) {
    ctx.deps.log("warn", "image_send_failed_fallback_text", { error: String((e as Error).message) });
    return sendText(ctx, caption);
  }
}

/** Modèle approuvé (hors fenêtre ou notification) : `marketing` exige le consentement. */
export async function sendTemplate(ctx: Ctx, templateName: string, variables: string[], o: SendOpts = {}): Promise<boolean> {
  if (!allowed(ctx, o)) return false;
  const r = await ctx.deps.messenger.sendTemplate({ botId: ctx.bot.bot.id, to: ctx.contact.whatsappId, templateName, variables, idempotencyKey: key(ctx) });
  await persist(ctx, r.providerMessageId, "template", null, templateName);
  return true;
}

/** Plusieurs messages d'affilée (le premier peut échouer proprement sans bloquer les autres). */
export async function sendMany(ctx: Ctx, texts: string[]): Promise<void> {
  for (const t of texts) await sendText(ctx, t);
}
