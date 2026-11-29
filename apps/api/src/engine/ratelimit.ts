/**
 * Limitation de débit et détection de boucles bot-à-bot.
 *
 * NOTE : le contrat cite `rateLimit({key, limit, windowSec})` d'IA-1, dont la forme exacte (middleware Hono ou fonction)
 * n'est pas précisée. Pour ne pas deviner, le moteur dépend d'un port `RateLimiter` ; l'implémentation ci-dessous
 * utilise le KV `CACHE` (non atomique, suffisant contre l'inondation). Voir QUESTIONS_OUVERTES.md pour la brancher sur IA-1.
 */
import type { RateLimiter } from "./deps";
import type { StoredMessage } from "./types";
import { normalize } from "./text";

export function createKvRateLimiter(kv: KVNamespace | undefined, now: () => number = Date.now): RateLimiter {
  return {
    async allow(key, limit, windowSec) {
      if (!kv) return true; // pas de KV : on ne bloque pas (dégradé)
      const bucket = Math.floor(now() / (windowSec * 1000));
      const k = `rl:${key}:${bucket}`;
      const current = parseInt((await kv.get(k)) ?? "0", 10) || 0;
      if (current >= limit) return false;
      await kv.put(k, String(current + 1), { expirationTtl: Math.max(windowSec * 2, 60) }); // KV exige un TTL ≥ 60 s
      return true;
    }
  };
}

export const CONTACT_LIMIT = { limit: 12, windowSec: 60 };

const AUTO_REPLY_MARKERS = [
  "reponse automatique", "message automatique", "ceci est un message automatique", "auto-reply", "autoreply", "automatic reply",
  "je suis actuellement absent", "i am currently away", "nous sommes actuellement fermes", "out of office", "ne pas repondre a ce message", "do not reply"
];

export type LoopVerdict = { loop: false } | { loop: true; reason: "auto_reply" | "echo_of_bot" | "ping_pong" };

/**
 * Boucle bot-à-bot : l'autre côté est un répondeur / un autre bot.
 *  - réponse automatique reconnaissable ;
 *  - le « client » répète exactement ce que nous venons d'écrire (écho) ;
 *  - ping-pong : 3 échanges consécutifs où le message entrant est identique au précédent entrant.
 */
export function detectBotLoop(inboundText: string | undefined, recent: StoredMessage[]): LoopVerdict {
  const n = normalize(inboundText ?? "");
  if (!n) return { loop: false };
  if (AUTO_REPLY_MARKERS.some((m) => n.includes(m))) return { loop: true, reason: "auto_reply" };
  const lastOutbound = [...recent].reverse().filter((m) => m.direction === "outbound").slice(0, 3);
  if (lastOutbound.some((m) => m.body && normalize(m.body) === n)) return { loop: true, reason: "echo_of_bot" };
  const inbound = recent.filter((m) => m.direction === "inbound").slice(-3);
  if (inbound.length >= 3 && inbound.every((m) => normalize(m.body ?? "") === n)) return { loop: true, reason: "ping_pong" };
  return { loop: false };
}
