/**
 * COUTURE avec les autres zones. Tout appel à un module d'une autre zone passe par CE fichier :
 * si une signature change, c'est le seul endroit à corriger.
 */
import type { Bindings } from '../../env';
import { getSupabaseAdmin } from '../../auth/index';
import { createAiService } from '../../ai/index';
import { indexCatalogItem } from '../../ai/search';
import { indexMissingItems } from '../../ai/backfill';
import { getBotAccess } from '../../bot/access';
import { confirmPaymentReceived, sendBusinessReply, resumeBot } from '../../engine/index';
import { startConnection, getConnectionStatus } from '../../whatsapp/index';
import { ensureWebhook } from '../../whatsapp/connect';
import { whatsappDiagnostic } from '../../whatsapp/diagnostic';
import { createZernioClient } from '../../whatsapp/zernio-client';
import type { AiService, BotAccess } from '@template/shared';

export const aiService = (env: Bindings): AiService => createAiService(env);
export const reindexItem = (env: Bindings, itemId: string): Promise<void> => indexCatalogItem(env, itemId).then(() => undefined);
export const reindexMissing = (env: Bindings, businessId: string) => indexMissingItems(env, { businessId, limit: 2 });
export const botAccess = (env: Bindings, botId: string): Promise<BotAccess> => getBotAccess(env, botId);

type Who = { businessId: string; userId?: string };

/** Passe la commande en « payée », enregistre paid_at et prévient le client sur WhatsApp (moteur). */
export const markPaymentReceived = (env: Bindings, a: Who & { orderId: string }) =>
  confirmPaymentReceived(env, a.orderId, { businessId: a.businessId, userId: a.userId });
export const businessReply = (env: Bindings, a: Who & { conversationId: string; text: string }) =>
  sendBusinessReply(env, a.conversationId, a.text, { businessId: a.businessId, userId: a.userId });
export const resumeBotFor = (env: Bindings, a: Who & { conversationId: string }) =>
  resumeBot(env, a.conversationId, { businessId: a.businessId, userId: a.userId });

/** Le moteur raisonne par bot : on retrouve le bot de l'entreprise (1 bot par entreprise), filtré par business_id. */
async function botIdOf(env: Bindings, businessId: string): Promise<string> {
  const { data, error } = await getSupabaseAdmin(env).from('bots').select('id').eq('business_id', businessId).limit(1).maybeSingle();
  if (error) throw new Error(`Lecture du bot impossible : ${error.message}`);
  if (!data) throw new Error('Aucun bot pour cette entreprise');
  return (data as { id: string }).id;
}

export const beginWhatsappConnection = async (env: Bindings, a: Who): Promise<{ url: string | null; connected: boolean }> => {
  const r = await startConnection(env, await botIdOf(env, a.businessId));
  return r.alreadyConnected ? { url: null, connected: true } : { url: r.authUrl, connected: false };
};
export const whatsappStatus = async (env: Bindings, a: Who): Promise<{ connected: boolean; status: string; phoneNumber?: string }> => {
  const s = await getConnectionStatus(env, await botIdOf(env, a.businessId));
  return { connected: s.status === 'connected', status: s.status, phoneNumber: s.phoneNumber };
};

/**
 * Vérifie/répare le webhook Zernio de ce Worker. Sans `force`, au plus une fois par heure (marqueur KV) : appelé en douce par le tableau de bord.
 * Renvoie null si rien n'a été fait (déjà vérifié récemment).
 */
export async function ensureWhatsappWebhook(env: Bindings, publicApiUrl: string, force: boolean) {
  const key = 'wa:webhook:checked';
  if (!force && env.CACHE) {
    try { if (await env.CACHE.get(key)) return null; } catch { /* KV indisponible : on vérifie */ }
  }
  const r = await ensureWebhook(env, publicApiUrl);
  if (env.CACHE) await env.CACHE.put(key, '1', { expirationTtl: 3600 }).catch(() => undefined);
  return r;
}

export const diagnoseWhatsapp = (env: Bindings, businessId: string, publicApiUrl: string) =>
  whatsappDiagnostic(businessId, { db: getSupabaseAdmin(env), client: createZernioClient(env), publicApiUrl });
