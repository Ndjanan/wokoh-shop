/**
 * Webhook Zernio : vérification de signature + normalisation des événements.
 * Fonctions PURES (aucun accès base de données) : faciles à tester.
 *
 * Format lu dans https://docs.zernio.com/webhooks :
 *  - En-têtes : X-Zernio-Event, X-Zernio-Event-Id, X-Zernio-Signature (anciens noms : X-Late-*).
 *  - Signature : HMAC-SHA256 hexadécimal minuscule du CORPS BRUT, clé = secret du webhook.
 *  - Enveloppe : { id, event, timestamp, profiles?, test? } — NB : le champ s'appelle `event` (le socle lisait `type`).
 *  - message.received : { message:{id, conversationId, platform, platformMessageId, direction, text, attachments[], sender{id,name}, metadata{...}}, conversation:{id,status}, account:{accountId, profileId, platform} }
 *  - Zernio répond attendu en < 5 s, livraison au moins une fois (doublons possibles → dédupliquer sur `id`).
 */
import type { IncomingJob } from "../../../../packages/shared/src/contracts";

export interface ZMessage {
  id?: string;
  conversationId?: string;
  platform?: string;
  platformMessageId?: string;
  direction?: "incoming" | "outgoing" | string;
  text?: string | null;
  attachments?: { id?: string; type?: string; mimeType?: string; url?: string; payload?: { id?: string } & Record<string, unknown> }[];
  sender?: { id?: string; name?: string; username?: string };
  sentAt?: string;
  sentVia?: string | null;
  deliveryError?: { message?: string; code?: number | string } | null;
  metadata?: {
    standby?: boolean;
    interactiveType?: string;
    interactiveId?: string;
    interactiveTitle?: string;
    referral?: { ctwa_clid?: string; source_id?: string; source_type?: string; [k: string]: unknown };
    source?: string;
    [k: string]: unknown;
  };
}

export interface ZEnvelope {
  id?: string;
  event?: string;
  timestamp?: string;
  test?: boolean;
  message?: ZMessage;
  conversation?: { id?: string; status?: string };
  account?: { id?: string; accountId?: string; profileId?: string; platform?: string; username?: string; displayName?: string };
  profiles?: { id: string; externalId?: string }[];
}

// ---------------------------------------------------------------------------
// Signature
// ---------------------------------------------------------------------------

const enc = new TextEncoder();

export async function hmacSha256Hex(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Comparaison en temps constant (évite de fuir la signature attendue par le temps de réponse). */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyZernioSignature(rawBody: string, signatureHeader: string | undefined | null, secret: string | undefined): Promise<boolean> {
  if (!secret || !signatureHeader) return false; // jamais de webhook sans secret
  const expected = await hmacSha256Hex(secret, rawBody);
  return timingSafeEqualHex(expected, signatureHeader.trim().toLowerCase());
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

export type NormalizedEvent =
  | { kind: "incoming"; eventId: string; accountId: string; zernioConversationId?: string; senderName?: string; job: Omit<IncomingJob, "botId" | "businessId"> }
  | { kind: "status"; eventId: string; status: "sent" | "delivered" | "read" | "failed"; providerMessageId: string; error?: string }
  | { kind: "business_echo"; eventId: string; accountId: string; providerMessageId: string; zernioConversationId?: string }
  | { kind: "account"; eventId: string; change: "connected" | "disconnected"; accountId?: string; profileId?: string; username?: string }
  | { kind: "test"; eventId: string }
  | { kind: "ignored"; eventId: string; reason: string };

/** Numéro de l'expéditeur : pour WhatsApp, `sender.id` est le numéro (chiffres). À VÉRIFIER (doc) sur un vrai message. */
export function senderPhone(m: ZMessage): string {
  return String(m.sender?.id ?? m.sender?.username ?? "").trim();
}

function mapType(m: ZMessage): { type: IncomingJob["type"]; mediaRef?: string } {
  const att = m.attachments?.[0];
  if (!att) return { type: m.text ? "text" : "other" };
  const t = (att.type ?? "").toLowerCase();
  const mediaRef = (att.payload?.id as string | undefined) ?? att.id; // doc : « mediaId = attachments[].payload.id »
  if (t === "audio") return { type: "audio", mediaRef };
  if (t === "image") return { type: "image", mediaRef };
  return { type: "other", mediaRef };
}

export function normalizeZernioEvent(env: ZEnvelope, normalizePhone: (raw: string) => string): NormalizedEvent {
  const eventId = env.id ?? "";
  const name = env.event ?? "";
  if (!eventId) return { kind: "ignored", eventId, reason: "no_event_id" };
  if (name === "webhook.test" || env.test) return { kind: "test", eventId };

  const m = env.message;
  const accountId = env.account?.accountId ?? env.account?.id ?? "";

  switch (name) {
    case "message.received": {
      if (!m) return { kind: "ignored", eventId, reason: "no_message" };
      if (m.platform && m.platform !== "whatsapp") return { kind: "ignored", eventId, reason: "not_whatsapp" };
      if (m.direction && m.direction !== "incoming") return { kind: "ignored", eventId, reason: "not_incoming" };
      // Une autre application (ex. Meta Business Agent) possède la conversation : on observe sans répondre.
      if (m.metadata?.standby === true) return { kind: "ignored", eventId, reason: "standby" };
      if (!accountId) return { kind: "ignored", eventId, reason: "no_account" };
      const rawFrom = senderPhone(m);
      if (!rawFrom) return { kind: "ignored", eventId, reason: "no_sender" };
      const providerMessageId = m.platformMessageId ?? m.id ?? "";
      if (!providerMessageId) return { kind: "ignored", eventId, reason: "no_message_id" };

      const { type, mediaRef } = mapType(m);
      // Un tap de bouton / liste arrive comme message texte : on retient l'identifiant ou le titre.
      const interactiveText = m.metadata?.interactiveTitle ?? m.metadata?.interactiveId;
      const text = (m.text ?? undefined) || (interactiveText ? String(interactiveText) : undefined);

      const ref = m.metadata?.referral;
      const job: Omit<IncomingJob, "botId" | "businessId"> = {
        eventId,
        from: normalizePhone(rawFrom),
        providerMessageId,
        type: type === "other" && text ? "text" : type,
        text,
        mediaRef,
        receivedAt: m.sentAt ?? env.timestamp ?? new Date().toISOString(),
        ...(ref && (ref.ctwa_clid || ref.source_id || ref.source_type)
          ? { referral: { source: "click_to_whatsapp" as const, adId: ref.source_id ? String(ref.source_id) : undefined } }
          : {})
      };
      return { kind: "incoming", eventId, accountId, zernioConversationId: m.conversationId ?? env.conversation?.id, senderName: m.sender?.name, job };
    }

    case "message.sent": {
      // Coexistence : le commerçant répond depuis l'appli WhatsApp Business (source = whatsapp_business_app).
      // Le bot doit alors se taire. À VÉRIFIER (doc) : valeur exacte de metadata.source sur un vrai envoi.
      if (m?.metadata?.source === "whatsapp_business_app" && accountId) {
        return { kind: "business_echo", eventId, accountId, providerMessageId: m.platformMessageId ?? m.id ?? "", zernioConversationId: m.conversationId ?? env.conversation?.id };
      }
      const id = m?.platformMessageId ?? m?.id;
      return id ? { kind: "status", eventId, status: "sent", providerMessageId: id } : { kind: "ignored", eventId, reason: "no_message_id" };
    }
    case "message.delivered":
    case "message.read":
    case "message.failed": {
      const id = m?.platformMessageId ?? m?.id;
      if (!id) return { kind: "ignored", eventId, reason: "no_message_id" };
      const status = name === "message.delivered" ? "delivered" : name === "message.read" ? "read" : "failed";
      return { kind: "status", eventId, status, providerMessageId: id, error: m?.deliveryError?.message };
    }

    case "account.connected":
    case "account.disconnected":
      return {
        kind: "account", eventId,
        change: name === "account.connected" ? "connected" : "disconnected",
        accountId: accountId || undefined, profileId: env.account?.profileId, username: env.account?.username
      };

    default:
      return { kind: "ignored", eventId, reason: `unhandled:${name || "unknown"}` };
  }
}
