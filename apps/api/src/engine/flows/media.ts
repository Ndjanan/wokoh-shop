/** Vocaux (5.3) et photos (5.4). */
import { AiUnavailableError } from "../../../../../packages/shared/src/contracts";
import { MAX_VOICE_BYTES, MAX_VOICE_SEC, PHOTO_MIN_SCORE } from "../deps";
import { M } from "../messages";
import { sendItem, sendText, type Ctx } from "../outbox";
import { isInStock } from "../search";
import { isNo, isYes } from "../text";
import { biz, itemCaption, tone } from "./info";

/** Retourne le texte transcrit, ou null si une réponse d'erreur a déjà été envoyée. */
export async function handleVoice(c: Ctx): Promise<string | null> {
  const t = tone(c);
  if (!c.bot.business.levels.ai || !c.job.mediaRef) { await sendText(c, M.voiceUnavailable(t)); return null; }
  let media;
  try { media = await c.deps.messenger.downloadMedia({ botId: c.bot.bot.id, mediaRef: c.job.mediaRef }); }
  catch (e) { c.deps.log("warn", "voice_download_failed", { error: String((e as Error).message) }); await sendText(c, M.voiceLowQuality(t)); return null; }
  try {
    const r = await c.deps.ai.transcribe(media.data, media.mime);
    const duration = r.durationSec;
    if ((duration !== undefined && duration > MAX_VOICE_SEC) || (duration === undefined && media.data.byteLength > MAX_VOICE_BYTES)) { await sendText(c, M.voiceTooLong(t)); return null; }
    const text = (r.text ?? "").trim();
    if (r.lowQuality || text.length < 2) { await sendText(c, M.voiceLowQuality(t)); return null; }
    await c.deps.store.setTranscription(c.job.providerMessageId, text);
    await sendText(c, M.voiceHeard(text.length > 300 ? text.slice(0, 299) + "…" : text));
    return text;
  } catch (e) {
    if (e instanceof AiUnavailableError) { await sendText(c, M.voiceUnavailable(t)); return null; }
    throw e;
  }
}

export async function handlePhoto(c: Ctx) {
  const t = tone(c);
  if (!c.bot.business.levels.ai || !c.job.mediaRef) { await sendText(c, M.photoUnavailable(t, biz(c))); c.state.awaitingAlert = true; return; }
  let media;
  try { media = await c.deps.messenger.downloadMedia({ botId: c.bot.bot.id, mediaRef: c.job.mediaRef }); }
  catch (e) { c.deps.log("warn", "photo_download_failed", { error: String((e as Error).message) }); await sendText(c, "Je n'ai pas pu ouvrir la photo. Pouvez-vous la renvoyer ?"); return; }
  try {
    const desc = await c.deps.ai.describeImage(media.data, media.mime);
    const query = [desc.text, c.job.text].filter(Boolean).join(" ");
    const [embedding] = await c.deps.ai.embed([query]);
    const hits = (await c.deps.searchSimilar({ businessId: c.bot.business.id, embedding, limit: 8 })).filter((h) => h.score >= PHOTO_MIN_SCORE);
    const items = (await c.deps.store.getCatalogItems(hits.map((h) => h.itemId))).filter((i) => i.businessId === c.bot.business.id && isInStock(i));
    const order = new Map(hits.map((h, i) => [h.itemId, i]));
    const top = items.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99)).slice(0, 5);
    if (!top.length) {
      c.state.awaitingAlert = true;
      await sendText(c, M.photoNoMatch(t, biz(c)));
      return;
    }
    c.state.shownKind = "items"; c.state.shown = top.map((i) => i.id); c.state.menu = undefined;
    await sendText(c, M.photoIntro(t));
    for (const it of top) await sendItem(c, it, itemCaption(c, it));
    await sendText(c, tone(c) === "decontracte" ? "Dis-moi le numéro de l'article qui t'intéresse pour le commander 😊" : "Dites-moi le numéro de l'article qui vous intéresse pour le commander 😊");
  } catch (e) {
    if (e instanceof AiUnavailableError) { c.state.awaitingAlert = true; await sendText(c, M.photoUnavailable(t, biz(c))); return; }
    throw e;
  }
}

/** Réponse à « voulez-vous que j'avertisse le commerçant ? » après une photo sans résultat. */
export async function handleAlertAnswer(c: Ctx, text: string): Promise<boolean> {
  if (!c.state.awaitingAlert) return false;
  if (isYes(text)) {
    c.state.awaitingAlert = false;
    await c.deps.store.insertNotification({
      businessId: c.bot.business.id, kind: "photo_no_match", conversationId: c.conv.id,
      title: `${c.contact.displayName ?? c.contact.whatsappId} cherche un article (photo)`,
      body: "Le client a envoyé une photo qui ne correspond à aucun article du catalogue. Répondez-lui depuis la conversation."
    });
    await sendText(c, M.photoAlerted(tone(c), biz(c)));
    return true;
  }
  if (isNo(text)) { c.state.awaitingAlert = false; await sendText(c, tone(c) === "decontracte" ? "D'accord. Écris « menu » si tu as besoin d'autre chose." : "D'accord. Écrivez « menu » si vous avez besoin d'autre chose."); return true; }
  c.state.awaitingAlert = false; // autre message : on abandonne la question et on traite le message normalement
  return false;
}
