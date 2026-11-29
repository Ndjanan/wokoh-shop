/**
 * Implémentation du contrat `Messenger` au-dessus de l'API inbox de Zernio.
 *
 *  - Réponse dans une conversation : POST /v1/inbox/conversations/{conversationId}/messages
 *    avec { accountId, message | attachmentUrl+attachmentType | template }.
 *  - Clé d'idempotence : en-tête `Idempotency-Key` (la même clé + le même corps = réponse rejouée, pas de doublon).
 *  - Erreur ambiguë (5xx / délai dépassé) : Zernio conseille de LISTER les messages de la conversation avant de
 *    réessayer. C'est ce que fait `reconcile()` ci-dessous.
 *  - Le bot est réactif : toute conversation commence par un message du client, donc l'identifiant de
 *    conversation Zernio est toujours connu (table whatsapp_conversation_links alimentée par le webhook).
 *    On n'ouvre jamais de conversation de notre côté (pas d'appel POST /v1/inbox/conversations).
 */
import type { Messenger } from "../../../../packages/shared/src/contracts";
import { createZernioClient, ZernioError, type ZernioClient } from "./zernio-client";
import type { WhatsappStore } from "./store";

/** Langue des modèles WhatsApp soumis à Meta. À VÉRIFIER (doc) : doit correspondre au code de langue du modèle approuvé. */
export const TEMPLATE_LANGUAGE = "fr";
/** WhatsApp limite un message texte à 4096 caractères. */
const MAX_TEXT = 4000;

export interface MessengerDeps {
  client: ZernioClient;
  store: WhatsappStore;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface Route { accountId: string; conversationId: string }

export function createMessengerFromDeps(deps: MessengerDeps): Messenger {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function resolveRoute(botId: string, to: string): Promise<Route> {
    const account = await deps.store.findAccountByBotId(botId);
    if (!account?.zernioAccountId) throw new ZernioError("Numéro WhatsApp non connecté pour ce bot", "not_found", 404, "account_not_connected");
    const conversationId = await deps.store.getConversationLink(botId, to);
    if (!conversationId) throw new ZernioError("Conversation Zernio inconnue pour ce client", "not_found", 404, "conversation_unknown");
    return { accountId: account.zernioAccountId, conversationId };
  }

  /** Cherche dans les derniers messages sortants un envoi récent (après un état ambigu). */
  async function reconcile(route: Route, startedAt: number, expectedText?: string): Promise<string | null> {
    try {
      const res = await deps.client.request<{ messages?: any[] }>(`/v1/inbox/conversations/${encodeURIComponent(route.conversationId)}/messages`, {
        query: { accountId: route.accountId, sortOrder: "desc", limit: 5 },
        retries: 1
      });
      for (const m of res?.messages ?? []) {
        if (m.direction !== "outgoing") continue;
        const created = Date.parse(m.createdAt ?? m.sentAt ?? "");
        if (!Number.isFinite(created) || created < startedAt - 30_000) continue;
        if (expectedText !== undefined && m.message && m.message !== expectedText) continue;
        if (m.deliveryStatus === "failed") continue;
        return String(m.id);
      }
    } catch { /* réconciliation impossible : l'appelant réessaiera */ }
    return null;
  }

  /** Envoi avec gestion des états ambigus. */
  async function send(botId: string, to: string, body: (accountId: string) => Record<string, unknown>, idempotencyKey: string, expectedText?: string): Promise<{ providerMessageId: string }> {
    const route = await resolveRoute(botId, to);
    const path = `/v1/inbox/conversations/${encodeURIComponent(route.conversationId)}/messages`;
    const startedAt = now();
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await deps.client.request<{ data?: { messageId?: string } }>(path, {
          method: "POST",
          body: body(route.accountId),
          idempotencyKey,
          retryAmbiguous: false, // on réconcilie nous-mêmes
          retries: 2
        });
        const id = res?.data?.messageId;
        if (!id) throw new ZernioError("Réponse Zernio sans messageId", "server", 502);
        return { providerMessageId: id };
      } catch (e) {
        lastErr = e;
        if (!(e instanceof ZernioError) || !e.ambiguous) throw e;
        const found = await reconcile(route, startedAt, expectedText);
        if (found) return { providerMessageId: found };
        await sleep(500 * 2 ** attempt);
      }
    }
    throw lastErr;
  }

  return {
    async sendText({ botId, to, text, idempotencyKey }) {
      const message = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1) + "…" : text;
      return send(botId, to, (accountId) => ({ accountId, message }), idempotencyKey, message);
    },

    async sendImage({ botId, to, imageUrl, caption, idempotencyKey }) {
      return send(
        botId, to,
        (accountId) => ({ accountId, attachmentUrl: imageUrl, attachmentType: "image", ...(caption ? { message: caption.slice(0, 1000) } : {}) }),
        idempotencyKey
      );
    },

    async sendTemplate({ botId, to, templateName, variables, idempotencyKey }) {
      return send(
        botId, to,
        (accountId) => ({
          accountId,
          template: {
            elements: [{
              name: templateName,
              language: TEMPLATE_LANGUAGE,
              components: variables.length
                ? [{ type: "body", parameters: variables.map((text) => ({ type: "text", text })) }]
                : []
            }]
          }
        }),
        idempotencyKey
      );
    },

    async downloadMedia({ botId, mediaRef }) {
      const account = await deps.store.findAccountByBotId(botId);
      if (!account?.zernioAccountId) throw new ZernioError("Numéro WhatsApp non connecté pour ce bot", "not_found", 404, "account_not_connected");
      // La doc précise que l'URL média WhatsApp exige l'en-tête Authorization et que Meta supprime le média après ~7 jours.
      const res = await deps.client.requestRaw(`/v1/whatsapp/media/${encodeURIComponent(mediaRef)}`, {
        query: { accountId: account.zernioAccountId },
        timeoutMs: 15000,
        retries: 2
      });
      const mime = (res.headers.get("Content-Type") ?? "application/octet-stream").split(";")[0].trim();
      return { data: await res.arrayBuffer(), mime };
    }
  };
}

export { createZernioClient };
